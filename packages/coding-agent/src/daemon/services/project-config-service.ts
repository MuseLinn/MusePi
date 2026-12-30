/**
 * ProjectConfigService — Project-scoped extension overrides, token budgets,
 * and lightweight read-only introspection projections.
 *
 * Storage design (best-practice separation):
 * - Authoritative user writes persist to `<config root>/projects/<id>.json`
 *   using a serialized per-file queue + atomic temp-file rename, so toggling
 *   an extension in the GUI never dirties the user's git working tree.
 * - Optional checked-in / legacy `<primaryRoot>/.musepi/plugin-overrides.json`
 *   is read as a lower-precedence read-only project default:
 *     builtin < global < repo(.musepi) < local(<config>/projects/<id>.json)
 * - Parent-plugin disablement cascades to child skills/rules/mcp/hooks as
 *   `disabledReason: "parent-disabled"`.
 * - Secrets are forbidden in project override config bags.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getConfigRootDir, getProjectPluginOverridesPath, isEnoent, logger } from "@musepi/pi-utils";
import {
	DEFAULT_PROJECT_TOKEN_BUDGETS,
	type ExcludedMcpToolSummary,
	type ExtensionDisclosureMode,
	type ExtensionIntrospectionRow,
	type ExtensionManifestEntry,
	type ExtensionScopeLayer,
	type ManagedExtensionKind,
	type ProjectConfig,
	type ProjectExtensionOverride,
	type ProjectTokenBudgetReport,
	type ProjectTokenBudgets,
} from "@musepi/pi-wire";
import type { ProjectPluginOverrides } from "../../extensibility/plugins/runtime/types";
import {
	computeProjectTokenBudget,
	estimateTextTokens,
	type TokenBudgetCandidate,
} from "../../extensibility/token-budget";
import type { DaemonService } from "./types";

const CONFIG_VERSION = 1;
const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

export function sanitizeProjectFileId(projectId: string): string {
	const trimmed = projectId.trim();
	if (SAFE_PROJECT_ID_RE.test(trimmed) && !trimmed.includes("..")) return trimmed;
	return `p-${crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 24)}`;
}

export function emptyProjectConfig(projectId: string, now = Date.now()): ProjectConfig {
	return {
		version: CONFIG_VERSION,
		projectId,
		extensionOverrides: {},
		tokenBudgets: { ...DEFAULT_PROJECT_TOKEN_BUDGETS },
		autoDegradeOverBudget: true,
		updatedAt: now,
	};
}

export interface EffectiveExtensionResolution {
	enabled: boolean;
	effectiveScope: ExtensionScopeLayer;
	projectOverride: boolean | null | undefined;
	disabledReason?: "item-disabled" | "provider-disabled" | "parent-disabled" | "shadowed";
}

/**
 * Pure three-layer precedence resolver:
 * `builtin < global < repo(.musepi/plugin-overrides.json) < local(<config>/projects/<id>.json)`.
 */
export function resolveEffectiveExtensionState(input: {
	sourceScope: ExtensionScopeLayer;
	globalEnabled: boolean;
	repoOverride?: boolean | null;
	localOverride?: boolean | null;
	parentEnabled?: boolean;
	readonly?: boolean;
	defaultDisabledReason?: "item-disabled" | "provider-disabled" | "shadowed";
}): EffectiveExtensionResolution {
	if (input.readonly) {
		return {
			enabled: input.globalEnabled,
			effectiveScope: input.sourceScope === "builtin" ? "builtin" : "global",
			projectOverride: undefined,
		};
	}

	const hasLocal = typeof input.localOverride === "boolean";
	const hasRepo = typeof input.repoOverride === "boolean";
	const projectOverride = hasLocal ? input.localOverride : hasRepo ? input.repoOverride : undefined;
	const baseEnabled = hasLocal ? input.localOverride! : hasRepo ? input.repoOverride! : input.globalEnabled;
	const effectiveScope: ExtensionScopeLayer =
		hasLocal || hasRepo ? "project" : input.sourceScope === "builtin" ? "builtin" : "global";

	if (input.parentEnabled === false) {
		return {
			enabled: false,
			effectiveScope: "project",
			projectOverride,
			disabledReason: "parent-disabled",
		};
	}
	if (!baseEnabled) {
		return {
			enabled: false,
			effectiveScope,
			projectOverride,
			disabledReason: hasLocal || hasRepo ? "item-disabled" : (input.defaultDisabledReason ?? "item-disabled"),
		};
	}
	return { enabled: true, effectiveScope, projectOverride };
}

/** Normalized raw extension record supplied by the daemon's ExtensionService. */
export interface BaseExtensionSnapshot {
	id: string;
	kind: ManagedExtensionKind;
	name: string;
	displayName: string;
	description?: string;
	sourceScope: ExtensionScopeLayer;
	globalEnabled: boolean;
	defaultDisabledReason?: "item-disabled" | "provider-disabled" | "shadowed";
	readonly?: boolean;
	parentPluginId?: string;
	workspaceRoot?: string;
	indexTokens?: number;
	fullTokens?: number;
	toolCount?: number;
	tools?: readonly ExcludedMcpToolSummary[];
	alwaysApply?: boolean;
	sourceUri?: string;
	/** Optional pre-computed deep link override. */
	deepLink?: string;
}

export function buildExtensionDeepLink(kind: ManagedExtensionKind, name: string, projectId?: string | null): string {
	const q = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
	switch (kind) {
		case "plugin":
			return `app://plugin/${name}${q}`;
		case "skill":
			return `app://skill/${encodeURIComponent(name)}${q}`;
		case "mcp":
			return `app://mcp/${encodeURIComponent(name)}${q}`;
		case "rule":
			return projectId ? `app://project/${encodeURIComponent(projectId)}/extensions` : "app://settings/context";
		case "hook":
			return "app://settings/hooks";
	}
}

function stripSensitiveKeys(record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record)) {
		if (SECRET_KEY_RE.test(key)) continue;
		out[key] = value;
	}
	return out;
}

function normalizeOverride(raw: unknown): ProjectExtensionOverride | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	const enabled = typeof rec.enabled === "boolean" ? rec.enabled : rec.enabled === null ? null : undefined;
	const disclosure =
		rec.disclosure === "index" || rec.disclosure === "pointer" || rec.disclosure === "inline"
			? (rec.disclosure as ExtensionDisclosureMode)
			: undefined;
	const features = Array.isArray(rec.features)
		? rec.features.filter((f): f is string => typeof f === "string" && f.length > 0)
		: undefined;
	const config =
		rec.config && typeof rec.config === "object" && !Array.isArray(rec.config)
			? stripSensitiveKeys(rec.config as Record<string, unknown>)
			: undefined;
	return {
		...(enabled !== undefined ? { enabled } : {}),
		...(features ? { features } : {}),
		...(disclosure ? { disclosure } : {}),
		...(config ? { config } : {}),
		updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
		updatedBy: "user",
	};
}

function normalizeBudgets(raw: unknown): Partial<ProjectTokenBudgets> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const rec = raw as Record<string, unknown>;
	const out: Partial<ProjectTokenBudgets> = {};
	for (const key of ["rulesMaxTokens", "extensionsMaxTokens", "skillsSubLimitTokens", "mcpSubLimitTokens"] as const) {
		const value = rec[key];
		if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
			out[key] = Math.floor(value);
		}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

async function readLegacyPluginOverrides(primaryRoot: string | undefined): Promise<ProjectPluginOverrides | null> {
	if (!primaryRoot) return null;
	const filePath = getProjectPluginOverridesPath(primaryRoot);
	try {
		const raw = await fs.readFile(filePath, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		return parsed as ProjectPluginOverrides;
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("projectConfig: failed to read legacy plugin-overrides.json", { filePath, err: String(err) });
		}
		return null;
	}
}

export interface ProjectConfigServiceDeps {
	configRootDir?: () => string;
	onChanged?: (projectId: string) => void | Promise<void>;
	isReadonlyExtension?: (extensionId: string) => boolean | Promise<boolean>;
	/** Supply base extensions from ExtensionService (with token counts when available). */
	listBaseExtensions?: (projectId?: string, primaryRoot?: string) => Promise<BaseExtensionSnapshot[]>;
	/** Resolve a projectId to its primary root path (via WorkspaceService). */
	resolveProjectRoot?: (projectId: string) => Promise<string | undefined>;
}

export class ProjectConfigService implements DaemonService {
	readonly key = "projectConfig";
	readonly routes = {
		"projectConfig.get": "get",
		"projectConfig.setExtensionOverride": "setExtensionOverride",
		"projectConfig.clearExtensionOverride": "clearExtensionOverride",
		"projectConfig.setTokenBudgets": "setTokenBudgets",
		"projectConfig.extensions": "extensions",
		"projectConfig.tokenBudget": "tokenBudget",
		"extensions.summary": "summary",
	} as const;

	#deps: ProjectConfigServiceDeps;
	#queue: Promise<unknown> = Promise.resolve();

	constructor(deps: ProjectConfigServiceDeps = {}) {
		this.#deps = deps;
	}

	#projectsDir(): string {
		return path.join((this.#deps.configRootDir ?? getConfigRootDir)(), "projects");
	}

	#configPath(projectId: string): string {
		return path.join(this.#projectsDir(), `${sanitizeProjectFileId(projectId)}.json`);
	}

	#serialize<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.#queue.then(fn, fn);
		this.#queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	async #readLocal(projectId: string): Promise<ProjectConfig> {
		const filePath = this.#configPath(projectId);
		try {
			const raw = await fs.readFile(filePath, "utf8");
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				return emptyProjectConfig(projectId);
			}
			const overrides: Record<string, ProjectExtensionOverride> = {};
			if (parsed.extensionOverrides && typeof parsed.extensionOverrides === "object") {
				for (const [id, entry] of Object.entries(parsed.extensionOverrides as Record<string, unknown>)) {
					const norm = normalizeOverride(entry);
					if (norm) overrides[id] = norm;
				}
			}
			return {
				version: CONFIG_VERSION,
				projectId,
				...(Array.isArray(parsed.roots)
					? { roots: parsed.roots.filter((r): r is string => typeof r === "string") }
					: {}),
				extensionOverrides: overrides,
				tokenBudgets: { ...DEFAULT_PROJECT_TOKEN_BUDGETS, ...normalizeBudgets(parsed.tokenBudgets) },
				autoDegradeOverBudget: parsed.autoDegradeOverBudget !== false,
				updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
			};
		} catch (err) {
			if (!isEnoent(err)) {
				logger.warn("projectConfig: failed to read project config, using defaults", {
					projectId,
					filePath,
					err: String(err),
				});
			}
			return emptyProjectConfig(projectId);
		}
	}

	async #writeLocal(config: ProjectConfig): Promise<void> {
		const dir = this.#projectsDir();
		const target = this.#configPath(config.projectId);
		const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, "utf8");
		await fs.rename(temp, target);
	}

	/** Load merged repo defaults + local overrides without mutating disk. */
	async loadEffective(
		projectId: string,
		primaryRoot?: string,
	): Promise<{
		config: ProjectConfig;
		repoOverrides: Record<string, ProjectExtensionOverride>;
		localOverrides: Record<string, ProjectExtensionOverride>;
	}> {
		const [local, legacy] = await Promise.all([this.#readLocal(projectId), readLegacyPluginOverrides(primaryRoot)]);
		const repoOverrides: Record<string, ProjectExtensionOverride> = {};
		if (legacy) {
			for (const name of legacy.disabled ?? []) {
				if (typeof name === "string" && name.length > 0) {
					repoOverrides[`plugin:${name}`] = {
						enabled: false,
						updatedAt: 0,
						updatedBy: "user",
					};
				}
			}
			if (legacy.features && typeof legacy.features === "object") {
				for (const [name, features] of Object.entries(legacy.features)) {
					if (!Array.isArray(features)) continue;
					const key = `plugin:${name}`;
					repoOverrides[key] = {
						...(repoOverrides[key] ?? { updatedAt: 0, updatedBy: "user" }),
						features: features.filter((f): f is string => typeof f === "string"),
					};
				}
			}
		}
		const merged: ProjectConfig = {
			...local,
			extensionOverrides: {
				...repoOverrides,
				...local.extensionOverrides,
			},
		};
		return { config: merged, repoOverrides, localOverrides: local.extensionOverrides };
	}

	/** Resolve all extensions and the deterministic token budget for a project. */
	async resolveProjectState(
		projectId: string | null,
		options: { primaryRoot?: string; workspaceFilter?: string | null } = {},
	): Promise<{
		config: ProjectConfig | null;
		extensions: ExtensionManifestEntry[];
		budget: ProjectTokenBudgetReport;
	}> {
		const primaryRoot =
			options.primaryRoot ?? (projectId ? await this.#deps.resolveProjectRoot?.(projectId) : undefined);
		const loaded = projectId ? await this.loadEffective(projectId, primaryRoot) : null;
		const baseList = (await this.#deps.listBaseExtensions?.(projectId ?? undefined, primaryRoot)) ?? [];

		// Pass 1: resolve top-level plugins so children can inherit cascade state.
		const pluginEnabled = new Map<string, boolean>();
		for (const item of baseList) {
			if (item.kind !== "plugin") continue;
			const repoOv = loaded?.repoOverrides[item.id]?.enabled;
			const localOv = loaded?.localOverrides[item.id]?.enabled;
			const res = resolveEffectiveExtensionState({
				sourceScope: item.sourceScope,
				globalEnabled: item.globalEnabled,
				repoOverride: repoOv,
				localOverride: localOv,
				readonly: item.readonly,
				defaultDisabledReason: item.defaultDisabledReason,
			});
			pluginEnabled.set(item.id, res.enabled);
			pluginEnabled.set(item.name, res.enabled);
		}

		// Pass 2: resolve every item + build budget candidates.
		const resolvedMap = new Map<
			string,
			{
				base: BaseExtensionSnapshot;
				resolution: EffectiveExtensionResolution;
				indexTokens: number;
				fullTokens: number;
				deepLink: string;
			}
		>();
		const budgetCandidates: TokenBudgetCandidate[] = [];

		for (const base of baseList) {
			const parentEnabled = base.parentPluginId ? (pluginEnabled.get(base.parentPluginId) ?? true) : true;
			const resolution = resolveEffectiveExtensionState({
				sourceScope: base.sourceScope,
				globalEnabled: base.globalEnabled,
				repoOverride: loaded?.repoOverrides[base.id]?.enabled,
				localOverride: loaded?.localOverrides[base.id]?.enabled,
				parentEnabled,
				readonly: base.readonly,
				defaultDisabledReason: base.defaultDisabledReason,
			});
			const indexTokens = base.indexTokens ?? estimateTextTokens(`${base.name}: ${base.description ?? ""}`);
			const fullTokens = Math.max(indexTokens, base.fullTokens ?? indexTokens);
			const deepLink = base.deepLink ?? buildExtensionDeepLink(base.kind, base.name, projectId);
			resolvedMap.set(base.id, { base, resolution, indexTokens, fullTokens, deepLink });

			if (base.kind === "rule" || base.kind === "skill" || base.kind === "mcp") {
				budgetCandidates.push({
					id: base.id,
					kind: base.kind,
					name: base.name,
					displayName: base.displayName,
					scope: base.sourceScope,
					effectiveScope: resolution.effectiveScope,
					enabled: resolution.enabled,
					...(base.parentPluginId ? { parentPluginId: base.parentPluginId } : {}),
					...(base.workspaceRoot ? { workspaceRoot: base.workspaceRoot } : {}),
					indexTokens,
					fullTokens,
					...(base.toolCount !== undefined ? { toolCount: base.toolCount } : {}),
					...(base.tools ? { tools: base.tools } : {}),
					alwaysApply: base.alwaysApply,
					deepLink,
					...(base.sourceUri ? { sourceUri: base.sourceUri } : {}),
				});
			}
		}

		const budget = computeProjectTokenBudget({
			projectId,
			workspaceFilter: options.workspaceFilter ?? null,
			approximate: true,
			budgets: loaded?.config.tokenBudgets,
			autoDegradeOverBudget: loaded?.config.autoDegradeOverBudget,
			candidates: budgetCandidates,
		});
		const budgetById = new Map(budget.items.map(item => [item.id, item]));

		const extensions: ExtensionManifestEntry[] = [];
		for (const entry of resolvedMap.values()) {
			const b = budgetById.get(entry.base.id);
			const budgetStatus = entry.resolution.enabled ? (b?.budgetStatus ?? "included") : "disabled";
			const activeTokens = entry.resolution.enabled ? (b?.activeTokens ?? 0) : 0;
			extensions.push({
				id: entry.base.id,
				kind: entry.base.kind,
				name: entry.base.name,
				displayName: entry.base.displayName,
				...(entry.base.description ? { description: entry.base.description.slice(0, 160) } : {}),
				sourceScope: entry.base.sourceScope,
				effectiveScope: entry.resolution.effectiveScope,
				globalEnabled: entry.base.globalEnabled,
				...(entry.resolution.projectOverride !== undefined
					? { projectOverride: entry.resolution.projectOverride }
					: {}),
				enabled: entry.resolution.enabled,
				...(entry.resolution.disabledReason ? { disabledReason: entry.resolution.disabledReason } : {}),
				...(entry.base.readonly ? { readonly: true } : {}),
				...(entry.base.parentPluginId ? { parentPluginId: entry.base.parentPluginId } : {}),
				...(entry.base.workspaceRoot ? { workspaceRoot: entry.base.workspaceRoot } : {}),
				tokenEstimate: {
					indexTokens: entry.indexTokens,
					fullTokens: entry.fullTokens,
					activeTokens,
				},
				budgetStatus,
				...(b?.budgetReason ? { budgetReason: b.budgetReason } : {}),
				...(entry.base.toolCount !== undefined ? { toolCount: entry.base.toolCount } : {}),
				...(b?.excludedToolCount !== undefined ? { excludedToolCount: b.excludedToolCount } : {}),
				...(b?.excludedToolTokens !== undefined ? { excludedToolTokens: b.excludedToolTokens } : {}),
				...(b?.excludedTools ? { excludedTools: b.excludedTools } : {}),
				deepLink: entry.deepLink,
				...(entry.base.sourceUri ? { sourceUri: entry.base.sourceUri } : {}),
			});
		}

		return { config: loaded?.config ?? null, extensions, budget };
	}

	async get(params: unknown): Promise<{ config: ProjectConfig; repoOverrideIds: string[] }> {
		const p = (params ?? {}) as { projectId?: unknown; primaryRoot?: unknown };
		const projectId = typeof p.projectId === "string" ? p.projectId.trim() : "";
		if (!projectId) throw new Error("projectConfig.get: projectId required");
		const primaryRoot =
			typeof p.primaryRoot === "string" ? p.primaryRoot : await this.#deps.resolveProjectRoot?.(projectId);
		const loaded = await this.loadEffective(projectId, primaryRoot);
		return { config: loaded.config, repoOverrideIds: Object.keys(loaded.repoOverrides) };
	}

	async extensions(params: unknown): Promise<{
		projectId: string | null;
		extensions: ExtensionManifestEntry[];
		budget: ProjectTokenBudgetReport;
	}> {
		const p = (params ?? {}) as { projectId?: unknown; primaryRoot?: unknown; workspaceFilter?: unknown };
		const projectId = typeof p.projectId === "string" && p.projectId.trim() ? p.projectId.trim() : null;
		const primaryRoot = typeof p.primaryRoot === "string" ? p.primaryRoot : undefined;
		const workspaceFilter = typeof p.workspaceFilter === "string" ? p.workspaceFilter : null;
		const state = await this.resolveProjectState(projectId, { primaryRoot, workspaceFilter });
		return { projectId, extensions: state.extensions, budget: state.budget };
	}

	async tokenBudget(params: unknown): Promise<ProjectTokenBudgetReport> {
		const p = (params ?? {}) as { projectId?: unknown; primaryRoot?: unknown; workspaceFilter?: unknown };
		const projectId = typeof p.projectId === "string" && p.projectId.trim() ? p.projectId.trim() : null;
		const primaryRoot = typeof p.primaryRoot === "string" ? p.primaryRoot : undefined;
		const workspaceFilter = typeof p.workspaceFilter === "string" ? p.workspaceFilter : null;
		const state = await this.resolveProjectState(projectId, { primaryRoot, workspaceFilter });
		return state.budget;
	}

	/** Lightweight model-facing summary projection (no bodies, no secrets). */
	async summary(params: unknown): Promise<{ projectId: string | null; extensions: ExtensionIntrospectionRow[] }> {
		const p = (params ?? {}) as {
			projectId?: unknown;
			kind?: unknown;
			scope?: unknown;
			enabled?: unknown;
			query?: unknown;
		};
		const projectId = typeof p.projectId === "string" && p.projectId.trim() ? p.projectId.trim() : null;
		const state = await this.resolveProjectState(projectId);
		const needle = typeof p.query === "string" ? p.query.trim().toLowerCase() : "";
		const rows = state.extensions
			.filter(ext => {
				if (typeof p.kind === "string" && ext.kind !== p.kind) return false;
				if (typeof p.scope === "string" && ext.sourceScope !== p.scope) return false;
				if (typeof p.enabled === "boolean" && ext.enabled !== p.enabled) return false;
				if (needle && !`${ext.id}\n${ext.name}\n${ext.description ?? ""}`.toLowerCase().includes(needle)) {
					return false;
				}
				return true;
			})
			.map(
				(ext): ExtensionIntrospectionRow => ({
					id: ext.id,
					kind: ext.kind,
					name: ext.name,
					scope: ext.sourceScope,
					effectiveScope: ext.effectiveScope,
					enabled: ext.enabled,
					budgetStatus: ext.budgetStatus,
					tokenEstimate: ext.enabled ? ext.tokenEstimate.activeTokens : ext.tokenEstimate.fullTokens,
					deepLink: ext.deepLink,
					...(ext.description ? { description: ext.description.slice(0, 80) } : {}),
				}),
			);
		return { projectId, extensions: rows };
	}

	async setExtensionOverride(params: unknown): Promise<{ ok: true; config: ProjectConfig }> {
		const p = (params ?? {}) as {
			projectId?: unknown;
			extensionId?: unknown;
			enabled?: unknown;
			disclosure?: unknown;
			features?: unknown;
			config?: unknown;
		};
		const projectId = typeof p.projectId === "string" ? p.projectId.trim() : "";
		const extensionId = typeof p.extensionId === "string" ? p.extensionId.trim() : "";
		if (!projectId) throw new Error("projectConfig.setExtensionOverride: projectId required");
		if (!extensionId) throw new Error("projectConfig.setExtensionOverride: extensionId required");
		if (await this.#deps.isReadonlyExtension?.(extensionId)) {
			throw new Error(`projectConfig.setExtensionOverride: ${extensionId} is read-only and cannot be overridden`);
		}

		const updated = await this.#serialize(async () => {
			const current = await this.#readLocal(projectId);
			const prev = current.extensionOverrides[extensionId];
			const nextOverride: ProjectExtensionOverride = {
				...(prev ?? {}),
				...(typeof p.enabled === "boolean" || p.enabled === null ? { enabled: p.enabled } : {}),
				...(p.disclosure === "index" || p.disclosure === "pointer" || p.disclosure === "inline"
					? { disclosure: p.disclosure }
					: {}),
				...(Array.isArray(p.features)
					? { features: p.features.filter((f): f is string => typeof f === "string") }
					: {}),
				...(p.config && typeof p.config === "object" && !Array.isArray(p.config)
					? { config: stripSensitiveKeys(p.config as Record<string, unknown>) }
					: {}),
				updatedAt: Date.now(),
				updatedBy: "user",
			};
			current.extensionOverrides[extensionId] = nextOverride;
			current.updatedAt = Date.now();
			await this.#writeLocal(current);
			return current;
		});
		await this.#deps.onChanged?.(projectId);
		return { ok: true, config: updated };
	}

	async clearExtensionOverride(params: unknown): Promise<{ ok: true; config: ProjectConfig }> {
		const p = (params ?? {}) as { projectId?: unknown; extensionId?: unknown };
		const projectId = typeof p.projectId === "string" ? p.projectId.trim() : "";
		const extensionId = typeof p.extensionId === "string" ? p.extensionId.trim() : "";
		if (!projectId) throw new Error("projectConfig.clearExtensionOverride: projectId required");
		if (!extensionId) throw new Error("projectConfig.clearExtensionOverride: extensionId required");

		const updated = await this.#serialize(async () => {
			const current = await this.#readLocal(projectId);
			delete current.extensionOverrides[extensionId];
			current.updatedAt = Date.now();
			await this.#writeLocal(current);
			return current;
		});
		await this.#deps.onChanged?.(projectId);
		return { ok: true, config: updated };
	}

	async setTokenBudgets(params: unknown): Promise<{ ok: true; config: ProjectConfig }> {
		const p = (params ?? {}) as {
			projectId?: unknown;
			tokenBudgets?: unknown;
			autoDegradeOverBudget?: unknown;
		};
		const projectId = typeof p.projectId === "string" ? p.projectId.trim() : "";
		if (!projectId) throw new Error("projectConfig.setTokenBudgets: projectId required");

		const updated = await this.#serialize(async () => {
			const current = await this.#readLocal(projectId);
			const patch = normalizeBudgets(p.tokenBudgets);
			if (patch) {
				current.tokenBudgets = {
					...DEFAULT_PROJECT_TOKEN_BUDGETS,
					...current.tokenBudgets,
					...patch,
				};
			}
			if (typeof p.autoDegradeOverBudget === "boolean") {
				current.autoDegradeOverBudget = p.autoDegradeOverBudget;
			}
			current.updatedAt = Date.now();
			await this.#writeLocal(current);
			return current;
		});
		await this.#deps.onChanged?.(projectId);
		return { ok: true, config: updated };
	}
}

/**
 * Bot ↔ local-agent binding.
 *
 * Shape (decided here, once): `BotIdentity.engine = "local:<engineId>"`.
 * Why a new field instead of extending `bot.model`:
 * - `bot.model` is the `provider/id[:level]` grammar the whole model
 *   pipeline parses (parseModelString fallbacks, thinking suffixes,
 *   catalog-served checks in store.ts). A `local:` value there would be
 *   misparsed as provider `local:`… and silently fall back — exactly the
 *   failure this phase must not have.
 * - `engine` carrying the `local:` route keeps `model` byte-identical for
 *   every existing bot (zero migration), and unbound bots read exactly as
 *   before. When bound, the session-host synthesizes the pseudo-provider
 *   model (`local/<engineId>`, api `local-acp`) and the ordinary pipeline
 *   drives it (provider.ts).
 *
 * Drivable kinds (`acp`, `codex`, `claude`) can bind; any future kind is
 * refused with a "pending driver" message rather than accepted-then-dead. Binding
 * requires the engine to exist AND be detected (executable found); a
 * signed-out CLI still binds (sign-in is the vendor's own state and is
 * reported at session entry, not guessed at write time) — but a missing
 * executable refuses, so a bot never silently runs on a built-in model.
 */
import type { CustomLocalAgent } from "./custom";
import { findExecutable } from "./detect";
import { type LocalAgentProfile, parseProfileEngineRef } from "./profiles";
import { getLocalSessionState, LOCAL_ENGINE_PREFIX, localEngineIdOf, localEngineModelOf } from "./provider";
import { BUILTIN_LOCAL_AGENTS, builtinLocalAgent, type LocalAgentDriver, type LocalAgentKind } from "./registry";

export interface SessionLocalAgentInfo {
	/** Full route string, e.g. "local:opencode/m-fast" or "local:antigravity@work". */
	route: string;
	/** Base engine id without profile, e.g. "opencode" | "antigravity" | "custom-foo". */
	engineId: string;
	/** Full binding id including @profile when profiled, e.g. "antigravity@work". */
	bindingId: string;
	/** Human display name, e.g. "OpenCode" or "Antigravity (Work)". */
	name: string;
	kind: LocalAgentKind;
	driver: "acp" | "native";
	profileId?: string;
	profileName?: string;
	modelId?: string;
	effort?: string;
	capabilities: {
		streaming: boolean;
		tools: boolean;
		mcp: boolean;
		models: boolean;
		modes: boolean;
		effort: boolean;
	};
	currentModelId?: string;
	currentModeId?: string;
	availableModels?: Array<{ id: string; label: string }>;
	availableModes?: Array<{ id: string; label: string; description?: string }>;
	effortLevels?: string[];
	connected: boolean;
}

/**
 * Normalize structured or string engine-switch inputs into either `"native"`
 * or a canonical `"local:<bindingId>[/<modelId>]"` route string.
 */
export function normalizeSessionEngineInput(input: {
	engine?: unknown;
	engineId?: unknown;
	profileId?: unknown;
	modelId?: unknown;
}): "native" | string {
	const rawEngine = typeof input.engine === "string" ? input.engine.trim() : undefined;
	const rawEngineId = typeof input.engineId === "string" ? input.engineId.trim() : undefined;
	const rawProfileId = typeof input.profileId === "string" ? input.profileId.trim() : undefined;
	const rawModelId = typeof input.modelId === "string" ? input.modelId.trim() : undefined;

	if (input.engine === null || input.engineId === null) return "native";
	const candidate = rawEngine ?? rawEngineId ?? "";
	const lower = candidate.toLowerCase();
	if (!candidate || lower === "native" || lower === "musepi") return "native";

	if (candidate.startsWith(LOCAL_ENGINE_PREFIX)) {
		const bindingId = localEngineIdOf(candidate);
		if (!bindingId) throw new Error(`engine must be "native" or "${LOCAL_ENGINE_PREFIX}<engineId>"`);
		const parsed = parseProfileEngineRef(bindingId);
		const finalBindingId = !parsed.profileId && rawProfileId ? `${parsed.engineId}@${rawProfileId}` : bindingId;
		const existingModel = localEngineModelOf(candidate);
		const finalModel = rawModelId ?? existingModel;
		return finalModel
			? `${LOCAL_ENGINE_PREFIX}${finalBindingId}/${finalModel}`
			: `${LOCAL_ENGINE_PREFIX}${finalBindingId}`;
	}

	// Bare engine id (optionally carrying @profile or /model)
	const slash = candidate.indexOf("/");
	const rawHead = slash >= 0 ? candidate.slice(0, slash).trim() : candidate;
	const inlineModel = slash >= 0 ? candidate.slice(slash + 1).trim() || undefined : undefined;
	const parsed = parseProfileEngineRef(rawHead);
	const finalBindingId = !parsed.profileId && rawProfileId ? `${parsed.engineId}@${rawProfileId}` : rawHead;
	const finalModel = rawModelId ?? inlineModel;
	return finalModel
		? `${LOCAL_ENGINE_PREFIX}${finalBindingId}/${finalModel}`
		: `${LOCAL_ENGINE_PREFIX}${finalBindingId}`;
}

export type RuntimeDefaultEngine = "musepi" | "dsh";

export interface ResolvedSessionEngine {
	route: "native" | string;
	source: "explicit" | "workspace" | "default";
}

/**
 * Resolve the effective engine route for a new workbench session.
 *
 * Precedence:
 * 1. Explicit caller override (`explicitEngine !== undefined`, including `"native"` / `"musepi"` to stay native).
 * 2. Workspace-level `defaultEngine` (when non-empty).
 * 3. Global `runtime.defaultEngine` setting (`"musepi"` -> `"native"`, otherwise `"local:<engineId>"`).
 */
export function resolveDefaultSessionEngine(input: {
	explicitEngine?: unknown;
	workspaceDefaultEngine?: string | null;
	configuredDefaultEngine?: unknown;
}): ResolvedSessionEngine {
	if (input.explicitEngine !== undefined) {
		return {
			route: normalizeSessionEngineInput({ engine: input.explicitEngine }),
			source: "explicit",
		};
	}
	const workspaceEngine = input.workspaceDefaultEngine?.trim();
	if (workspaceEngine) {
		return {
			route: normalizeSessionEngineInput({ engine: workspaceEngine }),
			source: "workspace",
		};
	}
	if (typeof input.configuredDefaultEngine === "string" && input.configuredDefaultEngine.trim()) {
		return {
			route: normalizeSessionEngineInput({ engine: input.configuredDefaultEngine }),
			source: "default",
		};
	}
	return { route: "native", source: "default" };
}

/** Build the UI-facing `SessionLocalAgentInfo` metadata for a bound session. */
export function buildSessionLocalAgentInfo(opts: {
	route: string;
	customEntries?: readonly CustomLocalAgent[];
	profileEntries?: readonly LocalAgentProfile[];
	effort?: string;
	sessionId?: string;
}): SessionLocalAgentInfo | null {
	const bindingId = localEngineIdOf(opts.route);
	if (!bindingId) return null;
	const modelId = localEngineModelOf(opts.route);
	const custom = opts.customEntries?.find(entry => entry.id === bindingId);
	const ref = parseProfileEngineRef(bindingId);
	const builtin = !custom ? builtinLocalAgent(ref.engineId) : undefined;
	const profile =
		!custom && ref.profileId
			? opts.profileEntries?.find(candidate => candidate.engineId === ref.engineId && candidate.id === ref.profileId)
			: undefined;

	const kind: LocalAgentKind = custom?.kind ?? builtin?.kind ?? "acp";
	const driver: "acp" | "native" = kind === "acp" ? "acp" : "native";
	const name = custom?.name ?? (builtin && profile ? `${builtin.name} (${profile.name})` : builtin?.name) ?? bindingId;
	const live = opts.sessionId ? getLocalSessionState(opts.sessionId) : null;
	const currentModelId = live?.currentModelId ?? modelId;
	const availableModels = live?.availableModels;
	const availableModes = live?.availableModes;
	const effortLevels = live?.effortLevels;

	return {
		route: opts.route,
		engineId: custom ? custom.id : ref.engineId,
		bindingId,
		name,
		kind,
		driver,
		...(ref.profileId ? { profileId: ref.profileId } : {}),
		...(profile?.name ? { profileName: profile.name } : {}),
		...(modelId ? { modelId } : {}),
		...(opts.effort ? { effort: opts.effort } : {}),
		capabilities: {
			streaming: true,
			tools: true,
			mcp: kind === "acp",
			models: Boolean(availableModels?.length) || kind !== "acp" || Boolean(builtin?.modelsArgs?.length),
			modes: Boolean(availableModes?.length),
			effort: Boolean(effortLevels?.length),
		},
		...(currentModelId ? { currentModelId } : {}),
		...(live?.currentModeId ? { currentModeId: live.currentModeId } : {}),
		...(availableModels ? { availableModels } : {}),
		...(availableModes ? { availableModes } : {}),
		...(effortLevels ? { effortLevels } : {}),
		connected: live?.connected ?? false,
	};
}

export interface BindableEngine {
	id: string;
	name: string;
	kind: LocalAgentKind;
	/** Driving attribution (registry `driver`); `none` refuses at bind. */
	driver?: LocalAgentDriver;
	/** Detection state at bind time. */
	detected: boolean;
}

/**
 * Kinds with a driver today `validateEngineBinding` admits (ACP seam,
 * Codex app-server, Claude stream-json). The GUI picker reads the same
 * set to grey out undriven rows instead of hiding them; an entry whose
 * registry `driver` is `none` refuses even inside a drivable kind.
 */
export const DRIVABLE_KINDS: readonly LocalAgentKind[] = ["acp", "codex", "claude"];

export function parseEngineBinding(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	return localEngineIdOf(value);
}

/**
 * Validate a proposed binding against the registry + custom entries.
 * Throws with a readable reason; returns the bound engine id on success.
 */
export function validateEngineBinding(
	engine: string,
	engines: readonly BindableEngine[],
): { engineId: string; kind: LocalAgentKind } {
	const engineId = localEngineIdOf(engine);
	if (!engineId) {
		throw new Error(`engine must be a "${LOCAL_ENGINE_PREFIX}<engineId>" binding`);
	}
	const found = engines.find(candidate => candidate.id === engineId);
	if (!found) {
		throw new Error(`unknown local agent "${engineId}": register or detect it first`);
	}
	if (!DRIVABLE_KINDS.includes(found.kind) || found.driver === "none") {
		throw new Error(
			`local agent "${engineId}" (${found.kind}) has no driver yet — only acp/codex/claude agents can be bound`,
		);
	}
	if (!found.detected) {
		throw new Error(
			`local agent "${engineId}" is not detected on this machine — install it (or fix its command) before binding`,
		);
	}
	return { engineId, kind: found.kind };
}

export interface EngineCatalogInput {
	builtinExecutable?: (command: string) => boolean;
	customEntries?: readonly CustomLocalAgent[];
	/** Named-account profiles (W338): each binds as `<engineId>@<profileId>`. */
	profileEntries?: readonly LocalAgentProfile[];
}

/** The engines a binding may target, with detection folded in. */
export function bindableEngines(input: EngineCatalogInput = {}): BindableEngine[] {
	const out: BindableEngine[] = [];
	for (const engine of BUILTIN_LOCAL_AGENTS) {
		out.push({
			id: engine.id,
			name: engine.name,
			kind: engine.kind,
			driver: engine.driver,
			detected: input.builtinExecutable
				? input.builtinExecutable(engine.command)
				: findExecutable(engine.command) !== undefined,
		});
	}
	for (const profile of input.profileEntries ?? []) {
		const base = builtinLocalAgent(profile.engineId);
		if (!base) continue;
		out.push({
			id: `${profile.engineId}@${profile.id}`,
			name: `${base.name} (${profile.name})`,
			kind: base.kind,
			driver: base.driver,
			detected: input.builtinExecutable
				? input.builtinExecutable(base.command)
				: findExecutable(base.command) !== undefined,
		});
	}
	for (const custom of input.customEntries ?? []) {
		out.push({
			id: custom.id,
			name: custom.name,
			kind: custom.kind,
			driver: custom.kind === "acp" ? "acp" : "native",
			detected: findExecutable(custom.command) !== undefined,
		});
	}
	return out;
}

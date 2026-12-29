/**
 * Pure filesystem/JSON static declaration inventory for an installed plugin.
 *
 * NEVER imports or executes plugin code. Safe to run during install, link,
 * list, doctor, and Capability Center browsing.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import type {
	PluginStaticAgentSummary,
	PluginStaticCommandSummary,
	PluginStaticFileViewer,
	PluginStaticHookSummary,
	PluginStaticInventory,
	PluginStaticMcpSummary,
	PluginStaticMetadata,
	PluginStaticRuleSummary,
	PluginStaticSkillSummary,
} from "@musepi/pi-wire";
import { estimateTextTokens } from "../../token-budget";
import type { SlotScanResult } from "./slot-static-scanner";

const MAX_MARKDOWN_READ_BYTES = 256 * 1024;
const MAX_HOOK_JSON_CHARS = 4096;

export interface BuildStaticInventoryInput {
	readonly pluginPath: string;
	readonly packageJson?: Record<string, unknown>;
	readonly extensionEntries?: readonly string[];
	readonly slotScan?: SlotScanResult;
	readonly isHostedSlot: (slot: string) => boolean;
}

function safeReadJson(filePath: string): Record<string, unknown> | undefined {
	if (!existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function safeReadMarkdown(filePath: string): string | undefined {
	try {
		const st = statSync(filePath);
		if (!st.isFile() || st.size > MAX_MARKDOWN_READ_BYTES) return undefined;
		return readFileSync(filePath, "utf8");
	} catch {
		return undefined;
	}
}

/** Pure, fail-soft YAML frontmatter extractor for SKILL.md / rule / command files. */
function parseFrontmatterMeta(markdown: string): { name?: string; description?: string; body: string } {
	const normalized = markdown.replace(/^\uFEFF/, "");
	const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
	if (!match) return { body: normalized };
	const rawHeader = match[1] ?? "";
	const body = normalized.slice(match[0].length);
	const lines = rawHeader.split(/\r?\n/);
	let name: string | undefined;
	let description: string | undefined;

	const unquote = (val: string): string => {
		const trimmed = val.trim();
		if (
			(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
			(trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
		) {
			return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
		}
		return trimmed;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const kv = /^(name|description)\s*:\s*(.*)$/.exec(line);
		if (!kv) continue;
		const key = kv[1];
		const rest = (kv[2] ?? "").trim();
		let value: string;
		if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-" || rest === "|+" || rest === ">+") {
			const block: string[] = [];
			while (i + 1 < lines.length) {
				const next = lines[i + 1] ?? "";
				if (/^\s+/.test(next) || next.trim() === "") {
					block.push(next.trim());
					i++;
				} else {
					break;
				}
			}
			const joiner = rest.startsWith(">") ? " " : "\n";
			value = block.filter(Boolean).join(joiner).trim();
		} else {
			value = unquote(rest);
		}
		if (!value) continue;
		if (key === "name" && !name) name = value;
		if (key === "description" && !description) description = value;
	}
	return { ...(name ? { name } : {}), ...(description ? { description } : {}), body };
}

function listDirSafe(dir: string): string[] {
	if (!existsSync(dir)) return [];
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

function isFile(p: string): boolean {
	try {
		return existsSync(p) && statSync(p).isFile();
	} catch {
		return false;
	}
}

function isDir(p: string): boolean {
	try {
		return existsSync(p) && statSync(p).isDirectory();
	} catch {
		return false;
	}
}

function collectSkills(
	pluginPath: string,
	manifestJson?: Record<string, unknown>,
): { names: string[]; details: PluginStaticSkillSummary[] } {
	const found = new Map<string, PluginStaticSkillSummary>();
	const addSkill = (name: string, filePath: string): void => {
		const content = safeReadMarkdown(filePath);
		const meta = content ? parseFrontmatterMeta(content) : undefined;
		const description = meta?.description?.trim() || undefined;
		const indexText = description ? `${name}: ${description}` : name;
		const indexTokens = estimateTextTokens(indexText);
		const fullTokens = content ? estimateTextTokens(content) : undefined;
		const existing = found.get(name);
		if (!existing || (!existing.description && description)) {
			found.set(name, {
				name,
				...(description ? { description } : {}),
				filePath,
				indexTokens,
				...(fullTokens !== undefined ? { fullTokens } : {}),
			});
		}
	};
	const scanSkillsDir = (relDir: string) => {
		const full = path.join(pluginPath, relDir);
		if (!isDir(full)) return;
		for (const entry of listDirSafe(full)) {
			const skillDir = path.join(full, entry);
			const nestedSkillMd = path.join(skillDir, "SKILL.md");
			if (isDir(skillDir) && isFile(nestedSkillMd)) {
				addSkill(entry, nestedSkillMd);
			} else if (entry.endsWith(".md") && entry.toLowerCase() === "skill.md") {
				addSkill(path.basename(full), skillDir);
			}
		}
	};
	scanSkillsDir("skills");
	const declared = manifestJson?.skills;
	if (typeof declared === "string") {
		scanSkillsDir(declared);
	} else if (Array.isArray(declared)) {
		for (const item of declared) {
			if (typeof item === "string") scanSkillsDir(item);
		}
	}
	const names = [...found.keys()].sort();
	return { names, details: names.map(name => found.get(name)!) };
}

function collectMdBasenames(dir: string): string[] {
	if (!isDir(dir)) return [];
	return listDirSafe(dir)
		.filter(name => name.endsWith(".md") && isFile(path.join(dir, name)))
		.map(name => name.slice(0, -3))
		.sort();
}

function collectAgents(pluginPath: string): { names: string[]; details: PluginStaticAgentSummary[] } {
	const dir = path.join(pluginPath, "agents");
	if (!isDir(dir)) return { names: [], details: [] };
	const names = collectMdBasenames(dir);
	const details: PluginStaticAgentSummary[] = names.map(name => {
		const filePath = path.join(dir, `${name}.md`);
		const content = safeReadMarkdown(filePath);
		const meta = content ? parseFrontmatterMeta(content) : undefined;
		const description = meta?.description?.trim() || undefined;
		return {
			name,
			...(description ? { description } : {}),
			filePath,
		};
	});
	return { names, details };
}

function collectRules(pluginPath: string): { names: string[]; details: PluginStaticRuleSummary[] } {
	const dir = path.join(pluginPath, "rules");
	if (!isDir(dir)) return { names: [], details: [] };
	const names = collectMdBasenames(dir);
	const details: PluginStaticRuleSummary[] = names.map(name => {
		const filePath = path.join(dir, `${name}.md`);
		const content = safeReadMarkdown(filePath);
		const meta = content ? parseFrontmatterMeta(content) : undefined;
		const description = meta?.description?.trim() || undefined;
		const tokens = content ? estimateTextTokens(content) : undefined;
		return {
			name,
			...(description ? { description } : {}),
			...(tokens !== undefined ? { tokens } : {}),
			filePath,
		};
	});
	return { names, details };
}

function stripUrlQueryAndHash(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	try {
		const parsed = new URL(trimmed);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		const stripped = trimmed.split(/[?#]/, 1)[0];
		return stripped || trimmed;
	}
}

function buildMcpSummary(name: string, rawConfig: unknown): PluginStaticMcpSummary {
	if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
		return { name };
	}
	const cfg = rawConfig as Record<string, unknown>;
	const rawType =
		typeof cfg.type === "string"
			? cfg.type.toLowerCase()
			: typeof cfg.transport === "string"
				? cfg.transport.toLowerCase()
				: undefined;
	const rawUrl = typeof cfg.url === "string" && cfg.url.trim() ? cfg.url.trim() : undefined;
	const rawCmd = typeof cfg.command === "string" && cfg.command.trim() ? cfg.command.trim() : undefined;
	let transport: "stdio" | "http" | "sse" | undefined;
	if (rawType === "sse") transport = "sse";
	else if (rawType === "http" || rawType === "streamable-http" || rawType === "streamable_http") transport = "http";
	else if (rawType === "stdio") transport = "stdio";
	else if (rawUrl) transport = "http";
	else if (rawCmd) transport = "stdio";

	let command: string | undefined;
	if (rawCmd) {
		const args = Array.isArray(cfg.args) ? cfg.args.filter((a): a is string => typeof a === "string") : [];
		command = [rawCmd, ...args].join(" ");
	}
	const url = rawUrl ? stripUrlQueryAndHash(rawUrl) : undefined;
	return {
		name,
		...(transport ? { transport } : {}),
		...(command ? { command } : {}),
		...(url ? { url } : {}),
	};
}

function collectMcpServers(
	pluginPath: string,
	pluginJson?: Record<string, unknown>,
): { names: string[]; details: PluginStaticMcpSummary[] } {
	const found = new Map<string, PluginStaticMcpSummary>();
	const extract = (obj: Record<string, unknown> | undefined) => {
		if (!obj) return;
		const map =
			obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)
				? (obj.mcpServers as Record<string, unknown>)
				: undefined;
		if (map) {
			for (const [key, val] of Object.entries(map)) {
				const summary = buildMcpSummary(key, val);
				const prev = found.get(key);
				if (!prev || (!prev.command && !prev.url && (summary.command || summary.url))) {
					found.set(key, summary);
				}
			}
		}
	};
	for (const rel of ["mcp.json", ".mcp.json", "mcp_config.json"]) {
		extract(safeReadJson(path.join(pluginPath, rel)));
	}
	extract(pluginJson);
	const names = [...found.keys()].sort();
	return { names, details: names.map(name => found.get(name)!) };
}

function sanitizeHookJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sanitizeHookJson);
	if (!value || typeof value !== "object") return value;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (/^(?:env|headers|secret|secrets|token|apiKey|authorization)$/i.test(k)) continue;
		out[k] = sanitizeHookJson(v);
	}
	return out;
}

function formatHookDefinition(value: unknown): string | undefined {
	try {
		const raw = JSON.stringify(sanitizeHookJson(value), null, 2);
		if (!raw) return undefined;
		return raw.length > MAX_HOOK_JSON_CHARS ? `${raw.slice(0, MAX_HOOK_JSON_CHARS)}\n…` : raw;
	} catch {
		return undefined;
	}
}

function extractHookEventEntries(
	hookName: string,
	eventName: string,
	entries: unknown[],
	filePath: string,
	rawContainer: Record<string, unknown>,
): PluginStaticHookSummary[] {
	const out: PluginStaticHookSummary[] = [];
	const rawDefinition = formatHookDefinition(rawContainer);
	for (const entry of entries) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		const matcher = typeof rec.matcher === "string" && rec.matcher.trim() ? rec.matcher.trim() : undefined;
		const nestedHooks = Array.isArray(rec.hooks) ? rec.hooks : null;
		if (nestedHooks && nestedHooks.length > 0) {
			for (const inner of nestedHooks) {
				if (!inner || typeof inner !== "object" || Array.isArray(inner)) continue;
				const h = inner as Record<string, unknown>;
				const command = typeof h.command === "string" && h.command.trim() ? h.command.trim() : undefined;
				const timeout = typeof h.timeout === "number" && Number.isFinite(h.timeout) ? h.timeout : undefined;
				out.push({
					name: hookName,
					event: eventName,
					...(matcher ? { matcher } : {}),
					...(command ? { command } : {}),
					...(timeout !== undefined ? { timeout } : {}),
					filePath,
					...(rawDefinition ? { rawDefinition } : {}),
				});
			}
		} else {
			const command = typeof rec.command === "string" && rec.command.trim() ? rec.command.trim() : undefined;
			const timeout = typeof rec.timeout === "number" && Number.isFinite(rec.timeout) ? rec.timeout : undefined;
			out.push({
				name: hookName,
				event: eventName,
				...(matcher ? { matcher } : {}),
				...(command ? { command } : {}),
				...(timeout !== undefined ? { timeout } : {}),
				filePath,
				...(rawDefinition ? { rawDefinition } : {}),
			});
		}
	}
	return out;
}

function collectHooks(pluginPath: string): { names: string[]; details: PluginStaticHookSummary[] } {
	const found = new Set<string>();
	const details: PluginStaticHookSummary[] = [];
	const seenDetailKeys = new Set<string>();
	const pushDetail = (item: PluginStaticHookSummary): void => {
		const key = `${item.name}|${item.event ?? ""}|${item.matcher ?? ""}|${item.command ?? ""}|${item.filePath ?? ""}`;
		if (seenDetailKeys.has(key)) return;
		seenDetailKeys.add(key);
		details.push(item);
	};

	for (const rel of ["hooks.json", path.join("hooks", "hooks.json"), path.join(".claude-plugin", "hooks.json")]) {
		const filePath = path.join(pluginPath, rel);
		const hooksJson = safeReadJson(filePath);
		if (!hooksJson) continue;
		const container =
			hooksJson.hooks && typeof hooksJson.hooks === "object" && !Array.isArray(hooksJson.hooks)
				? (hooksJson.hooks as Record<string, unknown>)
				: hooksJson;
		for (const [k, v] of Object.entries(container)) {
			if (k === "$schema" || k === "description" || k === "version") continue;
			if (Array.isArray(v)) {
				found.add(`${k}(${v.length})`);
				const parsed = extractHookEventEntries(k, k, v, filePath, { [k]: v });
				for (const item of parsed) pushDetail(item);
			} else if (v && typeof v === "object") {
				// Named-hook keyed shape: { "my-guard": { "PreToolUse": [{ matcher?, hooks: [...] }] } }
				found.add(k);
				const namedBlock = v as Record<string, unknown>;
				let hadEventArray = false;
				for (const [evKey, evVal] of Object.entries(namedBlock)) {
					if (!Array.isArray(evVal)) continue;
					hadEventArray = true;
					const parsed = extractHookEventEntries(k, evKey, evVal, filePath, { [k]: namedBlock });
					for (const item of parsed) pushDetail(item);
				}
				if (!hadEventArray) {
					const rawDefinition = formatHookDefinition({ [k]: namedBlock });
					pushDetail({
						name: k,
						filePath,
						...(rawDefinition ? { rawDefinition } : {}),
					});
				}
			}
		}
	}

	const hooksDir = path.join(pluginPath, "hooks");
	if (isDir(hooksDir)) {
		for (const entry of listDirSafe(hooksDir)) {
			if (entry === "hooks.json") continue;
			const full = path.join(hooksDir, entry);
			if (isFile(full)) {
				found.add(entry);
				pushDetail({
					name: entry,
					command: `hooks/${entry}`,
					filePath: full,
				});
			} else if (isDir(full)) {
				found.add(entry);
				const inferredEvent =
					entry.toLowerCase() === "pre"
						? "PreToolUse"
						: entry.toLowerCase() === "post"
							? "PostToolUse"
							: undefined;
				for (const script of listDirSafe(full).sort()) {
					const scriptPath = path.join(full, script);
					if (!isFile(scriptPath)) continue;
					pushDetail({
						name: `${entry}/${script}`,
						...(inferredEvent ? { event: inferredEvent } : {}),
						command: `hooks/${entry}/${script}`,
						filePath: scriptPath,
					});
				}
			}
		}
	}
	return { names: [...found].sort(), details };
}

function collectCommands(
	pluginPath: string,
	pluginJson?: Record<string, unknown>,
): { names: string[]; details: PluginStaticCommandSummary[] } {
	const found = new Map<string, PluginStaticCommandSummary>();
	const cmdDir = path.join(pluginPath, "commands");
	for (const name of collectMdBasenames(cmdDir)) {
		const content = safeReadMarkdown(path.join(cmdDir, `${name}.md`));
		const meta = content ? parseFrontmatterMeta(content) : undefined;
		const description = meta?.description?.trim() || undefined;
		found.set(name, { name, ...(description ? { description } : {}) });
	}
	const declared = pluginJson?.commands;
	if (Array.isArray(declared)) {
		for (const item of declared) {
			if (typeof item === "string" && item.trim()) {
				const name = item.trim();
				if (!found.has(name)) found.set(name, { name });
			} else if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
				const rec = item as { name: string; description?: unknown };
				const name = rec.name.trim();
				if (!name) continue;
				const description =
					typeof rec.description === "string" && rec.description.trim() ? rec.description.trim() : undefined;
				const prev = found.get(name);
				if (!prev || (!prev.description && description)) {
					found.set(name, { name, ...(description ? { description } : {}) });
				}
			}
		}
	}
	const names = [...found.keys()].sort();
	return { names, details: names.map(name => found.get(name)!) };
}

function normalizeRepoUrl(raw: unknown): string | undefined {
	let value: string | undefined;
	if (typeof raw === "string") value = raw.trim();
	else if (raw && typeof raw === "object" && typeof (raw as { url?: unknown }).url === "string") {
		value = (raw as { url: string }).url.trim();
	}
	if (!value) return undefined;
	value = value.replace(/^git\+/, "").replace(/\.git$/i, "");
	if (/^https?:\/\//i.test(value)) return value;
	return undefined;
}

function extractAuthorInfo(raw: unknown): { author?: string; authorUrl?: string } {
	if (typeof raw === "string" && raw.trim()) {
		const trimmed = raw.trim();
		const parenMatch = /^(.*?)\s*\((https?:\/\/[^\s)]+)\)\s*$/.exec(trimmed);
		if (parenMatch) {
			const name = (parenMatch[1] ?? "").trim();
			const url = (parenMatch[2] ?? "").trim();
			return { ...(name ? { author: name } : {}), authorUrl: url };
		}
		return { author: trimmed };
	}
	if (raw && typeof raw === "object") {
		const rec = raw as { name?: unknown; url?: unknown };
		const author = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined;
		const authorUrl =
			typeof rec.url === "string" && /^https?:\/\//i.test(rec.url.trim()) ? rec.url.trim() : undefined;
		return { ...(author ? { author } : {}), ...(authorUrl ? { authorUrl } : {}) };
	}
	return {};
}

function collectMetadata(
	pluginPath: string,
	pkg?: Record<string, unknown>,
	pluginJson?: Record<string, unknown>,
): PluginStaticMetadata | undefined {
	const pkgAuthor = extractAuthorInfo(pkg?.author);
	const manifestAuthor = extractAuthorInfo(pluginJson?.author);
	const author = pkgAuthor.author ?? manifestAuthor.author;
	const authorUrl = pkgAuthor.authorUrl ?? manifestAuthor.authorUrl;
	const licenseRaw = pkg?.license ?? pluginJson?.license;
	const license = typeof licenseRaw === "string" && licenseRaw.trim() ? licenseRaw.trim() : undefined;
	const homepageRaw = pkg?.homepage ?? pluginJson?.homepage;
	const homepage =
		typeof homepageRaw === "string" && /^https?:\/\//i.test(homepageRaw.trim()) ? homepageRaw.trim() : undefined;
	const repository = normalizeRepoUrl(pkg?.repository) ?? normalizeRepoUrl(pluginJson?.repository);

	const findFirstFile = (candidates: readonly string[]): string | undefined => {
		for (const rel of candidates) {
			const full = path.join(pluginPath, rel);
			if (isFile(full)) return full;
		}
		return undefined;
	};
	const readmePath = findFirstFile(["README.md", "readme.md"]);
	const readmePathZh = findFirstFile(["README.zh-CN.md", "readme.zh-CN.md"]);

	if (!author && !authorUrl && !license && !homepage && !repository && !readmePath && !readmePathZh) return undefined;
	return {
		...(author ? { author } : {}),
		...(authorUrl ? { authorUrl } : {}),
		...(license ? { license } : {}),
		...(homepage ? { homepage } : {}),
		...(repository ? { repository } : {}),
		...(readmePath ? { readmePath } : {}),
		...(readmePathZh ? { readmePathZh } : {}),
	};
}

function collectAssets(
	pluginPath: string,
	pkg?: Record<string, unknown>,
	pluginJson?: Record<string, unknown>,
): string[] {
	const found = new Set<string>();
	const assetsDir = path.join(pluginPath, "assets");
	if (isDir(assetsDir)) {
		for (const entry of listDirSafe(assetsDir)) {
			if (isFile(path.join(assetsDir, entry))) found.add(entry);
		}
	}
	for (const candidate of [
		(pkg?.musepi as Record<string, unknown> | undefined)?.icon,
		pluginJson?.logo,
		pluginJson?.icon,
	]) {
		if (typeof candidate === "string" && candidate.trim() !== "") {
			found.add(path.basename(candidate.trim()));
		}
	}
	return [...found].sort();
}

const MAX_SUGGESTED_PROMPTS = 8;

function collectSuggestedPrompts(pkg?: Record<string, unknown>, pluginJson?: Record<string, unknown>): string[] {
	const seen = new Set<string>();
	const candidates: unknown[] = [
		pluginJson?.suggestedPrompts,
		(pkg?.musepi as Record<string, unknown> | undefined)?.suggestedPrompts,
		(pkg?.omp as Record<string, unknown> | undefined)?.suggestedPrompts,
		(pkg?.pi as Record<string, unknown> | undefined)?.suggestedPrompts,
	];
	for (const list of candidates) {
		if (!Array.isArray(list)) continue;
		for (const raw of list) {
			if (typeof raw !== "string") continue;
			const trimmed = raw.trim();
			if (!trimmed || seen.has(trimmed)) continue;
			seen.add(trimmed);
			if (seen.size >= MAX_SUGGESTED_PROMPTS) return [...seen];
		}
	}
	return [...seen];
}

function normalizeFileViewerExtension(raw: string): string | null {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return null;
	const normalized = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	if (!/^\.[a-z0-9][a-z0-9._-]*$/i.test(normalized)) return null;
	return normalized;
}

function collectFileViewers(pkg?: Record<string, unknown>): PluginStaticFileViewer[] {
	const declared = (pkg?.musepi as Record<string, unknown> | undefined)?.fileViewers;
	if (!Array.isArray(declared)) return [];
	const out: PluginStaticFileViewer[] = [];
	const seen = new Set<string>();
	for (const entry of declared) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		const label = typeof rec.label === "string" ? rec.label.trim() : "";
		const panelSlot = typeof rec.panelSlot === "string" ? rec.panelSlot.trim() : "";
		if (!label || !panelSlot.startsWith("panel.tab.") || !Array.isArray(rec.extensions)) continue;
		const exts = [
			...new Set(
				rec.extensions
					.filter((v): v is string => typeof v === "string")
					.map(normalizeFileViewerExtension)
					.filter((v): v is string => v !== null),
			),
		];
		if (exts.length === 0) continue;
		const key = `${panelSlot}:${exts.join(",")}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ extensions: exts, label, panelSlot });
	}
	return out;
}

function detectManifests(
	pluginPath: string,
	pkg?: Record<string, unknown>,
	pluginJson?: Record<string, unknown>,
): string[] {
	const manifests: string[] = [];
	if (pkg?.musepi && typeof pkg.musepi === "object") manifests.push("musepi-cordis");
	if (pluginJson) {
		const schema = typeof pluginJson.$schema === "string" ? pluginJson.$schema : "";
		if (schema.includes("agent-plugins.org") || schema.includes("1.0.0")) manifests.push("agent-plugins@1.0.0");
		else manifests.push("plugin.json");
	}
	if (existsSync(path.join(pluginPath, ".claude-plugin", "plugin.json"))) manifests.push("claude-plugin");
	if (existsSync(path.join(pluginPath, ".codex-plugin", "plugin.json"))) manifests.push("codex-plugin");
	if ((pkg?.pi && typeof pkg.pi === "object") || (pkg?.omp && typeof pkg.omp === "object")) {
		manifests.push("pi-manifest");
	}
	if ((pkg?.dsh as Record<string, unknown> | undefined)?.bundle) manifests.push("dsh-bundle");
	return manifests;
}

export function buildPluginStaticInventory(input: BuildStaticInventoryInput): PluginStaticInventory {
	const { pluginPath, packageJson, extensionEntries = [], slotScan, isHostedSlot } = input;
	const pluginJson = safeReadJson(path.join(pluginPath, "plugin.json"));
	const claudeJson = safeReadJson(path.join(pluginPath, ".claude-plugin", "plugin.json"));
	const manifests = detectManifests(pluginPath, packageJson, pluginJson);

	const { names: skills, details: skillDetails } = collectSkills(pluginPath, claudeJson ?? pluginJson);
	const { names: agents, details: agentDetails } = collectAgents(pluginPath);
	const { names: rules, details: ruleDetails } = collectRules(pluginPath);
	const { names: commands, details: commandDetails } = collectCommands(pluginPath, pluginJson);
	const { names: mcpServers, details: mcpDetails } = collectMcpServers(pluginPath, pluginJson);
	const { names: hooks, details: hookDetails } = collectHooks(pluginPath);
	const extensions = [...new Set(extensionEntries)];

	const slotItems = [...new Set(slotScan?.slots ?? [])].sort().map(name => ({
		name,
		hosted: isHostedSlot(name),
	}));

	const uiModuleSet = new Set<string>(slotScan?.uiModules ?? []);
	const uiDir = path.join(pluginPath, "ui");
	if (isDir(uiDir)) {
		for (const f of listDirSafe(uiDir)) {
			if (f.endsWith(".html") && isFile(path.join(uiDir, f))) uiModuleSet.add(`ui/${f}`);
		}
	}
	const uiModules = [...uiModuleSet].sort();
	const assets = collectAssets(pluginPath, packageJson, pluginJson);
	const suggestedPrompts = collectSuggestedPrompts(packageJson, pluginJson);
	const fileViewers = collectFileViewers(packageJson);
	const metadata = collectMetadata(pluginPath, packageJson, pluginJson);

	return {
		manifests,
		counts: {
			skills: skills.length,
			agents: agents.length,
			rules: rules.length,
			commands: commands.length,
			mcpServers: mcpServers.length,
			hooks: hooks.length,
			extensions: extensions.length,
			slots: slotItems.length,
			uiModules: uiModules.length,
			assets: assets.length,
		},
		items: {
			skills,
			agents,
			rules,
			commands,
			mcpServers,
			hooks,
			extensions,
			slots: slotItems,
			uiModules,
			assets,
		},
		dynamicSlotCalls: slotScan?.dynamicSlotCalls ?? 0,
		...(suggestedPrompts.length > 0 ? { suggestedPrompts } : {}),
		...(fileViewers.length > 0 ? { fileViewers } : {}),
		...(skillDetails.length > 0 ? { skillDetails } : {}),
		...(commandDetails.length > 0 ? { commandDetails } : {}),
		...(ruleDetails.length > 0 ? { ruleDetails } : {}),
		...(agentDetails.length > 0 ? { agentDetails } : {}),
		...(hookDetails.length > 0 ? { hookDetails } : {}),
		...(mcpDetails.length > 0 ? { mcpDetails } : {}),
		...(metadata ? { metadata } : {}),
	};
}

/**
 * Centralized Client UI Deep Link Registry (`app://` + `file://`).
 *
 * Design principles:
 * - Pure, DOM-free parsing and allowlist validation so Markdown renderers,
 *   tests, and server-side introspectors can share one source of truth.
 * - Strict separation from backend resource protocols (`skill://`, `rule://`,
 *   `mcp://`, etc. in `packages/coding-agent/src/internal-urls/`): `app://`
 *   only navigates client UI surfaces and never reads/writes files or runs
 *   commands.
 * - Fail-closed security: unknown hosts, traversal segments (`..`), encoded
 *   slashes, control characters, and non-allowlisted schemes always return
 *   `null` instead of falling back to an external browser.
 */

import type { DeepLinkKind, DeepLinkSpec } from "@musepi/pi-wire";
import { parseFileTarget } from "../../components/transcript/path-refs";

export const DEEP_LINK_EVENT = "musepi-deep-link";

/** Canonical list of supported client UI deep link patterns (used for prompt docs & introspection). */
export const DEEP_LINK_SPECS: readonly DeepLinkSpec[] = [
	{
		kind: "settings",
		pattern: "app://settings/<section>[#<group>]",
		description: "Open the settings shell at a specific section and optional group.",
	},
	{
		kind: "project",
		pattern: "app://project/<projectId>[/<tab>]",
		description: "Open project settings (tabs: general, roots, extensions, budget).",
	},
	{
		kind: "plugin",
		pattern: "app://plugin/<id>[?project=<projectId>&tab=<tab>]",
		description: "Open plugin details in the capability center.",
	},
	{
		kind: "skill",
		pattern: "app://skill/<name>[?project=<projectId>]",
		description: "Open a skill detail drawer in the capability center.",
	},
	{
		kind: "mcp",
		pattern: "app://mcp/<serverName>[?project=<projectId>]",
		description: "Open connectors/MCP settings focused on one server.",
	},
	{
		kind: "panel",
		pattern: "app://panel/<panelId>[?focus=1]",
		description: "Reveal a right-hand or built-in tool panel.",
	},
	{
		kind: "session",
		pattern: "app://session/<sessionId>[#<entryId>]",
		description: "Switch to a conversation and optionally jump to one entry.",
	},
	{
		kind: "view",
		pattern: "app://view/<dest>",
		description: "Switch top-level view (chat, board, pr, tasks, capability, notifications, new-chat).",
	},
	{
		kind: "file",
		pattern: "file://<abs-path>[#L<start>[-L<end>]]",
		description: "Open a local file in the preview panel with optional line anchor.",
	},
] as const;

export const ALLOWED_PROJECT_TABS = new Set(["general", "roots", "extensions", "budget", "github"]);
export const ALLOWED_VIEWS = new Set(["chat", "board", "pr", "tasks", "capability", "notifications", "new-chat"]);
export const ALLOWED_BUILTIN_PANELS = new Set([
	"files",
	"git",
	"review",
	"artifacts",
	"jobs",
	"notes",
	"trajectory",
	"scheduled",
	"mcp-apps",
	"browser",
	"voice",
	"workspace",
	"side-question",
]);
export const ALLOWED_SETTINGS_SECTIONS = new Set([
	"overview",
	"general",
	"appearance",
	"bots",
	"model",
	"files",
	"notifications",
	"pet",
	"session-memory",
	"git",
	"shortcuts",
	"interaction",
	"voice",
	"context",
	"shell",
	"tools",
	"media",
	"skills",
	"subagents",
	"commands",
	"connectors",
	"external-api",
	"secrets",
	"hooks",
	"indexes",
	"usage",
	"migration",
	"browser",
	"modes",
	// Project settings page
	"project",
	// Aliases supported by settings-nav.ts
	"providers",
	"plugins",
	"sessions",
	"memory",
	"suggestions",
	"mcp",
	"composer",
]);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const ENCODED_TRAVERSAL_RE = /%2e%2e|%2f|%5c/i;
const SIMPLE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const GROUP_HASH_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const SKILL_NAME_RE = /^[A-Za-z0-9._:-]{1,120}$/;
const PLUGIN_ID_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]{1,120}$/i;
const EXT_SECTION_RE = /^ext:[A-Za-z0-9._-]{1,80}$/;
const QUERY_VAL_RE = /^[A-Za-z0-9._:@/-]{1,160}$/;

export interface ParsedDeepLink {
	kind: DeepLinkKind;
	raw: string;
	normalized: string;
	params: Record<string, string>;
	hash?: string;
	query: Record<string, string>;
}

export interface DeepLinkDescriptor {
	label: string;
	kind: DeepLinkKind;
	/** Short icon hint (matches lucide / sprite key where available). */
	icon: string;
}

export interface DeepLinkResult {
	ok: boolean;
	error?: string;
}

export interface DeepLinkHostContext {
	openSettings?(section: string, options?: { group?: string; projectId?: string; highlight?: string }): void;
	openProject?(projectId: string, tab?: string): void;
	openPlugin?(id: string, options?: { projectId?: string; tab?: string }): void;
	openSkill?(name: string, options?: { projectId?: string }): void;
	openMcp?(serverName: string, options?: { projectId?: string }): void;
	openPanel?(panelId: string, options?: { focus?: boolean }): void;
	openSession?(sessionId: string, entryId?: string): void;
	openView?(dest: string): void;
	openFile?(path: string, options?: { line?: number; endLine?: number }): Promise<DeepLinkResult> | DeepLinkResult;
}

export interface DeepLinkHandler {
	kind: DeepLinkKind;
	describe(link: ParsedDeepLink): DeepLinkDescriptor;
	open(link: ParsedDeepLink, ctx: DeepLinkHostContext): Promise<DeepLinkResult> | DeepLinkResult;
}

function safeDecodeSegment(value: string): string | null {
	if (ENCODED_TRAVERSAL_RE.test(value)) return null;
	try {
		const decoded = decodeURIComponent(value);
		if (decoded.includes("..") || decoded.includes("\\") || CONTROL_CHARS_RE.test(decoded)) return null;
		return decoded;
	} catch {
		return null;
	}
}

function parseQuery(search: string): Record<string, string> | null {
	if (!search) return {};
	const out: Record<string, string> = {};
	const params = new URLSearchParams(search);
	for (const [k, v] of params.entries()) {
		if (!SIMPLE_ID_RE.test(k)) return null;
		if (!QUERY_VAL_RE.test(v) || v.includes("..")) return null;
		out[k] = v;
	}
	return out;
}

function splitAppUri(raw: string): { host: string; path: string; search: string; hash: string } | null {
	if (!/^app:\/\//i.test(raw)) return null;
	const rest = raw.slice("app://".length);
	if (!rest || rest.startsWith("/")) return null;
	const hashIdx = rest.indexOf("#");
	const hash = hashIdx === -1 ? "" : rest.slice(hashIdx + 1);
	const beforeHash = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
	const queryIdx = beforeHash.indexOf("?");
	const search = queryIdx === -1 ? "" : beforeHash.slice(queryIdx + 1);
	const beforeQuery = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
	const slashIdx = beforeQuery.indexOf("/");
	const host = (slashIdx === -1 ? beforeQuery : beforeQuery.slice(0, slashIdx)).toLowerCase();
	const path = slashIdx === -1 ? "" : beforeQuery.slice(slashIdx + 1);
	return { host, path, search, hash };
}

/**
 * Parse and strictly validate a candidate `app://` or `file://` deep link.
 * Returns `null` for any invalid, ambiguous, traversal, or dangerous URI.
 */
export function parseDeepLink(raw: unknown): ParsedDeepLink | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0 || trimmed.length > 512) return null;
	if (CONTROL_CHARS_RE.test(trimmed)) return null;

	// Reject any double-encoded scheme smuggle (e.g. `%6aavascript:`).
	if (/^%[0-9a-f]{2}/i.test(trimmed)) return null;

	if (/^file:\/\//i.test(trimmed)) {
		const target = parseFileTarget(trimmed);
		if (!target) return null;
		const lineHash =
			target.line !== null
				? `L${target.line}${target.endLine && target.endLine !== target.line ? `-L${target.endLine}` : ""}`
				: undefined;
		const normalized = `file://${target.path}${lineHash ? `#${lineHash}` : ""}`;
		return {
			kind: "file",
			raw: trimmed,
			normalized,
			params: {
				path: target.path,
				...(target.line !== null ? { line: String(target.line) } : {}),
				...(target.endLine !== null ? { endLine: String(target.endLine) } : {}),
			},
			...(lineHash ? { hash: lineHash } : {}),
			query: {},
		};
	}

	const parts = splitAppUri(trimmed);
	if (!parts) return null;
	if (ENCODED_TRAVERSAL_RE.test(parts.path) || parts.path.includes("..") || parts.path.includes("\\")) {
		return null;
	}
	const query = parseQuery(parts.search);
	if (!query) return null;
	if (parts.hash && !GROUP_HASH_RE.test(parts.hash)) return null;

	const rawSegments = parts.path.split("/").filter(Boolean);
	const segments: string[] = [];
	for (const seg of rawSegments) {
		const decoded = safeDecodeSegment(seg);
		if (!decoded || decoded === "." || decoded === "..") return null;
		segments.push(decoded);
	}

	const qTail = parts.search ? `?${new URLSearchParams(query).toString()}` : "";
	const hTail = parts.hash ? `#${parts.hash}` : "";

	switch (parts.host) {
		case "settings": {
			if (segments.length !== 1) return null;
			const section = segments[0]!;
			if (!ALLOWED_SETTINGS_SECTIONS.has(section) && !EXT_SECTION_RE.test(section)) return null;
			return {
				kind: "settings",
				raw: trimmed,
				normalized: `app://settings/${section}${qTail}${hTail}`,
				params: { section },
				...(parts.hash ? { hash: parts.hash } : {}),
				query,
			};
		}
		case "project": {
			if (segments.length < 1 || segments.length > 2) return null;
			const projectId = segments[0]!;
			if (!SIMPLE_ID_RE.test(projectId)) return null;
			const tab = segments[1] ?? "general";
			if (!ALLOWED_PROJECT_TABS.has(tab)) return null;
			return {
				kind: "project",
				raw: trimmed,
				normalized: `app://project/${projectId}${segments[1] ? `/${tab}` : ""}${qTail}`,
				params: { projectId, tab },
				query,
			};
		}
		case "plugin": {
			if (segments.length < 1 || segments.length > 2) return null;
			const id = segments.length === 2 ? `${segments[0]}/${segments[1]}` : segments[0]!;
			if (!PLUGIN_ID_RE.test(id)) return null;
			return {
				kind: "plugin",
				raw: trimmed,
				normalized: `app://plugin/${id}${qTail}`,
				params: { id },
				query,
			};
		}
		case "skill": {
			if (segments.length !== 1) return null;
			const name = segments[0]!;
			if (!SKILL_NAME_RE.test(name)) return null;
			return {
				kind: "skill",
				raw: trimmed,
				normalized: `app://skill/${name}${qTail}`,
				params: { name },
				query,
			};
		}
		case "mcp": {
			if (segments.length !== 1) return null;
			const serverName = segments[0]!;
			if (!SIMPLE_ID_RE.test(serverName)) return null;
			return {
				kind: "mcp",
				raw: trimmed,
				normalized: `app://mcp/${serverName}${qTail}`,
				params: { serverName },
				query,
			};
		}
		case "panel": {
			if (segments.length !== 1) return null;
			const panelId = segments[0]!;
			if (!SIMPLE_ID_RE.test(panelId)) return null;
			return {
				kind: "panel",
				raw: trimmed,
				normalized: `app://panel/${panelId}${qTail}`,
				params: { panelId },
				query,
			};
		}
		case "session": {
			if (segments.length !== 1) return null;
			const sessionId = segments[0]!;
			if (!SIMPLE_ID_RE.test(sessionId)) return null;
			return {
				kind: "session",
				raw: trimmed,
				normalized: `app://session/${sessionId}${hTail}`,
				params: { sessionId },
				...(parts.hash ? { hash: parts.hash } : {}),
				query,
			};
		}
		case "view": {
			if (segments.length !== 1) return null;
			const dest = segments[0]!;
			if (!ALLOWED_VIEWS.has(dest)) return null;
			return {
				kind: "view",
				raw: trimmed,
				normalized: `app://view/${dest}${qTail}`,
				params: { dest },
				query,
			};
		}
		default:
			return null;
	}
}

export function isAppDeepLink(raw: string): boolean {
	const parsed = parseDeepLink(raw);
	return parsed !== null && parsed.kind !== "file";
}

function defaultHandlers(): DeepLinkHandler[] {
	return [
		{
			kind: "settings",
			describe: link => ({
				label: link.hash ? `${link.params.section} · ${link.hash}` : (link.params.section ?? "settings"),
				kind: "settings",
				icon: "settings",
			}),
			open: (link, ctx) => {
				if (!ctx.openSettings) return { ok: false, error: "settings handler unavailable" };
				ctx.openSettings(link.params.section ?? "overview", {
					...(link.hash ? { group: link.hash } : {}),
					...(link.query.project ? { projectId: link.query.project } : {}),
					...(link.query.highlight ? { highlight: link.query.highlight } : {}),
				});
				return { ok: true };
			},
		},
		{
			kind: "project",
			describe: link => ({
				label: `${link.params.projectId ?? "project"}${link.params.tab && link.params.tab !== "general" ? ` · ${link.params.tab}` : ""}`,
				kind: "project",
				icon: "folder",
			}),
			open: (link, ctx) => {
				if (ctx.openProject) {
					ctx.openProject(link.params.projectId ?? "", link.params.tab ?? "general");
					return { ok: true };
				}
				if (ctx.openSettings) {
					ctx.openSettings("project", {
						projectId: link.params.projectId,
						...(link.params.tab ? { group: link.params.tab } : {}),
					});
					return { ok: true };
				}
				return { ok: false, error: "project handler unavailable" };
			},
		},
		{
			kind: "plugin",
			describe: link => ({
				label: link.params.id ?? "plugin",
				kind: "plugin",
				icon: "puzzle",
			}),
			open: (link, ctx) => {
				if (ctx.openPlugin) {
					ctx.openPlugin(link.params.id ?? "", {
						...(link.query.project ? { projectId: link.query.project } : {}),
						...(link.query.tab ? { tab: link.query.tab } : {}),
					});
					return { ok: true };
				}
				if (ctx.openSettings) {
					ctx.openSettings("skills", {
						...(link.query.project ? { projectId: link.query.project } : {}),
						highlight: link.params.id,
					});
					return { ok: true };
				}
				return { ok: false, error: "plugin handler unavailable" };
			},
		},
		{
			kind: "skill",
			describe: link => ({
				label: link.params.name ?? "skill",
				kind: "skill",
				icon: "sparkles",
			}),
			open: (link, ctx) => {
				if (ctx.openSkill) {
					ctx.openSkill(link.params.name ?? "", {
						...(link.query.project ? { projectId: link.query.project } : {}),
					});
					return { ok: true };
				}
				if (ctx.openSettings) {
					ctx.openSettings("skills", { highlight: link.params.name });
					return { ok: true };
				}
				return { ok: false, error: "skill handler unavailable" };
			},
		},
		{
			kind: "mcp",
			describe: link => ({
				label: link.params.serverName ?? "mcp",
				kind: "mcp",
				icon: "plug",
			}),
			open: (link, ctx) => {
				if (ctx.openMcp) {
					ctx.openMcp(link.params.serverName ?? "", {
						...(link.query.project ? { projectId: link.query.project } : {}),
					});
					return { ok: true };
				}
				if (ctx.openSettings) {
					ctx.openSettings("connectors", { highlight: link.params.serverName });
					return { ok: true };
				}
				return { ok: false, error: "mcp handler unavailable" };
			},
		},
		{
			kind: "panel",
			describe: link => ({
				label: link.params.panelId ?? "panel",
				kind: "panel",
				icon: "panel-right",
			}),
			open: (link, ctx) => {
				if (!ctx.openPanel) return { ok: false, error: "panel handler unavailable" };
				ctx.openPanel(link.params.panelId ?? "", { focus: link.query.focus === "1" });
				return { ok: true };
			},
		},
		{
			kind: "session",
			describe: link => ({
				label: link.params.sessionId ?? "session",
				kind: "session",
				icon: "message-square",
			}),
			open: (link, ctx) => {
				if (!ctx.openSession) return { ok: false, error: "session handler unavailable" };
				ctx.openSession(link.params.sessionId ?? "", link.hash);
				return { ok: true };
			},
		},
		{
			kind: "view",
			describe: link => ({
				label: link.params.dest ?? "view",
				kind: "view",
				icon: "compass",
			}),
			open: (link, ctx) => {
				if (!ctx.openView) return { ok: false, error: "view handler unavailable" };
				ctx.openView(link.params.dest ?? "chat");
				return { ok: true };
			},
		},
		{
			kind: "file",
			describe: link => ({
				label: link.params.path?.split("/").at(-1) ?? link.params.path ?? "file",
				kind: "file",
				icon: "file-code",
			}),
			open: (link, ctx) => {
				if (!ctx.openFile) return { ok: false, error: "file handler unavailable" };
				const line = link.params.line ? Number.parseInt(link.params.line, 10) : undefined;
				const endLine = link.params.endLine ? Number.parseInt(link.params.endLine, 10) : undefined;
				return ctx.openFile(link.params.path ?? "", {
					...(line !== undefined && Number.isInteger(line) && line > 0 ? { line } : {}),
					...(endLine !== undefined && Number.isInteger(endLine) && endLine > 0 ? { endLine } : {}),
				});
			},
		},
	];
}

export class DeepLinkRegistry {
	#handlers = new Map<DeepLinkKind, DeepLinkHandler>();
	#allowedPanels = new Set<string>(ALLOWED_BUILTIN_PANELS);

	constructor(handlers: readonly DeepLinkHandler[] = defaultHandlers()) {
		for (const handler of handlers) this.#handlers.set(handler.kind, handler);
	}

	register(handler: DeepLinkHandler): () => void {
		this.#handlers.set(handler.kind, handler);
		return () => {
			if (this.#handlers.get(handler.kind) === handler) this.#handlers.delete(handler.kind);
		};
	}

	registerPanelId(panelId: string): () => void {
		if (!SIMPLE_ID_RE.test(panelId)) return () => {};
		this.#allowedPanels.add(panelId);
		return () => {
			if (!ALLOWED_BUILTIN_PANELS.has(panelId)) this.#allowedPanels.delete(panelId);
		};
	}

	isAllowedPanel(panelId: string): boolean {
		return this.#allowedPanels.has(panelId);
	}

	parse(raw: unknown): ParsedDeepLink | null {
		const parsed = parseDeepLink(raw);
		if (!parsed) return null;
		if (parsed.kind === "panel" && !this.#allowedPanels.has(parsed.params.panelId ?? "")) {
			return null;
		}
		return parsed;
	}

	describe(raw: string): DeepLinkDescriptor | null {
		const parsed = this.parse(raw);
		if (!parsed) return null;
		const handler = this.#handlers.get(parsed.kind);
		return handler ? handler.describe(parsed) : null;
	}

	async resolve(raw: string, ctx: DeepLinkHostContext): Promise<DeepLinkResult> {
		const parsed = this.parse(raw);
		if (!parsed) return { ok: false, error: `rejected deep link: ${raw}` };
		const handler = this.#handlers.get(parsed.kind);
		if (!handler) return { ok: false, error: `no handler registered for ${parsed.kind}` };
		try {
			return await handler.open(parsed, ctx);
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	listSpecs(): readonly DeepLinkSpec[] {
		return DEEP_LINK_SPECS;
	}
}

export const deepLinkRegistry = new DeepLinkRegistry();

/** Dispatch a validated client deep link via the shared window event bridge. */
export function dispatchDeepLink(raw: string): boolean {
	const parsed = deepLinkRegistry.parse(raw);
	if (!parsed) return false;
	if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return false;
	window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: parsed }));
	return true;
}

/** Subscribe to validated deep link navigation requests from chat chips/cards. */
export function subscribeDeepLink(listener: (link: ParsedDeepLink) => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event): void => {
		const detail = (event as CustomEvent<ParsedDeepLink>).detail;
		if (!detail || typeof detail.normalized !== "string") return;
		const reparsed = deepLinkRegistry.parse(detail.normalized);
		if (reparsed) listener(reparsed);
	};
	window.addEventListener(DEEP_LINK_EVENT, handler);
	return () => window.removeEventListener(DEEP_LINK_EVENT, handler);
}

/** Canonical builder helpers so producers never hand-format deep link URIs. */
export const buildDeepLink = {
	settings: (section: string, group?: string): string =>
		`app://settings/${encodeURIComponent(section)}${group ? `#${encodeURIComponent(group)}` : ""}`,
	project: (projectId: string, tab?: "general" | "roots" | "extensions" | "budget"): string =>
		`app://project/${encodeURIComponent(projectId)}${tab && tab !== "general" ? `/${tab}` : ""}`,
	plugin: (id: string, projectId?: string): string =>
		`app://plugin/${id}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`,
	skill: (name: string, projectId?: string): string =>
		`app://skill/${encodeURIComponent(name)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`,
	mcp: (serverName: string, projectId?: string): string =>
		`app://mcp/${encodeURIComponent(serverName)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`,
	panel: (panelId: string, focus = false): string =>
		`app://panel/${encodeURIComponent(panelId)}${focus ? "?focus=1" : ""}`,
	session: (sessionId: string, entryId?: string): string =>
		`app://session/${encodeURIComponent(sessionId)}${entryId ? `#${encodeURIComponent(entryId)}` : ""}`,
	view: (dest: string): string => `app://view/${encodeURIComponent(dest)}`,
	file: (absPath: string, line?: number, endLine?: number): string => {
		const clean = absPath.replace(/\\/g, "/");
		const hash = line && line > 0 ? `#L${line}${endLine && endLine !== line ? `-L${endLine}` : ""}` : "";
		return `file://${clean}${hash}`;
	},
} as const;

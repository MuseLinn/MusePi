/**
 * MCP Apps (SEP-1865, `io.modelcontextprotocol/ui`) protocol helpers.
 *
 * Implements the server/tool metadata parsing, visibility enforcement, and
 * client capability declaration defined by the official MCP Apps extension
 * (spec 2026-01-26) plus optional `com.google.antigravity/ui` surface hints
 * (`aux_pane`, `global`, `file`).
 */
import type { MCPServerCapabilities, MCPToolDefinition } from "./types";
import { MCP_APPS_EXTENSION_ID, MCP_APPS_MIME_TYPE } from "./types";

/** Extension key used by Antigravity for non-inline UI entrypoints. */
export const ANTIGRAVITY_UI_EXTENSION_ID = "com.google.antigravity/ui";

/** Allowed visibility targets per SEP-1865 `_meta.ui.visibility`. */
export type MCPAppVisibility = "model" | "app";

/** Supported non-inline entrypoint types. */
export type MCPAppEntrypointType = "aux_pane" | "global" | "file";

/** Parsed non-inline UI entrypoint metadata from `_meta["com.google.antigravity/ui"]`. */
export interface MCPAppEntrypoint {
	readonly type: MCPAppEntrypointType;
	readonly title?: string;
	/** Normalized lowercase file extensions with a leading dot (only for `type === "file"`). */
	readonly extensions?: readonly string[];
}

/** Parsed MCP App UI metadata attached to an MCP tool definition. */
export interface MCPAppMeta {
	/** Valid `ui://` resource URI pointing to the HTML document (`text/html;profile=mcp-app`). */
	readonly resourceUri: string;
	/** Effective visibility targets. Omitted defaults to `["model", "app"]`; invalid/empty fails closed to `[]`. */
	readonly visibility: readonly MCPAppVisibility[];
	/** Optional non-inline entrypoints (`aux_pane`, `global`, `file`). */
	readonly entrypoints?: readonly MCPAppEntrypoint[];
}

/** Default client capability entry advertised during MCP `initialize`. */
export function buildMCPAppsClientCapability(): Record<string, unknown> {
	return {
		[MCP_APPS_EXTENSION_ID]: {
			mimeTypes: [MCP_APPS_MIME_TYPE],
		},
	};
}

/** Whether a server declared MCP Apps (`io.modelcontextprotocol/ui`) capability during `initialize`. */
export function serverSupportsMCPApps(capabilities: MCPServerCapabilities | undefined): boolean {
	if (!capabilities?.extensions || typeof capabilities.extensions !== "object") return false;
	return Object.hasOwn(capabilities.extensions, MCP_APPS_EXTENSION_ID);
}

/** Validate that a resource URI uses the `ui://` scheme required by SEP-1865. */
export function sanitizeMCPAppResourceUri(uri: unknown): string | undefined {
	if (typeof uri !== "string") return undefined;
	const trimmed = uri.trim();
	if (!trimmed.startsWith("ui://") || trimmed.length <= 5) return undefined;
	return trimmed;
}

/** Normalize a file extension to lowercase with a leading dot. */
function normalizeExtension(ext: string): string | undefined {
	const trimmed = ext.trim().toLowerCase();
	if (trimmed.length === 0) return undefined;
	const normalized = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	return normalized.length > 1 ? normalized : undefined;
}

function parseVisibility(raw: unknown): readonly MCPAppVisibility[] {
	// Omitted => default to both model and app per SEP-1865.
	if (raw === undefined) return ["model", "app"];
	// Non-array or empty/invalid array => fail closed so tools are not accidentally exposed.
	if (!Array.isArray(raw)) return [];
	const result: MCPAppVisibility[] = [];
	for (const item of raw) {
		if (item === "model" || item === "app") {
			if (!result.includes(item)) result.push(item);
		}
	}
	return result;
}

function parseEntrypoints(raw: unknown): readonly MCPAppEntrypoint[] | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const list = (raw as Record<string, unknown>).entrypoints;
	if (!Array.isArray(list)) return undefined;

	const entrypoints: MCPAppEntrypoint[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const obj = item as Record<string, unknown>;
		const type = obj.type;
		if (type !== "aux_pane" && type !== "global" && type !== "file") continue;

		const title = typeof obj.title === "string" && obj.title.trim().length > 0 ? obj.title.trim() : undefined;
		if (type === "file") {
			const rawExts = Array.isArray(obj.extensions) ? obj.extensions : [];
			const extensions: string[] = [];
			for (const candidate of rawExts) {
				if (typeof candidate !== "string") continue;
				const normalized = normalizeExtension(candidate);
				if (normalized && !extensions.includes(normalized)) extensions.push(normalized);
			}
			entrypoints.push({
				type,
				...(title !== undefined ? { title } : {}),
				extensions,
			});
		} else {
			entrypoints.push({
				type,
				...(title !== undefined ? { title } : {}),
			});
		}
	}
	return entrypoints.length > 0 ? entrypoints : undefined;
}

/**
 * Extract SEP-1865 MCP App metadata from a tool definition.
 *
 * Returns `undefined` when the tool does not declare a valid `ui://` resource URI.
 */
export function extractMCPAppMeta(tool: MCPToolDefinition): MCPAppMeta | undefined {
	const meta = tool._meta;
	if (!meta || typeof meta !== "object") return undefined;

	const ui = meta.ui;
	if (!ui || typeof ui !== "object" || Array.isArray(ui)) return undefined;
	const uiObj = ui as Record<string, unknown>;

	const resourceUri = sanitizeMCPAppResourceUri(uiObj.resourceUri);
	if (!resourceUri) return undefined;

	const visibility = parseVisibility(uiObj.visibility);
	const entrypoints = parseEntrypoints(meta[ANTIGRAVITY_UI_EXTENSION_ID]);

	return {
		resourceUri,
		visibility,
		...(entrypoints !== undefined ? { entrypoints } : {}),
	};
}

/**
 * Whether a tool should be exposed to the LLM model tool list.
 *
 * Per SEP-1865 (RFC 2119 MUST) and `com.google.antigravity/ui`:
 * - Tools declaring a `file` entrypoint are unconditionally hidden from the model.
 * - Tools declaring `_meta.ui.visibility` without `"model"` are hidden from the model.
 * - Tools with invalid/empty `_meta.ui.visibility` fail closed (hidden).
 */
export function isToolVisibleToModel(tool: MCPToolDefinition): boolean {
	const meta = tool._meta;
	if (!meta || typeof meta !== "object") return true;

	const entrypoints = parseEntrypoints(meta[ANTIGRAVITY_UI_EXTENSION_ID]);
	if (entrypoints?.some(ep => ep.type === "file")) return false;

	const ui = meta.ui;
	if (!ui || typeof ui !== "object" || Array.isArray(ui)) return true;
	const rawVisibility = (ui as Record<string, unknown>).visibility;
	if (rawVisibility === undefined) return true;

	return parseVisibility(rawVisibility).includes("model");
}

/**
 * Whether a tool may be called from an MCP App iframe (`tools/call`).
 *
 * Defaults to `true` when `_meta.ui.visibility` is omitted.
 */
export function isToolCallableByApp(tool: MCPToolDefinition): boolean {
	const meta = tool._meta;
	if (!meta || typeof meta !== "object") return true;

	const ui = meta.ui;
	if (!ui || typeof ui !== "object" || Array.isArray(ui)) return true;
	const rawVisibility = (ui as Record<string, unknown>).visibility;
	if (rawVisibility === undefined) return true;

	return parseVisibility(rawVisibility).includes("app");
}

/** Normalize a file path or extension to a lowercase `.ext` string (or `undefined`). */
export function normalizeMCPAppFileExtension(filePathOrExt: string): string | undefined {
	const trimmed = filePathOrExt.trim();
	if (!trimmed) return undefined;
	const base = trimmed.split(/[\\/]/).pop() ?? "";
	const dot = base.lastIndexOf(".");
	if (dot < 0 || dot === base.length - 1) return undefined;
	return base.slice(dot).toLowerCase();
}

/**
 * Match MCP Apps declaring a `com.google.antigravity/ui` `file` entrypoint for
 * the given file path or extension.
 */
export function matchMCPAppsForFile<T extends { readonly ui?: MCPAppMeta }>(
	apps: readonly T[],
	filePathOrExt: string,
): T[] {
	const ext = normalizeMCPAppFileExtension(filePathOrExt);
	if (!ext) return [];
	return apps.filter(app =>
		app.ui?.entrypoints?.some(
			ep => ep.type === "file" && ep.extensions?.some(candidate => candidate.toLowerCase() === ext),
		),
	);
}

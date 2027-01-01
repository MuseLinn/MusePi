/**
 * Pure helpers shared by tool renderers. Host-agnostic; no DOM beyond
 * `globalThis` feature probes, no host package imports.
 */
import type { ToolResultImage, ToolResultLike, ToolResultVideo } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Build a browser-safe `file://` URL from a filesystem path. Host-agnostic:
 * the browser has no Node `url` module, so Windows drive/UNC forms are
 * normalized explicitly and `encodeURI` handles spaces and non-ASCII names.
 */
export function fileUrlFromPath(value: string): string {
	const windowsDrive = /^[A-Za-z]:[\\/]/.test(value);
	if (/^file:\/\//i.test(value)) {
		const rest = value.slice("file://".length);
		if (windowsDrive || /^[A-Za-z]:[\\/]/.test(rest)) return fileUrlFromPath(rest);
		if (rest.startsWith("//")) return `file://${encodeURI(rest.slice(2))}`;
		if (rest.startsWith("/")) return `file://${encodeURI(rest.replace(/\\/g, "/"))}`;
		return `file://${encodeURI(rest.replace(/\\/g, "/"))}`;
	}
	if (!windowsDrive && /^[a-z][a-z0-9+.-]*:/i.test(value)) return value;

	const normalized = value.replace(/\\/g, "/");
	if (normalized.startsWith("//")) return `file://${encodeURI(normalized.slice(2))}`;
	if (/^[A-Za-z]:\//.test(normalized)) return `file:///${encodeURI(normalized)}`;
	const path = normalized.startsWith("/") ? normalized : `/${normalized}`;
	return `file://${encodeURI(path)}`;
}

/** String passthrough; anything else (including null/undefined) → null. */
export function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

export function num(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Coerce unknown to a display string ("" for null/undefined). */
export function display(value: unknown): string {
	if (value == null) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return JSON.stringify(value) ?? "";
	} catch {
		return String(value);
	}
}

/**
 * Pretty-print a structured value as 2-space indented JSON for tool cards.
 * Returns `""` for `undefined`, and falls back safely to `String(value)` on
 * circular structures so renderers never need hand-rolled try/catch blocks.
 */
export function formatJson(value: unknown): string {
	if (value === undefined) return "";
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * Replace `/Users/<x>` / `/home/<x>` prefix with `~` for display.
 *
 * Folds only the home prefix — never elides path segments (tool cards need
 * the full path). The eliding variant lives in `lib/format.ts` (`shortenPath`,
 * adds a `…` middle collapse for compact shell UI); keep the two distinct.
 */
export function homePath(p: string): string {
	for (const prefix of ["/Users/", "/home/"]) {
		if (p.startsWith(prefix)) {
			const rest = p.slice(prefix.length);
			const slash = rest.indexOf("/");
			return slash < 0 ? "~" : `~${rest.slice(slash)}`;
		}
	}
	return p;
}

/**
 * Search scope for display: the current `path` argument (else the legacy
 * `paths`), normalized from a single string, a JSON-encoded string array
 * (`'["a.ts","b.ts"]'`), or an actual array into a flat `string[]`. Mirrors the
 * coding-agent `toPathList` so web cards render the same scope the tool searched.
 */
export function scopePaths(args: Record<string, unknown>): string[] {
	const raw = args.path ?? args.paths;
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (Array.isArray(parsed) && parsed.every((p): p is string => typeof p === "string")) {
					return parsed;
				}
			} catch {
				// Not valid JSON — treat the whole string as one path.
			}
		}
		return [raw];
	}
	if (Array.isArray(raw)) return raw.filter((p): p is string => typeof p === "string");
	return [];
}

export function truncate(s: string, maxLen = 100): string {
	return s.length <= maxLen ? s : `${s.slice(0, maxLen)}…`;
}

/** Collapse all whitespace runs to single spaces (for one-line summaries). */
export function normalizeWs(s: string): string {
	return s.replace(/\s+/g, " ").trim();
}

export function replaceTabs(s: string): string {
	return s.replace(/\t/g, "   ");
}

// Control Sequence Introducer + OSC escapes.
const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

export function stripAnsi(s: string): string {
	return s.replace(ANSI_RE, "");
}

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	go: "go",
	java: "java",
	kt: "kotlin",
	swift: "swift",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	hpp: "cpp",
	cs: "csharp",
	php: "php",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	fish: "bash",
	sql: "sql",
	html: "html",
	css: "css",
	scss: "scss",
	less: "less",
	json: "json",
	jsonc: "json",
	json5: "json",
	yaml: "yaml",
	yml: "yaml",
	toml: "ini",
	ini: "ini",
	xml: "xml",
	svg: "xml",
	md: "markdown",
	mdx: "markdown",
	dockerfile: "dockerfile",
	lua: "lua",
	zig: "zig",
	diff: "diff",
	patch: "diff",
};

export function languageFromPath(filePath: string): string | null {
	const base = filePath.split("/").pop() ?? "";
	if (/^dockerfile$/i.test(base)) return "dockerfile";
	const ext = base.split(".").pop()?.toLowerCase() ?? "";
	return EXT_TO_LANG[ext] ?? null;
}

/** Joined text blocks of a tool result ("" when absent). */
export function resultTextOf(result: ToolResultLike | undefined): string {
	if (!result) return "";
	const parts: string[] = [];
	for (const block of result.content) {
		if (block.type === "text" && typeof (block as { text?: unknown }).text === "string") {
			parts.push((block as { text: string }).text);
		}
	}
	return parts.join("\n");
}

export function resultVideosOf(result: ToolResultLike | undefined): ToolResultVideo[] {
	if (!result) return [];
	const videos: ToolResultVideo[] = [];
	for (const block of result.content) {
		const video = block as Partial<ToolResultVideo>;
		if (block.type === "video" && typeof video.mimeType === "string") videos.push(video as ToolResultVideo);
	}
	return videos;
}

export function resultImagesOf(result: ToolResultLike | undefined): ToolResultImage[] {
	if (!result) return [];
	const images: ToolResultImage[] = [];
	for (const block of result.content) {
		const img = block as Partial<ToolResultImage>;
		if (block.type === "image" && typeof img.data === "string" && typeof img.mimeType === "string") {
			images.push(img as ToolResultImage);
		}
	}
	return images;
}

/** `computer` tool screenshots (`details.screenshots`, data URLs or file
 *  paths) — the transcript's ToolCard hoists these inline in the message
 *  flow exactly like content image blocks. */
export function computerShotsOf(result: unknown): string[] {
	const details = detailsRecord(result as ToolResultLike | undefined);
	const raw = details?.screenshots;
	if (!Array.isArray(raw)) return [];
	const srcs: string[] = [];
	for (const shot of raw) {
		if (!shot || typeof shot !== "object") continue;
		const rec = shot as Record<string, unknown>;
		const target = typeof rec.target === "string" ? rec.target : "";
		if (target.startsWith("data:")) srcs.push(target);
		else if (typeof rec.path === "string" && rec.path.length > 0) srcs.push(fileUrlFromPath(rec.path));
		else if (target) srcs.push(target);
	}
	return srcs;
}

/** `result.details` when it is a plain object; renderers narrow field-by-field. */
export function detailsRecord(result: ToolResultLike | undefined): Record<string, unknown> | null {
	return result && isRecord(result.details) ? result.details : null;
}

/** Compact one-line JSON digest of arbitrary args (generic summary fallback). */
export function argsDigest(args: unknown, maxLen = 96): string {
	if (args == null) return "";
	if (isRecord(args) && Object.keys(args).length === 0) return "";
	return truncate(normalizeWs(display(args)), maxLen);
}

interface HljsLike {
	getLanguage(name: string): unknown;
	highlight(code: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
}

/**
 * Optional syntax highlighter seam. The HTML export page ships highlight.js as
 * a global; the peer-client app does not bundle it. Renderers degrade to plain
 * text when absent.
 */
export function getHljs(): HljsLike | null {
	const candidate = (globalThis as { hljs?: HljsLike }).hljs;
	return candidate && typeof candidate.highlight === "function" ? candidate : null;
}

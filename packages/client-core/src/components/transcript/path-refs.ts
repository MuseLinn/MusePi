/**
 * Inline file-path and URL references in message prose (#W375).
 *
 * Ported behavior from the reference client's file-references module (DS Bot
 * `ui/src/file-references.js`): workspace-relative paths, explicit
 * `./`/`../`/absolute/Windows-drive paths, `@path` / `@"quoted path"`
 * references, and `:line` / `#Lline` suffixes chipify; plain words, URLs,
 * MIME types, JS member accesses, dates and version strings do not. Fenced
 * code blocks never chipify (callers only scan prose / inline-code text).
 *
 * Two surfaces:
 * - prose scan (`scanPathRefs`, explicit forms only — a bare `fill.py` in
 *   running text stays text, matching the reference), used for assistant
 *   markdown text nodes and user-message plain flow;
 * - inline-code strictness (`isInlineCodeFilePath`), where a bare filename
 *   with a known extension DOES chipify (code spans are how models usually
 *   name files).
 *
 * Clicks never resolve here: a chip carries the parsed target and the
 * existing `musepi-open-file` channel (right-panel preview, line anchor)
 * answers or visibly fails. Pattern strictness is the false-positive gate.
 */

export interface FileTarget {
	path: string;
	line: number | null;
	endLine: number | null;
	isDir: boolean;
	display: string;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const LINE_ONLY_SUFFIX_RE = /^\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/;
const DOMAIN_LIKE_RE =
	/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|org|net|io|dev|ai|cn|co|edu|gov|me|gg|tv|uk|de|fr|jp|kr|xyz|info|biz|tech|cloud|site|online)$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？)）\]】》〉」』"']+$/u;

const BARE_FILE_EXTS = new Set([
	"js",
	"mjs",
	"cjs",
	"jsx",
	"ts",
	"tsx",
	"mts",
	"cts",
	"d.ts",
	"json",
	"jsonc",
	"json5",
	"jsonl",
	"yaml",
	"yml",
	"toml",
	"ini",
	"cfg",
	"conf",
	"env",
	"lock",
	"md",
	"mdx",
	"markdown",
	"rst",
	"txt",
	"csv",
	"tsv",
	"html",
	"htm",
	"css",
	"scss",
	"sass",
	"less",
	"svg",
	"xml",
	"py",
	"rb",
	"go",
	"rs",
	"java",
	"kt",
	"kts",
	"scala",
	"cc",
	"cpp",
	"cxx",
	"hpp",
	"cs",
	"php",
	"swift",
	"dart",
	"lua",
	"zig",
	"ex",
	"exs",
	"erl",
	"hs",
	"jl",
	"sh",
	"bash",
	"zsh",
	"fish",
	"ps1",
	"bat",
	"cmd",
	"sql",
	"graphql",
	"gql",
	"prisma",
	"proto",
	"tf",
	"hcl",
	"nix",
	"vue",
	"svelte",
	"astro",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"bmp",
	"ico",
	"avif",
	"pdf",
	"docx",
	"xlsx",
	"pptx",
	"doc",
	"xls",
	"ppt",
	"kicad_pcb",
	"kicad_sch",
	"kicad_pro",
	"step",
	"stp",
	"stl",
	"gbr",
	"dxf",
	"dwg",
	"obj",
	"fbx",
	"blend",
	"fcstd",
	"dockerfile",
	"makefile",
	"gitignore",
	"npmrc",
	"nvmrc",
	"editorconfig",
]);
const PATH_FILE_EXTS = new Set([
	...BARE_FILE_EXTS,
	"c",
	"h",
	"r",
	"log",
	"map",
	"out",
	"err",
	"pid",
	"tmp",
	"bak",
	"patch",
	"diff",
	"pem",
	"crt",
	"key",
	"wasm",
	"bin",
	"zip",
	"tar",
	"gz",
]);
const SPECIAL_BASENAMES = new Set([
	"README",
	"LICENSE",
	"NOTICE",
	"CHANGELOG",
	"Dockerfile",
	"Makefile",
	"Rakefile",
	"Gemfile",
	"Procfile",
	"AGENTS.md",
	".gitignore",
	".env",
	".env.local",
	".env.example",
	".npmrc",
	".editorconfig",
	".eslintrc",
	".prettierrc",
]);
const MIME_PREFIXES = new Set([
	"text",
	"image",
	"audio",
	"video",
	"application",
	"multipart",
	"font",
	"model",
	"message",
]);
const JS_GLOBALS = new Set([
	"console",
	"window",
	"document",
	"globalThis",
	"navigator",
	"location",
	"history",
	"localStorage",
	"sessionStorage",
	"Math",
	"Object",
	"Array",
	"Number",
	"String",
	"Boolean",
	"Symbol",
	"BigInt",
	"Date",
	"RegExp",
	"Error",
	"JSON",
	"Promise",
	"Map",
	"Set",
	"WeakMap",
	"WeakSet",
	"URL",
	"Buffer",
	"process",
]);

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function stripLocation(raw: string): { path: string; line: number | null; endLine: number | null } {
	let path = raw;
	let line: number | null = null;
	let endLine: number | null = null;
	const hashMatch = /#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(path);
	if (hashMatch) {
		line = Number.parseInt(hashMatch[1]!, 10);
		endLine = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : null;
		path = path.slice(0, hashMatch.index);
	} else {
		const colonMatch = /:(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/.exec(path);
		if (colonMatch && colonMatch.index > 1) {
			line = Number.parseInt(colonMatch[1]!, 10);
			endLine = colonMatch[2] ? Number.parseInt(colonMatch[2], 10) : null;
			path = path.slice(0, colonMatch.index);
		}
	}
	return {
		path,
		line: Number.isInteger(line) && line! > 0 ? line : null,
		endLine: Number.isInteger(endLine) && endLine! > 0 ? endLine : null,
	};
}

function normalizeSlashPath(path: string): { path: string; isDir: boolean } {
	let normalized = path.replace(/\\/g, "/");
	// Strip a URL-style leading slash before a Windows drive letter (`/D:/...` → `D:/...`).
	if (/^\/[A-Za-z]:\//.test(normalized)) normalized = normalized.slice(1);
	const isDir = normalized.endsWith("/") && normalized !== "/" && !/^[A-Za-z]:\/$/.test(normalized);
	if (isDir) normalized = normalized.replace(/\/+$/, "");
	return { path: normalized, isDir };
}

export function extOf(name: string): string {
	if (!name || (name.startsWith(".") && name.indexOf(".", 1) === -1)) return "";
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) return "";
	return name.slice(dot + 1).toLowerCase();
}

export function basenameOf(path: string): string {
	const clean = path.replace(/[\\/]+$/, "");
	const parts = clean.split(/[\\/]/).filter(Boolean);
	return parts.at(-1) || clean;
}

function isDateLike(raw: string): boolean {
	return /^\d{2,4}\/\d{1,2}(?:\/\d{1,4})?$/.test(raw);
}

function isMimeLike(raw: string): boolean {
	const parts = raw.split("/");
	return parts.length === 2 && MIME_PREFIXES.has(parts[0]!.toLowerCase()) && /^[A-Za-z0-9.+-]+$/.test(parts[1]!);
}

function isDomainLike(segment: string): boolean {
	return DOMAIN_LIKE_RE.test(segment);
}

function isExternalUrlScheme(value: string): boolean {
	if (WINDOWS_DRIVE_RE.test(value)) return false;
	if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) return true;
	const match = SCHEME_RE.exec(value);
	if (!match) return false;
	const prefix = match[0].slice(0, -1);
	const rest = value.slice(match[0].length);
	if (LINE_ONLY_SUFFIX_RE.test(rest)) {
		const ext = extOf(prefix);
		if (SPECIAL_BASENAMES.has(prefix) || (ext !== "" && PATH_FILE_EXTS.has(ext))) return false;
	}
	return true;
}

/** Parse a raw path string (optionally `file://...` or with `:line`/`#Lline`). */
export function parseFileTarget(raw: unknown): FileTarget | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed === "" || CONTROL_RE.test(trimmed)) return null;
	if (trimmed.startsWith("#") || trimmed.startsWith("?")) return null;
	let candidate = trimmed;
	if (/^file:\/\//i.test(candidate)) {
		try {
			const url = new URL(candidate);
			if (url.hostname && url.hostname.toLowerCase() !== "localhost") return null;
			let pathname = safeDecode(url.pathname);
			if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
			candidate = pathname + (url.hash || "");
		} catch {
			return null;
		}
	} else if (isExternalUrlScheme(candidate)) {
		return null;
	}
	const { path: rawPath, line, endLine } = stripLocation(candidate);
	if (rawPath === "" || rawPath === "." || rawPath === "..") return null;
	if (/^\/\//.test(rawPath)) return null;
	const { path, isDir } = normalizeSlashPath(rawPath);
	if (path === "") return null;
	const display = line
		? `${path}:${line}${endLine && endLine !== line ? `-${endLine}` : ""}`
		: isDir
			? `${path}/`
			: path;
	return { path, line, endLine, isDir, display };
}

/** Strict check for an inline-code token being an unambiguous file/folder ref. */
export function isInlineCodeFilePath(raw: unknown): FileTarget | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed === "" || trimmed.length > 260 || /[\r\n]/.test(trimmed)) return null;
	if (trimmed.startsWith("-")) return null;
	if (/[|&;$`<>(){}*?'"=\s]/.test(trimmed)) return null;
	if (isDateLike(trimmed) || isMimeLike(trimmed)) return null;
	const parsed = parseFileTarget(trimmed);
	if (!parsed) return null;
	const { path, line, isDir } = parsed;
	if (
		path.startsWith("@") &&
		!isDir &&
		line === null &&
		extOf(basenameOf(path)) === "" &&
		path.split("/").length === 2
	) {
		return null;
	}
	const hasSlash = path.includes("/");
	const base = basenameOf(path);
	const ext = extOf(base);
	if (WINDOWS_DRIVE_RE.test(raw)) return parsed;
	if (path.startsWith("./") || path.startsWith("../")) return parsed;
	if (path.startsWith("/")) {
		const segs = path.split("/").filter(Boolean);
		return segs.length >= 2 || ext !== "" ? parsed : null;
	}
	if (isDir && line === null && !hasSlash) {
		return /^[A-Za-z0-9._-]+$/.test(path) && !/^\d+$/.test(path) && !isDomainLike(path) ? parsed : null;
	}
	if (hasSlash) {
		const segs = path.split("/").filter(Boolean);
		if (segs.length < 2 && !isDir) return null;
		if (isDomainLike(segs[0]!)) return null;
		if (isDir || line !== null) return parsed;
		if (ext !== "" && PATH_FILE_EXTS.has(ext)) return parsed;
		if (SPECIAL_BASENAMES.has(base)) return parsed;
		return null;
	}
	if (SPECIAL_BASENAMES.has(base)) return parsed;
	if (ext !== "" && BARE_FILE_EXTS.has(ext)) {
		const stem = base.slice(0, base.length - ext.length - 1);
		if (stem === "" || JS_GLOBALS.has(stem)) return null;
		if (/^v?\d+(?:\.\d+)*$/i.test(stem)) return null;
		return parsed;
	}
	return null;
}

function isTokenBoundaryBefore(text: string, index: number): boolean {
	if (index <= 0) return true;
	return /[\s([{"'「『（【《〈,:;，。！？、]/u.test(text[index - 1]!);
}

function trimTrailing(raw: string): string {
	let end = raw.length;
	while (end > 0) {
		const ch = raw[end - 1]!;
		if (
			ch === ")" &&
			(raw.slice(0, end).match(/\(/g)?.length ?? 0) >= (raw.slice(0, end).match(/\)/g)?.length ?? 0)
		) {
			break;
		}
		if (TRAILING_PUNCT_RE.test(ch)) {
			end -= 1;
			continue;
		}
		break;
	}
	return raw.slice(0, end);
}

function isExplicitPathCandidate(raw: string, allowAt: boolean): FileTarget | null {
	if (raw === "" || isDateLike(raw) || isMimeLike(raw)) return null;
	if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("mailto:")) return null;
	if (allowAt && raw.startsWith("@")) {
		const inner = raw.slice(1);
		if (inner === "") return null;
		if (inner.startsWith('"') && inner.endsWith('"') && inner.length > 2) {
			return parseFileTarget(inner.slice(1, -1));
		}
		const parsed = parseFileTarget(inner);
		if (!parsed) return null;
		const firstSeg = parsed.path.split("/").filter(Boolean)[0] ?? "";
		if (isDomainLike(firstSeg)) return null;
		const base = basenameOf(parsed.path);
		const ext = extOf(base);
		if (
			parsed.isDir ||
			parsed.line !== null ||
			parsed.path.includes("/") ||
			SPECIAL_BASENAMES.has(base) ||
			(ext !== "" && PATH_FILE_EXTS.has(ext))
		) {
			return parsed;
		}
		return null;
	}
	const parsed = parseFileTarget(raw);
	if (!parsed) return null;
	if (WINDOWS_DRIVE_RE.test(raw)) return parsed;
	if (raw.startsWith("./") || raw.startsWith("../")) return parsed;
	if (raw.startsWith("/")) {
		const segs = parsed.path.split("/").filter(Boolean);
		return segs.length >= 2 &&
			(extOf(basenameOf(parsed.path)) !== "" || parsed.isDir || parsed.line !== null || segs.length >= 3)
			? parsed
			: null;
	}
	if (parsed.path.includes("/")) {
		const segs = parsed.path.split("/").filter(Boolean);
		if (segs.length < 2 && !parsed.isDir) return null;
		if (isDomainLike(segs[0]!)) return null;
		const base = basenameOf(parsed.path);
		const ext = extOf(base);
		if (
			parsed.isDir ||
			parsed.line !== null ||
			(ext !== "" && PATH_FILE_EXTS.has(ext)) ||
			SPECIAL_BASENAMES.has(base)
		) {
			return parsed;
		}
	}
	return null;
}

const PATH_SCAN_RE =
	/@"([^"\r\n]+)"|@([^\s"'`<>]+)|([A-Za-z]:[\\/][^\s"'`<>]+)|(\.\.?\/[^\s"'`<>]+)|(\/[^\s"'`<>]+)|([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\/?(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)?)/g;

export interface PathRefMatch {
	start: number;
	end: number;
	target: FileTarget;
}

/** Explicit file/folder references in prose. `allowAt` admits `@path` forms (user text). */
export function scanPathRefs(text: string, options: { allowAt?: boolean } = {}): PathRefMatch[] {
	if (!text) return [];
	const allowAt = options.allowAt === true;
	const matches: PathRefMatch[] = [];
	PATH_SCAN_RE.lastIndex = 0;
	for (;;) {
		const m = PATH_SCAN_RE.exec(text);
		if (m === null) break;
		const start = m.index;
		const raw = m[0];
		const boundary = isTokenBoundaryBefore(text, start);
		if (m[1] !== undefined) {
			if (!allowAt || !boundary) continue;
			const target = parseFileTarget(m[1]);
			if (!target) continue;
			matches.push({ start, end: start + raw.length, target });
			continue;
		}
		if (!boundary) continue;
		if (raw.startsWith("@") && !allowAt) continue;
		const trimmed = trimTrailing(raw);
		if (trimmed === "") continue;
		const target = isExplicitPathCandidate(trimmed, allowAt);
		if (!target) continue;
		matches.push({ start, end: start + trimmed.length, target });
	}
	return matches;
}

const URL_SCAN_RE = /https?:\/\/[^\s"'`<>]+/g;

/** Bare http(s) URLs in plain flow (user text), trailing punctuation trimmed. */
export function scanUrlRefs(text: string): Array<{ start: number; end: number; url: string }> {
	if (!text) return [];
	const out: Array<{ start: number; end: number; url: string }> = [];
	URL_SCAN_RE.lastIndex = 0;
	for (;;) {
		const m = URL_SCAN_RE.exec(text);
		if (m === null) break;
		const trimmed = trimTrailing(m[0]);
		if (trimmed.length < "http://a".length) continue;
		out.push({ start: m.index, end: m.index + trimmed.length, url: trimmed });
	}
	return out;
}

/** DS compact chip label: basename (+ `:line` range / trailing slash for dirs). */
export function compactPathLabel(target: FileTarget): string {
	const name = basenameOf(target.path) || target.path;
	if (target.line) {
		return `${name}:${target.line}${target.endLine && target.endLine !== target.line ? `-${target.endLine}` : ""}`;
	}
	return target.isDir ? `${name}/` : name;
}

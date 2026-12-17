/**
 * File helpers for the resource library.
 *
 * Category decisions stay in {@link libraryCategoryOf} (types.ts) so the
 * daemon, the model tool and the viewer cannot disagree about whether a file
 * is an image, a document or plain file. This module only adds the two things
 * the daemon needs around that rule: MIME lookup for preview data URLs and
 * the byte caps each preview family is allowed to inline.
 *
 * Browser-safe: no Node APIs and no filesystem access.
 */
import { type LibraryFileRef, type LibraryItemCategory, libraryCategoryOf } from "./types";

/** Inline text preview cap (fs.read parity: 512 KiB). */
export const LIBRARY_FILE_TEXT_MAX_BYTES = 512 * 1024;
/** Inline image preview cap (`data:` URL). */
export const LIBRARY_FILE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
/** Inline audio/video preview cap (`data:` URL). */
export const LIBRARY_FILE_MEDIA_MAX_BYTES = 4 * 1024 * 1024;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	avif: "image/avif",
	ico: "image/x-icon",
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm",
	mkv: "video/x-matroska",
	avi: "video/x-msvideo",
	m4v: "video/x-m4v",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	flac: "audio/flac",
	m4a: "audio/mp4",
	aac: "audio/aac",
	opus: "audio/opus",
	md: "text/markdown",
	markdown: "text/markdown",
	txt: "text/plain",
	pdf: "application/pdf",
	doc: "application/msword",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	ppt: "application/vnd.ms-powerpoint",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	xls: "application/vnd.ms-excel",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	csv: "text/csv",
	json: "application/json",
	yaml: "text/yaml",
	yml: "text/yaml",
	toml: "text/toml",
	html: "text/html",
	htm: "text/html",
	css: "text/css",
	js: "text/javascript",
	mjs: "text/javascript",
	cjs: "text/javascript",
	ts: "text/plain",
	tsx: "text/plain",
	jsx: "text/plain",
	xml: "application/xml",
};

/** Extensions whose contents are read as UTF-8 text by the viewer. */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
	"md",
	"markdown",
	"txt",
	"csv",
	"json",
	"jsonc",
	"yaml",
	"yml",
	"toml",
	"ini",
	"env",
	"log",
	"html",
	"htm",
	"css",
	"scss",
	"less",
	"js",
	"mjs",
	"cjs",
	"ts",
	"tsx",
	"jsx",
	"vue",
	"svelte",
	"astro",
	"xml",
	"sh",
	"bash",
	"zsh",
	"ps1",
	"bat",
	"cmd",
	"py",
	"rb",
	"go",
	"rs",
	"java",
	"kt",
	"c",
	"h",
	"cc",
	"cpp",
	"hpp",
	"cs",
	"php",
	"lua",
	"sql",
	"graphql",
	"gql",
	"diff",
	"patch",
]);

/** Lowercase extension of a file name without the leading dot ("" when none). */
export function libraryFileExt(name: string): string {
	const base = name.replace(/\\/g, "/").split("/").pop() ?? name;
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return "";
	return base.slice(dot + 1).toLowerCase();
}

/** MIME type for a file name/extension when one is known. */
export function libraryFileMime(name: string, ext?: string): string | undefined {
	const key = (ext ?? libraryFileExt(name)).toLowerCase();
	return Object.hasOwn(MIME_BY_EXT, key) ? MIME_BY_EXT[key] : undefined;
}

/** Whether the viewer should read this file as UTF-8 text. */
export function libraryFileIsText(name: string, ext?: string): boolean {
	return TEXT_EXTENSIONS.has((ext ?? libraryFileExt(name)).toLowerCase());
}

/**
 * The list bucket of a file name. Delegates to {@link libraryCategoryOf} so
 * the ext→category decision has exactly one owner.
 */
export function libraryFileCategory(name: string, ext?: string): LibraryItemCategory {
	const resolvedExt = (ext ?? libraryFileExt(name)).toLowerCase();
	const ref = { name, ext: resolvedExt } as LibraryFileRef;
	return libraryCategoryOf("file", ref);
}

/**
 * Trim UTF-8 text to at most `maxBytes` without splitting a code point, and
 * report the byte length of the returned string. The app snapshot store caps
 * documents at 512 KiB; a path that already sliced by UTF-16 code units can
 * still exceed that in bytes for CJK/emoji text.
 */
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

export function libraryLimitUtf8Bytes(
	content: string,
	maxBytes: number,
): { content: string; bytes: number; truncated: boolean } {
	const encoded = UTF8_ENCODER.encode(content);
	if (encoded.byteLength <= maxBytes) return { content, bytes: encoded.byteLength, truncated: false };
	const sliced = UTF8_DECODER.decode(encoded.subarray(0, maxBytes));
	// A cut mid-sequence decodes to U+FFFD at the end; drop that one replacement
	// char so the stored text does not gain bytes of its own.
	const clean = sliced.endsWith("\uFFFD") ? sliced.slice(0, -1) : sliced;
	return { content: clean, bytes: UTF8_ENCODER.encode(clean).byteLength, truncated: true };
}

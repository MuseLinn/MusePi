/**
 * Centralized DOMPurify-based HTML and Mermaid SVG sanitization for
 * `@musepi/client-markdown`.
 *
 * Mirrors industry best practice and reference client hardening (e.g. Orca's
 * `MERMAID_SVG_SANITIZE_CONFIG` for SVG + `foreignObject` HTML/MathML):
 * every `dangerouslySetInnerHTML` sink in the markdown block layer passes
 * through one of these helpers so untrusted model output, webpage excerpts, or
 * diagram labels cannot execute script in Electron/Web/mobile WebViews.
 */

import DOMPurify, { type Config } from "dompurify";

type PurifierLike = {
	isSupported?: boolean;
	sanitize(dirty: string, config?: Config): string;
};

/**
 * Config for inline Markdown HTML, table cells, syntax-highlighted code spans,
 * and KaTeX MathML/HTML fallback markup.
 */
export const MARKDOWN_HTML_SANITIZE_CONFIG: Config = {
	USE_PROFILES: { html: true, mathMl: true, svg: true },
	FORBID_TAGS: [
		"script",
		"iframe",
		"object",
		"embed",
		"form",
		"input",
		"button",
		"select",
		"textarea",
		"datalist",
		"option",
		"optgroup",
		"fieldset",
		"legend",
		"label",
		"output",
		"style",
		"base",
		"meta",
		"link",
	],
	ALLOW_DATA_ATTR: true,
};

/**
 * Config for rendered Mermaid diagrams (`beautiful-mermaid` and official
 * `mermaid`). Allows SVG, SVG filters, MathML, and HTML inside `foreignObject`
 * labels (plus diagram `<style>` blocks emitted by official mermaid), while
 * forbidding executable/interactive elements and event handlers.
 */
export const MERMAID_SVG_SANITIZE_CONFIG: Config = {
	USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
	FORBID_TAGS: [
		"script",
		"iframe",
		"object",
		"embed",
		"form",
		"input",
		"button",
		"select",
		"textarea",
		"datalist",
		"option",
		"optgroup",
		"fieldset",
		"legend",
		"label",
		"output",
		"base",
		"meta",
		"link",
	],
	ADD_TAGS: ["foreignobject"],
	HTML_INTEGRATION_POINTS: { foreignobject: true },
	ALLOW_DATA_ATTR: true,
};

let cachedWindow: unknown;
let cachedPurifier: PurifierLike | null | undefined;
const SANITIZE_CACHE_MAX = 512;
const SANITIZE_CACHE_MAX_LEN = 32_768;
const markdownSanitizeCache = new Map<string, string>();
const mermaidSanitizeCache = new Map<string, string>();

function cacheGet(cache: Map<string, string>, key: string): string | undefined {
	const hit = cache.get(key);
	if (hit === undefined) return undefined;
	cache.delete(key);
	cache.set(key, hit);
	return hit;
}

function cacheSet(cache: Map<string, string>, key: string, value: string): void {
	if (cache.has(key)) cache.delete(key);
	else if (cache.size >= SANITIZE_CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, value);
}

/**
 * Verify that the resolved DOMPurify instance actually strips active XSS
 * payloads on the current `window` (some lightweight DOM shims such as
 * `happy-dom` report `isSupported === true` while failing to strip `<script>`
 * or `onerror=` during sanitization).
 */
function isPurifierFunctional(purifier: PurifierLike): boolean {
	if (!purifier.isSupported) return false;
	try {
		const probe = String(purifier.sanitize('<img src="x" onerror="1"><script>1</script>'));
		return !/<script\b/i.test(probe) && !/\bonerror\s*=/i.test(probe);
	} catch {
		return false;
	}
}

function resolvePurifier(): PurifierLike | null {
	const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
	if (cachedWindow === win && cachedPurifier !== undefined) return cachedPurifier;
	let candidate: PurifierLike | null = null;
	if (isPurifierFunctional(DOMPurify)) {
		candidate = DOMPurify;
	} else if (win) {
		const factory = DOMPurify as unknown as ((w: typeof win) => PurifierLike) | undefined;
		if (typeof factory === "function") {
			const instance = factory(win);
			if (instance && isPurifierFunctional(instance)) {
				candidate = instance;
			}
		}
	}
	cachedWindow = win;
	cachedPurifier = candidate;
	markdownSanitizeCache.clear();
	mermaidSanitizeCache.clear();
	return candidate;
}

const MARKDOWN_FALLBACK_BLOCK_TAGS =
	"script|iframe|object|embed|form|input|button|select|textarea|datalist|option|optgroup|fieldset|legend|label|output|style|base|meta|link";
const MERMAID_FALLBACK_BLOCK_TAGS =
	"script|iframe|object|embed|form|input|button|select|textarea|datalist|option|optgroup|fieldset|legend|label|output|base|meta|link";

/**
 * Fail-closed fallback for headless SSR/Node or incomplete DOM shims where
 * DOMPurify cannot run reliably. Strips forbidden tags, inline event handlers,
 * and dangerous URL schemes.
 */
function fallbackStripUnsafeHtml(dirty: string, allowStyle: boolean): string {
	const tags = allowStyle ? MERMAID_FALLBACK_BLOCK_TAGS : MARKDOWN_FALLBACK_BLOCK_TAGS;
	const pairedTagRe = new RegExp(`<\\s*(${tags})\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>`, "gi");
	const voidTagRe = new RegExp(`<\\s*\\/?\\s*(${tags})\\b[^>]*\\/?>`, "gi");
	return dirty
		.replace(pairedTagRe, "")
		.replace(voidTagRe, "")
		.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
		.replace(
			/(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^"']*\2/gi,
			'$1=""',
		);
}

/** Sanitize Markdown/KaTeX/code HTML before inserting into the DOM. */
export function sanitizeMarkdownHtml(dirty: string): string {
	if (!dirty) return "";
	const purifier = resolvePurifier();
	const cacheable = dirty.length <= SANITIZE_CACHE_MAX_LEN;
	if (cacheable) {
		const hit = cacheGet(markdownSanitizeCache, dirty);
		if (hit !== undefined) return hit;
	}
	const clean = !purifier
		? fallbackStripUnsafeHtml(dirty, false)
		: String(purifier.sanitize(dirty, MARKDOWN_HTML_SANITIZE_CONFIG));
	if (cacheable) cacheSet(markdownSanitizeCache, dirty, clean);
	return clean;
}

/** Sanitize rendered Mermaid SVG (with `foreignObject` HTML/MathML support). */
export function sanitizeMermaidSvg(dirty: string): string {
	if (!dirty) return "";
	const purifier = resolvePurifier();
	const cacheable = dirty.length <= SANITIZE_CACHE_MAX_LEN;
	if (cacheable) {
		const hit = cacheGet(mermaidSanitizeCache, dirty);
		if (hit !== undefined) return hit;
	}
	const clean = !purifier
		? fallbackStripUnsafeHtml(dirty, true)
		: String(purifier.sanitize(dirty, MERMAID_SVG_SANITIZE_CONFIG));
	if (cacheable) cacheSet(mermaidSanitizeCache, dirty, clean);
	return clean;
}

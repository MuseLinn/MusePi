import { Marked, type Renderer, type Tokens } from "@musepi/pi-utils/marked";
import {
	AlignJustify as NoLinesGlyphData,
	Check as CheckGlyphData,
	CircleAlert as CircleAlertIconData,
	Copy as CopyGlyphData,
	Info as InfoIconData,
	Lightbulb as LightbulbIconData,
	ListOrdered as LinesGlyphData,
	ShieldAlert as ShieldAlertIconData,
	StretchHorizontal as NoWrapGlyphData,
	TriangleAlert as TriangleAlertIconData,
	WrapText as WrapGlyphData,
} from "lucide";
import type { IconInput } from "morphicons";
import { defineMorphIcon } from "morphicons/element";

/** The `<morph-icon>` custom element surface this module drives. */
interface MorphIconElement extends HTMLElement {
	set(icon: IconInput): void;
	morphTo(icon: IconInput, spring?: string): void;
}

import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getLocaleSnapshot, t, type TranslationKey } from "../../i18n/index.js";
import { openFileInPanel } from "../../lib/open-file-panel.js";

const ADVISORY_SEV_KEY: Record<string, TranslationKey> = {
	blocker: "general.advisoryBlocker",
	concern: "general.advisoryConcern",
	nit: "general.advisoryNit",
};

const ALERT_ICON_SVG: Record<GithubAlertKind, string> = {
	note: renderLucideIconSvg(InfoIconData),
	tip: renderLucideIconSvg(LightbulbIconData),
	important: renderLucideIconSvg(CircleAlertIconData),
	warning: renderLucideIconSvg(TriangleAlertIconData),
	caution: renderLucideIconSvg(ShieldAlertIconData),
};

import {
	advanceTail,
	EMPTY_TAIL,
	markdownBlockDef,
	type MarkdownBlockLabels,
	type MarkdownTableCellPayload,
	type MarkdownTablePayload,
	setBlockGlyph,
	type TailState,
} from "@musepi/client-markdown";
import { useDeepScrollShadow } from "@musepi/client-ui-primitives/src/client/scroll-shadow";
import { dispatchPetInteraction } from "../../lib/companion-events";
import { buildDeepLink, deepLinkRegistry, dispatchDeepLink } from "../../lib/deep-link/registry";
import { openExternalUrl } from "../../lib/electron";
import { electronBridge } from "../../lib/electron-bridge";
import { StreamInkFeatherController } from "../../lib/stream-ink-highlights";
import { isMobileSurface } from "../../lib/surface";
import {
	applyAnswers,
	applySupersededBlocks,
	autoRepairFailedBlocks,
	handleAnswerClick,
	handleAnswerInput,
	setAnswerMarks,
} from "../../ui-blocks/answers.js";
import { isUiBlockLanguage, renderUiBlockFence, splitOpenUiFence } from "../../ui-blocks/render.js";
import { ImageActionsMenu } from "../image-actions-menu.js";
import type { ImageActionItem } from "../image-actions.js";
import { flyFrame, motionDisabled } from "../image-morph";
import { fileTypeBadge } from "./file-badge.js";
import { escapeHtml, highlightToCodeHtml } from "./highlight";
import { useCodeHighlight } from "./highlight-context";
import { parseInlineRefs } from "./inline-refs";
import { isLocalImageSrc, localImagePath } from "./local-image.js";
import {
	type GithubAlertKind,
	githubAlertLabel,
	isLocalFilePath,
	renderLucideIconSvg,
	splitCarouselSlides,
} from "./markdown-shared";
import { MarkdownCarousel } from "./MarkdownCarousel";
import { displayMathSource, isKatexReady, mathExtensions, preloadKatex, renderDisplayHtml } from "./math";
import {
	diagramBlockSource,
	emitDiagramBlock,
	mermaidFallbackHtml,
	mermaidMode,
	renderDiagramAscii,
	renderDiagramSync,
	renderMermaidAsyncHtml,
} from "./mermaid";
import { compactPathLabel, type FileTarget, parseFileTarget, scanPathRefs } from "./path-refs";

import "../../ui-blocks/ui-blocks.css";
import "./markdown.css";
import { useStreamingReveal } from "./use-streaming-reveal";

export { isLocalImageSrc } from "./local-image.js";

/** Human-readable label for a fenced code block header. */
function codeLangLabel(lang: string): string {
	const key = lang.trim().toLowerCase();
	const known: Record<string, string> = {
		ts: "TypeScript",
		tsx: "TSX",
		js: "JavaScript",
		jsx: "JSX",
		py: "Python",
		rb: "Ruby",
		rs: "Rust",
		go: "Go",
		sh: "Shell",
		bash: "Shell",
		zsh: "Shell",
		json: "JSON",
		yml: "YAML",
		yaml: "YAML",
		md: "Markdown",
		sql: "SQL",
		css: "CSS",
		html: "HTML",
		xml: "XML",
		java: "Java",
		kt: "Kotlin",
		swift: "Swift",
		c: "C",
		cpp: "C++",
		cs: "C#",
		php: "PHP",
		toml: "TOML",
		ini: "INI",
		dockerfile: "Dockerfile",
	};
	if (key === "") return t("settings.plainText");
	return known[key] ?? key;
}

function unescapeHtml(raw: string): string {
	const parseCodePoint = (value: number): string => {
		if (Number.isFinite(value) && value >= 0 && value <= 0x10ffff) {
			try {
				return String.fromCodePoint(value);
			} catch (_) {}
		}
		return "";
	};

	return raw.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-fA-F]+);/gi, (match, entity) => {
		const lower = entity.toLowerCase();
		switch (lower) {
			case "nbsp":
				return " ";
			case "lt":
				return "<";
			case "gt":
				return ">";
			case "quot":
				return '"';
			case "apos":
				return "'";
			case "amp":
				return "&";
			default: {
				if (lower.startsWith("#x")) {
					return parseCodePoint(Number.parseInt(lower.slice(2), 16));
				}
				if (lower.startsWith("#")) {
					return parseCodePoint(Number(lower.slice(1)));
				}
				return match;
			}
		}
	});
}
function safeHref(href: string): string | null {
	const trimmed = href.trim();
	if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed;
	if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null; // unknown scheme (javascript:, data:, …)
	return trimmed; // relative / fragment
}

const CARD_ALLOWED_TONES = new Set(["neutral", "info", "warning", "success", "error"]);
const PLUGIN_CARD_ACTIONS = new Set(["open", "configure", "enable-hint"]);
const ACTION_CARD_ATTRS = new Set(["href", "title", "description", "tone", "cta"]);
const PLUGIN_CARD_ATTRS = new Set(["id", "action", "note", "label", "project"]);
const KIND_ICON_GLYPH: Record<string, string> = {
	settings: "⚙",
	project: "▦",
	plugin: "◈",
	skill: "✦",
	mcp: "⇄",
	panel: "◫",
	session: "▤",
	view: "◉",
	file: "▤",
};

function parseCardAttrs(rawAttrs: string, allowed: ReadonlySet<string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const match of rawAttrs.matchAll(/([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		const key = (match[1] ?? "").toLowerCase();
		if (!allowed.has(key)) continue;
		out[key] = unescapeHtml(match[2] ?? match[3] ?? "").trim();
	}
	return out;
}

function renderDeepLinkChipHtml(uri: string, innerHtml: string, kind: string): string {
	const safeKind = /^[a-z]+$/.test(kind) ? kind : "view";
	const glyph = KIND_ICON_GLYPH[safeKind] ?? "↗";
	const escapedUri = escapeHtml(uri);
	const attrs = [
		`type="button"`,
		`class="tr-deeplink-chip tr-deeplink-chip--${safeKind}"`,
		`data-deeplink="${escapedUri}"`,
		`title="${escapedUri}"`,
	].join(" ");
	return `<button ${attrs}><span class="tr-deeplink-glyph" aria-hidden="true">${glyph}</span><span class="tr-deeplink-label">${innerHtml}</span></button>`;
}

function renderActionCardHtml(attrsRaw: string, bodyRaw: string): string | null {
	const attrs = parseCardAttrs(attrsRaw, ACTION_CARD_ATTRS);
	const parsed = attrs.href ? deepLinkRegistry.parse(attrs.href) : null;
	if (!parsed) return null;
	const tone = attrs.tone && CARD_ALLOWED_TONES.has(attrs.tone.toLowerCase()) ? attrs.tone.toLowerCase() : "neutral";
	const desc = deepLinkRegistry.describe(parsed.normalized);
	const title = attrs.title || desc?.label || parsed.normalized;
	const bodyText = (attrs.description || unescapeHtml(bodyRaw).trim()).slice(0, 320);
	const cta = attrs.cta || t("transcript.deeplinkOpen");
	const glyph = KIND_ICON_GLYPH[parsed.kind] ?? "↗";
	return (
		`<div class="tr-action-card tr-action-card--${tone}" data-deeplink-card="${escapeHtml(parsed.kind)}">` +
		`<div class="tr-action-card-main">` +
		`<span class="tr-action-card-icon" aria-hidden="true">${glyph}</span>` +
		`<div class="tr-action-card-copy">` +
		`<div class="tr-action-card-title">${escapeHtml(title)}</div>` +
		(bodyText ? `<div class="tr-action-card-desc">${escapeHtml(bodyText)}</div>` : "") +
		`</div>` +
		`</div>` +
		`<button type="button" class="tr-action-card-cta" data-deeplink="${escapeHtml(parsed.normalized)}" title="${escapeHtml(parsed.normalized)}">${escapeHtml(cta)}</button>` +
		`</div>`
	);
}

function renderPluginCardHtml(attrsRaw: string, bodyRaw: string): string | null {
	const attrs = parseCardAttrs(attrsRaw, PLUGIN_CARD_ATTRS);
	const id = attrs.id ?? "";
	const action = attrs.action && PLUGIN_CARD_ACTIONS.has(attrs.action) ? attrs.action : "open";
	const uri = buildDeepLink.plugin(id, attrs.project || undefined);
	const parsed = deepLinkRegistry.parse(uri);
	if (!parsed || !id) return null;
	const label = attrs.label || id;
	const note = (attrs.note || unescapeHtml(bodyRaw).trim()).slice(0, 260);
	const ctaLabel =
		action === "configure"
			? t("transcript.deeplinkConfigure")
			: action === "enable-hint"
				? t("transcript.deeplinkManage")
				: t("transcript.deeplinkOpen");
	return (
		`<div class="tr-plugin-card" data-plugin-card-id="${escapeHtml(id)}">` +
		`<div class="tr-plugin-card-main">` +
		`<span class="tr-plugin-card-icon" aria-hidden="true">◈</span>` +
		`<div class="tr-plugin-card-copy">` +
		`<div class="tr-plugin-card-head">` +
		`<span class="tr-plugin-card-title">${escapeHtml(label)}</span>` +
		`<span class="tr-plugin-card-badge">${escapeHtml(parsed.query.project ? t("transcript.deeplinkProject") : t("transcript.deeplinkPlugin"))}</span>` +
		`</div>` +
		(note ? `<div class="tr-plugin-card-note">${escapeHtml(note)}</div>` : "") +
		`</div>` +
		`</div>` +
		`<button type="button" class="tr-plugin-card-cta" data-deeplink="${escapeHtml(parsed.normalized)}" title="${escapeHtml(parsed.normalized)}">${ctaLabel}</button>` +
		`</div>`
	);
}

/** Tags that survive sanitized raw HTML (GitHub issue/PR body vocabulary:
 *  badges, pictures, sup/sub notes, details, alignment — the shapes GitHub's
 *  own sanitizer keeps). Anything else is unwrapped (text kept, tag dropped)
 *  or, for {@link SANITIZE_DROP_CONTENT}, removed with its contents. */
const SANITIZE_TAGS = new Set([
	"a",
	"b",
	"blockquote",
	"br",
	"center",
	"code",
	"dd",
	"del",
	"details",
	"div",
	"dl",
	"dt",
	"em",
	"figcaption",
	"figure",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"hr",
	"i",
	"img",
	"ins",
	"kbd",
	"li",
	"mark",
	"ol",
	"p",
	"picture",
	"pre",
	"q",
	"s",
	"small",
	"source",
	"span",
	"strong",
	"sub",
	"summary",
	"sup",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
	"u",
	"ul",
]);

/** Elements removed WITH their contents: active/raw-text content and
 *  foreign-content roots (svg/math parsing quirks are an XSS swamp; GitHub
 *  bodies carry badges as <img>, never inline svg). */
const SANITIZE_DROP_CONTENT = [
	"script",
	"style",
	"iframe",
	"object",
	"embed",
	"form",
	"title",
	"textarea",
	"noscript",
	"template",
	"svg",
	"math",
	"xmp",
	"noembed",
	"noframes",
	"plaintext",
	"listing",
	"frameset",
	"frame",
	"applet",
	"image",
];

const SANITIZE_STYLE_TAGS = new Set([
	"a",
	"blockquote",
	"center",
	"code",
	"details",
	"div",
	"figcaption",
	"figure",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"img",
	"li",
	"ol",
	"p",
	"picture",
	"pre",
	"small",
	"span",
	"sub",
	"summary",
	"sup",
	"table",
	"td",
	"th",
	"ul",
]);

/** Per-tag attribute allowlist. URLs are scheme-checked, dimensions and
 *  spans must be plain integers (or percentages for width/height), alignment
 *  an enum, and inline `style` passes a strict presentational allowlist on
 *  {@link SANITIZE_STYLE_TAGS} — everything else (`on*`, `class`, `id`,
 *  `srcdoc`, unsafe CSS, …) is dropped. */
const SANITIZE_ATTRS: Record<string, string[]> = {
	a: ["href", "title"],
	blockquote: ["cite"],
	details: ["open"],
	div: ["align", "title"],
	h1: ["align"],
	h2: ["align"],
	h3: ["align"],
	h4: ["align"],
	h5: ["align"],
	h6: ["align"],
	img: ["src", "alt", "title", "width", "height", "align"],
	ol: ["start"],
	p: ["align", "title"],
	q: ["cite"],
	source: ["srcset", "media", "type"],
	span: ["align", "title"],
	table: ["align"],
	td: ["align", "colspan", "rowspan", "width", "height", "title"],
	th: ["align", "colspan", "rowspan", "width", "height", "title"],
};

const SAFE_STYLE_PROPS: Record<string, RegExp> = {
	"align-items": /^(?:flex-start|flex-end|start|end|center|baseline|stretch)$/,
	clear: /^(?:left|right|both|none)$/,
	color: /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([\d.,%\s/+-]+\)|[a-z]{3,20})$/,
	"background-color": /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([\d.,%\s/+-]+\)|[a-z]{3,20})$/,
	"border-radius":
		/^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))){0,3}$/,
	"column-gap": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	display: /^(?:inline|inline-block|block|flex|inline-flex)$/,
	"flex-wrap": /^(?:nowrap|wrap|wrap-reverse)$/,
	float: /^(?:left|right|none)$/,
	"font-size": /^(?:\d{1,3}(?:\.\d{1,2})?(?:px|em|rem|%)|small|smaller|medium|large|larger)$/,
	"font-style": /^(?:normal|italic|oblique)$/,
	"font-weight": /^(?:normal|bold|bolder|lighter|[1-9]00)$/,
	gap: /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%)))?$/,
	height: /^(?:auto|0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"justify-content": /^(?:flex-start|flex-end|start|end|center|space-between|space-around|space-evenly)$/,
	"line-height": /^(?:normal|\d{1,3}(?:\.\d{1,2})?(?:px|em|rem|%)?)$/,
	margin:
		/^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))){0,3}$/,
	"margin-top": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-right": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-bottom": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-left": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-inline":
		/^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%)))?$/,
	"margin-inline-start": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-inline-end": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-block":
		/^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%)))?$/,
	"margin-block-start": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"margin-block-end": /^(?:auto|0|-?\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"max-height": /^(?:none|0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"max-width": /^(?:none|0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"min-height": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"min-width": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"object-fit": /^(?:contain|cover|fill|none|scale-down)$/,
	opacity: /^(?:0|1|0?\.\d{1,3})$/,
	padding: /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))){0,3}$/,
	"padding-top": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-right": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-bottom": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-left": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-inline": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%)))?$/,
	"padding-inline-start": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-inline-end": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-block": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))(?:\s+(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%)))?$/,
	"padding-block-start": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"padding-block-end": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"row-gap": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	"text-align": /^(?:left|right|center|justify|start|end)$/,
	"vertical-align":
		/^(?:baseline|sub|super|text-top|text-bottom|middle|top|bottom|-?\d{1,3}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
	width: /^(?:auto|0|\d{1,4}(?:\.\d{1,2})?(?:px|em|rem|%))$/,
};

const UNSAFE_CSS_RE =
	/(?:url\s*\(|expression\s*\(|javascript:|vbscript:|data:|behavior:|@import|-moz-binding|var\s*\(|\\|\/\*|[<>])/i;

function sanitizeInlineStyle(raw: string): string | null {
	if (!raw || UNSAFE_CSS_RE.test(raw)) return null;
	const kept: string[] = [];
	for (const decl of raw.split(";")) {
		const colon = decl.indexOf(":");
		if (colon <= 0) continue;
		const prop = decl.slice(0, colon).trim().toLowerCase();
		const rule = SAFE_STYLE_PROPS[prop];
		if (!rule) continue;
		const value = decl
			.slice(colon + 1)
			.trim()
			.toLowerCase()
			.replace(/\s+/g, " ");
		if (!value || !rule.test(value)) continue;
		kept.push(`${prop}: ${value}`);
	}
	return kept.length > 0 ? kept.join("; ") : null;
}

const UNBROKEN_RUN_LIMIT = 2000;

/** Insert hair-space (`\u200A`) breaks inside unbroken non-whitespace runs longer
 *  than `maxRun` so oversized tokens wrap cleanly without layout freezes.
 *  Skips splitting surrogate pairs and HTML character entities. */
export function breakUnbrokenLongStrings(text: string, maxRun = UNBROKEN_RUN_LIMIT): string {
	if (maxRun <= 0 || text.length <= maxRun) return text;
	let out = "";
	let run = 0;
	let i = 0;
	while (i < text.length) {
		const code = text.charCodeAt(i);
		// Whitespace resets the unbroken run counter.
		if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11) {
			run = 0;
			out += text[i];
			i += 1;
			continue;
		}
		// Keep HTML character entities intact (e.g. `&amp;`, `&#x27;`).
		if (code === 38) {
			const semi = text.indexOf(";", i + 1);
			if (
				semi > i + 1 &&
				semi - i <= 12 &&
				/^&(?:#x[\da-fA-F]+|#\d+|[a-zA-Z][\w]*);$/.test(text.slice(i, semi + 1))
			) {
				const entity = text.slice(i, semi + 1);
				if (run >= maxRun) {
					out += "\u200A";
					run = 0;
				}
				out += entity;
				run += 1;
				i = semi + 1;
				continue;
			}
		}
		const isSurrogatePair = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length;
		const charLen = isSurrogatePair ? 2 : 1;
		if (run >= maxRun) {
			out += "\u200A";
			run = 0;
		}
		out += text.slice(i, i + charLen);
		run += 1;
		i += charLen;
	}
	return out;
}

/** True for external `http(s)` image URLs (excludes localhost, LAN `.local`, `data:`, `blob:`, local paths). */
export function isExternalMarkdownImageUrl(src: string): boolean {
	if (!/^https?:\/\//i.test(src)) return false;
	try {
		const host = new URL(src).hostname.toLowerCase();
		if (
			host === "localhost" ||
			host === "127.0.0.1" ||
			host === "::1" ||
			host === "[::1]" ||
			host.endsWith(".local")
		) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

function safeImageSrc(src: string): string | null {
	const value = unescapeHtml(src).trim();
	if (/^data:image\/(?:png|gif|jpe?g|webp);base64,/i.test(value)) return value;
	const safe = safeHref(value);
	if (safe === null || /^mailto:/i.test(safe)) return null;
	return safe;
}

function cleanSrcset(value: string): string | null {
	const parts: string[] = [];
	for (const candidate of value.split(",")) {
		const bits = candidate.trim().split(/\s+/).filter(Boolean);
		const url = bits[0] ? safeImageSrc(bits[0]) : null;
		if (url) parts.push([url, ...bits.slice(1)].join(" "));
	}
	return parts.length > 0 ? parts.join(", ") : null;
}

function sanitizeAttrs(tag: string, rawAttrs: string): string {
	const allowed = SANITIZE_ATTRS[tag];
	const allowStyle = SANITIZE_STYLE_TAGS.has(tag);
	if (!allowed && !allowStyle) return "";
	let out = "";
	for (const match of rawAttrs.matchAll(/([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g)) {
		const name = (match[1] ?? "").toLowerCase();
		if (name === "style") {
			if (!allowStyle) continue;
			const value = unescapeHtml(match[2] ?? match[3] ?? match[4] ?? "");
			const safeStyle = sanitizeInlineStyle(value);
			if (safeStyle) out += ` style="${escapeHtml(safeStyle)}"`;
			continue;
		}
		if (!allowed?.includes(name)) continue;
		const value = unescapeHtml(match[2] ?? match[3] ?? match[4] ?? "");
		if (name === "href" || name === "cite") {
			const safe = safeHref(value);
			if (safe === null) continue;
			out += ` ${name}="${escapeHtml(safe)}"`;
		} else if (name === "src") {
			const safe = safeImageSrc(value);
			if (safe === null) continue;
			out += ` src="${escapeHtml(safe)}"`;
		} else if (name === "srcset") {
			const safe = cleanSrcset(value);
			if (safe === null) continue;
			out += ` srcset="${escapeHtml(safe)}"`;
		} else if (name === "width" || name === "height") {
			if (/^\d{1,5}%?$/.test(value.trim())) out += ` ${name}="${value.trim()}"`;
		} else if (name === "colspan" || name === "rowspan" || name === "start") {
			if (/^\d{1,5}$/.test(value.trim())) out += ` ${name}="${value.trim()}"`;
		} else if (name === "align") {
			if (/^(left|right|center)$/i.test(value.trim())) out += ` align="${value.trim().toLowerCase()}"`;
		} else if (name === "open") {
			out += " open";
		} else {
			out += ` ${name}="${escapeHtml(value)}"`;
		}
	}
	if (tag === "a" && out.includes(" href=")) out += ` target="_blank" rel="noopener"`;
	if (tag === "img" && out.includes(" src=")) out += ` loading="lazy" decoding="async"`;
	return out;
}

/**
 * Sanitize a raw HTML fragment for surfaces that opted into it (GitHub
 * issue/PR bodies and plugin/skill READMEs): allowlisted tags/attributes and
 * safe presentational inline CSS survive with scheme-checked URLs; dangerous
 * content, event handlers, and unsafe CSS are dropped. DOM-free string
 * processing — the parse also runs server-side and in tests, and marked hands
 * us one fragment at a time.
 */
export function sanitizeHtmlFragment(raw: string): string {
	let out = raw.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
	for (const tag of SANITIZE_DROP_CONTENT) {
		out = out.replace(new RegExp(`<${tag}\\b[^>]*>(?:[\\s\\S]*?</${tag}\\s*>)?`, "gi"), "");
	}
	return out.replace(/<\/?([a-zA-Z][\w-]*)((?:\s[^<>]*)?)\/?>/g, (whole, nameRaw: string, attrsRaw: string) => {
		const tag = nameRaw.toLowerCase();
		if (!SANITIZE_TAGS.has(tag)) return "";
		if (whole.startsWith("</")) return `</${tag}>`;
		return `<${tag}${sanitizeAttrs(tag, attrsRaw ?? "")}>`;
	});
}

/**
 * How the ui fences in the next parse read. marked's renderer is shared by
 * every message, so the flags travel beside the synchronous parse rather than
 * through the renderer API; {@link parseMarkdown} restores them even when
 * parsing throws. `settled` asks whether diagnostics may appear; `repair` says
 * whether this surface is the assistant's answer at all.
 */
let uiFenceSettled = true;
let uiFenceRepair = true;

/** Whether the surface being parsed opted into sanitized raw HTML (GitHub
 *  issue/PR bodies). Chat keeps the escaped default: model output is not a
 *  document it can be trusted to hand-author markup in. */
let allowRawHtml = false;

/** Drop-content element the parse is currently inside (`script`, `style`, …):
 *  marked delivers its contents as separate text tokens, so the tags alone
 *  being dropped would leave the script/style text visible. Reset per parse. */
let dropContentTag: string | null = null;

const md = new Marked({
	gfm: true,
	extensions: mathExtensions,
	renderer: {
		// A table is handed to its React block instead of being serialized: the
		// block owns `<table>`/`<tr>`/`<td>`, so a stream tick cannot tear a
		// finished table down (and reset its scroll position). Cells keep only
		// their inline markup — that is the one `innerHTML` inside a cell.
		table(this: Renderer, token) {
			// `text` is what CSV and the clipboard carry, so it holds the cell's
			// content without its inline markup (`**x**` copies as `x`); `html` is
			// what the cell renders. The plain form is derived without a DOM: this
			// runs during parse, which also happens on the server and in tests.
			const cell = (value: Tokens.TableCell): MarkdownTableCellPayload => {
				const html = this.parser.parseInline(value.tokens).trim();
				return { text: plainTextOf(html), html };
			};
			const payload = {
				align: token.align,
				header: token.header.map(cell),
				rows: token.rows.map(row => row.map(cell)),
			};
			const hash = fnv1a(JSON.stringify(payload)).toString(36);
			rememberTableBlock(hash, payload);
			return `<div data-table-block="${hash}"></div>`;
		},
		// Raw HTML tokens (block + inline both arrive here) are escaped, never emitted.
		// `<advisory>` blocks (the advisor tool's note format) become styled
		// aside cards instead: severity drives the accent, the advisor name
		// labels the card, and the guidance note ("weigh, don't blindly obey")
		// shows as a muted caption.
		html({ text }) {
			if (dropContentTag) {
				if (new RegExp(`</${dropContentTag}\\s*>`, "i").test(text)) dropContentTag = null;
				return "";
			}
			if (/^\s*<advisory\b/i.test(text)) {
				const out: string[] = [];
				for (const m of text.matchAll(/<advisory\b([^>]*)>([\s\S]*?)<\/advisory>/gi)) {
					const attrs = m[1] ?? "";
					const severity = /severity="([^"]+)"/i.exec(attrs)?.[1] ?? "nit";
					const advisor = /advisor="([^"]+)"/i.exec(attrs)?.[1] ?? "";
					const note = escapeHtml(unescapeHtml((m[2] ?? "").trim()));
					const sev = (/^(blocker|concern|nit)$/.test(severity) ? severity : "nit") as
						"blocker" | "concern" | "nit";
					out.push(
						`<aside class="tr-advisory tr-advisory--${sev}">` +
							`<div class="tr-advisory-head">` +
							`<span class="tr-advisory-tag">${t("general.advisor")}</span>` +
							(advisor ? `<span class="tr-advisory-name">${escapeHtml(advisor)}</span>` : "") +
							`<span class="tr-advisory-sev">${t(ADVISORY_SEV_KEY[sev] ?? sev)}</span>` +
							`</div>` +
							`<div class="tr-advisory-note">${note}</div>` +
							`</aside>`,
					);
				}
				if (out.length > 0) return out.join("\n");
			}
			// Controlled interactive cards (allowlisted tags/attributes + validated `app://`/`file://` URIs).
			if (/^\s*<(?:action-card|plugin-card)\b/i.test(text)) {
				const cards: string[] = [];
				const cardRe = /<(action-card|plugin-card)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/gi;
				let matchedAny = false;
				for (const m of text.matchAll(cardRe)) {
					matchedAny = true;
					const tagName = (m[1] ?? "").toLowerCase();
					const rendered =
						tagName === "action-card"
							? renderActionCardHtml(m[2] ?? "", m[3] ?? "")
							: renderPluginCardHtml(m[2] ?? "", m[3] ?? "");
					if (rendered) cards.push(rendered);
					else cards.push(escapeHtml(unescapeHtml(m[0])));
				}
				if (matchedAny) return cards.join("\n");
				// Unclosed streaming tag: emit escaped text rather than corrupt DOM.
				return escapeHtml(unescapeHtml(text));
			}
			const cleaned = allowRawHtml
				? text.replace(/<\/?(?:advisory|text)\b(?:\s[^>]*)?\s*\/?>/gi, "")
				: text.replace(/<\/?(?:advisory|span|text)\b(?:\s[^>]*)?\s*\/?>/gi, "");
			if (cleaned === "") return "";
			if (allowRawHtml) {
				// A lone opener (inline tokens arrive one tag at a time): its
				// contents follow as text tokens — enter drop mode so they are
				// swallowed too, until the matching closer.
				const opener =
					/<(script|style|iframe|object|embed|form|title|textarea|noscript|template|svg|math)\b[^>]*>/i.exec(
						cleaned,
					);
				if (
					opener &&
					!new RegExp(`</${opener[1]}\\s*>`, "i").test(cleaned.slice(opener.index + opener[0].length))
				) {
					dropContentTag = opener[1].toLowerCase();
				}
				return sanitizeHtmlFragment(cleaned);
			}
			return escapeHtml(unescapeHtml(cleaned));
		},
		text({ text }) {
			return dropContentTag ? "" : breakUnbrokenLongStrings(text);
		},
		image({ href, title, text }) {
			const safe = safeImageSrc(href ?? "");
			if (safe === null) return escapeHtml(text ?? "");
			const alt = text ?? "";
			const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
			if (isMobileSurface() && isExternalMarkdownImageUrl(safe)) {
				const aria = escapeHtml(t("tools.mdExternalImageAlt", { alt: alt || safe }));
				const cta = escapeHtml(t("tools.mdExternalImageLoad"));
				const altSpan = alt ? `<span class="tr-md-ext-img-alt">${escapeHtml(alt)}</span>` : "";
				return `<button type="button" class="tr-md-ext-img" data-ext-img-src="${escapeHtml(safe)}" data-ext-img-alt="${escapeHtml(alt)}"${titleAttr} aria-label="${aria}"><span class="tr-md-ext-img-cta">${cta}</span>${altSpan}</button>`;
			}
			return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}"${titleAttr} loading="lazy" decoding="async" />`;
		},
		// GitHub alert blockquotes (`> [!NOTE]` / `[!TIP]` / `[!IMPORTANT]` /
		// `[!WARNING]` / `[!CAUTION]`): consume the marker line (and any leading
		// `<br>` emitted by `breaks: true`) and render a semantic tinted callout
		// card with its matching Lucide icon and localized label.
		blockquote({ tokens }) {
			const first = tokens?.[0];
			if (first?.type === "paragraph") {
				const html = this.parser.parseInline(first.tokens ?? []);
				const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*<br\s*\/?>\s*|\s*)/i.exec(html);
				if (match) {
					const kind = (match[1] ?? "note").toLowerCase() as GithubAlertKind;
					const iconSvg = ALERT_ICON_SVG[kind];
					const title = githubAlertLabel(kind, getLocaleSnapshot());
					const rest = html.slice(match[0].length);
					const lead = rest.trim() ? `<p>${rest}</p>` : "";
					const body = this.parser.parse(tokens.slice(1));
					return (
						`<div class="tr-md-alert tr-md-alert--${kind}" data-alert-kind="${kind}">` +
						`<p class="tr-md-alert-title"><span class="tr-md-alert-icon" aria-hidden="true">${iconSvg}</span><span>${escapeHtml(title)}</span></p>` +
						`${lead}${body}</div>\n`
					);
				}
			}
			const body = this.parser.parse(tokens);
			return `<blockquote>\n${body}</blockquote>\n`;
		},
		link({ href, title, tokens }) {
			const inner = this.parser.parseInline(tokens);
			const url = href ?? "";
			// Controlled client UI deep links (`app://...` and validated `file://...#L10-L20`).
			const deepLink = deepLinkRegistry.parse(url);
			if (deepLink) {
				if (deepLink.kind === "file") {
					const path = deepLink.params.path ?? "";
					const lineAttr = deepLink.params.line ? ` data-open-line="${deepLink.params.line}"` : "";
					const endAttr = deepLink.params.endLine ? ` data-open-end-line="${deepLink.params.endLine}"` : "";
					const badge = fileTypeBadge(path, path.endsWith("/") || path.endsWith("\\"));
					const badgeAttr = badge
						? ` data-file-kind="${badge.kind}"${
								badge.icon
									? ` data-file-icon="${badge.icon}"`
									: badge.glyph
										? ` data-file-glyph="${escapeHtml(badge.glyph)}"`
										: ""
							}`
						: "";
					return `<span class="tr-path" data-open-path="${escapeHtml(path)}"${lineAttr}${endAttr}${badgeAttr}>${inner}</span>`;
				}
				return renderDeepLinkChipHtml(deepLink.normalized, inner, deepLink.kind);
			}
			// Local file paths (`[x](/abs/path.ts)`, `./rel`, `~/`)
			// become clickable spans that open in the host preview panel / default app.
			if (isLocalFilePath(url)) {
				const parsed = parseFileTarget(url);
				const path = parsed?.path ?? (url.startsWith("file://") ? url.slice("file://".length) : url);
				const lineAttr = parsed?.line ? ` data-open-line="${parsed.line}"` : "";
				const endAttr = parsed?.endLine ? ` data-open-end-line="${parsed.endLine}"` : "";
				const badge = fileTypeBadge(path, parsed?.isDir ?? (path.endsWith("/") || path.endsWith("\\")));
				const badgeAttr = badge
					? ` data-file-kind="${badge.kind}"${
							badge.icon
								? ` data-file-icon="${badge.icon}"`
								: badge.glyph
									? ` data-file-glyph="${escapeHtml(badge.glyph)}"`
									: ""
						}`
					: "";
				return `<span class="tr-path" data-open-path="${escapeHtml(path)}"${lineAttr}${endAttr}${badgeAttr}>${inner}</span>`;
			}
			const safe = safeHref(url);
			if (safe === null) return inner;
			const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
			return `<a href="${escapeHtml(safe)}"${titleAttr} target="_blank" rel="noopener">${inner}</a>`;
		},
		// Standalone http(s) URLs in inline backticks become clickable without
		// emitting nested `<a>` markup (a codespan may sit inside a Markdown link).
		codespan({ text }) {
			const trimmed = text.trim();
			if (/^https?:\/\/\S+$/i.test(trimmed)) {
				const safe = safeHref(trimmed);
				if (safe !== null) {
					try {
						const parsed = new URL(safe);
						if (parsed.protocol === "http:" || parsed.protocol === "https:") {
							const escapedUrl = escapeHtml(safe);
							return `<code class="tr-code-url" data-open-url="${escapedUrl}" role="link" tabindex="0" title="${escapedUrl}">${escapeHtml(text)}</code>`;
						}
					} catch {
						// Malformed URL — keep plain inline code.
					}
				}
			}
			return `<code>${escapeHtml(text)}</code>`;
		},
		// Fenced code blocks: wrap each line in a .tr-code-line span so the
		// appearance setting can number lines via CSS counters (numbers off by
		// default — spans are inline and render exactly like plain text). The
		// data-hl-hash lets the async highlighter (desktop only) swap the
		// plain body for tree-sitter spans; peers leave it plain. Mermaid
		// fences short-circuit to the diagram renderer (svg/ascii per the
		// chat setting) and never reach the highlighter.
		code({ text, lang, escaped }) {
			const l = (lang ?? "").trim().toLowerCase();
			if (l === "carousel") {
				const slides = splitCarouselSlides(text);
				if (slides.length > 0) {
					const hash = fnv1a(`carousel:${text}`).toString(36);
					rememberCarouselBlock(hash, slides);
					return `<div data-carousel-block="${hash}"></div>`;
				}
			}
			if (l === "mermaid" || l === "mmd") {
				return emitDiagramBlock(text, mermaidMode());
			}
			// Declarative UI block: data and structure the reply should show
			// rather than describe. Rendered from JSON Lines so a fence still
			// streaming draws its finished lines.
			if (isUiBlockLanguage(l)) {
				return renderUiBlockFence(text, { settled: uiFenceSettled, repair: uiFenceRepair });
			}
			// The fence is handed to its React block: the block owns the header and
			// `<pre><code>`, so a stream tick cannot rebuild a finished block (and
			// re-run its highlight). The raw source travels by hash, like the table.
			const hash = fnv1a(text).toString(36);
			cacheSet(highlightSource, hash, { code: text, lang: lang || undefined });
			rememberCodeBlock(hash, { code: text, lang: l, label: codeLangLabel(l) });
			return `<div data-code-block="${hash}"></div>`;
		},
	},
	breaks: true,
});

/**
 * FNV-1a (32-bit) — cheap stable identity for code-block text. Serves as the
 * cache key for async highlights: streaming re-renders of the same block
 * (identical text) hit the cache instead of re-invoking the bridge.
 */
function fnv1a(s: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		hash ^= s.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/**
 * Parsed table payloads, keyed by content hash.
 *
 * The renderer hands a table to its React block through a placeholder div
 * (`data-table-block`), and this map is how the block gets its cells back: the
 * renderer's output is one HTML string, so the only thing that can travel with
 * it is a hash. Entries are bounded — a long streaming reply would otherwise
 * keep every intermediate version of a table alive.
 */
const tableBlocks = new Map<string, MarkdownTablePayload>();
const TABLE_BLOCKS_LIMIT = 200;

const NL = String.fromCharCode(10);

/** Text content of inline HTML, without a DOM: tags are dropped, entities
 *  decoded, and `<br>` keeps a line break. This is the clipboard/CSV form of a
 *  table cell, so it must not carry the markup the cell renders. */
export function plainTextOf(html: string): string {
	return html
		.replace(/<br\s*\/?>/gi, NL)
		.replace(/<[^>]*>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.trim();
}

/** Parsed code-fence payloads by content hash (the pipeline's lookup for a block). */
const codeBlocks = new Map<string, { code: string; lang: string; label: string }>();
const CODE_BLOCKS_LIMIT = TABLE_BLOCKS_LIMIT;

/** A code fence's source by content hash (the pipeline's lookup for a block). */
export function markdownCodeBlock(hash: string): { code: string; lang: string; label: string } | undefined {
	return codeBlocks.get(hash);
}

function rememberCodeBlock(hash: string, payload: { code: string; lang: string; label: string }): void {
	codeBlocks.set(hash, payload);
	if (codeBlocks.size <= CODE_BLOCKS_LIMIT) return;
	const overflow = codeBlocks.size - CODE_BLOCKS_LIMIT;
	const iterator = codeBlocks.keys();
	for (let i = 0; i < overflow; i++) {
		const key = iterator.next().value;
		if (key !== undefined) codeBlocks.delete(key);
	}
}

/** A parsed table payload by content hash (the pipeline's lookup for a block). */
function rememberTableBlock(hash: string, payload: MarkdownTablePayload): void {
	tableBlocks.set(hash, payload);
	if (tableBlocks.size <= TABLE_BLOCKS_LIMIT) return;
	const overflow = tableBlocks.size - TABLE_BLOCKS_LIMIT;
	const iterator = tableBlocks.keys();
	for (let i = 0; i < overflow; i++) {
		const key = iterator.next().value;
		if (key !== undefined) tableBlocks.delete(key);
	}
}

/** Parsed carousel payloads by content hash (the pipeline's lookup for a carousel block). */
const carouselBlocks = new Map<string, readonly string[]>();
const CAROUSEL_BLOCKS_LIMIT = TABLE_BLOCKS_LIMIT;

/** A carousel fence's split slide markdown strings by content hash. */
export function markdownCarouselBlock(hash: string): readonly string[] | undefined {
	return carouselBlocks.get(hash);
}

function rememberCarouselBlock(hash: string, slides: readonly string[]): void {
	carouselBlocks.set(hash, slides);
	if (carouselBlocks.size <= CAROUSEL_BLOCKS_LIMIT) return;
	const overflow = carouselBlocks.size - CAROUSEL_BLOCKS_LIMIT;
	const iterator = carouselBlocks.keys();
	for (let i = 0; i < overflow; i++) {
		const key = iterator.next().value;
		if (key !== undefined) carouselBlocks.delete(key);
	}
}

/**
 * True when `s` has no open code fence (``` / ```` / ~~~) or block math ($$)
 * at its end. Tracks opening fence character and run length so a 4-backtick
 * `carousel` fence containing nested 3-backtick code blocks stays balanced.
 */
function fencesBalanced(s: string): boolean {
	const state = emptyFenceMarkerState();
	advanceFenceMarkers(state, s, s.length);
	return fenceMarkerStateBalanced(state);
}

/**
 * Bridge between the rendered HTML and the block registry.
 *
 * The renderer only leaves a hash behind (its output is one string); the parsed
 * cells live in `tableBlocks`. Reading the payload here, at render time, is why
 * the lookup is not in the block: a block receives props, and the map is the
 * pipeline's, not the component's.
 */
type ChatTypingEffect = "typewriter" | "burst" | "shimmer" | "glitch" | "flip" | "ink";

function readChatTypingEffect(): ChatTypingEffect {
	if (typeof document === "undefined") return "typewriter";
	try {
		const v = localStorage.getItem("musepi-gui-chat-effect");
		return v === "burst" || v === "shimmer" || v === "glitch" || v === "flip" || v === "ink" ? v : "typewriter";
	} catch {
		return "typewriter";
	}
}

let cachedTypingEffect: ChatTypingEffect | null = null;
const typingEffectListeners = new Set<() => void>();
let typingEffectBound = false;

function notifyTypingEffectListeners(key: string | null | undefined): void {
	if (key && key !== "musepi-gui-chat-effect") return;
	cachedTypingEffect = readChatTypingEffect();
	for (const listener of typingEffectListeners) listener();
}

function subscribeChatTypingEffect(listener: () => void): () => void {
	if (!typingEffectBound && typeof window !== "undefined") {
		typingEffectBound = true;
		window.addEventListener("storage", event => notifyTypingEffectListeners(event.key));
		window.addEventListener("musepi-chat-pref-changed", event =>
			notifyTypingEffectListeners((event as CustomEvent<{ key?: string }>).detail?.key),
		);
	}
	typingEffectListeners.add(listener);
	return () => {
		typingEffectListeners.delete(listener);
	};
}

function getChatTypingEffectSnapshot(): ChatTypingEffect {
	if (cachedTypingEffect === null) cachedTypingEffect = readChatTypingEffect();
	return cachedTypingEffect;
}

function TableFragment({ hash, labels }: { hash: string; labels: MarkdownBlockLabels }): ReactNode {
	const payload = tableBlocks.get(hash);
	const def = markdownBlockDef("table");
	const Block = def?.Component;
	if (!payload || !Block) return null;
	// The flight and the motion check come from the host: the one-take tokens
	// are the app's, and a block package must not own them.
	return (
		<Block
			source=""
			table={payload}
			hash={hash}
			html={null}
			streaming={false}
			labels={labels}
			fly={flyFrame}
			motionDisabled={motionDisabled}
		/>
	);
}

/** A display formula's block: the marker travels in the string, the formula is
 *  re-rendered by its component (KaTeX markup → React nodes), so its scroll box
 *  and copy control are React's and survive a re-render. */
function MathFragment({ hash, labels }: { hash: string; labels: MarkdownBlockLabels }): ReactNode {
	const latex = displayMathSource(hash);
	const Block = markdownBlockDef("math")?.Component;
	const [katexTick, setKatexTick] = useState(0);
	useEffect(() => {
		if (isKatexReady()) return;
		let cancelled = false;
		void preloadKatex().then(() => {
			if (!cancelled) setKatexTick(tick => tick + 1);
		});
		return () => {
			cancelled = true;
		};
	}, []);
	const rendered = useMemo(
		() => (latex !== undefined ? renderDisplayHtml(latex) : ""),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[latex, katexTick],
	);
	if (latex === undefined || !Block) return null;
	return (
		<Block
			source={latex}
			html={null}
			hash={hash}
			streaming={false}
			labels={labels}
			rendered={rendered}
			latex={latex}
		/>
	);
}

/** A diagram's block: the stored source plus the renderers it needs. The
 *  block awaits the async render itself, so no observer watches the DOM for
 *  placeholders any more. */
function DiagramFragment({ hash, labels }: { hash: string; labels: MarkdownBlockLabels }): ReactNode {
	const stored = diagramBlockSource(hash);
	const Block = markdownBlockDef("diagram")?.Component;
	const diagramResult = useMemo(() => {
		if (!stored) return null;
		const ascii = stored.mode === "ascii" ? renderDiagramAscii(stored.source) : null;
		const sync = stored.mode === "ascii" ? { svg: null, usable: false } : renderDiagramSync(stored.source);
		return {
			svg: ascii ?? sync.svg,
			usable: ascii !== null || sync.usable,
		};
	}, [stored?.mode, stored?.source]);
	if (!stored || !Block || !diagramResult) return null;
	return (
		<Block
			source={stored.source}
			html={null}
			hash={hash}
			streaming={false}
			labels={labels}
			diagram={stored.source}
			svg={diagramResult.svg}
			usable={diagramResult.usable}
			renderAsync={renderMermaidAsyncHtml}
			fallback={mermaidFallbackHtml}
			fly={flyFrame}
			motionDisabled={motionDisabled}
		/>
	);
}

/** A code fence's block: its source comes from the pipeline's store, its
 *  highlight from the host (the desktop renderer owns tree-sitter). */
function CodeFragment({
	hash,
	labels,
	highlighted,
}: {
	hash: string;
	labels: MarkdownBlockLabels;
	highlighted: string | null;
}): ReactNode {
	const payload = markdownCodeBlock(hash);
	const Block = markdownBlockDef("code")?.Component;
	if (!payload || !Block) return null;
	return (
		<Block
			source={payload.code}
			html={null}
			hash={hash}
			streaming={false}
			labels={labels}
			code={payload.code}
			lang={payload.lang}
			label={payload.label}
			highlighted={highlighted}
		/>
	);
}

/** A fenced `carousel` block: renders slides via MarkdownCarousel using the
 *  same Markdown pipeline (supporting images, code blocks, tables, alerts, and lightbox). */
function CarouselFragment({
	hash,
	basePath,
	allowHtml,
	onImagePreview,
	onOpenBot,
}: {
	hash: string;
	basePath?: string;
	allowHtml: boolean;
	onImagePreview?: (img: HTMLImageElement) => void;
	onOpenBot?: (botName: string) => void;
}): ReactNode {
	const slides = markdownCarouselBlock(hash);
	if (!slides || slides.length === 0) return null;
	return (
		<MarkdownCarousel
			slides={slides}
			onImagePreview={onImagePreview}
			renderSlide={slide => (
				<Markdown
					text={slide}
					basePath={basePath}
					allowHtml={allowHtml}
					repair="off"
					onImagePreview={onImagePreview}
					onOpenBot={onOpenBot}
				/>
			)}
		/>
	);
}

/** One run of the rendered HTML, or one block handed to its React component. */
export type MessageFragment =
	| { kind: "html"; html: string }
	| { kind: "table"; hash: string }
	| { kind: "code"; hash: string }
	| { kind: "diagram"; hash: string }
	| { kind: "math"; hash: string }
	| { kind: "carousel"; hash: string };

/**
 * Split the rendered HTML at the block placeholders the renderer emits.
 *
 * Everything else stays one `innerHTML` blob; tables, code fences, diagrams,
 * display math, and carousels become React blocks of their own, which keeps
 * interactive state and scroll position alive across stream ticks.
 */
export function splitTableFragments(html: string): MessageFragment[] {
	const fragments: MessageFragment[] = [];
	// A math marker is a bare, empty span: the formula's markup is rendered by
	// its block, never carried through the string.
	const pattern =
		/<div data-(table|code|diagram|carousel)-block="([^"]+)"><\/div>|<span data-math-block="([^"]+)"><\/span>/g;
	let cursor = 0;
	let match: RegExpExecArray | null = pattern.exec(html);
	while (match !== null) {
		if (match.index > cursor) fragments.push({ kind: "html", html: html.slice(cursor, match.index) });
		if (match[3] !== undefined) {
			fragments.push({ kind: "math", hash: match[3] });
		} else {
			const hash = match[2] ?? "";
			const kind =
				match[1] === "code"
					? "code"
					: match[1] === "diagram"
						? "diagram"
						: match[1] === "carousel"
							? "carousel"
							: "table";
			fragments.push({ kind, hash } as MessageFragment);
		}
		cursor = match.index + match[0].length;
		match = pattern.exec(html);
	}
	if (cursor < html.length) fragments.push({ kind: "html", html: html.slice(cursor) });
	return fragments;
}

/**
 * Incremental streaming-markdown cache: `blocks` are frozen boundary-bounded
 * chunks; a later append reuses everything before the cut verbatim.
 *
 * STRONG boundaries are blank lines ("\n\n") — block structure is stable, so
 * a strong block's html is reusable on settle. WEAK boundaries are a single
 * "\n" whose inline markers are all closed (see {@link streamingBoundaryAt}):
 * they let markdown take shape on prose with no blank lines (the common
 * Chinese-model case) instead of staying raw text the whole stream, but a
 * soft-wrapped paragraph renders as two `<p>`s while streaming — settle
 * re-parses past the last STRONG boundary so the final layout matches a
 * reload, never permanently split.
 */
export interface StreamingRenderState {
	text: string;
	blocks: Array<{ start: number; end: number; html: string; weak?: boolean }>;
	/** Code-unit offset where the plain-text tail begins in `text`. */
	tailStart: number;
	/** Whether ui fences were parsed as belonging to a settled reply. A cached
	 *  quiet fence cannot be reused once the reply settles, because its HTML
	 *  has no diagnostics yet. */
	uiSettled: boolean;
	/** Whether that surface publishes diagnostics at all (see `Markdown`'s
	 *  `repair`); a cached reply body must not be reused on a silent surface. */
	uiRepair: boolean;
	/** Whether raw HTML was sanitized-and-emitted rather than escaped; cached
	 *  blocks must not cross surfaces with different HTML contracts. */
	allowHtml?: boolean;
	/** Where the boundary scan last stopped, and the inline-marker state at that
	 *  point. Both grow monotonically with `text`, so the next append resumes
	 *  instead of rescanning the tail from `tailStart`.
	 *
	 *  Without this every token re-walked the whole tail: `streamingBoundaryAt`
	 *  re-checks fence and inline balance by scanning `text.slice(0, i)` for each
	 *  newline, so a tail with N lines cost O(N²) per append. Measured during
	 *  streaming on a device, a single commit spent ~41ms of script time. */
	scannedTo?: number;
	markers?: InlineMarkerState;
	fences?: FenceMarkerState;
	/** Joined HTML of `blocks`, reused so an append concatenates only newly
	 *  promoted blocks instead of mapping the whole frozen head. */
	html?: string;
}

/** Are emphasis, links, inline code and autolinks closed before `s` ends?
 *  When yes, a single "\n" in `s` is a safe streaming cut: parse(prefix) +
 *  parse(rest) matches parse(whole) except for soft-wrapped paragraphs (which
 *  settle merges back). Conservative by design — a stray marker just keeps
 *  the region in the plain-text tail one more line.
 *
 *  Emphasis uses a run stack: consecutive `*`/`_` are one marker, and a
 *  same-length run closes the open one. CommonMark's real pairing rules are
 *  context-sensitive (`**a*b**` is valid), so the stack is an approximation
 *  that errs toward "unbalanced" — which only delays a weak cut, never
 *  mis-parses. Backtick runs count as code spans because those CAN span a
 *  newline; an open one must block the cut. */
/** Everything `inlineMarkersBalanced` tracks, so a growing tail can continue
 *  from where the last scan stopped instead of re-reading its whole prefix. */
export interface InlineMarkerState {
	ticks: number;
	run: number;
	runStack: number[];
	brackets: number;
	parens: number;
	angle: number;
	/** Offset already consumed. */
	at: number;
}

export function emptyInlineMarkerState(): InlineMarkerState {
	return { ticks: 0, run: 0, runStack: [], brackets: 0, parens: 0, angle: 0, at: 0 };
}

/** True when `state` currently reads as balanced. */
export function inlineMarkerStateBalanced(state: InlineMarkerState): boolean {
	return (
		state.runStack.length === 0 &&
		state.brackets === 0 &&
		state.parens === 0 &&
		state.angle === 0 &&
		state.ticks % 2 === 0
	);
}

/** Advance `state` over `s` from `state.at` up to `end` (default: `s.length`).
 *  Mutates and returns it. Never rewinds: a shorter `end` is a no-op. */
export function advanceInlineMarkers(state: InlineMarkerState, s: string, end: number = s.length): InlineMarkerState {
	const closeRun = (): void => {
		if (state.run === 0) return;
		const top = state.runStack[state.runStack.length - 1];
		if (top === state.run) state.runStack.pop();
		else state.runStack.push(state.run);
		state.run = 0;
	};
	const limit = Math.min(end, s.length);
	if (state.at >= limit) return state;
	for (let i = state.at; i < limit; i++) {
		const c = s[i];
		if (c === "\\") {
			i++;
			continue;
		}
		switch (c) {
			case "`":
				state.ticks++;
				continue;
			case "*":
			case "_":
				state.run++;
				continue;
			case "[":
				state.brackets++;
				continue;
			case "]":
				state.brackets--;
				continue;
			case "(":
				state.parens++;
				continue;
			case ")":
				state.parens--;
				continue;
			case "<":
				state.angle++;
				continue;
			case ">":
				state.angle--;
				continue;
			default:
				closeRun();
		}
	}
	state.at = limit;
	closeRun();
	return state;
}

/** Fence/math balance of a growing prefix. `code`/`math` are 0 or 1. */
export interface FenceMarkerState {
	code: number;
	math: number;
	at: number;
	fenceChar?: "`" | "~" | null;
	fenceLen?: number;
	openingRunEnd?: number;
}

export function emptyFenceMarkerState(): FenceMarkerState {
	return { code: 0, math: 0, at: 0, fenceChar: null, fenceLen: 0, openingRunEnd: -1 };
}

export function fenceMarkerStateBalanced(state: FenceMarkerState): boolean {
	return state.code === 0 && state.math === 0;
}

/** Advance fence/math toggles from `state.at` up to `end`. Never rewinds past
 *  a completed toggle. An incomplete opener at the scan edge (` `` `, `~`,
 *  `$`) is left unconsumed so the next append can still form the fence.
 *  Tracks opening fence char and length so 4+ backtick fences (e.g. `carousel`)
 *  are not closed prematurely by nested 3-backtick code fences. */
export function advanceFenceMarkers(state: FenceMarkerState, s: string, end: number = s.length): FenceMarkerState {
	const limit = Math.min(end, s.length);
	if (state.at >= limit) return state;
	let i = state.at;
	while (i < limit) {
		const c = s[i];
		if (state.code === 1 && state.fenceChar === c && state.openingRunEnd === i) {
			state.fenceLen = (state.fenceLen ?? 3) + 1;
			state.openingRunEnd = i + 1;
			i += 1;
			continue;
		}
		if (c === "`" || c === "~") {
			let run = 1;
			while (i + run < limit && s[i + run] === c) run += 1;
			if (state.code === 0) {
				if (run < 3 && i + run >= limit) {
					state.at = i;
					return state;
				}
				if (run >= 3) {
					state.code = 1;
					state.fenceChar = c;
					state.fenceLen = run;
					state.openingRunEnd = i + run;
					i += run;
					continue;
				}
			} else if (state.fenceChar === c) {
				const need = state.fenceLen ?? 3;
				if (run < need && i + run >= limit) {
					state.at = i;
					return state;
				}
				if (run >= need) {
					state.code = 0;
					state.fenceChar = null;
					state.fenceLen = 0;
					state.openingRunEnd = -1;
					i += run;
					continue;
				}
			}
			i += run;
			continue;
		} else if (c === "$") {
			if (i + 1 >= limit) {
				state.at = i;
				return state;
			}
			if (s[i + 1] === "$") {
				state.math = state.math === 0 ? 1 : 0;
				i += 2;
				continue;
			}
		}
		i += 1;
	}
	state.at = limit;
	return state;
}

export function inlineMarkersBalanced(s: string): boolean {
	let ticks = 0;
	let run = 0;
	const runStack: number[] = [];
	let brackets = 0;
	let parens = 0;
	let angle = 0;
	const closeRun = (): void => {
		if (run === 0) return;
		const top = runStack[runStack.length - 1];
		if (top === run) runStack.pop();
		else runStack.push(run);
		run = 0;
	};
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "\\") {
			i++; // escaped char carries no marker
			continue;
		}
		switch (c) {
			case "`":
				ticks++;
				continue;
			case "*":
			case "_":
				run++;
				continue;
			case "[":
				brackets++;
				continue;
			case "]":
				brackets--;
				continue;
			case "(":
				parens++;
				continue;
			case ")":
				parens--;
				continue;
			case "<":
				angle++;
				continue;
			case ">":
				angle--;
				continue;
			default:
				closeRun();
		}
	}
	closeRun();
	return ticks % 2 === 0 && runStack.length === 0 && brackets === 0 && parens === 0 && angle === 0;
}

/** A streaming cut at the "\n" ending at index `i`. A blank line is a strong
 *  (block) boundary; a lone "\n" is a weak one, allowed only when fences are
 *  balanced and inline markers are closed so the split cannot break emphasis,
 *  a link, or an open code span. Returns the end offset of the block (the cut
 *  itself is included) or null when the position is not a cut. */
const NEWLINE = String.fromCharCode(10);

function streamingBoundaryAt(
	text: string,
	i: number,
	markers?: InlineMarkerState,
	fences?: FenceMarkerState,
): { end: number; weak: boolean } | null {
	if (text[i] !== NEWLINE) return null;
	if (text[i + 1] === NEWLINE) {
		if (fences ? !fenceMarkerStateBalanced(fences) : !fencesBalanced(text.slice(0, i + 2))) return null;
		return { end: i + 2, weak: false };
	}
	const prefix = text.slice(0, i + 1);
	if (fences ? !fenceMarkerStateBalanced(fences) : !fencesBalanced(prefix)) return null;
	// A caller scanning a growing tail passes the state it already advanced, so
	// the inline-balance question is an O(1) read rather than a rescan of the
	// whole prefix.
	if (markers ? !inlineMarkerStateBalanced(markers) : !inlineMarkersBalanced(prefix)) return null;
	return { end: i + 1, weak: true };
}

/** Promote every newly completed streaming block in `text`, resuming marker
 *  scans from `markers.at` / `fences.at`. Only newlines at or after the
 *  resume offset are considered: balance at an earlier newline is a property
 *  of that prefix and cannot change when later tokens arrive. */
function promoteStreamingBlocks(
	text: string,
	blocks: Array<{ start: number; end: number; html: string; weak?: boolean }>,
	tailStart: number,
	markers: InlineMarkerState,
	fences: FenceMarkerState,
	uiSettled: boolean,
	uiRepair: boolean,
	allowHtml: boolean,
	html: string,
): { html: string; tailStart: number } {
	const resume = Math.max(tailStart, markers.at, fences.at);
	for (let i = resume; i < text.length; i++) {
		if (text[i] !== NEWLINE) continue;
		const blank = text[i + 1] === NEWLINE;
		const cutEnd = blank ? i + 2 : i + 1;
		advanceFenceMarkers(fences, text, cutEnd);
		advanceInlineMarkers(markers, text, cutEnd);
		const b = streamingBoundaryAt(text, i, markers, fences);
		if (b === null) continue;
		const blockHtml = parseMarkdown(text.slice(tailStart, b.end), uiSettled, uiRepair, allowHtml);
		blocks.push({
			start: tailStart,
			end: b.end,
			weak: b.weak,
			html: blockHtml,
		});
		html += blockHtml;
		tailStart = b.end;
		if (blank) i += 1;
	}
	advanceFenceMarkers(fences, text);
	advanceInlineMarkers(markers, text);
	return { html, tailStart };
}

/** Parse one markdown region with the ui-fence state that belongs to this
 *  reply. Fences read the flags synchronously while the parse runs, which is
 *  how a settled reply exposes diagnostics, a growing one stays quiet, and a
 *  non-reply surface stays silent throughout. */
function parseMarkdown(text: string, settled: boolean, repair: boolean, allowHtml = false): string {
	uiFenceSettled = settled;
	uiFenceRepair = repair;
	allowRawHtml = allowHtml;
	dropContentTag = null;
	try {
		return md.parse(text, { async: false });
	} finally {
		uiFenceSettled = true;
		uiFenceRepair = true;
		allowRawHtml = false;
		dropContentTag = null;
	}
}

/**
 * Streaming markdown renderer. The settled render (`streaming: false`)
 * parses the complete text once — the stable final layout (what a reload
 * shows). While streaming, every COMPLETE block renders as markdown: the
 * head grows as boundaries appear (blank lines strongly, closed inline
 * lines weakly), so the message takes shape as it arrives. The region after
 * the last boundary is returned as RAW TEXT (`tail`) — only a plain region
 * can host the per-character span effects, which is also why an unclosed
 * fence stays literal until it closes.
 *
 * `uiSettled` says whether the reply has stopped generating. It is separate
 * from `streaming`, which only describes how much of this block has taken
 * markdown shape: a block can idle-settle between tokens while the turn is
 * still running, and its ui fences must stay quiet until the turn ends.
 */
export function renderStreamingMarkdown(
	text: string,
	streaming: boolean,
	prev: StreamingRenderState | null,
	options: { uiSettled?: boolean; uiRepair?: boolean; allowHtml?: boolean } = {},
): { html: string; tail: string | null; state: StreamingRenderState | null } {
	const uiSettled = options.uiSettled ?? true;
	const uiRepair = options.uiRepair ?? true;
	const allowHtml = options.allowHtml ?? false;
	if (!streaming) {
		// Settle: the STRONG head blocks before the first weak one are complete
		// markdown — reuse them verbatim and re-parse only the rest. WEAK cuts
		// (single newlines) are streaming-only: a soft-wrapped paragraph splits
		// into two <p>s across them, and that split poisons the parse context
		// of every later block too, so settle re-parses from the FIRST weak
		// block onward. The final layout then matches a fresh full parse (what
		// a reload shows); the cost is one parse of the weak region, paid once
		// at settle.
		if (
			prev &&
			prev.uiSettled === uiSettled &&
			prev.uiRepair === uiRepair &&
			(prev.allowHtml ?? false) === allowHtml &&
			prev.blocks.length > 0 &&
			text.startsWith(prev.text)
		) {
			const firstWeak = prev.blocks.findIndex(b => b.weak);
			const keep = firstWeak === -1 ? prev.blocks.length : firstWeak;
			const head = prev.blocks
				.slice(0, keep)
				.map(b => b.html)
				.join("");
			const tailText = text.slice(keep > 0 ? prev.blocks[keep - 1].end : 0);
			const tailHtml = parseMarkdown(tailText, uiSettled, uiRepair, allowHtml);
			return { html: head + tailHtml, tail: null, state: null };
		}
		return { html: parseMarkdown(text, uiSettled, uiRepair, allowHtml), tail: null, state: null };
	}
	try {
		if (
			prev &&
			prev.uiSettled === uiSettled &&
			prev.uiRepair === uiRepair &&
			(prev.allowHtml ?? false) === allowHtml &&
			text.length > prev.text.length &&
			text.startsWith(prev.text)
		) {
			// Append-only growth: the frozen head ADVANCES by promoting every
			// region that has just reached a boundary — a cut that did not
			// exist on the previous frame. Promoting it now is what lets
			// markdown take shape while the message streams (paragraphs,
			// lists, prose lines, and a code fence from the moment it closes)
			// instead of waiting for settle.
			//
			// The region AFTER the last boundary stays RAW TEXT: that is what
			// keeps the per-character span effects working (a stable plain
			// node the DOM pass can append spans to), and why an OPEN fence is
			// still shown literally. `blocks` is mutated in place — the caller
			// replaces its cached state with the object returned here, so the
			// previous entry is discarded. The tail DOM pass clears and
			// re-appends when the cut moves past its own prefix, so promoted
			// text is not re-animated.
			const blocks = prev.blocks;
			const tailStart = prev.tailStart ?? 0;
			// Resume the boundary scan from the previous offset. Rechecking
			// newlines already inside the tail rewound marker counts onto a
			// later prefix and could cut through still-open emphasis; it also
			// re-walked the whole tail on every token.
			const markers = prev.markers
				? { ...prev.markers, runStack: [...prev.markers.runStack] }
				: emptyInlineMarkerState();
			const fences = prev.fences ? { ...prev.fences } : emptyFenceMarkerState();
			if (!prev.markers || markers.at > text.length) {
				Object.assign(markers, emptyInlineMarkerState());
				advanceInlineMarkers(markers, text, tailStart);
			}
			if (!prev.fences || fences.at > text.length) {
				Object.assign(fences, emptyFenceMarkerState());
				advanceFenceMarkers(fences, text, tailStart);
			}
			const promoted = promoteStreamingBlocks(
				text,
				blocks,
				tailStart,
				markers,
				fences,
				uiSettled,
				uiRepair,
				allowHtml,
				prev.html ?? blocks.map(b => b.html).join(""),
			);
			return {
				html: promoted.html,
				tail: text.slice(promoted.tailStart),
				state: {
					text,
					blocks,
					tailStart: promoted.tailStart,
					uiSettled,
					uiRepair,
					allowHtml,
					scannedTo: text.length,
					markers,
					fences,
					html: promoted.html,
				},
			};
		}
		// First streaming frame / non-append growth: parse once, split into
		// frozen boundary-bounded blocks so later appends can reuse everything
		// before the cut. Everything after the final boundary is an unfinished
		// tail — returned raw, same as the incremental path, so an open fence
		// never snaps into a code block on the very first frame.
		const blocks: Array<{ start: number; end: number; html: string; weak?: boolean }> = [];
		const markers = emptyInlineMarkerState();
		const fences = emptyFenceMarkerState();
		const promoted = promoteStreamingBlocks(text, blocks, 0, markers, fences, uiSettled, uiRepair, allowHtml, "");
		return {
			html: promoted.html,
			tail: text.slice(promoted.tailStart),
			state: {
				text,
				blocks,
				tailStart: promoted.tailStart,
				uiSettled,
				uiRepair,
				allowHtml,
				scannedTo: text.length,
				markers,
				fences,
				html: promoted.html,
			},
		};
	} catch {
		return { html: "", tail: text, state: null };
	}
}

const highlightSource = new Map<string, { code: string; lang?: string }>();
const highlightHtml = new Map<string, string>();

// Local-image bridge: markdown `![](/abs/path)` images are
// read through Electron IPC into data URLs so desktop sessions can display
// real files. Browser peers have no bridge and keep the raw src (which
// simply fails to load there). Bounded cache mirrors the highlight one.
const localImageCache = new Map<string, string>();
const LOCAL_IMAGE_CACHE_MAX = 100;

interface LocalImageBridge {
	readFileDataUrl?(filePath: string): Promise<{ dataUrl?: string; error?: string }>;
}

const localImageBridge = (): LocalImageBridge | null => electronBridge();

/**
 * Swap filesystem image srcs for data URLs via the desktop bridge.
 * Re-runs per text change; the bounded cache keeps repeated renders
 * instant and stale elements (replaced by re-render) are skipped.
 * `base` resolves relative paths (markdown in a workspace preview) against
 * the session cwd; absolute/tilde/file paths pass through untouched.
 */
export function resolveLocalImages(
	root: { querySelectorAll<T extends Element>(selectors: string): Iterable<T> },
	bridge: LocalImageBridge,
	cache: Map<string, string>,
	base?: string,
): void {
	if (!bridge.readFileDataUrl) return;
	for (const img of root.querySelectorAll<HTMLImageElement>("img[src]")) {
		const src = img.getAttribute("src") ?? "";
		if (!isLocalImageSrc(src)) continue;
		let key = localImagePath(src);
		if (!key.startsWith("/") && !key.startsWith("~") && !/^\.{1,2}\//.test(key) && base) {
			key = `${base.replace(/\/$/, "")}/${key}`;
		}
		const cached = cache.get(key);
		if (cached !== undefined) {
			if (img.dataset) img.dataset.localSrc = key;
			img.src = cached;
			continue;
		}
		void Promise.resolve(bridge.readFileDataUrl(key)).then(res => {
			if (!res?.dataUrl) return;
			cacheSet(cache, key, res.dataUrl);
			// Re-renders replace imgs; skip stale elements.
			if (img.isConnected && img.getAttribute("src") === src) {
				if (img.dataset) img.dataset.localSrc = key;
				img.src = res.dataUrl;
			}
		});
	}
}

// Bounded caches: long sessions accumulate a unique code block per text
// change, and the maps previously grew for the whole app lifetime. FIFO
// eviction (Map preserves insertion order) keeps the working set recent —
// the oldest blocks are exactly the ones that never re-render.
const HIGHLIGHT_CACHE_MAX = 300;

/** Long-message render budget (chars): past this, Markdown renders only
 *  the head until the user expands — prevents a 50k-char thinking dump or
 *  output from paying the full parse/highlight cost on every scroll/remount. */
const LONG_TEXT_CHARS = 12000;

function cacheSet(map: Map<string, unknown>, key: string, value: unknown): void {
	map.set(key, value);
	if (map.size > HIGHLIGHT_CACHE_MAX) {
		const oldest = map.keys().next().value as string | undefined;
		if (oldest !== undefined) map.delete(oldest);
	}
}

function applyHighlight(el: HTMLElement, html: string): void {
	el.innerHTML = html;
	el.classList.add("tr-code-hl");
	delete el.dataset.hlHash;
}

/**
 * Inline chipify pass (#W375): wrap unambiguous explicit file/folder paths in
 * prose text nodes in clickable chips, and (when the host supplies `onOpenBot`)
 * `@bot` mentions likewise. Ordinary Markdown inline `<code>`, fenced/code-block
 * content, links and existing buttons are never touched; clicks ride the
 * delegated handlers above (`[data-open-path]` / `[data-open-bot]`).
 */
function pathChipButton(target: FileTarget): HTMLButtonElement {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.className = `tr-inline-ref tr-inline-ref--${target.isDir ? "folder" : "file"} tr-inline-ref--path tr-inline-ref--action`;
	btn.dataset.openPath = target.path;
	if (target.line) btn.dataset.openLine = String(target.line);
	const badge = fileTypeBadge(target.path, target.isDir);
	if (badge) {
		btn.dataset.fileKind = badge.kind;
		if (badge.icon) btn.dataset.fileIcon = badge.icon;
		else if (badge.glyph) btn.dataset.fileGlyph = badge.glyph;
	}
	btn.title = target.display;
	btn.setAttribute("aria-label", target.display);
	const label = document.createElement("span");
	label.className = "tr-inline-ref-label";
	label.textContent = compactPathLabel(target);
	btn.appendChild(label);
	return btn;
}

function chipifyMarkdownRoot(root: HTMLElement, opts: { onOpenBot?: (name: string) => void }): void {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const textNodes: Text[] = [];
	for (;;) {
		const current = walker.nextNode();
		if (!current) break;
		textNodes.push(current as Text);
	}
	for (const textNode of textNodes) {
		const parent = textNode.parentElement;
		if (!parent || parent.closest("pre, code, a, button, .tr-inline-ref, .tr-path")) continue;
		const text = textNode.nodeValue ?? "";
		if (!text) continue;
		const paths = scanPathRefs(text);
		const mentions = opts.onOpenBot
			? parseInlineRefs(text).filter(
					ref => ref.kind === "bot" && !paths.some(p => ref.start >= p.start && ref.start < p.end),
				)
			: [];
		if (paths.length === 0 && mentions.length === 0) continue;
		type Seg = { start: number; end: number; el: HTMLElement };
		const segs: Seg[] = [
			...paths.map(p => ({ start: p.start, end: p.end, el: pathChipButton(p.target) })),
			...mentions.map(m => {
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = "tr-inline-ref tr-inline-ref--bot tr-inline-ref--action";
				btn.dataset.openBot = m.label;
				btn.title = `@${m.label}`;
				btn.textContent = `@${m.label}`;
				return { start: m.start, end: m.end, el: btn };
			}),
		].sort((a, b) => a.start - b.start);
		const frag = document.createDocumentFragment();
		let cursor = 0;
		for (const seg of segs) {
			if (seg.start < cursor) continue;
			if (seg.start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, seg.start)));
			frag.appendChild(seg.el);
			cursor = seg.end;
		}
		if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
		textNode.replaceWith(frag);
	}
}

export const Markdown = memo(function Markdown({
	text: fullText,
	basePath,
	streaming = false,
	pending = false,
	working = false,
	repair = "off",
	supersededUiBlocks,
	smoothStreaming,
	allowHtml = false,
	onImagePreview,
	onOpenBot,
}: {
	text: string;
	basePath?: string;
	/** Live-streaming text — renders a kimi-style blinking caret at the end. */
	streaming?: boolean;
	/** The reply can still grow (the turn is running). This is broader than
	 *  `streaming`, which only follows markdown's idle cadence: ui-block
	 *  diagnostics wait for this to clear. */
	pending?: boolean;
	/** The agent is still working on this turn. Only the automatic repair
	 *  waits for it: a settled reply inside a running turn must not interrupt
	 *  the agent, but its diagnostics are already final. */
	working?: boolean;
	/** Which surface this text belongs to. Only the assistant's reply
	 *  (`"reply"`) publishes ui-block diagnostics and offers a repair; thinking
	 *  drafts, tool output, user text and document previews (`"off"`, the
	 *  default) draw what parses and stay silent. */
	repair?: "reply" | "off";
	/** ```ui block hashes replaced by a later repair turn (collapsed in place). */
	supersededUiBlocks?: ReadonlySet<string>;
	/** display.smoothStreaming parity (TUI): false disables the reveal.
	 *  Omitted → falls back to the `gui-chat-no-smooth` html class (the
	 *  desktop chat pref), so peers and the web shell keep their behavior. */
	smoothStreaming?: boolean;
	/** Opt into sanitized raw HTML (allowlisted tags/attributes, URLs
	 *  scheme-checked) for documents that legitimately carry markup —
	 *  GitHub issue/PR bodies with badges, `<picture>` blocks, `<sup>`
	 *  notes. Chat surfaces leave this off and raw HTML stays escaped text. */
	allowHtml?: boolean;
	/** Hosts that can open the image lightbox (assistant replies) wire
	 *  this: a click on any prose `<img>` — markdown or ui-block-governed
	 *  — reports the element (its `currentSrc` is already resolved).
	 *  Omitted elsewhere (file previews, thinking, user text), where
	 *  images stay inert. */
	onImagePreview?(img: HTMLImageElement): void;
	/** `@bot` mentions in prose chipify into buttons only when the host can
	 *  open the named bot (bot/room conversations); absent = plain text. */
	onOpenBot?(botName: string): void;
}): ReactNode {
	const highlight = useCodeHighlight();
	// Long-message budget (craft-agents large-response parity): render only
	// the first LONG_TEXT_CHARS of an oversized message — the full markdown
	// parse + highlight of a 50k-char thinking dump is what janks the chat.
	// "展开完整消息" swaps to the full text; the cap only kicks in past
	// the threshold so normal messages render exactly as before.
	const [longExpanded, setLongExpanded] = useState(false);
	const [katexReady, setKatexReady] = useState(isKatexReady);
	const [hoveredImg, setHoveredImg] = useState<{ item: ImageActionItem; top: number; right: number } | null>(null);
	const imgMenuOpenRef = useRef(false);
	const hideImgTimerRef = useRef<number | null>(null);
	const cancelHideImg = useCallback((): void => {
		if (hideImgTimerRef.current !== null) {
			window.clearTimeout(hideImgTimerRef.current);
			hideImgTimerRef.current = null;
		}
	}, []);
	const scheduleHideImg = useCallback((): void => {
		if (imgMenuOpenRef.current) return;
		cancelHideImg();
		hideImgTimerRef.current = window.setTimeout(() => {
			if (!imgMenuOpenRef.current) setHoveredImg(null);
		}, 140);
	}, [cancelHideImg]);
	useEffect(() => cancelHideImg, [cancelHideImg]);
	useEffect(() => {
		if (katexReady) return;
		if (!/\$|\\\(|\\\[/.test(fullText)) return;
		let cancelled = false;
		void preloadKatex().then(() => {
			if (!cancelled) setKatexReady(true);
		});
		return () => {
			cancelled = true;
		};
	}, [fullText, katexReady]);
	useEffect(() => {
		if (!hoveredImg) return;
		const onScroll = (): void => {
			if (!imgMenuOpenRef.current) setHoveredImg(null);
		};
		window.addEventListener("scroll", onScroll, true);
		return () => window.removeEventListener("scroll", onScroll, true);
	}, [hoveredImg]);
	const onMdMouseOver = useCallback(
		(e: ReactMouseEvent<HTMLDivElement>): void => {
			if (!onImagePreview) return;
			const target = e.target as HTMLElement | null;
			const imgEl = target?.closest<HTMLImageElement>("img");
			if (!imgEl || !rootRef.current?.contains(imgEl)) return;
			const rect = imgEl.getBoundingClientRect();
			if (rect.width < 64 || rect.height < 48) return;
			cancelHideImg();
			const src = imgEl.currentSrc || imgEl.src;
			if (!src) return;
			setHoveredImg({
				item: {
					src,
					alt: imgEl.alt,
					...(imgEl.dataset.localSrc ? { localPath: imgEl.dataset.localSrc } : {}),
				},
				top: rect.top + 8,
				right: Math.max(8, window.innerWidth - rect.right + 8),
			});
		},
		[onImagePreview, cancelHideImg],
	);
	const truncated = !longExpanded && fullText.length > LONG_TEXT_CHARS;
	// Budget input feeds BOTH the reveal and every downstream consumer
	// (render/highlight/images/tail), so the truncated view is internally
	// consistent; expanding re-renders from the full text.
	const revealInput = truncated ? fullText.slice(0, LONG_TEXT_CHARS) : fullText;
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [copiedHash, setCopiedHash] = useState<string | null>(null);
	// 表格加宽: widened tables by content hash, persisted so a remount (session
	// switch, transcript virtualization) keeps the user's choice. Held in a ref
	// (not state) because toggling must not re-render: a re-render rewrites the
	// markdown innerHTML, which would drop code highlighting and scroll position
	// for the whole message. The observer effect below re-applies the set
	// whenever that html is rebuilt anyway (stream tick, copy-label swap, settle).
	// 平滑流式渲染: character-level reveal (逐字输出). The setting writes
	// `gui-chat-no-smooth` on <html> when off; peer pages carry no class,
	// so they default to smooth on. `text` below is the reveal prefix — all
	// downstream code (streaming fast path, highlight, images) sees the
	// displayed text, so reveal and rendering stay consistent.
	const smooth =
		smoothStreaming !== false &&
		(typeof document === "undefined" || !document.documentElement.classList.contains("gui-chat-no-smooth"));
	const text = useStreamingReveal(revealInput, streaming, smooth);
	const inkFeatherRef = useRef<StreamInkFeatherController | null>(null);
	const prevInkLenRef = useRef(text.length);
	// 逐字动效 (settings → 聊天 → 逐字动效): typewriter (default, fade-in
	// tail + caret) / burst (rainbow-burst entrance) / shimmer (shine
	// sweep) / glitch (garble) / flip (per-grapheme 3D flip) / ink
	// (per-grapheme ink bleed) — tail-window effects live in
	// TAIL_RENDERERS; shimmer is pure CSS hosted on the stable .tr-md
	// root. Read from localStorage at render; only the block that is
	// streaming right now applies the effect (see the root className
	// below), finished blocks always render plain text.
	const effect = useSyncExternalStore(
		subscribeChatTypingEffect,
		getChatTypingEffectSnapshot,
		() => "typewriter" as ChatTypingEffect,
	);
	// mermaidMode is read at render so the setting change re-parses
	// (fences render svg vs ascii) even when the text is unchanged.
	const mode = mermaidMode();
	// Streaming fast path (TUI parity): marked has no resumable lexer, but
	// block tokenization is local across a "\n\n" boundary with balanced
	// fences — parse(prefix) ++ parse(tail) === parse(prefix+tail). On
	// append-only growth we re-parse only the grown tail instead of the
	// whole buffer, turning the O(N^2) reveal cost of a long streaming
	// message into O(N) (measured: 14KB message re-parsed per frame at
	// 11.5ms/frame → sub-ms with this cache). The streaming TAIL itself is
	// never markdown-parsed — see renderStreamingMarkdown.
	const streamRef = useRef<StreamingRenderState | null>(null);
	const render = useMemo(() => {
		// A reply that has opened a `ui` fence but not closed it yet still shows
		// its block: the parser takes any prefix, so the partial tree draws and
		// keeps growing. The fence never reaches the markdown parser, which would
		// otherwise hold it as an unfinished code block. The split stays in place
		// after settle too: an unclosed fence then means the output was cut off,
		// and it must say so instead of reading as prose.
		const open = splitOpenUiFence(text);
		// Diagnostics belong to a reply that has stopped generating. `streaming`
		// only follows this block's markdown cadence, so a 700ms token gap must
		// not turn a half-written block into a final one.
		const settled = !pending;
		const replySurface = repair === "reply";
		const result = renderStreamingMarkdown(open ? open.head : text, streaming && !open, streamRef.current, {
			uiSettled: settled,
			uiRepair: replySurface,
			allowHtml,
		});
		streamRef.current = result.state;
		if (open) result.html = `${result.html}${renderUiBlockFence(open.source, { settled, repair: replySurface })}`;
		return result;
	}, [text, streaming, pending, repair, allowHtml]);

	// Copy-button delegation: blocks render through dangerouslySetInnerHTML,
	// so clicks arrive here. Code blocks copy the <code> textContent —
	// identical to the original fenced text even after tree-sitter spans.
	// Display math copies the LaTeX source: the annotation element katex
	// embeds, whose textContent is the source (entities decoded by the
	// browser); without an annotation (parse fallback) the visible text is
	// the escaped source, which is what you'd want to copy anyway. Tables
	// copy/download via their toolbar menu (CSV/TSV/Markdown), extracted
	// from the rendered DOM so inline markdown never leaks into the cells,
	// and toggle their wide layout from the same toolbar.
	const onCopy = useCallback(
		(e: ReactMouseEvent<HTMLDivElement>): void => {
			const target = e.target as HTMLElement;
			// A UI block's controls answer the block, not the transcript.
			if (handleAnswerClick(target)) {
				e.preventDefault();
				return;
			}
			// Mobile external markdown image tap-to-load placeholder.
			const extImgBtn = target.closest<HTMLElement>("[data-ext-img-src]");
			if (extImgBtn) {
				e.preventDefault();
				e.stopPropagation();
				const safe = safeImageSrc(extImgBtn.dataset.extImgSrc ?? "");
				if (!safe) return;
				const img = document.createElement("img");
				img.src = safe;
				img.alt = extImgBtn.dataset.extImgAlt ?? "";
				img.loading = "lazy";
				img.decoding = "async";
				img.className = "tr-md-img-loaded";
				if (extImgBtn.title) img.title = extImgBtn.title;
				extImgBtn.replaceWith(img);
				return;
			}
			// Prose pictures (markdown or ui-block-governed) open the host's
			// lightbox when the host wired a preview handler.
			if (onImagePreview) {
				const imgEl = target.closest<HTMLImageElement>("img");
				if (imgEl && rootRef.current?.contains(imgEl)) {
					e.preventDefault();
					onImagePreview(imgEl);
					return;
				}
			}
			const deepLinkEl = target.closest<HTMLElement>("[data-deeplink]");
			if (deepLinkEl) {
				e.preventDefault();
				const uri = deepLinkEl.getAttribute("data-deeplink") ?? "";
				dispatchDeepLink(uri);
				return;
			}
			// Chat link → managed in-app browser (proma AgentBrowserLinkProvider
			// parity): http(s) link clicks dispatch musepi-open-url so ChatView can
			// open them in the right-panel browser instead of the system browser
			// (the old target=_blank opened a bare Electron window). Modifier
			// clicks (ctrl/cmd) still open externally via the default behavior.
			const linkEl = target.closest<HTMLElement>("a[href]");
			if (linkEl && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
				const href = linkEl.getAttribute("href") ?? "";
				if (/^https?:\/\//i.test(href)) {
					e.preventDefault();
					window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: href } }));
					return;
				}
			}
			if (!linkEl) {
				const codeUrlEl = target.closest<HTMLElement>("[data-open-url]");
				if (codeUrlEl) {
					const href = codeUrlEl.getAttribute("data-open-url") ?? "";
					if (/^https?:\/\//i.test(href)) {
						e.preventDefault();
						if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
							void openExternalUrl(href);
						} else {
							window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: href } }));
						}
						return;
					}
				}
			}
			const botEl = target.closest<HTMLElement>("[data-open-bot]");
			if (botEl) {
				e.preventDefault();
				window.dispatchEvent(
					new CustomEvent("musepi-open-bot-mention", { detail: { name: botEl.dataset.openBot ?? "" } }),
				);
				return;
			}
			const pathEl = target.closest<HTMLElement>("[data-open-path]");
			if (pathEl) {
				const path = pathEl.getAttribute("data-open-path") ?? "";
				const line = Number.parseInt(pathEl.dataset.openLine ?? "", 10);
				// Desktop GUI: dispatch for right-panel preview (ChatView listens);
				// fall back to the system default app when no panel handles it.
				// The preview panel (ChatView) is the primary channel and hears
				// its own dispatch; the desktop bridge's default-app open is only
				// the fallback when nobody handled it. Dispatch unconditionally
				// so non-Electron hosts with a panel listener still work (#W375).
				const openWith = electronBridge()?.openWith;
				let handled = false;
				const onHandled = (ev: Event): void => {
					if ((ev as CustomEvent<{ path: string }>).detail?.path === path) handled = true;
				};
				window.addEventListener("musepi-open-file", onHandled, { once: true });
				void openFileInPanel(path, Number.isInteger(line) && line > 0 ? { line } : undefined);
				if (openWith) {
					window.setTimeout(() => {
						window.removeEventListener("musepi-open-file", onHandled);
						if (!handled && path) void openWith("", path);
					}, 120);
				}
				return;
			}
			if (target.closest(".tr-code-copy")) {
				dispatchPetInteraction("copy");
			}
			// Only INLINE math still lives in the message string and needs this.
			// A display formula, a code fence and a diagram are React blocks now, and
			// they carry `.tr-code-copy` too — handling those here meant two writers
			// for one button: this branch copied the wrong text (a display formula's
			// wrapper includes the copy control's own label) and the block's own
			// feedback was overwritten by the hash-keyed one.
			const btn = target.closest<HTMLElement>(".tr-math-copy");
			if (!btn) return;
			const wrap = btn.closest<HTMLElement>(".tr-math");
			const text = wrap?.querySelector<HTMLElement>('annotation[encoding="application/x-tex"]')?.textContent ?? "";
			if (text === "") return;
			const hash = btn.dataset.mathCopy ?? "";
			void navigator.clipboard.writeText(text).then(() => {
				setCopiedHash(hash);
				window.setTimeout(() => setCopiedHash(cur => (cur === hash ? null : cur)), 1400);
			});
		},
		[onImagePreview],
	);

	const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (e.key !== "Enter" && e.key !== " ") return;
		const target = e.target as HTMLElement | null;
		if (!target || target.closest("a[href]")) return;
		const codeUrlEl = target.closest<HTMLElement>("[data-open-url]");
		if (!codeUrlEl) return;
		const href = codeUrlEl.getAttribute("data-open-url") ?? "";
		if (!/^https?:\/\//i.test(href)) return;
		e.preventDefault();
		if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
			void openExternalUrl(href);
		} else {
			window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: href } }));
		}
	}, []);

	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!highlight || !root || !render.html.includes("data-hl-hash")) return;
		// Defer to rAF so the DOM is stable before we scan + dispatch IPC;
		// this batches highlights to paint cycles and avoids firing on
		// intermediate innerHTML rebuilds during streaming.
		const raf = requestAnimationFrame(() => {
			const pending = new Set<string>();
			const queue: Array<{
				hash: string;
				// highlightSource stores lang?: string and highlight() accepts
				// undefined — the narrower annotation here broke tsgo.
				source: { code: string; lang?: string };
				el: HTMLElement;
			}> = [];
			for (const el of Array.from(root.querySelectorAll<HTMLElement>("code[data-hl-hash]"))) {
				const hash = el.dataset.hlHash!;
				if (el.classList.contains("tr-code-hl")) continue;
				const cached = highlightHtml.get(hash);
				if (cached !== undefined) {
					applyHighlight(el, cached);
					continue;
				}
				const source = highlightSource.get(hash);
				if (!source) continue;
				// Dedup: same code block can appear in multiple ticks while
				// streaming; only queue the highlight once.
				if (pending.has(hash)) continue;
				pending.add(hash);
				queue.push({ hash, source, el });
			}
			if (queue.length === 0) return;
			// Concurrency cap: the highlight worker is single-threaded and
			// runs behind IPC; >3 in flight floods the main-process queue
			// and makes navigation / clicks lag during long-message render.
			const CONCURRENCY = 3;
			let running = 0;
			const drain = () => {
				while (running < CONCURRENCY && queue.length > 0) {
					const job = queue.shift()!;
					running++;
					void Promise.resolve(highlight(job.source.code, job.source.lang)).then(highlighted => {
						running--;
						if (highlighted == null) {
							drain();
							return;
						}
						const html = highlightToCodeHtml(highlighted);
						cacheSet(highlightHtml, job.hash, html);
						// Re-renders replace block bodies; skip stale elements.
						if (job.el.isConnected && job.el.dataset.hlHash === job.hash) {
							applyHighlight(job.el, html);
						}
						drain();
					});
				}
			};
			drain();
		});
		return () => cancelAnimationFrame(raf);
	}, [text, highlight]);

	// Per-character entrance effect (打字机): the streaming tail lives in a
	// STABLE ref container (sibling of the markdown innerHTML div — React
	// never rebuilds it), and each NEW grapheme is appended as its own span
	// with a one-shot CSS animation class. The span is never rebuilt after
	// mount, so the animation plays exactly once and the char rests — every
	// new char animates, not just the last window (the old position-window
	// pass re-styled only the newest ~10 graphemes every frame, reading as
	// "每行最后几个字才有动效").
	//   Append-only streaming: the tail only GROWS (text appends) or is
	// replaced wholesale when a balanced "\n\n" boundary advances its start
	// (then the previous tail moved into the frozen markdown head and the
	// new tail is unrelated text — rebuild once, no animation replay of
	// already-shown chars).
	const tailRef = useRef<HTMLDivElement | null>(null);
	const tailStateRef = useRef<TailState>(EMPTY_TAIL);
	useLayoutEffect(() => {
		const el = tailRef.current;
		if (!el) return;
		// The effect itself is the package's (`advanceTail`): it appends only the
		// delta and starts over when the streaming cut advanced, so a character's
		// entrance plays once and no rule about replaying lives here.
		tailStateRef.current = advanceTail(el, render.tail ?? "", effect, tailStateRef.current);
	}, [render.tail, effect]);

	// UI block answers: the markdown HTML is rewritten on every commit, so the
	// store's state is re-applied to the fresh DOM. A control that changed the
	// store redraws every mounted block, because the store is the single truth
	// and a block can be re-rendered by an unrelated stream tick.
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root || !render.html.includes("data-ui-block")) return;
		applyAnswers(root);
		applySupersededBlocks(root, supersededUiBlocks);
		// A settled reply with a block that never drew asks for one repair by
		// itself (GenUI auto-repair parity). It waits for the reply to settle
		// AND the turn to end: a later tool round would otherwise be interrupted
		// by a repair for an earlier answer. Only the reply surface takes part —
		// a thinking draft or a tool's output is not the answer being repaired.
		// One call repairs every failed block in this reply as a single message.
		if (repair === "reply" && !streaming && !pending && !working) {
			autoRepairFailedBlocks(root, supersededUiBlocks);
		}
		setAnswerMarks(() => applyAnswers(document));
		return () => setAnswerMarks(null);
	}, [text, render.html, streaming, pending, working, repair, supersededUiBlocks]);

	// Text typed into a block's field never reaches React: it belongs to the
	// block's own answer state.
	const onBlockInput = useCallback((e: React.FormEvent<HTMLDivElement>): void => {
		handleAnswerInput(e.target as Element);
	}, []);

	// Local images: swap raw filesystem srcs for data URLs via the desktop
	// bridge. Re-runs on each text change (new message content), like the
	// highlight pass; cache keeps repeated renders instant.
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root || !render.html.includes("<img")) return;
		resolveLocalImages(root, localImageBridge() ?? {}, localImageCache, basePath);
	}, [text, render.html]);

	// Inline chipify (#W375): paths in prose + strict inline-code files become
	// clickable chips on the fresh DOM each commit (innerHTML rebuilds per
	// text change, so the pass re-runs like the local-images one).
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		chipifyMarkdownRoot(root, { onOpenBot });
	}, [text, onOpenBot]);

	// The copy button's feedback is applied to the rendered DOM (attribute +
	// morphicon), not by rewriting the markdown HTML — a string swap replaced
	// the whole body and dropped the icon element with it.
	const body = render.html;
	const hasScrollableBlocks =
		body.includes("tr-table-scroll") ||
		body.includes("<pre") ||
		body.includes("katex-display") ||
		body.includes("tr-mermaid") ||
		body.includes("tr-usage");
	// 横向边缘羽化:表格 / 代码块 / KaTeX / mermaid / 用量行都是
	// dangerouslySetInnerHTML 出来的 raw HTML,React 拿不到内部 ref——
	// 仅在 HTML 实际包含对应容器时才挂深扫描与 observer,纯文本消息零开销。
	useDeepScrollShadow(
		rootRef,
		".tr-table-scroll, .tr-md pre, .katex-display, .tr-mermaid, .tr-mermaid-ascii, .tr-usage",
		undefined,
		hasScrollableBlocks,
	);
	const fragments = useMemo(() => splitTableFragments(body), [body]);

	// `morphicons` needs the element instance: plant the resting glyph after
	// each HTML commit (streaming rebuilds the body), keeping the copy state
	// the click handler already resolved.
	useLayoutEffect(() => {
		const host = rootRef.current;
		if (!host || !render.html.includes("morph-icon")) return;
		defineMorphIcon();
		const globalLines = document.documentElement.classList.contains("gui-code-lines");
		for (const glyph of host.querySelectorAll<MorphIconElement>("morph-icon[data-glyph]")) {
			const button = glyph.closest<HTMLElement>(".tr-code-btn");
			const block = glyph.closest<HTMLElement>(".tr-code");
			const glyphName = glyph.dataset.glyph;
			if (glyphName === "wrap") {
				glyph.set(block?.classList.contains("tr-code--wrap") ? WrapGlyphData : NoWrapGlyphData);
			} else if (glyphName === "lines") {
				const on =
					block?.classList.contains("tr-code--lines") === true ||
					(globalLines && block?.classList.contains("tr-code--no-lines") !== true);
				glyph.set(on ? LinesGlyphData : NoLinesGlyphData);
			} else {
				const copied = button != null && copiedHash != null && button.dataset.copyHash === copiedHash;
				glyph.set(copied ? CheckGlyphData : CopyGlyphData);
			}
		}
	}, [render.html, copiedHash]);

	// Copy feedback for the HTML-built blocks. A fenced code block morphs its
	// `<morph-icon>`; the math toolbar still comes out of the string (math lives
	// inside a paragraph, so it cannot be cut into a block), and it carries a
	// plain inline SVG, which is swapped instead. Table and diagram blocks are
	// React components and own their copy state — writing here as well would be
	// a second writer for the same attribute.
	const prevCopiedHashRef = useRef<string | null>(null);
	useLayoutEffect(() => {
		const prev = prevCopiedHashRef.current;
		prevCopiedHashRef.current = copiedHash;
		const host = rootRef.current;
		if (!host || (prev === null && copiedHash === null) || !render.html.includes("tr-code-copy")) return;
		for (const button of host.querySelectorAll<HTMLElement>(".tr-code-copy")) {
			const copied = copiedHash != null && button.dataset.copyHash === copiedHash;
			button.toggleAttribute("data-copied", copied);
			button.setAttribute("aria-label", t(copied ? "settings.copied" : "settings.copy"));
			button.setAttribute("title", t(copied ? "settings.copied" : "settings.copy"));
			if (button.querySelector("svg[data-glyph]")) {
				setBlockGlyph(button, copied ? "check" : "copy");
				continue;
			}
			button
				.querySelector<MorphIconElement>("morph-icon")
				?.morphTo(copied ? CheckGlyphData : CopyGlyphData, "snappy");
		}
	}, [copiedHash]);

	// 表格加宽 state → DOM: applied now and re-applied whenever React rewrites
	// the markdown html (`body` goes through dangerouslySetInnerHTML, so a
	// stream tick or the copy-label swap replaces the table markup wholesale).
	// The observer's childList signal is exact regardless of commit ordering,
	// and only classes/attributes change — the table's own innerHTML and its
	// scroll position are never rebuilt.
	const widenLabel = t("general.widenTable");
	const resetWideLabel = t("general.resetTableWidth");
	const viewCardsLabel = t("general.tableViewCards");
	const viewGridLabel = t("general.tableViewGrid");
	const viewModeLabel = t("general.tableViewMode");
	const blockLabels = useMemo<MarkdownBlockLabels>(
		() => ({
			close: t("settings.close"),
			copied: t("settings.copied"),
			copy: t("settings.copy"),
			download: t("settings.download"),
			lineNumbers: t("settings.lineNumbers"),
			expand: t("general.tableExpand"),
			moreFormats: t("general.tableFormats"),
			resetWidth: resetWideLabel,
			widen: widenLabel,
			viewCards: viewCardsLabel,
			viewGrid: viewGridLabel,
			viewMode: viewModeLabel,
			formatRows: count => t("general.tableRows", { count }),
			wrapLines: t("settings.wrapLines"),
			zoomIn: t("settings.zoomIn"),
			zoomOut: t("settings.zoomOut"),
			resetZoom: t("settings.previewImageZoomToActualSize"),
			renderingDiagram: t("settings.renderingDiagram"),
			diagramFailed: t("settings.diagramFailed"),
			copyFailed: t("general.copyFailed"),
		}),
		[widenLabel, resetWideLabel, viewCardsLabel, viewGridLabel, viewModeLabel],
	);
	useEffect(() => () => inkFeatherRef.current?.clear(), []);
	useLayoutEffect(() => {
		const host = rootRef.current;
		if (!host || !streaming || !smooth || effect !== "ink" || motionDisabled()) {
			prevInkLenRef.current = text.length;
			inkFeatherRef.current?.clear();
			return;
		}
		const prevLen = prevInkLenRef.current;
		prevInkLenRef.current = text.length;
		const deltaLen = text.length - prevLen;
		if (deltaLen <= 0) return;
		let lastText: Text | null = null;
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, {
			acceptNode(node) {
				const parent = node.parentElement;
				if (!parent || !(node.textContent ?? "").length) return NodeFilter.FILTER_SKIP;
				if (parent.closest("pre, code, button, script, style")) return NodeFilter.FILTER_REJECT;
				return NodeFilter.FILTER_ACCEPT;
			},
		});
		let cur = walker.nextNode();
		while (cur) {
			lastText = cur as Text;
			cur = walker.nextNode();
		}
		if (!lastText) return;
		if (!inkFeatherRef.current) inkFeatherRef.current = new StreamInkFeatherController();
		inkFeatherRef.current.pushTextDelta(lastText, Math.max(0, lastText.data.length - deltaLen), lastText.data.length);
	}, [text, streaming, smooth, effect]);

	// Effect class on the streaming root: typewriter carries one too so
	// the caret (CSS ::after) can be scoped to the typewriter preset only.
	const effectCls = streaming ? ` gui-chat-effect-${effect}` : "";
	return (
		<>
			<div
				ref={rootRef}
				className={`tr-md${streaming ? " tr-md--streaming" : ""}${effectCls}${
					onImagePreview ? " tr-md--image-preview" : ""
				}`}
				onClick={onCopy}
				onKeyDown={onKeyDown}
				onMouseOver={onImagePreview ? onMdMouseOver : undefined}
				onMouseLeave={onImagePreview ? scheduleHideImg : undefined}
				onInput={onBlockInput}
			>
				{fragments.map((fragment, index) =>
					fragment.kind === "html" ? (
						<div
							key={`html:${index}`}
							className="tr-md-fragment"
							dangerouslySetInnerHTML={{ __html: fragment.html }}
						/>
					) : fragment.kind === "table" ? (
						<TableFragment key={`table:${fragment.hash}`} hash={fragment.hash} labels={blockLabels} />
					) : fragment.kind === "code" ? (
						<CodeFragment
							key={`code:${fragment.hash}`}
							hash={fragment.hash}
							labels={blockLabels}
							highlighted={highlightHtml.get(fragment.hash) ?? null}
						/>
					) : fragment.kind === "diagram" ? (
						<DiagramFragment key={`diagram:${fragment.hash}`} hash={fragment.hash} labels={blockLabels} />
					) : fragment.kind === "carousel" ? (
						<CarouselFragment
							key={`carousel:${fragment.hash}`}
							hash={fragment.hash}
							basePath={basePath}
							allowHtml={allowHtml}
							onImagePreview={onImagePreview}
							onOpenBot={onOpenBot}
						/>
					) : (
						<MathFragment key={`math:${fragment.hash}`} hash={fragment.hash} labels={blockLabels} />
					),
				)}
				{/* Stable streaming-tail container: React never rebuilds this
				 * element's children — the per-char spans are appended by the
				 * layout effect above, so each char's entrance animation plays
				 * exactly once. Absent when settled (the tail is then part of
				 * the markdown html above). */}
				{streaming && render.tail !== null && (
					<div ref={tailRef} className="tr-md-streaming-tail" aria-live="polite" />
				)}
			</div>
			{truncated && (
				<button type="button" className="tr-long-expand" onClick={() => setLongExpanded(true)}>
					{t("settings.expandFullMessage")}（{fullText.length.toLocaleString()}）
				</button>
			)}
			{hoveredImg &&
				typeof document !== "undefined" &&
				createPortal(
					<div
						onMouseEnter={cancelHideImg}
						onMouseLeave={scheduleHideImg}
						style={{ position: "fixed", top: hoveredImg.top, right: hoveredImg.right, zIndex: 40 }}
					>
						<ImageActionsMenu
							item={hoveredImg.item}
							onOpenChange={nextOpen => {
								imgMenuOpenRef.current = nextOpen;
								if (!nextOpen) scheduleHideImg();
							}}
						/>
					</div>,
					document.body,
				)}
		</>
	);
});

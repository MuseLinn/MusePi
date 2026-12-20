/**
 * Shared SVG validation and allowlist sanitizer (W556 stage 0).
 *
 * Input is *untrusted data*: user-picked files and agent-written companion
 * design states. The sanitizer parses the document with a small strict XML
 * parser (no regex-based stripping), rejects active content (scripts, foreign
 * objects, event handlers, javascript:/external references, `<style>` with
 * `url()`/`@import`), enforces size/element/path budgets, and re-serializes an
 * XML-escaped SVG containing only allowlisted elements and attributes.
 *
 * Browser-safe and runtime-agnostic: no Node/Bun imports, no DOM dependency.
 * The renderer and the daemon share this module so an accepted SVG means the
 * same thing on both sides.
 */

export const SVG_MAX_BYTES_SINGLE = 512 * 1024;
export const SVG_MAX_BYTES_STATE = 256 * 1024;
export const SVG_MAX_DIMENSION = 2048;
export const SVG_MAX_ELEMENTS = 5000;
export const SVG_MAX_PATH_COMMANDS = 200_000;
export const SVG_MAX_DEPTH = 64;

/** Named state files a multi-state SVG package may carry. Keys reuse the
 *  atlas vocabulary; `idle` is required and everything else falls back to it. */
export const SVG_SET_STATES = [
	"idle",
	"working",
	"waiting",
	"failed",
	"running_left",
	"running_right",
	"idle_random_1",
	"idle_random_2",
] as const;
export type SvgSetState = (typeof SVG_SET_STATES)[number];
export const SVG_SET_MAX_STATES = SVG_SET_STATES.length;

export type SvgSanitizeError =
	| "too-large"
	| "not-svg"
	| "invalid-xml"
	| "forbidden-element"
	| "forbidden-attribute"
	| "external-reference"
	| "too-many-elements"
	| "too-many-path-commands"
	| "invalid-dimensions";

export interface SvgSanitizeOptions {
	maxBytes?: number;
	maxDimension?: number;
	maxElements?: number;
	maxPathCommands?: number;
	maxDepth?: number;
	/** Allow `<style>` blocks for CSS `@keyframes` / `@media` animations (still rejects `url()`, `@import`, etc.). */
	allowCssAnimationStyle?: boolean;
}

export interface SvgViewBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type SvgSanitizeResult =
	| {
			ok: true;
			svg: string;
			width: number;
			height: number;
			viewBox: SvgViewBox | null;
			bytes: number;
			elements: number;
	  }
	| { ok: false; error: SvgSanitizeError; detail?: string };

const ALLOWED_TAG_SET = new Set([
	"svg",
	"g",
	"path",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"text",
	"tspan",
	"textpath",
	"title",
	"desc",
	"defs",
	"lineargradient",
	"radialgradient",
	"stop",
	"clippath",
	"mask",
	"symbol",
	"use",
	"pattern",
	"marker",
	"filter",
	"fegaussianblur",
	"feoffset",
	"fedropshadow",
	"fecolormatrix",
	"feblend",
	"fecomposite",
	"feflood",
	"femergenode",
]);

const FORBIDDEN_ELEMENTS = new Set([
	"script",
	"foreignobject",
	"iframe",
	"object",
	"embed",
	"image",
	"style",
	"link",
	"meta",
	"base",
	"audio",
	"video",
	"canvas",
	"animate",
	"animatetransform",
	"animatemotion",
	"set",
	"handler",
	"listener",
]);

const ALLOWED_ATTRS = new Set([
	"id",
	"class",
	"style",
	"transform",
	"transform-origin",
	"fill",
	"fill-opacity",
	"fill-rule",
	"stroke",
	"stroke-width",
	"stroke-opacity",
	"stroke-linecap",
	"stroke-linejoin",
	"stroke-miterlimit",
	"stroke-dasharray",
	"stroke-dashoffset",
	"opacity",
	"color",
	"display",
	"visibility",
	"overflow",
	"clip-path",
	"clip-rule",
	"mask",
	"filter",
	"vector-effect",
	"paint-order",
	"shape-rendering",
	"text-rendering",
	"image-rendering",
	"color-interpolation",
	"color-interpolation-filters",
	"isolation",
	"mix-blend-mode",
	"pointer-events",
	"d",
	"cx",
	"cy",
	"r",
	"rx",
	"ry",
	"x",
	"y",
	"x1",
	"y1",
	"x2",
	"y2",
	"width",
	"height",
	"points",
	"pathlength",
	"viewbox",
	"preserveaspectratio",
	"dx",
	"dy",
	"rotate",
	"textlength",
	"lengthadjust",
	"text-anchor",
	"dominant-baseline",
	"alignment-baseline",
	"baseline-shift",
	"font-family",
	"font-size",
	"font-weight",
	"font-style",
	"font-variant",
	"letter-spacing",
	"word-spacing",
	"text-decoration",
	"writing-mode",
	"direction",
	"unicode-bidi",
	"startoffset",
	"method",
	"spacing",
	"side",
	"kerning",
	"gradientunits",
	"gradienttransform",
	"spreadmethod",
	"fx",
	"fy",
	"fr",
	"offset",
	"stop-color",
	"stop-opacity",
	"patternunits",
	"patterncontentunits",
	"patterntransform",
	"clippathunits",
	"maskunits",
	"maskcontentunits",
	"markerwidth",
	"markerheight",
	"markerunits",
	"refx",
	"refy",
	"orient",
	"primitiveunits",
	"filterunits",
	"stddeviation",
	"in",
	"in2",
	"result",
	"mode",
	"type",
	"values",
	"operator",
	"k1",
	"k2",
	"k3",
	"k4",
	"flood-color",
	"flood-opacity",
	"xchannelselector",
	"ychannelselector",
	"edgemode",
	"preservealpha",
	"href",
	"xlink:href",
	"xmlns",
	"xmlns:xlink",
	"version",
	"baseprofile",
	"role",
	"aria-label",
	"aria-hidden",
	"focusable",
	"lang",
	"xml:space",
	"xml:lang",
]);

interface ParsedNode {
	tag: string;
	lower: string;
	attrs: Array<{ name: string; lower: string; value: string }>;
	children: Array<ParsedNode | string>;
	depth: number;
}

class SanitizeFailure extends Error {
	constructor(
		public readonly code: SvgSanitizeError,
		message?: string,
	) {
		super(message ?? code);
	}
}

function decodeEntities(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch !== "&") {
			out += ch;
			continue;
		}
		const end = raw.indexOf(";", i + 1);
		if (end < 0) throw new SanitizeFailure("invalid-xml", "unterminated entity");
		const entity = raw.slice(i + 1, end);
		if (entity === "amp") out += "&";
		else if (entity === "lt") out += "<";
		else if (entity === "gt") out += ">";
		else if (entity === "quot") out += '"';
		else if (entity === "apos") out += "'";
		else if (/^#\d+$/.test(entity)) {
			const cp = Number.parseInt(entity.slice(1), 10);
			if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) {
				throw new SanitizeFailure("invalid-xml", "invalid character reference");
			}
			out += String.fromCodePoint(cp);
		} else if (/^#x[0-9a-f]+$/i.test(entity)) {
			const cp = Number.parseInt(entity.slice(2), 16);
			if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) {
				throw new SanitizeFailure("invalid-xml", "invalid character reference");
			}
			out += String.fromCodePoint(cp);
		} else {
			throw new SanitizeFailure("invalid-xml", "unknown entity");
		}
		i = end;
	}
	return out;
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapeText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isNameStart(ch: string): boolean {
	return /[A-Za-z_]/.test(ch);
}

function isNameChar(ch: string): boolean {
	return /[A-Za-z0-9_.:-]/.test(ch);
}

function parseNumericDimension(value: string | undefined): number | null {
	if (value === undefined) return null;
	const trimmed = value.trim();
	if (trimmed === "") return null;
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i.exec(trimmed);
	if (!m) return null;
	const n = Number(m[1]);
	return Number.isFinite(n) ? n : null;
}

function parseViewBox(value: string | undefined): SvgViewBox | null {
	if (value === undefined) return null;
	const parts = value
		.trim()
		.split(/[\s,]+/)
		.map(part => Number(part));
	if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null;
	const [x, y, width, height] = parts as [number, number, number, number];
	return { x, y, width, height };
}

const URL_REF_RE = /url\s*\(([^)]*)\)/gi;

function validateAttrSecurity(name: string, lower: string, value: string): void {
	if (/^on/i.test(name)) {
		throw new SanitizeFailure("forbidden-attribute", `event handler ${name}`);
	}
	// Control characters can hide protocol tricks; drop NUL and normalize.
	if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
		throw new SanitizeFailure("invalid-xml", "control character in attribute");
	}
	if (lower === "xmlns" || lower === "xmlns:xlink") {
		const allowed = value === "http://www.w3.org/2000/svg" || value === "http://www.w3.org/1999/xlink";
		if (!allowed) throw new SanitizeFailure("external-reference", "unsupported namespace");
		return;
	}
	if (lower === "href" || lower === "xlink:href") {
		if (!/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(value.trim())) {
			throw new SanitizeFailure("external-reference", "href must reference a local id");
		}
		return;
	}
	if (lower === "style") {
		if (/@import|expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i.test(value)) {
			throw new SanitizeFailure("forbidden-attribute", "unsafe inline style");
		}
		if (/url\s*\(/i.test(value)) {
			throw new SanitizeFailure("external-reference", "style url() is not allowed");
		}
		return;
	}
	const lowerValue = value.toLowerCase();
	if (/javascript:|vbscript:|data:/i.test(lowerValue)) {
		throw new SanitizeFailure("external-reference", "active or data URL in attribute");
	}
	for (const match of value.matchAll(URL_REF_RE)) {
		const target = (match[1] ?? "").trim().replace(/^["']|["']$/g, "");
		if (!/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(target)) {
			throw new SanitizeFailure("external-reference", "external url() reference");
		}
	}
	const rest = value.replace(URL_REF_RE, "");
	if (/(?:https?:\/\/|file:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,})/i.test(rest)) {
		throw new SanitizeFailure("external-reference", "external URL in attribute");
	}
}

const FORBIDDEN_STYLE_CONTENT_RE =
	/url\s*\(|@import|expression\s*\(|javascript:|vbscript:|data:|behavior\s*:|-moz-binding|@charset|<\/style/i;

function validateStyleElementContent(children: Array<ParsedNode | string>): void {
	for (const child of children) {
		if (typeof child !== "string") {
			throw new SanitizeFailure("forbidden-element", "nested element inside <style>");
		}
		const stripped = child.replace(/\/\*[\s\S]*?\*\//g, " ");
		if (FORBIDDEN_STYLE_CONTENT_RE.test(stripped)) {
			throw new SanitizeFailure("forbidden-element", "unsafe CSS inside <style>");
		}
	}
}

class SvgParser {
	private i = 0;
	private elements = 0;
	private pathCommands = 0;
	private readonly maxBytes: number;
	private readonly maxDimension: number;
	private readonly maxElements: number;
	private readonly maxPathCommands: number;
	private readonly maxDepth: number;
	private readonly allowCssAnimationStyle: boolean;

	constructor(
		private readonly source: string,
		opts: Required<SvgSanitizeOptions>,
	) {
		this.maxBytes = opts.maxBytes;
		this.maxDimension = opts.maxDimension;
		this.maxElements = opts.maxElements;
		this.maxPathCommands = opts.maxPathCommands;
		this.maxDepth = opts.maxDepth;
		this.allowCssAnimationStyle = opts.allowCssAnimationStyle;
	}

	private fail(code: SvgSanitizeError, detail?: string): never {
		throw new SanitizeFailure(code, detail);
	}

	private skipWhitespace(): void {
		while (this.i < this.source.length && /\s/.test(this.source[this.i]!)) this.i++;
	}

	private skipComment(): void {
		if (!this.source.startsWith("<!--", this.i)) return;
		const end = this.source.indexOf("-->", this.i + 4);
		if (end < 0) this.fail("invalid-xml", "unterminated comment");
		this.i = end + 3;
	}

	private skipMisc(): void {
		for (;;) {
			this.skipWhitespace();
			if (this.source.startsWith("<!--", this.i)) {
				this.skipComment();
				continue;
			}
			break;
		}
	}

	private readName(): string {
		if (this.i >= this.source.length || !isNameStart(this.source[this.i]!)) {
			this.fail("invalid-xml", "expected name");
		}
		const start = this.i;
		this.i++;
		while (this.i < this.source.length && isNameChar(this.source[this.i]!)) this.i++;
		return this.source.slice(start, this.i);
	}

	private skipXmlDeclaration(): void {
		if (!this.source.startsWith("<?xml", this.i)) return;
		const end = this.source.indexOf("?>", this.i + 5);
		if (end < 0) this.fail("invalid-xml", "unterminated XML declaration");
		this.i = end + 2;
	}

	private parseAttributes(): { attrs: ParsedNode["attrs"]; selfClosing: boolean } {
		const attrs: ParsedNode["attrs"] = [];
		for (;;) {
			this.skipWhitespace();
			if (this.i >= this.source.length) this.fail("invalid-xml", "unterminated tag");
			if (this.source.startsWith("/>", this.i)) {
				this.i += 2;
				return { attrs, selfClosing: true };
			}
			if (this.source[this.i] === ">") {
				this.i++;
				return { attrs, selfClosing: false };
			}
			const rawName = this.readName();
			const lower = rawName.toLowerCase();
			this.skipWhitespace();
			if (this.source[this.i] !== "=") this.fail("invalid-xml", "attribute without value");
			this.i++;
			this.skipWhitespace();
			const quote = this.source[this.i];
			if (quote !== '"' && quote !== "'") this.fail("invalid-xml", "unquoted attribute");
			this.i++;
			const end = this.source.indexOf(quote, this.i);
			if (end < 0) this.fail("invalid-xml", "unterminated attribute");
			const rawValue = this.source.slice(this.i, end);
			this.i = end + 1;
			if (rawValue.includes("<")) this.fail("invalid-xml", "'<' in attribute value");
			const value = decodeEntities(rawValue);
			if (/^on/i.test(rawName)) {
				this.fail("forbidden-attribute", `event handler ${rawName}`);
			}
			if (ALLOWED_ATTRS.has(lower)) {
				validateAttrSecurity(rawName, lower, value);
				if (lower === "d") {
					const commands = (value.match(/[a-zA-Z]/g) ?? []).length;
					this.pathCommands += commands;
					if (this.pathCommands > this.maxPathCommands) {
						this.fail("too-many-path-commands", `${this.pathCommands}`);
					}
				}
				attrs.push({ name: rawName, lower, value });
			}
		}
	}

	private parseElement(depth: number): ParsedNode {
		if (depth > this.maxDepth) this.fail("invalid-xml", "depth limit exceeded");
		if (this.source[this.i] !== "<") this.fail("invalid-xml", "expected element");
		this.i++;
		const tag = this.readName();
		const lower = tag.toLowerCase();
		const isAllowedStyle = lower === "style" && this.allowCssAnimationStyle;
		if (tag.includes(":") || (!isAllowedStyle && (FORBIDDEN_ELEMENTS.has(lower) || !ALLOWED_TAG_SET.has(lower)))) {
			this.fail("forbidden-element", tag);
		}
		this.elements++;
		if (this.elements > this.maxElements) this.fail("too-many-elements", `${this.elements}`);
		const { attrs, selfClosing } = this.parseAttributes();
		const node: ParsedNode = { tag, lower, attrs, children: [], depth };
		if (selfClosing) return node;
		for (;;) {
			if (this.i >= this.source.length) this.fail("invalid-xml", "unclosed element");
			if (this.source.startsWith("<!--", this.i)) {
				this.skipComment();
				continue;
			}
			if (this.source.startsWith("</", this.i)) {
				this.i += 2;
				const closeTag = this.readName();
				if (closeTag !== tag) this.fail("invalid-xml", "mismatched closing tag");
				this.skipWhitespace();
				if (this.source[this.i] !== ">") this.fail("invalid-xml", "malformed closing tag");
				this.i++;
				if (isAllowedStyle) validateStyleElementContent(node.children);
				return node;
			}
			if (this.source.startsWith("<!", this.i) || this.source.startsWith("<?", this.i)) {
				this.fail("invalid-xml", "unsupported declaration");
			}
			if (this.source[this.i] === "<") {
				node.children.push(this.parseElement(depth + 1));
				continue;
			}
			const next = this.source.indexOf("<", this.i);
			const end = next < 0 ? this.source.length : next;
			const text = decodeEntities(this.source.slice(this.i, end));
			this.i = end;
			if (text.length > 0) node.children.push(text);
		}
	}

	parse(): ParsedNode {
		const source = this.source;
		if (new TextEncoder().encode(source).length > this.maxBytes) {
			this.fail("too-large", "byte limit exceeded");
		}
		if (source.includes("\u0000")) this.fail("invalid-xml", "NUL in document");
		if (source.startsWith("\ufeff")) this.i = 1;
		this.skipMisc();
		this.skipXmlDeclaration();
		this.skipMisc();
		if (this.i >= source.length || source[this.i] !== "<") this.fail("not-svg", "no root element");
		if (source.startsWith("<!", this.i) || source.startsWith("<?", this.i)) {
			this.fail("invalid-xml", "DOCTYPE or processing instruction");
		}
		const root = this.parseElement(0);
		this.skipMisc();
		if (this.i !== source.length) this.fail("invalid-xml", "trailing content");
		if (root.lower !== "svg") this.fail("not-svg", root.tag);
		return root;
	}

	getElementCount(): number {
		return this.elements;
	}
}

function serializeNode(node: ParsedNode, extraRootAttrs?: Map<string, string>): string {
	const attrs = [...node.attrs];
	if (node.depth === 0 && extraRootAttrs) {
		for (const [name, value] of extraRootAttrs) {
			const lower = name.toLowerCase();
			const idx = attrs.findIndex(attr => attr.lower === lower);
			const next = { name, lower, value };
			if (idx >= 0) attrs[idx] = next;
			else attrs.push(next);
		}
	}
	const attrText = attrs.map(attr => ` ${attr.name}="${escapeAttr(attr.value)}"`).join("");
	if (node.children.length === 0) return `<${node.tag}${attrText}/>`;
	const inner = node.children
		.map(child => (typeof child === "string" ? escapeText(child) : serializeNode(child)))
		.join("");
	return `<${node.tag}${attrText}>${inner}</${node.tag}>`;
}

function getAttr(node: ParsedNode, lower: string): string | undefined {
	return node.attrs.find(attr => attr.lower === lower)?.value;
}

function normalizeOptions(options: SvgSanitizeOptions = {}): Required<SvgSanitizeOptions> {
	return {
		maxBytes: options.maxBytes ?? SVG_MAX_BYTES_SINGLE,
		maxDimension: options.maxDimension ?? SVG_MAX_DIMENSION,
		maxElements: options.maxElements ?? SVG_MAX_ELEMENTS,
		maxPathCommands: options.maxPathCommands ?? SVG_MAX_PATH_COMMANDS,
		maxDepth: options.maxDepth ?? SVG_MAX_DEPTH,
		allowCssAnimationStyle: options.allowCssAnimationStyle ?? false,
	};
}

/** Sanitize an SVG intended for wallpaper rendering (permits safe CSS `@keyframes` / `@media`). */
export function sanitizeWallpaperSvg(raw: string): SvgSanitizeResult {
	return sanitizeSvg(raw, {
		maxBytes: SVG_MAX_BYTES_SINGLE,
		maxDimension: 4096,
		allowCssAnimationStyle: true,
	});
}

/** Validate and sanitize an SVG document. See module doc for the contract. */
export function sanitizeSvg(input: string, options: SvgSanitizeOptions = {}): SvgSanitizeResult {
	const opts = normalizeOptions(options);
	if (typeof input !== "string") return { ok: false, error: "not-svg", detail: "input is not a string" };
	try {
		if (new TextEncoder().encode(input).length > opts.maxBytes) {
			return { ok: false, error: "too-large", detail: `${opts.maxBytes} byte limit` };
		}
		// A cheap pre-check gives the familiar "not an SVG document" error
		// before the XML parser rejects arbitrary text.
		if (!/<svg[\s>]/i.test(input)) return { ok: false, error: "not-svg", detail: "missing <svg> root" };
		const parser = new SvgParser(input, opts);
		const root = parser.parse();

		const rawW = parseNumericDimension(getAttr(root, "width"));
		const rawH = parseNumericDimension(getAttr(root, "height"));
		const viewBox = parseViewBox(getAttr(root, "viewbox"));
		const checkDimension = (value: number | null, label: string): number | null => {
			if (value === null) return null;
			if (!Number.isFinite(value) || value <= 0 || value > opts.maxDimension) {
				throw new SanitizeFailure("invalid-dimensions", `${label} out of range`);
			}
			return value;
		};
		const widthAttr = checkDimension(rawW, "width");
		const heightAttr = checkDimension(rawH, "height");
		let vb: SvgViewBox | null = null;
		if (viewBox) {
			if (
				!Number.isFinite(viewBox.x) ||
				!Number.isFinite(viewBox.y) ||
				viewBox.width <= 0 ||
				viewBox.height <= 0 ||
				viewBox.width > opts.maxDimension ||
				viewBox.height > opts.maxDimension
			) {
				throw new SanitizeFailure("invalid-dimensions", "viewBox out of range");
			}
			vb = viewBox;
		}
		const width = widthAttr ?? vb?.width ?? null;
		const height = heightAttr ?? vb?.height ?? null;
		if (width === null || height === null || width <= 0 || height <= 0) {
			throw new SanitizeFailure("invalid-dimensions", "no resolvable size");
		}

		// Normalize root presentation attributes: explicit numeric width/height
		// make the sanitized data URL decode to the intended intrinsic size.
		const extraRootAttrs = new Map<string, string>([
			["width", String(width)],
			["height", String(height)],
		]);
		const hasXmlns = root.attrs.some(attr => attr.lower === "xmlns");
		if (!hasXmlns) extraRootAttrs.set("xmlns", "http://www.w3.org/2000/svg");
		const usesXlink = root.children.some(function walk(node): boolean {
			if (typeof node === "string") return false;
			return node.attrs.some(attr => attr.lower === "xlink:href") || node.children.some(walk);
		});
		const hasXlinkNs = root.attrs.some(attr => attr.lower === "xmlns:xlink");
		if (usesXlink && !hasXlinkNs) extraRootAttrs.set("xmlns:xlink", "http://www.w3.org/1999/xlink");

		const svg = serializeNode(root, extraRootAttrs);
		return {
			ok: true,
			svg,
			width,
			height,
			viewBox: vb,
			bytes: new TextEncoder().encode(svg).length,
			elements: parser.getElementCount(),
		};
	} catch (err) {
		if (err instanceof SanitizeFailure) return { ok: false, error: err.code, detail: err.message };
		return { ok: false, error: "invalid-xml", detail: err instanceof Error ? err.message : String(err) };
	}
}

/** Encode a sanitized SVG as a data URL (base64, UTF-8 safe; browser + Bun). */
export function svgDataUrl(svg: string): string {
	const bytes = new TextEncoder().encode(svg);
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/** Map a sanitize failure to a stable, user-facing reason for logs/errors. */
export function svgSanitizeMessage(error: SvgSanitizeError): string {
	switch (error) {
		case "too-large":
			return "SVG file is too large";
		case "not-svg":
			return "File is not an SVG document";
		case "forbidden-element":
			return "SVG contains a forbidden element";
		case "forbidden-attribute":
			return "SVG contains an unsafe attribute";
		case "external-reference":
			return "SVG references an external or active resource";
		case "too-many-elements":
			return "SVG has too many elements";
		case "too-many-path-commands":
			return "SVG has too much path data";
		case "invalid-dimensions":
			return "SVG must declare dimensions between 1 and 2048";
		default:
			return "SVG is not well-formed";
	}
}

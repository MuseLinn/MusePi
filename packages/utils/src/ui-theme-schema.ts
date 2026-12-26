/**
 * Shared declarative UI theme plugin schema, JSONC parser, and validators.
 *
 * Runtime-agnostic (no Node/Bun/DOM imports) so the daemon (`UiThemeService`)
 * and the renderer (`@musepi/client-core`) enforce one contract for theme
 * JSONC parsing, color sanitization, Prism-to-tree-sitter syntax mapping, and
 * reserved built-in name protection.
 */

export type ThemeMode = "light" | "dark";

export interface ThemeSeeds {
	/** Core opaque `#rrggbb` seeds (drive OKLCH derivation and synced theme seeds). */
	background?: string;
	foreground?: string;
	primary?: string;
	primaryForeground?: string;
	codeForeground?: string;
	/** Optional surface/semantic/strong overrides (may carry alpha). */
	sidebar?: string;
	card?: string;
	inset?: string;
	overlay?: string;
	homeGlow?: string;
	border?: string;
	cardBorder?: string;
	link?: string;
	success?: string;
	warning?: string;
	error?: string;
	sidebarStrong?: string;
	cardStrong?: string;
	borderStrong?: string;
	cardBorderStrong?: string;
}

/** MusePi native tree-sitter syntax highlighting roles + optional code block surface. */
export interface ThemeSyntaxTokens {
	comment?: string;
	keyword?: string;
	function?: string;
	variable?: string;
	string?: string;
	number?: string;
	type?: string;
	operator?: string;
	punctuation?: string;
	codeBg?: string;
	codeFg?: string;
}

export type SyntaxTokenRole =
	| "comment"
	| "keyword"
	| "function"
	| "variable"
	| "string"
	| "number"
	| "type"
	| "operator"
	| "punctuation";

export const SYNTAX_TOKEN_ROLES: readonly SyntaxTokenRole[] = [
	"comment",
	"keyword",
	"function",
	"variable",
	"string",
	"number",
	"type",
	"operator",
	"punctuation",
] as const;

export type WallpaperSurfaceName = "home" | "chat" | "chatColumn";
export type WallpaperRendering = "auto" | "pixelated";

export interface ThemeWallpaperInteraction {
	parallax?: number;
	spotlight?: boolean;
	asciiField?: boolean;
	rippleOnClick?: boolean;
}

export interface ThemeWallpaperSpec {
	src: string;
	rendering?: WallpaperRendering;
	opacity?: number;
	interaction?: ThemeWallpaperInteraction;
}

export interface ResolvedWallpaperSurface {
	dataUrl: string;
	rendering: WallpaperRendering;
	opacity: number;
	kind: "svg" | "raster";
	interaction?: ThemeWallpaperInteraction;
}

export interface ResolvedThemeWallpapers {
	home?: ResolvedWallpaperSurface;
	chat?: ResolvedWallpaperSurface;
	chatColumn?: ResolvedWallpaperSurface;
}

export interface ThemeSwatches {
	bg: string;
	card: string;
	fg: string;
	accent: string;
}

export interface ResolvedPluginTheme {
	/** Globally unique theme id (`plugin:<pluginId>:<rawId>` or `user:<rawId>`). */
	id: string;
	/** File-declared id (or filename stem). */
	rawId: string;
	/** Display label shown in theme pickers; Dark+Light pair when matching. */
	label: string;
	mode: ThemeMode;
	source: "plugin" | "user";
	pluginId: string;
	pluginName: string;
	description?: string;
	seeds: ThemeSeeds;
	syntax?: ThemeSyntaxTokens;
	wallpapers?: ResolvedThemeWallpapers;
	swatches: ThemeSwatches;
}

export interface ThemeLoadError {
	source: string;
	file?: string;
	error: string;
}

/** Built-in theme ids reserved from plugin collisions. */
export const RESERVED_THEME_IDS: ReadonlySet<string> = new Set([
	"default",
	"default-animated",
	"warm",
	"cool",
	"midnight",
	"graphite",
	"anthro",
	"openchamber",
	"catppuccin",
	"nord",
	"tokyonight",
	"aura",
	"ayu",
	"dracula",
	"gruvbox",
	"kanagawa",
	"monokai",
	"solarized",
	"vesper",
	"plugin",
]);

/** Built-in display labels (lowercased) reserved across English/Chinese + Antigravity parity. */
export const RESERVED_THEME_LABELS: ReadonlySet<string> = new Set(
	[
		"Default",
		"Default Dark",
		"Default Light",
		"Legacy Dark",
		"Legacy Light",
		"Warm",
		"Cool",
		"Midnight",
		"Graphite",
		"Anthropic",
		"OpenChamber",
		"Catppuccin",
		"Everforest",
		"Gruvbox Material",
		"Nord",
		"Tokyo Night",
		"Aura",
		"Ayu",
		"Dracula",
		"Gruvbox",
		"Kanagawa",
		"Monokai",
		"One Dark Pro",
		"One Light",
		"Solarized",
		"Solarized Dark",
		"Solarized Light",
		"Vesper",
		"默认",
		"暖阳",
		"冷灰",
		"午夜蓝",
		"石墨",
		"神奈川",
	].map(label => label.toLowerCase()),
);

/** Strip JSONC `//` line comments, `/* *\/` block comments, and trailing commas safely. */
export function stripJsoncComments(raw: string): string {
	let out = "";
	let i = 0;
	let inString = false;
	const len = raw.length;
	while (i < len) {
		const ch = raw[i]!;
		if (inString) {
			out += ch;
			if (ch === "\\" && i + 1 < len) {
				out += raw[i + 1]!;
				i += 2;
				continue;
			}
			if (ch === '"') inString = false;
			i++;
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			i++;
			continue;
		}
		if (ch === "/" && raw[i + 1] === "/") {
			i += 2;
			while (i < len && raw[i] !== "\n" && raw[i] !== "\r") i++;
			continue;
		}
		if (ch === "/" && raw[i + 1] === "*") {
			i += 2;
			while (i < len && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
			i += 2;
			continue;
		}
		out += ch;
		i++;
	}
	// Strip trailing commas before `}` or `]` outside quoted strings.
	let cleaned = "";
	inString = false;
	for (let j = 0; j < out.length; j++) {
		const ch = out[j]!;
		if (inString) {
			cleaned += ch;
			if (ch === "\\" && j + 1 < out.length) {
				cleaned += out[j + 1]!;
				j++;
				continue;
			}
			if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			cleaned += ch;
			continue;
		}
		if (ch === ",") {
			let k = j + 1;
			while (k < out.length && (out[k] === " " || out[k] === "\t" || out[k] === "\r" || out[k] === "\n")) k++;
			if (out[k] === "}" || out[k] === "]") continue;
		}
		cleaned += ch;
	}
	return cleaned;
}

/** Parse a JSONC theme document into a plain object, or null on invalid syntax/shape. */
export function parseThemeJsonc(raw: string): Record<string, unknown> | null {
	if (typeof raw !== "string") return null;
	const source = raw.startsWith("\ufeff") ? raw.slice(1) : raw;
	try {
		const parsed: unknown = JSON.parse(stripJsoncComments(source));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

/** Normalize an opaque hex color (`#rgb` or `#rrggbb`) to lowercase `#rrggbb`. Rejects alpha/invalid. */
export function normalizeOpaqueHex(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	const short = /^#([0-9a-f]{3})$/.exec(trimmed);
	if (short) {
		const [r, g, b] = short[1]!;
		return `#${r}${r}${g}${g}${b}${b}`;
	}
	const full = /^#([0-9a-f]{6})$/.exec(trimmed);
	return full ? `#${full[1]}` : null;
}

const UNSAFE_CSS_VALUE_RE = /url\s*\(|@import|expression\s*\(|image-set\s*\(|javascript:|vbscript:|data:|;|\{|\}/i;
const SAFE_ALPHA_HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SAFE_COLOR_FUNC_RE = /^(?:oklch|oklab|rgba?|hsla?)\(\s*[\d.+%\s/-]+\)$/i;

/** Normalize a color value that may include alpha (`#rgb/#rgba/#rrggbb/#rrggbbaa` or safe `oklch/rgb/hsl`). */
export function normalizeAlphaColor(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || UNSAFE_CSS_VALUE_RE.test(trimmed)) return null;
	if (SAFE_ALPHA_HEX_RE.test(trimmed)) return trimmed.toLowerCase();
	if (SAFE_COLOR_FUNC_RE.test(trimmed)) return trimmed;
	return null;
}

const CORE_SEED_KEYS = ["background", "foreground", "primary", "primaryForeground", "codeForeground"] as const;
const EXTRA_SEED_KEYS = [
	"sidebar",
	"card",
	"inset",
	"overlay",
	"homeGlow",
	"border",
	"cardBorder",
	"link",
	"success",
	"warning",
	"error",
	"sidebarStrong",
	"cardStrong",
	"borderStrong",
	"cardBorderStrong",
] as const;

/** Normalize and sanitize a theme's `seeds` object. Unknown or invalid fields are dropped. */
export function normalizeThemeSeeds(raw: unknown): ThemeSeeds {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
	const input = raw as Record<string, unknown>;
	const out: ThemeSeeds = {};
	for (const key of CORE_SEED_KEYS) {
		const hex = normalizeOpaqueHex(input[key]);
		if (hex) out[key] = hex;
	}
	for (const key of EXTRA_SEED_KEYS) {
		const color = normalizeAlphaColor(input[key]);
		if (color) out[key] = color;
	}
	return out;
}

/** Fallback mapping from Antigravity/Prism token names to MusePi's 9 tree-sitter roles. */
const PRISM_TO_MUSEPI_SYNTAX_MAP: ReadonlyArray<readonly [string, SyntaxTokenRole]> = [
	["className", "type"],
	["constant", "number"],
	["builtin", "function"],
	["property", "variable"],
	["tag", "keyword"],
	["attrName", "variable"],
	["attrValue", "string"],
	["regex", "string"],
];

/** Normalize a theme's `syntax` object (native MusePi keys win over Prism aliases). */
export function normalizeSyntaxTokens(raw: unknown): ThemeSyntaxTokens | undefined {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
	const input = raw as Record<string, unknown>;
	const out: ThemeSyntaxTokens = {};
	for (const role of SYNTAX_TOKEN_ROLES) {
		const hex = normalizeOpaqueHex(input[role]);
		if (hex) out[role] = hex;
	}
	for (const [prismKey, role] of PRISM_TO_MUSEPI_SYNTAX_MAP) {
		if (out[role]) continue;
		const hex = normalizeOpaqueHex(input[prismKey]);
		if (hex) out[role] = hex;
	}
	const codeBg = normalizeOpaqueHex(input.codeBg);
	if (codeBg) out.codeBg = codeBg;
	const codeFg = normalizeOpaqueHex(input.codeFg);
	if (codeFg) out.codeFg = codeFg;
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Parse a raw wallpaper surface spec (`src`, `rendering`, `opacity`, `interaction`). */
export function parseWallpaperSpec(raw: unknown): ThemeWallpaperSpec | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const input = raw as Record<string, unknown>;
	if (typeof input.src !== "string") return null;
	const src = input.src.trim();
	if (!src) return null;
	const rendering: WallpaperRendering = input.rendering === "pixelated" ? "pixelated" : "auto";
	let opacity = 1;
	if (typeof input.opacity === "number" && Number.isFinite(input.opacity) && input.opacity > 0 && input.opacity <= 1) {
		opacity = input.opacity;
	}
	const spec: ThemeWallpaperSpec = { src, rendering, opacity };
	const rawInteraction = input.interaction;
	if (typeof rawInteraction === "object" && rawInteraction !== null && !Array.isArray(rawInteraction)) {
		const fields = rawInteraction as Record<string, unknown>;
		const interaction: ThemeWallpaperInteraction = {};
		if (typeof fields.parallax === "number" && Number.isFinite(fields.parallax) && fields.parallax > 0) {
			interaction.parallax = Math.min(24, fields.parallax);
		}
		if (fields.spotlight === true) interaction.spotlight = true;
		if (fields.asciiField === true) interaction.asciiField = true;
		if (fields.rippleOnClick === true) interaction.rippleOnClick = true;
		if (Object.keys(interaction).length > 0) spec.interaction = interaction;
	}
	return spec;
}

/** Parse theme mode: `"light"` (case-insensitive) or `"dark"` (default). */
export function normalizeThemeMode(raw: unknown): ThemeMode {
	return typeof raw === "string" && raw.trim().toLowerCase() === "light" ? "light" : "dark";
}

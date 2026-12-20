import { type CodeHighlightFn, useThemePreference } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CODE_THEME_CHANGED_EVENT, CODE_THEME_DARK_KEY, CODE_THEME_LIGHT_KEY } from "./appearance";
import { getBuiltinThemeProfile, type RequiredSyntaxPalette } from "./builtin-themes";
import { resolveActivePluginTheme, resolveActiveThemeId, useThemeCatalog, useUiThemePreferences } from "./theme";

/**
 * Desktop code highlighting: routes through the Electron preload bridge to
 * the main process, which runs the same Rust tree-sitter `highlightCode` the
 * TUI uses. The renderer is sandboxed and cannot load native modules, so the
 * ANSI-colored output comes back over IPC and is converted to DOM spans by
 * peer-client's `highlightToCodeHtml`.
 */

/** Preload bridge surface used by the renderer (`window.electronAPI`). */
export interface ElectronApi {
	highlightCode?: (code: string, lang: string | null, colors: Record<string, string>) => Promise<string | null>;
	/** Window glass toggle: true = native under-window vibrancy, false = opaque. */
	setWindowGlass?: (enabled: boolean) => Promise<unknown>;
}

/**
 * Token palettes (hex), one per color scheme. GitHub-flavored hues tuned for
 * the code-block backgrounds; the scheme split keeps dark-palette pastels
 * out of light blocks and vice versa.
 */
export const CODE_TOKEN_PALETTES = {
	light: {
		comment: "#6e7781",
		keyword: "#cf222e",
		function: "#8250df",
		variable: "#953800",
		string: "#0a3069",
		number: "#0550ae",
		type: "#116329",
		operator: "#cf222e",
		punctuation: "#57606a",
	},
	dark: {
		comment: "#8b949e",
		keyword: "#ff7b72",
		function: "#d2a8ff",
		variable: "#79c0ff",
		string: "#a5d6ff",
		number: "#79c0ff",
		type: "#ffa657",
		operator: "#ff7b72",
		punctuation: "#c9d1d9",
	},
} as const;

const EXPLICIT_CODE_TOKEN_PALETTES: Record<string, RequiredSyntaxPalette> = {
	"github-light": CODE_TOKEN_PALETTES.light,
	"github-dark": CODE_TOKEN_PALETTES.dark,
	"one-light": {
		comment: "#a0a1a7",
		keyword: "#a626a4",
		function: "#4078f2",
		variable: "#e45649",
		string: "#50a14f",
		number: "#986801",
		type: "#c18401",
		operator: "#0184bc",
		punctuation: "#383a42",
	},
	"solarized-light": {
		comment: "#93a1a1",
		keyword: "#859900",
		function: "#268bd2",
		variable: "#586e75",
		string: "#2aa198",
		number: "#d33682",
		type: "#b58900",
		operator: "#cb4b16",
		punctuation: "#657b83",
	},
	"one-dark": {
		comment: "#7f848e",
		keyword: "#c678dd",
		function: "#61afef",
		variable: "#e06c75",
		string: "#98c379",
		number: "#d19a66",
		type: "#e5c07b",
		operator: "#56b6c2",
		punctuation: "#abb2bf",
	},
	dracula: {
		comment: "#7e8ab0",
		keyword: "#ff79c6",
		function: "#50fa7b",
		variable: "#f8f8f2",
		string: "#f1fa8c",
		number: "#bd93f9",
		type: "#8be9fd",
		operator: "#ff79c6",
		punctuation: "#bfc4d4",
	},
};

function readStoredCodeThemeId(scheme: "light" | "dark"): string {
	try {
		const key = scheme === "light" ? CODE_THEME_LIGHT_KEY : CODE_THEME_DARK_KEY;
		return localStorage.getItem(key) ?? "theme";
	} catch {
		return "theme";
	}
}

/** Resolve the concrete 9-token tree-sitter syntax palette for a scheme, active UI theme, and code theme pick. */
export function resolveCodeTokenPalette(
	scheme: "light" | "dark",
	codeThemeId?: string | null,
): RequiredSyntaxPalette {
	const chosen = codeThemeId ?? readStoredCodeThemeId(scheme);
	if (chosen && chosen !== "theme" && EXPLICIT_CODE_TOKEN_PALETTES[chosen]) {
		return EXPLICIT_CODE_TOKEN_PALETTES[chosen]!;
	}
	const plugin = resolveActivePluginTheme(scheme);
	const base = getBuiltinThemeProfile(resolveActiveThemeId(scheme), scheme).syntax;
	const fallback: RequiredSyntaxPalette = {
		comment: base.comment,
		keyword: base.keyword,
		function: base.function,
		variable: base.variable,
		string: base.string,
		number: base.number,
		type: base.type,
		operator: base.operator,
		punctuation: base.punctuation,
	};
	if (!plugin?.syntax) return fallback;
	return {
		comment: plugin.syntax.comment ?? fallback.comment,
		keyword: plugin.syntax.keyword ?? fallback.keyword,
		function: plugin.syntax.function ?? fallback.function,
		variable: plugin.syntax.variable ?? fallback.variable,
		string: plugin.syntax.string ?? fallback.string,
		number: plugin.syntax.number ?? fallback.number,
		type: plugin.syntax.type ?? fallback.type,
		operator: plugin.syntax.operator ?? fallback.operator,
		punctuation: plugin.syntax.punctuation ?? fallback.punctuation,
	};
}

const ansi = (hex: string): string => {
	const n = Number.parseInt(hex.slice(1), 16);
	return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
};

/**
 * Highlight via the Electron bridge; null when running in a plain browser
 * (no preload API) or the addon is unavailable — callers fall back to plain.
 */
export async function nativeHighlight(
	code: string,
	lang: string | undefined,
	scheme: "light" | "dark",
	paletteOverride?: RequiredSyntaxPalette,
): Promise<string | null> {
	const api = (window as unknown as { electronAPI?: ElectronApi }).electronAPI;
	if (!api?.highlightCode) return null;
	const palette = paletteOverride ?? resolveCodeTokenPalette(scheme);
	const colors: Record<string, string> = {};
	for (const [role, hex] of Object.entries(palette)) colors[role] = ansi(hex);
	try {
		const out = await api.highlightCode(code, lang ?? null, colors);
		return typeof out === "string" && out.length > 0 ? out : null;
	} catch {
		return null;
	}
}

/**
 * Chat-block highlighter bound to the resolved color scheme, active UI theme
 * (including plugin themes), and code theme preference.
 */
export function useChatHighlight(): CodeHighlightFn {
	const { resolved } = useThemePreference();
	const { lightThemeId, darkThemeId, unifiedMode, unifiedThemeId } = useUiThemePreferences();
	const catalog = useThemeCatalog();
	const [codeThemeTick, setCodeThemeTick] = useState(0);
	useEffect(() => {
		const bump = (): void => setCodeThemeTick(v => v + 1);
		window.addEventListener(CODE_THEME_CHANGED_EVENT, bump);
		return () => window.removeEventListener(CODE_THEME_CHANGED_EVENT, bump);
	}, []);
	const palette = useMemo(
		() => resolveCodeTokenPalette(resolved),
		[resolved, lightThemeId, darkThemeId, unifiedMode, unifiedThemeId, catalog.pluginThemes, codeThemeTick],
	);
	const signature = useMemo(() => Object.values(palette).join("|"), [palette]);
	return useCallback((code, lang) => nativeHighlight(code, lang, resolved, palette), [resolved, signature, palette]);
}

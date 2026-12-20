/**
 * Upgraded built-in MusePi theme metadata: per-theme visual swatches,
 * harmonious 9-token tree-sitter syntax palettes (+ code block surfaces),
 * atmospheric Home radial glows, link/inline-code hues, and curated ambient
 * SVG Home wallpapers (rendered strictly via `<img src="data:image/svg+xml,...">`).
 */
import { svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import type {
	ResolvedWallpaperSurface,
	SyntaxTokenRole,
	ThemeMode,
	ThemeSwatches,
	ThemeSyntaxTokens,
} from "@musepi/pi-utils/ui-theme-schema";

export type RequiredSyntaxPalette = Record<SyntaxTokenRole, string>;

export interface BuiltinThemeRichProfile {
	swatches: ThemeSwatches;
	syntax: RequiredSyntaxPalette & { codeBg: string; codeFg: string };
	homeGlow: string;
	link: string;
	codeForeground: string;
	homeWallpaper?: ResolvedWallpaperSurface;
}

function makeAmbientSvg(body: string, styleCss = ""): ResolvedWallpaperSurface {
	const style = styleCss ? `<style>${styleCss}</style>` : "";
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">${style}${body}</svg>`;
	return { dataUrl: svgDataUrl(svg), rendering: "auto", opacity: 0.9, kind: "svg" };
}

/** Curated subtle ambient Home wallpapers for MusePi flagship built-in themes. */
const AMBIENT_WALLPAPERS = {
	defaultDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="22%" r="58%">
				<stop offset="0%" stop-color="#d9a441" stop-opacity="0.20"/>
				<stop offset="45%" stop-color="#b8862f" stop-opacity="0.06"/>
				<stop offset="100%" stop-color="#181715" stop-opacity="0"/>
			</radialGradient>
			<radialGradient id="g2" cx="20%" cy="15%" r="40%">
				<stop offset="0%" stop-color="#5ad8e6" stop-opacity="0.06"/>
				<stop offset="100%" stop-color="#181715" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<rect width="1600" height="1000" fill="url(#g2)"/>
		<g class="meridian" fill="none" stroke="#d9a441" stroke-linecap="round">
			<ellipse cx="800" cy="430" rx="580" ry="260" stroke-opacity="0.11" stroke-width="1"/>
			<ellipse cx="800" cy="430" rx="440" ry="185" stroke-opacity="0.08" stroke-width="1" stroke-dasharray="6 10"/>
			<path d="M120 620 Q800 310 1480 620" stroke-opacity="0.09" stroke-width="1"/>
			<circle cx="800" cy="170" r="3" fill="#d9a441" fill-opacity="0.28"/>
			<circle cx="380" cy="315" r="2" fill="#d9a441" fill-opacity="0.22"/>
			<circle cx="1220" cy="315" r="2" fill="#5ad8e6" fill-opacity="0.20"/>
		</g>`,
		`@keyframes pulse { 0% { opacity: 0.72; } 100% { opacity: 1; } }
		.meridian { animation: pulse 14s ease-in-out infinite alternate; }
		@media (prefers-reduced-motion: reduce) { .meridian { animation: none; } }`,
	),
	defaultLight: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="20%" r="58%">
				<stop offset="0%" stop-color="#d9a441" stop-opacity="0.18"/>
				<stop offset="50%" stop-color="#e8d9be" stop-opacity="0.09"/>
				<stop offset="100%" stop-color="#faf8f5" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g fill="none" stroke="#9e6b1e" stroke-linecap="round">
			<ellipse cx="800" cy="430" rx="580" ry="260" stroke-opacity="0.13" stroke-width="1"/>
			<ellipse cx="800" cy="430" rx="440" ry="185" stroke-opacity="0.08" stroke-width="1" stroke-dasharray="6 10"/>
			<path d="M120 620 Q800 310 1480 620" stroke-opacity="0.10" stroke-width="1"/>
			<circle cx="800" cy="170" r="3" fill="#9e6b1e" fill-opacity="0.26"/>
		</g>`,
	),
	midnightDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="18%" r="60%">
				<stop offset="0%" stop-color="#7c96f8" stop-opacity="0.22"/>
				<stop offset="55%" stop-color="#4c5db5" stop-opacity="0.06"/>
				<stop offset="100%" stop-color="#0f121e" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g fill="none" stroke="#94adff" stroke-opacity="0.12" stroke-width="1">
			<path d="M260 220 L520 180 L760 260 L1020 165 L1290 250"/>
			<circle cx="260" cy="220" r="2.5" fill="#b4c6ff" fill-opacity="0.35"/>
			<circle cx="520" cy="180" r="2" fill="#b4c6ff" fill-opacity="0.28"/>
			<circle cx="760" cy="260" r="3" fill="#b4c6ff" fill-opacity="0.4"/>
			<circle cx="1020" cy="165" r="2" fill="#b4c6ff" fill-opacity="0.3"/>
			<circle cx="1290" cy="250" r="2.5" fill="#b4c6ff" fill-opacity="0.32"/>
		</g>`,
	),
	catppuccinDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="35%" cy="18%" r="55%">
				<stop offset="0%" stop-color="#cba6f7" stop-opacity="0.20"/>
				<stop offset="100%" stop-color="#1e1e2e" stop-opacity="0"/>
			</radialGradient>
			<radialGradient id="g2" cx="68%" cy="28%" r="48%">
				<stop offset="0%" stop-color="#f5c2e7" stop-opacity="0.13"/>
				<stop offset="100%" stop-color="#1e1e2e" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<rect width="1600" height="1000" fill="url(#g2)"/>
		<path d="M-80 440 Q420 260 880 390 T1680 300" fill="none" stroke="#cba6f7" stroke-opacity="0.12" stroke-width="1.2"/>
		<path d="M-80 490 Q460 320 940 440 T1680 360" fill="none" stroke="#89dceb" stroke-opacity="0.09" stroke-width="1"/>`,
	),
	tokyonightDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="20%" r="60%">
				<stop offset="0%" stop-color="#7aa2f7" stop-opacity="0.22"/>
				<stop offset="50%" stop-color="#bb9af7" stop-opacity="0.08"/>
				<stop offset="100%" stop-color="#131520" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g fill="none" stroke="#7aa2f7" stroke-opacity="0.09" stroke-width="1">
			<path d="M0 440 H1600 M0 520 H1600 M0 600 H1600"/>
			<path d="M800 320 L180 760 M800 320 L480 760 M800 320 L800 760 M800 320 L1120 760 M800 320 L1420 760"/>
		</g>`,
	),
	nordDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="42%" cy="16%" r="58%">
				<stop offset="0%" stop-color="#88c0d0" stop-opacity="0.18"/>
				<stop offset="55%" stop-color="#5e81ac" stop-opacity="0.07"/>
				<stop offset="100%" stop-color="#202530" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<path d="M0 360 C340 240 620 420 980 280 C1240 180 1440 260 1600 220" fill="none" stroke="#8fbcbb" stroke-opacity="0.13" stroke-width="1.2"/>`,
	),
	kanagawaDark: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="24%" r="58%">
				<stop offset="0%" stop-color="#e46876" stop-opacity="0.14"/>
				<stop offset="55%" stop-color="#7e9cd8" stop-opacity="0.07"/>
				<stop offset="100%" stop-color="#1a1a22" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g fill="none" stroke="#dcd7ba" stroke-opacity="0.09" stroke-width="1">
			<path d="M-40 520 Q280 410 600 520 T1240 520 T1880 520"/>
			<path d="M-40 560 Q280 450 600 560 T1240 560 T1880 560"/>
		</g>`,
	),
	warmLight: makeAmbientSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="18%" r="58%">
				<stop offset="0%" stop-color="#e09a4a" stop-opacity="0.17"/>
				<stop offset="60%" stop-color="#f2dfd0" stop-opacity="0.08"/>
				<stop offset="100%" stop-color="#fcf8f2" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<path d="M100 560 Q800 320 1500 560" fill="none" stroke="#b97228" stroke-opacity="0.11" stroke-width="1"/>`,
	),
};

const MUSEPI_DARK_SYNTAX: RequiredSyntaxPalette & { codeBg: string; codeFg: string } = {
	codeBg: "#151412",
	codeFg: "#ede7db",
	comment: "#8f887b",
	keyword: "#e2b25c",
	function: "#7ec8e3",
	variable: "#e8e0d2",
	string: "#9ec88c",
	number: "#e39b6d",
	type: "#c5a3f0",
	operator: "#d9a441",
	punctuation: "#b4ab9c",
};

const MUSEPI_LIGHT_SYNTAX: RequiredSyntaxPalette & { codeBg: string; codeFg: string } = {
	codeBg: "#f4f1ea",
	codeFg: "#2b2118",
	comment: "#7d7163",
	keyword: "#9a5d10",
	function: "#2f5f9e",
	variable: "#3d2f23",
	string: "#2f6f44",
	number: "#a8442a",
	type: "#6a429c",
	operator: "#8a5a18",
	punctuation: "#6e6357",
};

const DARK_PROFILES: Record<string, BuiltinThemeRichProfile> = {
	default: {
		swatches: { bg: "#181715", card: "#22201d", fg: "#ede7db", accent: "#d9a441" },
		syntax: MUSEPI_DARK_SYNTAX,
		homeGlow: "rgba(217, 164, 65, 0.16)",
		link: "#e2b25c",
		codeForeground: "#e8c477",
		homeWallpaper: AMBIENT_WALLPAPERS.defaultDark,
	},
	midnight: {
		swatches: { bg: "#0f121e", card: "#161b2c", fg: "#e2e6f3", accent: "#7c96f8" },
		syntax: {
			codeBg: "#0c0f19",
			codeFg: "#e2e6f3",
			comment: "#6c7696",
			keyword: "#a39eff",
			function: "#72b7ff",
			variable: "#d4dcf5",
			string: "#7fd6b3",
			number: "#f6b274",
			type: "#82d4f0",
			operator: "#9aa8ff",
			punctuation: "#99a3c2",
		},
		homeGlow: "rgba(124, 150, 248, 0.18)",
		link: "#8da6ff",
		codeForeground: "#9fb5ff",
		homeWallpaper: AMBIENT_WALLPAPERS.midnightDark,
	},
	graphite: {
		swatches: { bg: "#10100f", card: "#171715", fg: "#ecebe6", accent: "#c7c5bc" },
		syntax: {
			codeBg: "#0d0d0c",
			codeFg: "#ecebe6",
			comment: "#777670",
			keyword: "#d6d2c4",
			function: "#b8c7d4",
			variable: "#e4e2da",
			string: "#a6bea8",
			number: "#cfb092",
			type: "#bfb4cf",
			operator: "#a9a79d",
			punctuation: "#95938a",
		},
		homeGlow: "rgba(210, 208, 198, 0.10)",
		link: "#d4d2c9",
		codeForeground: "#d9d6cc",
	},
	anthro: {
		swatches: { bg: "#252422", card: "#2e2c29", fg: "#faf8f4", accent: "#d97757" },
		syntax: {
			codeBg: "#1e1d1b",
			codeFg: "#f5f1e8",
			comment: "#8f897e",
			keyword: "#e38b6b",
			function: "#88b4e3",
			variable: "#efeae0",
			string: "#a6c98a",
			number: "#e8b36b",
			type: "#cca8e8",
			operator: "#d97757",
			punctuation: "#b5aea2",
		},
		homeGlow: "rgba(217, 119, 87, 0.15)",
		link: "#e38b6b",
		codeForeground: "#ea9c7f",
	},
	openchamber: {
		swatches: { bg: "#14100f", card: "#1d1a18", fg: "#cac5ba", accent: "#c99b4f" },
		syntax: {
			codeBg: "#100d0c",
			codeFg: "#d9d4c9",
			comment: "#7d7569",
			keyword: "#d8a85c",
			function: "#88b4c9",
			variable: "#d4cec2",
			string: "#9ab886",
			number: "#d68c6b",
			type: "#bba1cc",
			operator: "#c99b4f",
			punctuation: "#9e9689",
		},
		homeGlow: "rgba(201, 155, 79, 0.14)",
		link: "#d8a85c",
		codeForeground: "#dbb470",
	},
	catppuccin: {
		swatches: { bg: "#1e1e2e", card: "#2a2b3d", fg: "#cdd6f4", accent: "#cba6f7" },
		syntax: {
			codeBg: "#181825",
			codeFg: "#cdd6f4",
			comment: "#7f849c",
			keyword: "#cba6f7",
			function: "#89b4fa",
			variable: "#cdd6f4",
			string: "#a6e3a1",
			number: "#fab387",
			type: "#f9e2af",
			operator: "#89dceb",
			punctuation: "#9399b2",
		},
		homeGlow: "rgba(203, 166, 247, 0.18)",
		link: "#89b4fa",
		codeForeground: "#f5c2e7",
		homeWallpaper: AMBIENT_WALLPAPERS.catppuccinDark,
	},
	nord: {
		swatches: { bg: "#202530", card: "#252b38", fg: "#e5e9f0", accent: "#88c0d0" },
		syntax: {
			codeBg: "#1b2029",
			codeFg: "#e5e9f0",
			comment: "#7b88a1",
			keyword: "#81a1c1",
			function: "#88c0d0",
			variable: "#d8dee9",
			string: "#a3be8c",
			number: "#b48ead",
			type: "#8fbcbb",
			operator: "#81a1c1",
			punctuation: "#a8b3c7",
		},
		homeGlow: "rgba(136, 192, 208, 0.16)",
		link: "#88c0d0",
		codeForeground: "#8fbcbb",
		homeWallpaper: AMBIENT_WALLPAPERS.nordDark,
	},
	tokyonight: {
		swatches: { bg: "#131520", card: "#191c2b", fg: "#c0caf5", accent: "#7aa2f7" },
		syntax: {
			codeBg: "#0f111a",
			codeFg: "#c0caf5",
			comment: "#6c769d",
			keyword: "#bb9af7",
			function: "#7aa2f7",
			variable: "#c0caf5",
			string: "#9ece6a",
			number: "#ff9e64",
			type: "#2ac3de",
			operator: "#89ddff",
			punctuation: "#8d96bd",
		},
		homeGlow: "rgba(122, 162, 247, 0.18)",
		link: "#7aa2f7",
		codeForeground: "#7dcfff",
		homeWallpaper: AMBIENT_WALLPAPERS.tokyonightDark,
	},
	aura: {
		swatches: { bg: "#15131b", card: "#201c2a", fg: "#edecee", accent: "#a277ff" },
		syntax: {
			codeBg: "#110f16",
			codeFg: "#edecee",
			comment: "#7a748a",
			keyword: "#a277ff",
			function: "#ffca85",
			variable: "#edecee",
			string: "#61ffca",
			number: "#f694ff",
			type: "#82e2ff",
			operator: "#a277ff",
			punctuation: "#a39db3",
		},
		homeGlow: "rgba(162, 119, 255, 0.17)",
		link: "#a277ff",
		codeForeground: "#61ffca",
	},
	ayu: {
		swatches: { bg: "#0f1419", card: "#192028", fg: "#d8dbe0", accent: "#ffb454" },
		syntax: {
			codeBg: "#0b0e14",
			codeFg: "#bfbdb6",
			comment: "#6c7580",
			keyword: "#ff8f40",
			function: "#ffb454",
			variable: "#bfbdb6",
			string: "#aad94c",
			number: "#d2a6ff",
			type: "#59c2ff",
			operator: "#f29668",
			punctuation: "#8c95a0",
		},
		homeGlow: "rgba(255, 180, 84, 0.15)",
		link: "#59c2ff",
		codeForeground: "#ffb454",
	},
	dracula: {
		swatches: { bg: "#1e1f29", card: "#282a36", fg: "#f8f8f2", accent: "#bd93f9" },
		syntax: {
			codeBg: "#191a21",
			codeFg: "#f8f8f2",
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
		homeGlow: "rgba(189, 147, 249, 0.17)",
		link: "#8be9fd",
		codeForeground: "#ff79c6",
	},
	gruvbox: {
		swatches: { bg: "#1d2021", card: "#282828", fg: "#ebdbb2", accent: "#fabd2f" },
		syntax: {
			codeBg: "#17191a",
			codeFg: "#ebdbb2",
			comment: "#928374",
			keyword: "#fb4934",
			function: "#b8bb26",
			variable: "#ebdbb2",
			string: "#b8bb26",
			number: "#d3869b",
			type: "#fabd2f",
			operator: "#fe8019",
			punctuation: "#bdae93",
		},
		homeGlow: "rgba(250, 189, 47, 0.14)",
		link: "#83a598",
		codeForeground: "#fabd2f",
	},
	kanagawa: {
		swatches: { bg: "#1a1a22", card: "#22222d", fg: "#dcd7ba", accent: "#e46876" },
		syntax: {
			codeBg: "#14141b",
			codeFg: "#dcd7ba",
			comment: "#7c7b72",
			keyword: "#957fb8",
			function: "#7e9cd8",
			variable: "#dcd7ba",
			string: "#98bb6c",
			number: "#d27e99",
			type: "#7aa89f",
			operator: "#c0a36e",
			punctuation: "#9cabca",
		},
		homeGlow: "rgba(228, 104, 118, 0.15)",
		link: "#7fb4ca",
		codeForeground: "#e6c384",
		homeWallpaper: AMBIENT_WALLPAPERS.kanagawaDark,
	},
	monokai: {
		swatches: { bg: "#1e1f1c", card: "#272822", fg: "#f8f8f2", accent: "#f92672" },
		syntax: {
			codeBg: "#171815",
			codeFg: "#f8f8f2",
			comment: "#8f8d7b",
			keyword: "#f92672",
			function: "#a6e22e",
			variable: "#f8f8f2",
			string: "#e6db74",
			number: "#ae81ff",
			type: "#66d9ef",
			operator: "#f92672",
			punctuation: "#c4c4b8",
		},
		homeGlow: "rgba(249, 38, 114, 0.14)",
		link: "#66d9ef",
		codeForeground: "#a6e22e",
	},
	solarized: {
		swatches: { bg: "#00242e", card: "#07303c", fg: "#a8b8ba", accent: "#268bd2" },
		syntax: {
			codeBg: "#001d26",
			codeFg: "#9eb2b6",
			comment: "#6c848a",
			keyword: "#859900",
			function: "#268bd2",
			variable: "#b5c2c2",
			string: "#2aa198",
			number: "#d33682",
			type: "#b58900",
			operator: "#cb4b16",
			punctuation: "#839496",
		},
		homeGlow: "rgba(38, 139, 210, 0.16)",
		link: "#268bd2",
		codeForeground: "#2aa198",
	},
	vesper: {
		swatches: { bg: "#101010", card: "#181818", fg: "#d9d9d9", accent: "#ffc799" },
		syntax: {
			codeBg: "#0c0c0c",
			codeFg: "#d9d9d9",
			comment: "#7d7d7d",
			keyword: "#ffc799",
			function: "#ffc799",
			variable: "#e0e0e0",
			string: "#99ffe4",
			number: "#ffc799",
			type: "#e8b48a",
			operator: "#a0a0a0",
			punctuation: "#8b8b8b",
		},
		homeGlow: "rgba(255, 199, 153, 0.13)",
		link: "#ffc799",
		codeForeground: "#99ffe4",
	},
};

const LIGHT_PROFILES: Record<string, BuiltinThemeRichProfile> = {
	default: {
		swatches: { bg: "#faf8f5", card: "#ffffff", fg: "#2b2118", accent: "#a87624" },
		syntax: MUSEPI_LIGHT_SYNTAX,
		homeGlow: "rgba(217, 164, 65, 0.13)",
		link: "#9a6614",
		codeForeground: "#8a5a18",
		homeWallpaper: AMBIENT_WALLPAPERS.defaultLight,
	},
	warm: {
		swatches: { bg: "#fcf8f2", card: "#ffffff", fg: "#291e14", accent: "#b97228" },
		syntax: {
			...MUSEPI_LIGHT_SYNTAX,
			codeBg: "#f5eee3",
			keyword: "#9e510e",
			operator: "#9e510e",
		},
		homeGlow: "rgba(224, 154, 74, 0.14)",
		link: "#9e510e",
		codeForeground: "#8f4e16",
		homeWallpaper: AMBIENT_WALLPAPERS.warmLight,
	},
	cool: {
		swatches: { bg: "#f7f9fc", card: "#ffffff", fg: "#1c2330", accent: "#396dc4" },
		syntax: {
			codeBg: "#eef2f8",
			codeFg: "#1c2330",
			comment: "#647084",
			keyword: "#2b5cb8",
			function: "#6540a8",
			variable: "#263042",
			string: "#206b4e",
			number: "#b04335",
			type: "#0c6e7f",
			operator: "#2b5cb8",
			punctuation: "#5a667a",
		},
		homeGlow: "rgba(57, 109, 196, 0.12)",
		link: "#2b5cb8",
		codeForeground: "#2252a6",
	},
	anthro: {
		swatches: { bg: "#faf9f5", card: "#ffffff", fg: "#191816", accent: "#b85c3d" },
		syntax: {
			...MUSEPI_LIGHT_SYNTAX,
			codeBg: "#f3f1ea",
			keyword: "#a84a2c",
			operator: "#a84a2c",
		},
		homeGlow: "rgba(184, 92, 61, 0.11)",
		link: "#a84a2c",
		codeForeground: "#9e482b",
	},
	openchamber: {
		swatches: { bg: "#f8f6f2", card: "#ffffff", fg: "#37352f", accent: "#9a732a" },
		syntax: { ...MUSEPI_LIGHT_SYNTAX, codeBg: "#f1eee8" },
		homeGlow: "rgba(154, 115, 42, 0.11)",
		link: "#8c651d",
		codeForeground: "#825d1a",
	},
	catppuccin: {
		swatches: { bg: "#eff1f5", card: "#ffffff", fg: "#4c4f69", accent: "#8839ef" },
		syntax: {
			codeBg: "#e6e9ef",
			codeFg: "#4c4f69",
			comment: "#7c7f93",
			keyword: "#8839ef",
			function: "#1e66f5",
			variable: "#4c4f69",
			string: "#40a02b",
			number: "#fe640b",
			type: "#df8e1d",
			operator: "#04a5e5",
			punctuation: "#6c6f85",
		},
		homeGlow: "rgba(136, 57, 239, 0.10)",
		link: "#1e66f5",
		codeForeground: "#8839ef",
	},
	nord: {
		swatches: { bg: "#eceff4", card: "#f5f7fa", fg: "#2e3440", accent: "#5e81ac" },
		syntax: {
			codeBg: "#e5e9f0",
			codeFg: "#2e3440",
			comment: "#6c768a",
			keyword: "#5e81ac",
			function: "#2e6e88",
			variable: "#2e3440",
			string: "#4a7542",
			number: "#93598a",
			type: "#327a78",
			operator: "#5e81ac",
			punctuation: "#4c566a",
		},
		homeGlow: "rgba(94, 129, 172, 0.12)",
		link: "#426a99",
		codeForeground: "#2e6e88",
	},
	tokyonight: {
		swatches: { bg: "#e1e2e7", card: "#e9eaf0", fg: "#3760bf", accent: "#2e7de9" },
		syntax: {
			codeBg: "#d5d6db",
			codeFg: "#343b58",
			comment: "#6c7086",
			keyword: "#7847bd",
			function: "#2e7de9",
			variable: "#343b58",
			string: "#467035",
			number: "#b15c00",
			type: "#007197",
			operator: "#006a83",
			punctuation: "#5c6482",
		},
		homeGlow: "rgba(46, 125, 233, 0.11)",
		link: "#2e7de9",
		codeForeground: "#7847bd",
	},
	aura: {
		swatches: { bg: "#f4effa", card: "#faf7ff", fg: "#2c2240", accent: "#7b4be0" },
		syntax: {
			codeBg: "#ebe4f5",
			codeFg: "#2c2240",
			comment: "#72688a",
			keyword: "#7b4be0",
			function: "#a45e00",
			variable: "#2c2240",
			string: "#1c7a5c",
			number: "#b32e98",
			type: "#12739e",
			operator: "#7b4be0",
			punctuation: "#5c5273",
		},
		homeGlow: "rgba(123, 75, 224, 0.11)",
		link: "#6a3bc9",
		codeForeground: "#7b4be0",
	},
	ayu: {
		swatches: { bg: "#faf7f0", card: "#ffffff", fg: "#394652", accent: "#c77d14" },
		syntax: {
			codeBg: "#f2eee4",
			codeFg: "#394652",
			comment: "#78828c",
			keyword: "#c45a00",
			function: "#b37300",
			variable: "#394652",
			string: "#578016",
			number: "#7c4bc4",
			type: "#1d74a8",
			operator: "#c45a00",
			punctuation: "#636e7a",
		},
		homeGlow: "rgba(199, 125, 20, 0.12)",
		link: "#1d74a8",
		codeForeground: "#b37300",
	},
	dracula: {
		swatches: { bg: "#f8f8f2", card: "#ffffff", fg: "#282a36", accent: "#7c4dff" },
		syntax: {
			codeBg: "#efefe8",
			codeFg: "#282a36",
			comment: "#6c7394",
			keyword: "#c22183",
			function: "#1f7d3a",
			variable: "#282a36",
			string: "#8a6d00",
			number: "#6f42c1",
			type: "#0c758f",
			operator: "#c22183",
			punctuation: "#585b70",
		},
		homeGlow: "rgba(124, 77, 255, 0.10)",
		link: "#6f42c1",
		codeForeground: "#c22183",
	},
	gruvbox: {
		swatches: { bg: "#fbf1c7", card: "#fdf6d8", fg: "#3c3836", accent: "#b57614" },
		syntax: {
			codeBg: "#f2e5bc",
			codeFg: "#3c3836",
			comment: "#7c6f64",
			keyword: "#9d0006",
			function: "#79740e",
			variable: "#3c3836",
			string: "#79740e",
			number: "#8f3f71",
			type: "#b57614",
			operator: "#af3a03",
			punctuation: "#665c54",
		},
		homeGlow: "rgba(181, 118, 20, 0.12)",
		link: "#076678",
		codeForeground: "#9d0006",
	},
	kanagawa: {
		swatches: { bg: "#f2ecbc", card: "#f7f3d2", fg: "#3a3933", accent: "#c84053" },
		syntax: {
			codeBg: "#e8e2b5",
			codeFg: "#3a3933",
			comment: "#716e5e",
			keyword: "#624c83",
			function: "#4d699b",
			variable: "#3a3933",
			string: "#5a7033",
			number: "#b35b79",
			type: "#4c7a73",
			operator: "#836f4a",
			punctuation: "#615e52",
		},
		homeGlow: "rgba(200, 64, 83, 0.10)",
		link: "#4d699b",
		codeForeground: "#a83848",
	},
	monokai: {
		swatches: { bg: "#f8f8f2", card: "#ffffff", fg: "#2d2d27", accent: "#c91b5e" },
		syntax: {
			codeBg: "#efefea",
			codeFg: "#2d2d27",
			comment: "#757363",
			keyword: "#c91b5e",
			function: "#4e7c00",
			variable: "#2d2d27",
			string: "#8a7500",
			number: "#6f42c1",
			type: "#007a94",
			operator: "#c91b5e",
			punctuation: "#5c5b52",
		},
		homeGlow: "rgba(201, 27, 94, 0.10)",
		link: "#007a94",
		codeForeground: "#c91b5e",
	},
	solarized: {
		swatches: { bg: "#fdf6e3", card: "#fffcf0", fg: "#4f5f66", accent: "#268bd2" },
		syntax: {
			codeBg: "#f5edd6",
			codeFg: "#46575e",
			comment: "#7b898c",
			keyword: "#6c7f00",
			function: "#1f78b8",
			variable: "#46575e",
			string: "#1f857d",
			number: "#b82d6f",
			type: "#997400",
			operator: "#b54210",
			punctuation: "#657b83",
		},
		homeGlow: "rgba(38, 139, 210, 0.11)",
		link: "#1f78b8",
		codeForeground: "#1f857d",
	},
	vesper: {
		swatches: { bg: "#f7f6f4", card: "#ffffff", fg: "#1f1f1f", accent: "#b06526" },
		syntax: {
			codeBg: "#eeedea",
			codeFg: "#1f1f1f",
			comment: "#707070",
			keyword: "#a35a1d",
			function: "#a35a1d",
			variable: "#2a2a2a",
			string: "#1d7a64",
			number: "#a35a1d",
			type: "#8c4f1c",
			operator: "#5a5a5a",
			punctuation: "#666666",
		},
		homeGlow: "rgba(176, 101, 38, 0.11)",
		link: "#9c551a",
		codeForeground: "#1d7a64",
	},
};

/** Resolve the upgraded rich profile for a built-in theme id + scheme. */
export function getBuiltinThemeProfile(id: string, mode: ThemeMode): BuiltinThemeRichProfile {
	const table = mode === "light" ? LIGHT_PROFILES : DARK_PROFILES;
	return table[id] ?? table.default!;
}

/** Extract a portable `ThemeSyntaxTokens` object from a built-in theme profile. */
export function getBuiltinThemeSyntax(id: string, mode: ThemeMode): ThemeSyntaxTokens {
	return { ...getBuiltinThemeProfile(id, mode).syntax };
}

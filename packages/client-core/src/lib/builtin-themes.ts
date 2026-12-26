/**
 * Built-in MusePi theme metadata: per-theme visual swatches matching tokens.css,
 * harmonious 9-token tree-sitter syntax palettes (+ code block surfaces),
 * atmospheric Home radial glows, link/inline-code hues, and curated CSS-animated
 * SVG wallpapers (rendered strictly via `<img src="data:image/svg+xml,...">`).
 */
import { svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import type {
	ResolvedWallpaperSurface,
	SyntaxTokenRole,
	ThemeMode,
	ThemeSwatches,
	ThemeSyntaxTokens,
	ThemeWallpaperInteraction,
} from "@musepi/pi-utils/ui-theme-schema";

export type RequiredSyntaxPalette = Record<SyntaxTokenRole, string>;

export interface BuiltinThemeRichProfile {
	swatches: ThemeSwatches;
	syntax: RequiredSyntaxPalette & { codeBg: string; codeFg: string };
	homeGlow: string;
	link: string;
	codeForeground: string;
	homeWallpaper?: ResolvedWallpaperSurface;
	chatWallpaper?: ResolvedWallpaperSurface;
}

const REDUCED_MOTION_CSS = "@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }";

function makeAnimatedSvg(
	body: string,
	styleCss = "",
	opacity = 0.92,
	interaction?: ThemeWallpaperInteraction,
): ResolvedWallpaperSurface {
	const css = `${styleCss}\n${REDUCED_MOTION_CSS}`.trim();
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><style>${css}</style>${body}</svg>`;
	return {
		dataUrl: svgDataUrl(svg),
		rendering: "auto",
		opacity,
		kind: "svg",
		...(interaction ? { interaction } : {}),
	};
}

const ASCII_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const MUSE_HOME_INTERACTION: ThemeWallpaperInteraction = {
	parallax: 10,
	spotlight: true,
	asciiField: true,
	rippleOnClick: true,
};

/** Run-length-encode a crisp pixel-art character grid into color-grouped `<rect>` elements. */
function pixelSprite(
	rows: readonly string[],
	x0: number,
	y0: number,
	cell: number,
	palette: Record<string, string>,
): string {
	const buckets = new Map<string, string>();
	for (let r = 0; r < rows.length; r++) {
		const row = rows[r]!;
		let c = 0;
		while (c < row.length) {
			const ch = row[c]!;
			const fill = palette[ch];
			if (!fill) {
				c++;
				continue;
			}
			let end = c + 1;
			while (end < row.length && row[end] === ch) end++;
			const rect = `<rect x="${x0 + c * cell}" y="${y0 + r * cell}" width="${(end - c) * cell}" height="${cell}"/>`;
			buckets.set(fill, (buckets.get(fill) ?? "") + rect);
			c = end;
		}
	}
	let out = "";
	for (const [fill, rects] of buckets) out += `<g fill="${fill}">${rects}</g>`;
	return out;
}

/** Build a stepped pixel-dithered horizon band with merged plateaus and alternating crest pixels. */
function pixelHorizon(
	heights: readonly number[],
	stepW: number,
	bottomY: number,
	fill: string,
	fillOpacity: string,
	ditherColor: string,
	ditherOpacity: string,
): string {
	let body = "";
	let dither = "";
	let i = 0;
	while (i < heights.length) {
		const y = heights[i]!;
		let end = i + 1;
		while (end < heights.length && heights[end] === y) end++;
		const x = i * stepW;
		const w = (end - i) * stepW;
		body += `<rect x="${x}" y="${y}" width="${w}" height="${bottomY - y}"/>`;
		i = end;
	}
	for (let k = 0; k < heights.length; k++) {
		const y = heights[k]!;
		const x = k * stepW;
		if (k % 2 === 0) {
			dither += `<rect x="${x}" y="${y}" width="8" height="8"/><rect x="${x + 16}" y="${y}" width="8" height="8"/>`;
		} else {
			dither += `<rect x="${x + 8}" y="${y + 8}" width="8" height="8"/><rect x="${x + 24}" y="${y - 8}" width="8" height="8"/>`;
		}
	}
	return `<g fill="${fill}" fill-opacity="${fillOpacity}">${body}</g><g fill="${ditherColor}" fill-opacity="${ditherOpacity}">${dither}</g>`;
}

/** Build 7 crisp stacked-brick pixel harmonic wave bars that hop in integer pixel steps. */
function pixelWaveBars(x0: number, baseY: number, counts: readonly number[], colors: readonly string[]): string {
	const barW = 10;
	const gap = 7;
	const brickH = 5;
	const pitch = 8;
	let out = "";
	for (let col = 0; col < counts.length; col++) {
		const count = counts[col]!;
		const bx = x0 + col * (barW + gap);
		const color = colors[col % colors.length]!;
		let bricks = "";
		for (let b = 0; b < count; b++) {
			const by = baseY - (b + 1) * pitch + 3;
			const op = b === count - 1 ? ' fill-opacity="0.9"' : b >= count - 2 ? ' fill-opacity="0.72"' : "";
			bricks += `<rect x="${bx}" y="${by}" width="${barW}" height="${brickH}"${op}/>`;
		}
		out += `<g class="pw-b${col}" fill="${color}" fill-opacity="0.52">${bricks}</g>`;
	}
	return out;
}

/** Tiny pixel cross star (`+` / diamond) snapped to an integer cell grid. */
function pixelCrossStar(cx: number, cy: number, unit: number, fill: string, cls: string, opacity = "0.78"): string {
	return `<g class="${cls}" fill="${fill}" fill-opacity="${opacity}"><rect x="${cx - unit}" y="${cy}" width="${unit * 3}" height="${unit}"/><rect x="${cx}" y="${cy - unit}" width="${unit}" height="${unit * 3}"/></g>`;
}

/** Shared outer-margin ASCII drafting chat wallpaper (all shapes strictly x < 175 or x > 1425). */
function makeAsciiChatSvg(opts: {
	bracket: string;
	ruler: string;
	starA: string;
	starB: string;
	accent: string;
	isLight?: boolean;
}): ResolvedWallpaperSurface {
	const bracketOp = opts.isLight ? "0.36" : "0.34";
	const rulerOp = opts.isLight ? "0.28" : "0.24";
	const tickOp = opts.isLight ? "0.36" : "0.30";
	const starOp = opts.isLight ? "0.70" : "0.80";
	const rulerMarks = [
		{ y: 150, glyph: "├" },
		{ y: 190, glyph: "│" },
		{ y: 230, glyph: "·" },
		{ y: 270, glyph: "│" },
		{ y: 310, glyph: "├" },
		{ y: 350, glyph: "│" },
		{ y: 390, glyph: "·" },
		{ y: 430, glyph: "│" },
		{ y: 470, glyph: "⊹" },
		{ y: 510, glyph: "│" },
		{ y: 550, glyph: "·" },
		{ y: 590, glyph: "│" },
		{ y: 630, glyph: "├" },
		{ y: 670, glyph: "│" },
		{ y: 710, glyph: "·" },
		{ y: 750, glyph: "│" },
		{ y: 790, glyph: "├" },
		{ y: 830, glyph: "·" },
	];
	const leftRuler = rulerMarks
		.map(m =>
			m.glyph === "├" || m.glyph === "⊹"
				? `<text x="42" y="${m.y}" fill-opacity="${tickOp}">${m.glyph}</text>`
				: `<text x="42" y="${m.y}">${m.glyph}</text>`,
		)
		.join("");
	const rightRuler = rulerMarks
		.map(m => {
			const g = m.glyph === "├" ? "┤" : m.glyph;
			return g === "┤" || g === "⊹"
				? `<text x="1558" y="${m.y}" text-anchor="end" fill-opacity="${tickOp}">${g}</text>`
				: `<text x="1558" y="${m.y}" text-anchor="end">${g}</text>`;
		})
		.join("");
	return makeAnimatedSvg(
		`<g font-family="${ASCII_MONO}" font-size="12" fill="${opts.bracket}" fill-opacity="${bracketOp}">
			<text x="28" y="42">╭───</text>
			<text x="28" y="60">│</text>
			<text x="28" y="948">│</text>
			<text x="28" y="966">╰───</text>
			<text x="1572" y="42" text-anchor="end">───╮</text>
			<text x="1572" y="60" text-anchor="end">│</text>
			<text x="1572" y="948" text-anchor="end">│</text>
			<text x="1572" y="966" text-anchor="end">───╯</text>
		</g>
		<g font-family="${ASCII_MONO}" font-size="11" fill="${opts.ruler}" fill-opacity="${rulerOp}">${leftRuler}${rightRuler}</g>
		<g shape-rendering="crispEdges">
			<g fill="${opts.accent}" fill-opacity="${bracketOp}">
				<rect x="28" y="106" width="20" height="1"/>
				<rect x="28" y="894" width="20" height="1"/>
				<rect x="1552" y="106" width="20" height="1"/>
				<rect x="1552" y="894" width="20" height="1"/>
			</g>
			<rect x="92" y="168" width="4" height="4" fill="${opts.starB}" fill-opacity="${opts.isLight ? "0.42" : "0.46"}" class="px-tw-b"/>
			<rect x="1504" y="812" width="4" height="4" fill="${opts.starB}" fill-opacity="${opts.isLight ? "0.42" : "0.46"}" class="px-tw-a"/>
			${pixelCrossStar(112, 294, 4, opts.starA, "px-tw-a", starOp)}
			${pixelCrossStar(88, 728, 3, opts.starB, "px-tw-b", starOp)}
			${pixelCrossStar(1488, 242, 4, opts.starA, "px-tw-b", starOp)}
			${pixelCrossStar(1506, 654, 3, opts.starB, "px-tw-a", starOp)}
		</g>`,
		`@keyframes pxTwinkle { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
		.px-tw-a { animation: pxTwinkle 4.4s steps(2, end) infinite; }
		.px-tw-b { animation: pxTwinkle 6s steps(2, end) 1.8s infinite; }`,
		opts.isLight ? 0.86 : 0.82,
	);
}

const LIGHT_BACK_HILL: readonly number[] = [
	736, 736, 736, 744, 744, 752, 760, 760, 768, 776, 784, 784, 792, 792, 800, 808, 808, 816, 816, 816, 808, 808, 808,
	800, 800, 800, 808, 808, 816, 816, 816, 808, 808, 800, 792, 792, 784, 776, 776, 768, 760, 760, 752, 752, 744, 744,
	736, 736, 736, 744,
];
const LIGHT_FRONT_HILL: readonly number[] = [
	792, 792, 792, 800, 800, 800, 808, 808, 816, 816, 824, 832, 832, 840, 840, 848, 848, 856, 856, 864, 864, 864, 864,
	856, 856, 856, 848, 848, 848, 840, 840, 832, 832, 824, 824, 816, 816, 808, 808, 800, 800, 800, 792, 792, 792, 784,
	784, 784, 792, 792,
];

const DARK_BACK_RIDGE: readonly number[] = [
	736, 736, 744, 744, 752, 752, 760, 768, 768, 776, 784, 784, 792, 792, 800, 800, 808, 808, 816, 816, 816, 816, 808,
	808, 808, 800, 800, 800, 808, 808, 816, 816, 808, 808, 800, 792, 792, 784, 776, 776, 768, 768, 760, 752, 752, 744,
	744, 736, 736, 744,
];
const DARK_FRONT_RIDGE: readonly number[] = [
	792, 792, 792, 800, 800, 808, 808, 816, 816, 824, 832, 832, 840, 840, 848, 848, 856, 856, 864, 864, 864, 864, 856,
	856, 856, 848, 848, 840, 840, 832, 832, 824, 824, 816, 816, 808, 808, 800, 800, 792, 792, 792, 784, 784, 784, 792,
	792, 792, 800, 800,
];

const DESK_LAMP_SPRITE = [
	"....BB........",
	"...BggB.......",
	"..BGGGGB......",
	"..B.BGGgB.....",
	".B...BGGgB....",
	".B....BggGB...",
	"B......BBBB...",
	"B.............",
	".B............",
	"..B...........",
	"..B...........",
	".BBBB.........",
	"BGGGGB........",
	"BBBBBB........",
] as const;

const MUSE_PRISM_SPRITE = [
	".....h.....",
	"....hGg....",
	"...hGGgg...",
	"..hGGGggg..",
	".hGGGGgggg.",
	"hGGGGGGgggg",
	".bGGGGgggg.",
	"..bGGGggg..",
	"...bGGgg...",
	"....bGg....",
	".....b.....",
] as const;

const CRESCENT_MOON_SPRITE = [
	".....MMMM.....",
	"...MMMMm......",
	"..MMM.........",
	".MMM..........",
	".MMM..........",
	"MMM...........",
	"MMm...........",
	"MMM...........",
	".MMM..........",
	".MMMM......M..",
	"..MMMMM...MM..",
	"...MMMMmMMM...",
	".....MMMMM....",
] as const;

const STUDIO_LANTERN_SPRITE = [
	"...FFFFF...",
	"..F.....F..",
	"..FFFFFFF..",
	".FFFFFFFFF.",
	"..FgggggF..",
	"..FgcccgF..",
	"..FgCWCgF..",
	"..FgcccgF..",
	"..FgggggF..",
	".FFFFFFFFF.",
	"..FFFFFFF..",
	"..F..F..F..",
	"..FFFFFFF..",
	".FFFFFFFFF.",
] as const;

const PIXEL_CLOUD_SM = ["....cc....", "..cccccc..", ".cccccccc.", "cccccccccc"] as const;

const PIXEL_CLOUD_LG = [
	".....ccc......",
	"...ccccccc....",
	"..ccccccccc...",
	".ccccccccccc..",
	"cccccccccccccc",
] as const;

function asciiWeaveLine(repeats: number, unit: string): string {
	return Array.from({ length: repeats }, () => unit).join(" ");
}

/** Shared CSS-animated soft silk ribbon home wallpaper generator for curated themes. */
function makeAuroraHomeSvg(opts: {
	bg: string;
	glowA: string;
	glowB: string;
	ribbonA: string;
	ribbonB: string;
	ribbonC: string;
	horizon: string;
	spark: string;
	isLight?: boolean;
}): ResolvedWallpaperSurface {
	const gA = opts.isLight ? "0.18" : "0.24";
	const gB = opts.isLight ? "0.13" : "0.16";
	const rA = opts.isLight ? "0.26" : "0.22";
	const rB = opts.isLight ? "0.20" : "0.17";
	const rC = opts.isLight ? "0.16" : "0.13";
	const hA = opts.isLight ? "0.08" : "0.16";
	return makeAnimatedSvg(
		`<defs>
			<radialGradient id="ga" cx="50%" cy="18%" r="58%">
				<stop offset="0%" stop-color="${opts.glowA}" stop-opacity="${gA}"/>
				<stop offset="60%" stop-color="${opts.glowA}" stop-opacity="0.04"/>
				<stop offset="100%" stop-color="${opts.bg}" stop-opacity="0"/>
			</radialGradient>
			<radialGradient id="gb" cx="76%" cy="32%" r="44%">
				<stop offset="0%" stop-color="${opts.glowB}" stop-opacity="${gB}"/>
				<stop offset="100%" stop-color="${opts.bg}" stop-opacity="0"/>
			</radialGradient>
			<linearGradient id="la" x1="0%" y1="0%" x2="100%" y2="0%">
				<stop offset="0%" stop-color="${opts.ribbonA}" stop-opacity="0"/>
				<stop offset="35%" stop-color="${opts.ribbonA}" stop-opacity="${rA}"/>
				<stop offset="72%" stop-color="${opts.ribbonB}" stop-opacity="${rB}"/>
				<stop offset="100%" stop-color="${opts.ribbonB}" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="lb" x1="100%" y1="0%" x2="0%" y2="0%">
				<stop offset="0%" stop-color="${opts.ribbonC}" stop-opacity="0"/>
				<stop offset="48%" stop-color="${opts.ribbonC}" stop-opacity="${rC}"/>
				<stop offset="100%" stop-color="${opts.ribbonA}" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="hz" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="${opts.horizon}" stop-opacity="${hA}"/>
				<stop offset="100%" stop-color="${opts.bg}" stop-opacity="0"/>
			</linearGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#ga)"/>
		<rect width="1600" height="1000" fill="url(#gb)"/>
		<path class="drift-a" d="M-120 350 C260 220 560 410 960 270 C1280 165 1480 280 1720 215 L1720 335 C1440 400 1210 285 910 385 C540 510 240 340 -120 455 Z" fill="url(#la)"/>
		<path class="drift-b" d="M-140 475 C280 350 610 530 1020 390 C1310 295 1510 375 1740 315 L1740 410 C1470 475 1250 405 970 490 C570 610 240 465 -140 560 Z" fill="url(#lb)"/>
		<path d="M-40 760 Q360 660 800 725 T1640 695 L1640 1000 L-40 1000 Z" fill="url(#hz)"/>
		<g fill="${opts.spark}">
			<circle class="tw-a" cx="310" cy="210" r="2.2"/>
			<circle class="tw-b" cx="1290" cy="185" r="2.6"/>
			<circle class="tw-a" cx="1110" cy="300" r="1.8"/>
			<circle class="tw-b" cx="480" cy="295" r="1.6"/>
		</g>`,
		`@keyframes driftA { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(28px, -16px, 0); } }
		@keyframes driftB { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(-24px, 14px, 0); } }
		@keyframes twinkle { 0%, 100% { opacity: 0.2; } 50% { opacity: 0.72; } }
		.drift-a { animation: driftA 20s ease-in-out infinite; }
		.drift-b { animation: driftB 25s ease-in-out infinite; }
		.tw-a { animation: twinkle 6.5s ease-in-out infinite; }
		.tw-b { animation: twinkle 8.5s ease-in-out 2.2s infinite; }`,
		opts.isLight ? 0.88 : 0.9,
	);
}

/** Curated CSS-animated SVG artworks for Default (ASCII Pixel Muse) + all 17 built-in themes. */
const THEME_WALLPAPERS = {
	defaultAnimatedLightHome: makeAnimatedSvg(
		`<defs>
			<linearGradient id="sky-l" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#f5efe3"/>
				<stop offset="56%" stop-color="#faf8f4"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0"/>
			</linearGradient>
			<radialGradient id="sun-l" cx="50%" cy="20%" r="44%">
				<stop offset="0%" stop-color="#f2d28e" stop-opacity="0.34"/>
				<stop offset="46%" stop-color="#efc7a1" stop-opacity="0.14"/>
				<stop offset="78%" stop-color="#dce7d7" stop-opacity="0.05"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0"/>
			</radialGradient>
			<pattern id="grid-l" width="16" height="16" patternUnits="userSpaceOnUse">
				<rect x="0" y="0" width="1" height="1" fill="#8c7355" fill-opacity="0.11"/>
			</pattern>
		</defs>
		<rect width="1600" height="1000" fill="url(#sky-l)"/>
		<rect width="1600" height="1000" fill="url(#grid-l)"/>
		<circle cx="800" cy="200" r="420" fill="url(#sun-l)" class="halo-l"/>
		<g fill="none" stroke="#9e825b" stroke-opacity="0.24" stroke-width="1" stroke-dasharray="3 7">
			<path d="M210 218 L345 154 L495 190"/>
			<path d="M345 154 L415 246"/>
			<path d="M1105 186 L1255 148 L1390 212"/>
			<path d="M1255 148 L1190 248"/>
			<path d="M645 118 L800 92 L955 118"/>
		</g>
		<g font-family="${ASCII_MONO}" text-anchor="middle">
			<text class="tw-a" x="210" y="222" font-size="14" fill="#a97828">✧</text>
			<text class="tw-b" x="345" y="159" font-size="16" fill="#a97828">✦</text>
			<text class="tw-c" x="495" y="194" font-size="13" fill="#6a8567">⊹</text>
			<text class="tw-a" x="415" y="250" font-size="12" fill="#8c7355">+</text>
			<text class="tw-b" x="645" y="122" font-size="11" fill="#8c7355">∘</text>
			<text class="tw-c" x="800" y="96" font-size="15" fill="#b4832c">✦</text>
			<text class="tw-a" x="955" y="122" font-size="11" fill="#8c7355">∘</text>
			<text class="tw-b" x="1105" y="190" font-size="13" fill="#6a8567">⊹</text>
			<text class="tw-c" x="1255" y="153" font-size="16" fill="#a97828">✦</text>
			<text class="tw-a" x="1390" y="216" font-size="14" fill="#a97828">✧</text>
			<text class="tw-b" x="1190" y="252" font-size="12" fill="#8c7355">+</text>
			<text class="tw-c" x="278" y="138" font-size="11" fill="#8c7355">·</text>
			<text class="tw-a" x="546" y="136" font-size="11" fill="#6a8567">·</text>
			<text class="tw-b" x="1044" y="134" font-size="11" fill="#6a8567">·</text>
			<text class="tw-c" x="1340" y="132" font-size="11" fill="#8c7355">·</text>
		</g>
		<g shape-rendering="crispEdges" fill-opacity="0.34">
			<g class="cloud-l">
				${pixelSprite(PIXEL_CLOUD_SM, 198, 344, 5, { c: "#ded4c0" })}
				<rect x="188" y="366" width="70" height="1" fill="#b5a488" fill-opacity="0.5"/>
			</g>
			<g class="cloud-r">
				${pixelSprite(PIXEL_CLOUD_LG, 1252, 306, 5, { c: "#d8e0cf" })}
				<rect x="1244" y="334" width="86" height="1" fill="#8d9e86" fill-opacity="0.45"/>
			</g>
			<g class="cloud-l">
				${pixelSprite(PIXEL_CLOUD_SM, 1344, 424, 4, { c: "#e2d9c6" })}
			</g>
		</g>
		<g shape-rendering="crispEdges">
			${pixelHorizon(LIGHT_BACK_HILL, 32, 1000, "#e2e7da", "0.62", "#cdd6c2", "0.52")}
			${pixelHorizon(LIGHT_FRONT_HILL, 32, 1000, "#ece2ce", "0.78", "#d8c6a6", "0.52")}
		</g>
		<g font-family="${ASCII_MONO}" font-size="11" letter-spacing="3.2" fill="#8c7355" fill-opacity="0.22" text-anchor="middle">
			<text class="weave-a" x="800" y="892">${asciiWeaveLine(10, "· ─ ∘ ─ + ─ ·")}</text>
			<text class="weave-b" x="800" y="928">${asciiWeaveLine(10, "∘ ─ · ─ ─ · ∘")}</text>
			<text class="weave-a" x="800" y="964">${asciiWeaveLine(10, "· ─ + ─ ∘ ─ ·")}</text>
		</g>
		<g shape-rendering="crispEdges">
			<rect x="112" y="784" width="194" height="1" fill="#8c7355" fill-opacity="0.32"/>
			<rect x="174" y="736" width="38" height="4" fill="#f2d28e" fill-opacity="0.26"/>
			<rect x="180" y="746" width="44" height="4" fill="#f2d28e" fill-opacity="0.20"/>
			<rect x="188" y="756" width="44" height="4" fill="#f2d28e" fill-opacity="0.14"/>
			<rect x="198" y="766" width="40" height="4" fill="#f2d28e" fill-opacity="0.09"/>
			<rect x="208" y="776" width="32" height="4" fill="#f2d28e" fill-opacity="0.05"/>
			${pixelSprite(DESK_LAMP_SPRITE, 126, 700, 6, { B: "#8e6723", G: "#c9953b", g: "#f0dfa8" })}
			<g class="prism-float">
				${pixelSprite(MUSE_PRISM_SPRITE, 224, 650, 6, { h: "#f5de9b", G: "#c9953b", g: "#e3be6b", b: "#8f6824" })}
				${pixelCrossStar(292, 658, 2, "#a97828", "tw-b", "0.7")}
				<rect x="214" y="694" width="4" height="4" fill="#6a8567" fill-opacity="0.6" class="tw-a"/>
			</g>
		</g>
		<text x="209" y="836" text-anchor="middle" font-family="${ASCII_MONO}" font-size="10" letter-spacing="2.4" fill="#7a6549" fill-opacity="0.38">MUSE // ATELIER</text>
		<g shape-rendering="crispEdges">
			<path d="M1292 612 H1304 M1292 612 V624 M1460 612 H1448 M1460 612 V624 M1292 762 H1304 M1292 762 V750 M1460 762 H1448 M1460 762 V750" fill="none" stroke="#8c7355" stroke-opacity="0.28" stroke-width="1"/>
			<rect x="1312" y="748" width="128" height="1" fill="#8c7355" fill-opacity="0.26"/>
			${pixelWaveBars(1320, 748, [4, 7, 10, 6, 9, 5, 3], ["#c9953b", "#7a9476", "#c9953b", "#dfc07c", "#7a9476", "#c9953b", "#dfc07c"])}
		</g>
		<text x="1376" y="836" text-anchor="middle" font-family="${ASCII_MONO}" font-size="10" letter-spacing="2.2" fill="#7a6549" fill-opacity="0.34">WAVE · 07</text>`,
		`@keyframes haloBreatheL { 0%, 100% { transform: scale(0.97); opacity: 0.86; } 50% { transform: scale(1.04); opacity: 1; } }
		@keyframes pxTwinkle { 0%, 100% { opacity: 0.28; } 50% { opacity: 0.92; } }
		@keyframes prismFloat { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-8px); } }
		@keyframes cloudDriftL { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(22px); } }
		@keyframes cloudDriftR { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(-20px); } }
		@keyframes weaveA { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(18px); } }
		@keyframes weaveB { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(-18px); } }
		@keyframes barHopA { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-10px); } }
		@keyframes barHopB { 0%, 100% { transform: translateY(-6px); } 50% { transform: translateY(4px); } }
		.halo-l { transform-origin: 800px 220px; animation: haloBreatheL 14s ease-in-out infinite; }
		.tw-a { animation: pxTwinkle 4.2s steps(2, end) infinite; }
		.tw-b { animation: pxTwinkle 5.6s steps(2, end) 1.4s infinite; }
		.tw-c { animation: pxTwinkle 4.8s steps(2, end) 2.7s infinite; }
		.prism-float { animation: prismFloat 4.8s steps(4, end) infinite; }
		.cloud-l { animation: cloudDriftL 28s ease-in-out infinite; }
		.cloud-r { animation: cloudDriftR 32s ease-in-out infinite; }
		.weave-a { animation: weaveA 36s ease-in-out infinite; }
		.weave-b { animation: weaveB 40s ease-in-out infinite; }
		.pw-b0 { animation: barHopA 2.6s steps(4, end) 0s infinite; }
		.pw-b1 { animation: barHopB 2.2s steps(4, end) 0.4s infinite; }
		.pw-b2 { animation: barHopA 2.4s steps(4, end) 0.8s infinite; }
		.pw-b3 { animation: barHopB 2.8s steps(4, end) 0.2s infinite; }
		.pw-b4 { animation: barHopA 2.3s steps(4, end) 1s infinite; }
		.pw-b5 { animation: barHopB 2.5s steps(4, end) 0.6s infinite; }
		.pw-b6 { animation: barHopA 2.9s steps(4, end) 1.2s infinite; }`,
		0.96,
		MUSE_HOME_INTERACTION,
	),
	defaultAnimatedDarkHome: makeAnimatedSvg(
		`<defs>
			<linearGradient id="sky-d" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#131218"/>
				<stop offset="54%" stop-color="#161513"/>
				<stop offset="100%" stop-color="#181817" stop-opacity="0"/>
			</linearGradient>
			<radialGradient id="gold-d" cx="46%" cy="22%" r="44%">
				<stop offset="0%" stop-color="#dca94a" stop-opacity="0.14"/>
				<stop offset="58%" stop-color="#dca94a" stop-opacity="0.03"/>
				<stop offset="100%" stop-color="#161513" stop-opacity="0"/>
			</radialGradient>
			<radialGradient id="indigo-d" cx="78%" cy="24%" r="42%">
				<stop offset="0%" stop-color="#5c78b8" stop-opacity="0.11"/>
				<stop offset="62%" stop-color="#5c78b8" stop-opacity="0.02"/>
				<stop offset="100%" stop-color="#131218" stop-opacity="0"/>
			</radialGradient>
			<pattern id="grid-d" width="16" height="16" patternUnits="userSpaceOnUse">
				<rect x="0" y="0" width="1" height="1" fill="#dca94a" fill-opacity="0.095"/>
			</pattern>
		</defs>
		<rect width="1600" height="1000" fill="url(#sky-d)"/>
		<rect width="1600" height="1000" fill="url(#gold-d)"/>
		<rect width="1600" height="1000" fill="url(#indigo-d)"/>
		<rect width="1600" height="1000" fill="url(#grid-d)"/>
		<g fill="none" stroke="#9fb3e6" stroke-opacity="0.16" stroke-width="1" stroke-dasharray="3 8">
			<path d="M196 226 L342 152 L498 188"/>
			<path d="M342 152 L428 264"/>
			<path d="M680 112 L800 88 L920 112"/>
		</g>
		<g font-family="${ASCII_MONO}" text-anchor="middle">
			<text class="tw-a" x="196" y="230" font-size="13" fill="#b8c8ec">✧</text>
			<text class="tw-b" x="342" y="157" font-size="15" fill="#f0d9a3">✦</text>
			<text class="tw-c" x="498" y="192" font-size="12" fill="#dca94a">⊹</text>
			<text class="tw-a" x="428" y="268" font-size="12" fill="#9fb3e6">+</text>
			<text class="tw-b" x="680" y="116" font-size="11" fill="#b8c8ec">·</text>
			<text class="tw-c" x="800" y="92" font-size="14" fill="#f0c975">⊹</text>
			<text class="tw-a" x="920" y="116" font-size="11" fill="#b8c8ec">·</text>
			<text class="tw-b" x="262" y="118" font-size="11" fill="#dca94a">·</text>
			<text class="tw-c" x="556" y="138" font-size="11" fill="#f0d9a3">·</text>
			<text class="tw-a" x="1062" y="158" font-size="11" fill="#b8c8ec">·</text>
			<text class="tw-b" x="1414" y="128" font-size="12" fill="#f0d9a3">+</text>
			<text class="tw-c" x="1442" y="276" font-size="11" fill="#9fb3e6">·</text>
			<text class="tw-a" x="1112" y="284" font-size="11" fill="#dca94a">⊹</text>
		</g>
		<g>
			<circle cx="1250" cy="175" r="78" fill="none" stroke="#dca94a" stroke-opacity="0.22" stroke-width="1" stroke-dasharray="3 8"/>
			<g shape-rendering="crispEdges">
				${pixelSprite(CRESCENT_MOON_SPRITE, 1201, 130, 7, { M: "#f0d9a3", m: "#cfa96a" })}
			</g>
			<g class="moon-orbit">
				<text x="1250" y="102" text-anchor="middle" font-family="${ASCII_MONO}" font-size="15" fill="#f5cf78">✦</text>
			</g>
		</g>
		<g shape-rendering="crispEdges" fill-opacity="0.16">
			<g class="mist-l">
				${pixelSprite(PIXEL_CLOUD_SM, 174, 348, 5, { c: "#8da4d6" })}
			</g>
			<g class="mist-r">
				${pixelSprite(PIXEL_CLOUD_LG, 1308, 336, 4, { c: "#8da4d6" })}
			</g>
		</g>
		<g shape-rendering="crispEdges">
			${pixelHorizon(DARK_BACK_RIDGE, 32, 1000, "#221f1a", "0.84", "#352f25", "0.7")}
			${pixelHorizon(DARK_FRONT_RIDGE, 32, 1000, "#2e281f", "0.9", "#463c2c", "0.68")}
		</g>
		<g font-family="${ASCII_MONO}" font-size="11" letter-spacing="3.2" fill="#dca94a" fill-opacity="0.16" text-anchor="middle">
			<text class="weave-a" x="800" y="900">${asciiWeaveLine(10, "· ─ ∘ ─ + ─ ·")}</text>
			<text class="weave-b" x="800" y="944">${asciiWeaveLine(10, "∘ ─ · ─ ─ · ∘")}</text>
		</g>
		<g shape-rendering="crispEdges" fill="#f0c975">
			<rect class="ff-a" x="364" y="810" width="4" height="4"/>
			<rect class="ff-b" x="518" y="838" width="3" height="3"/>
			<rect class="ff-c" x="688" y="862" width="4" height="4"/>
			<rect class="ff-a" x="912" y="846" width="3" height="3"/>
			<rect class="ff-b" x="1084" y="818" width="4" height="4"/>
			<rect class="ff-c" x="1192" y="788" width="3" height="3"/>
			<rect class="ff-b" x="268" y="768" width="3" height="3"/>
			<rect class="ff-a" x="1456" y="796" width="3" height="3"/>
		</g>
		<g shape-rendering="crispEdges">
			<rect x="122" y="784" width="122" height="1" fill="#dca94a" fill-opacity="0.24"/>
			<g class="lantern-glow">
				<rect x="150" y="706" width="66" height="66" fill="#dca94a" fill-opacity="0.08"/>
				<rect x="162" y="718" width="42" height="42" fill="#f0c975" fill-opacity="0.14"/>
			</g>
			${pixelSprite(STUDIO_LANTERN_SPRITE, 150, 700, 6, { F: "#5c5346", g: "#dca94a", c: "#f8dc90", C: "#fff0c4", W: "#fff8e6" })}
			${pixelCrossStar(228, 708, 2, "#f0c975", "tw-a", "0.7")}
		</g>
		<g shape-rendering="crispEdges">
			<path d="M1292 612 H1304 M1292 612 V624 M1460 612 H1448 M1460 612 V624 M1292 762 H1304 M1292 762 V750 M1460 762 H1448 M1460 762 V750" fill="none" stroke="#dca94a" stroke-opacity="0.22" stroke-width="1"/>
			<rect x="1312" y="748" width="128" height="1" fill="#7e9be0" fill-opacity="0.22"/>
			${pixelWaveBars(1320, 748, [4, 7, 10, 6, 9, 5, 3], ["#dca94a", "#7e9be0", "#f0d9a3", "#a8c0f0", "#dca94a", "#7e9be0", "#f0d9a3"])}
		</g>
		<text x="1376" y="838" text-anchor="middle" font-family="${ASCII_MONO}" font-size="10" letter-spacing="2.4" fill="#e6cfa0" fill-opacity="0.34">MUSE // NOCTURNE</text>`,
		`@keyframes pxTwinkle { 0%, 100% { opacity: 0.24; } 50% { opacity: 0.94; } }
		@keyframes moonOrbit { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
		@keyframes lanternPulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
		@keyframes ffFloat { 0% { transform: translateY(0px); opacity: 0; } 25% { opacity: 0.85; } 75% { opacity: 0.65; } 100% { transform: translateY(-48px); opacity: 0; } }
		@keyframes mistL { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(18px); } }
		@keyframes mistR { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(-18px); } }
		@keyframes weaveA { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(16px); } }
		@keyframes weaveB { 0%, 100% { transform: translateX(0px); } 50% { transform: translateX(-16px); } }
		@keyframes barHopA { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-10px); } }
		@keyframes barHopB { 0%, 100% { transform: translateY(-6px); } 50% { transform: translateY(4px); } }
		.moon-orbit { transform-origin: 1250px 175px; animation: moonOrbit 54s linear infinite; }
		.lantern-glow { animation: lanternPulse 3.6s steps(4, end) infinite; }
		.tw-a { animation: pxTwinkle 4.2s steps(2, end) infinite; }
		.tw-b { animation: pxTwinkle 5.8s steps(2, end) 1.5s infinite; }
		.tw-c { animation: pxTwinkle 4.9s steps(2, end) 2.6s infinite; }
		.ff-a { animation: ffFloat 6.6s steps(6, end) 0s infinite; }
		.ff-b { animation: ffFloat 7.8s steps(6, end) 2.2s infinite; }
		.ff-c { animation: ffFloat 7.2s steps(6, end) 4.1s infinite; }
		.mist-l { animation: mistL 28s ease-in-out infinite; }
		.mist-r { animation: mistR 30s ease-in-out infinite; }
		.weave-a { animation: weaveA 36s ease-in-out infinite; }
		.weave-b { animation: weaveB 40s ease-in-out infinite; }
		.pw-b0 { animation: barHopA 2.6s steps(4, end) 0s infinite; }
		.pw-b1 { animation: barHopB 2.2s steps(4, end) 0.4s infinite; }
		.pw-b2 { animation: barHopA 2.4s steps(4, end) 0.8s infinite; }
		.pw-b3 { animation: barHopB 2.8s steps(4, end) 0.2s infinite; }
		.pw-b4 { animation: barHopA 2.3s steps(4, end) 1s infinite; }
		.pw-b5 { animation: barHopB 2.5s steps(4, end) 0.6s infinite; }
		.pw-b6 { animation: barHopA 2.9s steps(4, end) 1.2s infinite; }`,
		0.95,
		MUSE_HOME_INTERACTION,
	),
	defaultAnimatedLightChat: makeAsciiChatSvg({
		bracket: "#8c7355",
		ruler: "#8c7355",
		starA: "#b4832c",
		starB: "#6a8567",
		accent: "#b4832c",
		isLight: true,
	}),
	defaultAnimatedDarkChat: makeAsciiChatSvg({
		bracket: "#dca94a",
		ruler: "#9fb3e6",
		starA: "#f0c975",
		starB: "#7e9be0",
		accent: "#dca94a",
	}),
	warmLightHome: makeAuroraHomeSvg({
		bg: "#fef8f1",
		glowA: "#e09a4a",
		glowB: "#f2c6a0",
		ribbonA: "#df9a4f",
		ribbonB: "#f0c39a",
		ribbonC: "#e8b47c",
		horizon: "#ead5bd",
		spark: "#b97228",
		isLight: true,
	}),
	coolLightHome: makeAuroraHomeSvg({
		bg: "#f7fafd",
		glowA: "#5888d4",
		glowB: "#8dc0df",
		ribbonA: "#5b8cd8",
		ribbonB: "#8dc0df",
		ribbonC: "#b4cbe6",
		horizon: "#d8e3f0",
		spark: "#2b5cb8",
		isLight: true,
	}),
	midnightDarkHome: makeAnimatedSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="18%" r="60%">
				<stop offset="0%" stop-color="#7c96f8" stop-opacity="0.24"/>
				<stop offset="55%" stop-color="#4c5db5" stop-opacity="0.07"/>
				<stop offset="100%" stop-color="#0b0e15" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g class="constellation" fill="none" stroke="#94adff" stroke-opacity="0.16" stroke-width="1">
			<path d="M260 220 L520 180 L760 260 L1020 165 L1290 250"/>
			<path d="M520 180 L610 310 L760 260"/>
		</g>
		<g fill="#b4c6ff">
			<circle class="tw" cx="260" cy="220" r="2.6"/>
			<circle class="tw2" cx="520" cy="180" r="2.1"/>
			<circle class="tw" cx="760" cy="260" r="3.1"/>
			<circle class="tw2" cx="1020" cy="165" r="2.2"/>
			<circle class="tw" cx="1290" cy="250" r="2.6"/>
			<circle class="tw2" cx="610" cy="310" r="1.8"/>
		</g>`,
		`@keyframes drift { 0%, 100% { opacity: 0.72; } 50% { opacity: 1; } }
		@keyframes tw { 0%, 100% { opacity: 0.3; } 50% { opacity: 0.9; } }
		.constellation { animation: drift 16s ease-in-out infinite; }
		.tw { animation: tw 5.5s ease-in-out infinite; }
		.tw2 { animation: tw 7.5s ease-in-out 2s infinite; }`,
		0.92,
	),
	graphiteDarkHome: makeAnimatedSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="20%" r="58%">
				<stop offset="0%" stop-color="#c7c5bc" stop-opacity="0.14"/>
				<stop offset="100%" stop-color="#0d0d0b" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g class="grid" fill="none" stroke="#c7c5bc" stroke-opacity="0.08" stroke-width="1">
			<path d="M0 320 H1600 M0 480 H1600 M0 640 H1600"/>
			<path d="M320 0 V1000 M800 0 V1000 M1280 0 V1000"/>
		</g>`,
		`@keyframes breathe { 0%, 100% { opacity: 0.65; } 50% { opacity: 1; } }
		.grid { animation: breathe 18s ease-in-out infinite; }`,
		0.9,
	),
	anthroDarkHome: makeAuroraHomeSvg({
		bg: "#21211f",
		glowA: "#d97757",
		glowB: "#c8a98a",
		ribbonA: "#d97757",
		ribbonB: "#cfa17e",
		ribbonC: "#8f8479",
		horizon: "#36312d",
		spark: "#ea9c7f",
	}),
	anthroLightHome: makeAuroraHomeSvg({
		bg: "#faf9f5",
		glowA: "#d97757",
		glowB: "#e8c4a8",
		ribbonA: "#d97757",
		ribbonB: "#e8b99c",
		ribbonC: "#d6cabd",
		horizon: "#ece4d9",
		spark: "#a84a2c",
		isLight: true,
	}),
	openchamberDarkHome: makeAuroraHomeSvg({
		bg: "#120f0e",
		glowA: "#c99b4f",
		glowB: "#8c6f47",
		ribbonA: "#c99b4f",
		ribbonB: "#a9834b",
		ribbonC: "#6f6356",
		horizon: "#2b241f",
		spark: "#dbb470",
	}),
	openchamberLightHome: makeAuroraHomeSvg({
		bg: "#f9f8f5",
		glowA: "#b58d3f",
		glowB: "#d9cba8",
		ribbonA: "#b58d3f",
		ribbonB: "#d8c8a3",
		ribbonC: "#cac5b8",
		horizon: "#eae5db",
		spark: "#8c651d",
		isLight: true,
	}),
	catppuccinDarkHome: makeAuroraHomeSvg({
		bg: "#1e1e2e",
		glowA: "#cba6f7",
		glowB: "#f5c2e7",
		ribbonA: "#cba6f7",
		ribbonB: "#89dceb",
		ribbonC: "#f5c2e7",
		horizon: "#313244",
		spark: "#f5e0dc",
	}),
	catppuccinLightHome: makeAuroraHomeSvg({
		bg: "#eff2f9",
		glowA: "#8839ef",
		glowB: "#ea76cb",
		ribbonA: "#9b64f2",
		ribbonB: "#64bce0",
		ribbonC: "#ea9cd3",
		horizon: "#dce0ee",
		spark: "#8839ef",
		isLight: true,
	}),
	nordDarkHome: makeAuroraHomeSvg({
		bg: "#1c202a",
		glowA: "#88c0d0",
		glowB: "#5e81ac",
		ribbonA: "#88c0d0",
		ribbonB: "#8fbcbb",
		ribbonC: "#a3be8c",
		horizon: "#2e3440",
		spark: "#eceff4",
	}),
	nordLightHome: makeAuroraHomeSvg({
		bg: "#eef2f7",
		glowA: "#5e81ac",
		glowB: "#88c0d0",
		ribbonA: "#5e81ac",
		ribbonB: "#88c0d0",
		ribbonC: "#8fbcbb",
		horizon: "#d8dee9",
		spark: "#426a99",
		isLight: true,
	}),
	tokyonightDarkHome: makeAnimatedSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="20%" r="60%">
				<stop offset="0%" stop-color="#7aa2f7" stop-opacity="0.24"/>
				<stop offset="50%" stop-color="#bb9af7" stop-opacity="0.10"/>
				<stop offset="100%" stop-color="#0f111a" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g class="horizon" fill="none" stroke="#7aa2f7" stroke-opacity="0.12" stroke-width="1">
			<path d="M0 440 H1600 M0 520 H1600 M0 600 H1600 M0 680 H1600"/>
			<path d="M800 320 L160 780 M800 320 L480 780 M800 320 L800 780 M800 320 L1120 780 M800 320 L1440 780"/>
		</g>`,
		`@keyframes pulse { 0%, 100% { opacity: 0.65; } 50% { opacity: 1; } }
		.horizon { animation: pulse 14s ease-in-out infinite; }`,
		0.92,
	),
	tokyonightLightHome: makeAuroraHomeSvg({
		bg: "#eef0f7",
		glowA: "#2e7de9",
		glowB: "#7847bd",
		ribbonA: "#4b8ef0",
		ribbonB: "#9b72d4",
		ribbonC: "#69b8d4",
		horizon: "#d6daeb",
		spark: "#2e7de9",
		isLight: true,
	}),
	auraDarkHome: makeAuroraHomeSvg({
		bg: "#15141b",
		glowA: "#a277ff",
		glowB: "#61ffca",
		ribbonA: "#a277ff",
		ribbonB: "#61ffca",
		ribbonC: "#f694ff",
		horizon: "#262235",
		spark: "#edecee",
	}),
	auraLightHome: makeAuroraHomeSvg({
		bg: "#f6f3fd",
		glowA: "#7b4be0",
		glowB: "#1c9c77",
		ribbonA: "#946be8",
		ribbonB: "#61c9ab",
		ribbonC: "#d68ce0",
		horizon: "#e4dcf5",
		spark: "#6a3bc9",
		isLight: true,
	}),
	ayuDarkHome: makeAuroraHomeSvg({
		bg: "#0f1419",
		glowA: "#ffb454",
		glowB: "#59c2ff",
		ribbonA: "#ffb454",
		ribbonB: "#f29668",
		ribbonC: "#59c2ff",
		horizon: "#1c2430",
		spark: "#ffd17a",
	}),
	ayuLightHome: makeAuroraHomeSvg({
		bg: "#fbf8f2",
		glowA: "#f0a030",
		glowB: "#59b2e8",
		ribbonA: "#e8a445",
		ribbonB: "#f0bd7a",
		ribbonC: "#7fc3e8",
		horizon: "#ebe4d6",
		spark: "#c77d14",
		isLight: true,
	}),
	draculaDarkHome: makeAuroraHomeSvg({
		bg: "#14151f",
		glowA: "#bd93f9",
		glowB: "#ff79c6",
		ribbonA: "#bd93f9",
		ribbonB: "#ff79c6",
		ribbonC: "#8be9fd",
		horizon: "#282a36",
		spark: "#f8f8f2",
	}),
	draculaLightHome: makeAuroraHomeSvg({
		bg: "#f7f6fc",
		glowA: "#7c4dff",
		glowB: "#d64da3",
		ribbonA: "#9370f7",
		ribbonB: "#df86be",
		ribbonC: "#6bc3d6",
		horizon: "#e3e0f2",
		spark: "#6f42c1",
		isLight: true,
	}),
	gruvboxDarkHome: makeAuroraHomeSvg({
		bg: "#1f1c18",
		glowA: "#fabd2f",
		glowB: "#fe8019",
		ribbonA: "#fabd2f",
		ribbonB: "#d65d0e",
		ribbonC: "#b8bb26",
		horizon: "#332e27",
		spark: "#ebdbb2",
	}),
	gruvboxLightHome: makeAuroraHomeSvg({
		bg: "#f9f5e2",
		glowA: "#d79921",
		glowB: "#af3a03",
		ribbonA: "#d79921",
		ribbonB: "#d68b52",
		ribbonC: "#98971a",
		horizon: "#e8e0c3",
		spark: "#b57614",
		isLight: true,
	}),
	kanagawaDarkHome: makeAnimatedSvg(
		`<defs>
			<radialGradient id="g1" cx="50%" cy="24%" r="58%">
				<stop offset="0%" stop-color="#e46876" stop-opacity="0.16"/>
				<stop offset="55%" stop-color="#7e9cd8" stop-opacity="0.09"/>
				<stop offset="100%" stop-color="#1c1c25" stop-opacity="0"/>
			</radialGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#g1)"/>
		<g class="waves" fill="none" stroke="#dcd7ba" stroke-opacity="0.12" stroke-width="1.2">
			<path d="M-40 520 Q280 410 600 520 T1240 520 T1880 520"/>
			<path d="M-40 565 Q280 455 600 565 T1240 565 T1880 565"/>
			<path d="M-40 610 Q280 500 600 610 T1240 610 T1880 610"/>
		</g>`,
		`@keyframes tide { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(28px, -10px, 0); } }
		.waves { animation: tide 22s ease-in-out infinite; }`,
		0.92,
	),
	kanagawaLightHome: makeAuroraHomeSvg({
		bg: "#f6f3e2",
		glowA: "#c84053",
		glowB: "#4d699b",
		ribbonA: "#d16b78",
		ribbonB: "#7892bf",
		ribbonC: "#9cb387",
		horizon: "#e3dec5",
		spark: "#c84053",
		isLight: true,
	}),
	monokaiDarkHome: makeAuroraHomeSvg({
		bg: "#191a13",
		glowA: "#f92672",
		glowB: "#a6e22e",
		ribbonA: "#f92672",
		ribbonB: "#66d9ef",
		ribbonC: "#a6e22e",
		horizon: "#2b2c22",
		spark: "#e6db74",
	}),
	monokaiLightHome: makeAuroraHomeSvg({
		bg: "#faf8f0",
		glowA: "#d93b75",
		glowB: "#6c9e18",
		ribbonA: "#df6893",
		ribbonB: "#5cb8cc",
		ribbonC: "#90bd46",
		horizon: "#e8e4d8",
		spark: "#c91b5e",
		isLight: true,
	}),
	solarizedDarkHome: makeAuroraHomeSvg({
		bg: "#001e25",
		glowA: "#268bd2",
		glowB: "#2aa198",
		ribbonA: "#268bd2",
		ribbonB: "#2aa198",
		ribbonC: "#b58900",
		horizon: "#073642",
		spark: "#93a1a1",
	}),
	solarizedLightHome: makeAuroraHomeSvg({
		bg: "#fbf6e4",
		glowA: "#268bd2",
		glowB: "#2aa198",
		ribbonA: "#5aa0d4",
		ribbonB: "#5ab3ab",
		ribbonC: "#d4b44a",
		horizon: "#ebe3cb",
		spark: "#1f78b8",
		isLight: true,
	}),
	vesperDarkHome: makeAuroraHomeSvg({
		bg: "#151515",
		glowA: "#ffc799",
		glowB: "#99ffe4",
		ribbonA: "#ffc799",
		ribbonB: "#e8b48a",
		ribbonC: "#99ffe4",
		horizon: "#242121",
		spark: "#ffc799",
	}),
	vesperLightHome: makeAuroraHomeSvg({
		bg: "#f9f7f6",
		glowA: "#c98349",
		glowB: "#3aa68d",
		ribbonA: "#d69b69",
		ribbonB: "#e5c2a3",
		ribbonC: "#7ec4b3",
		horizon: "#eae5e2",
		spark: "#b06526",
		isLight: true,
	}),
};

const MUSEPI_DARK_SYNTAX: RequiredSyntaxPalette & { codeBg: string; codeFg: string } = {
	codeBg: "#131311",
	codeFg: "#eee9dc",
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
	codeBg: "#f2eeea",
	codeFg: "#2f2115",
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
		swatches: { bg: "#181817", card: "#21201e", fg: "#eee9dc", accent: "#d9a441" },
		syntax: MUSEPI_DARK_SYNTAX,
		homeGlow: "rgba(217, 164, 65, 0.10)",
		link: "#e2b25c",
		codeForeground: "#e8c477",
	},
	"default-animated": {
		swatches: { bg: "#181817", card: "#21201e", fg: "#eee9dc", accent: "#d9a441" },
		syntax: MUSEPI_DARK_SYNTAX,
		homeGlow: "rgba(220, 169, 74, 0.18)",
		link: "#e2b25c",
		codeForeground: "#e8c477",
		homeWallpaper: THEME_WALLPAPERS.defaultAnimatedDarkHome,
		chatWallpaper: THEME_WALLPAPERS.defaultAnimatedDarkChat,
	},
	midnight: {
		swatches: { bg: "#0b0e15", card: "#131720", fg: "#e0e5ee", accent: "#7c96f8" },
		syntax: {
			codeBg: "#080b11",
			codeFg: "#e0e5ee",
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
		homeWallpaper: THEME_WALLPAPERS.midnightDarkHome,
	},
	graphite: {
		swatches: { bg: "#0d0d0b", card: "#151411", fg: "#e9e8e3", accent: "#c7c5bc" },
		syntax: {
			codeBg: "#0a0a09",
			codeFg: "#e9e8e3",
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
		homeWallpaper: THEME_WALLPAPERS.graphiteDarkHome,
	},
	anthro: {
		swatches: { bg: "#21211f", card: "#292826", fg: "#f9f8f5", accent: "#d97757" },
		syntax: {
			codeBg: "#191917",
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
		homeWallpaper: THEME_WALLPAPERS.anthroDarkHome,
	},
	openchamber: {
		swatches: { bg: "#120f0e", card: "#181715", fg: "#c9c5ba", accent: "#c99b4f" },
		syntax: {
			codeBg: "#0c0a09",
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
		homeWallpaper: THEME_WALLPAPERS.openchamberDarkHome,
	},
	catppuccin: {
		swatches: { bg: "#1e1e2e", card: "#282841", fg: "#cdd6f4", accent: "#cba6f7" },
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
		homeWallpaper: THEME_WALLPAPERS.catppuccinDarkHome,
	},
	nord: {
		swatches: { bg: "#1c202a", card: "#1f2430", fg: "#e5e9f0", accent: "#88c0d0" },
		syntax: {
			codeBg: "#191d26",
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
		homeWallpaper: THEME_WALLPAPERS.nordDarkHome,
	},
	tokyonight: {
		swatches: { bg: "#0f111a", card: "#131629", fg: "#c0caf5", accent: "#7aa2f7" },
		syntax: {
			codeBg: "#0c0e16",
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
		homeWallpaper: THEME_WALLPAPERS.tokyonightDarkHome,
	},
	aura: {
		swatches: { bg: "#15141b", card: "#201e2b", fg: "#edecee", accent: "#a277ff" },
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
		homeWallpaper: THEME_WALLPAPERS.auraDarkHome,
	},
	ayu: {
		swatches: { bg: "#0f1419", card: "#17202a", fg: "#d6dae0", accent: "#ffb454" },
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
		homeWallpaper: THEME_WALLPAPERS.ayuDarkHome,
	},
	dracula: {
		swatches: { bg: "#14151f", card: "#1b1c28", fg: "#f8f8f2", accent: "#bd93f9" },
		syntax: {
			codeBg: "#0e0f18",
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
		homeWallpaper: THEME_WALLPAPERS.draculaDarkHome,
	},
	gruvbox: {
		swatches: { bg: "#1f1c18", card: "#282420", fg: "#ebdbb2", accent: "#fabd2f" },
		syntax: {
			codeBg: "#171512",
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
		homeWallpaper: THEME_WALLPAPERS.gruvboxDarkHome,
	},
	kanagawa: {
		swatches: { bg: "#1c1c25", card: "#242430", fg: "#dcd7ba", accent: "#e46876" },
		syntax: {
			codeBg: "#16161e",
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
		homeWallpaper: THEME_WALLPAPERS.kanagawaDarkHome,
	},
	monokai: {
		swatches: { bg: "#191a13", card: "#22231c", fg: "#f8f8f2", accent: "#f92672" },
		syntax: {
			codeBg: "#13140d",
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
		homeWallpaper: THEME_WALLPAPERS.monokaiDarkHome,
	},
	solarized: {
		swatches: { bg: "#001e25", card: "#052832", fg: "#a3b1b1", accent: "#268bd2" },
		syntax: {
			codeBg: "#001b21",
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
		homeWallpaper: THEME_WALLPAPERS.solarizedDarkHome,
	},
	vesper: {
		swatches: { bg: "#151515", card: "#242121", fg: "#e8e5e5", accent: "#ffc799" },
		syntax: {
			codeBg: "#111111",
			codeFg: "#e0e0e0",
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
		homeWallpaper: THEME_WALLPAPERS.vesperDarkHome,
	},
};

const LIGHT_PROFILES: Record<string, BuiltinThemeRichProfile> = {
	default: {
		swatches: { bg: "#fcf9f7", card: "#ffffff", fg: "#2f2115", accent: "#9e6b1e" },
		syntax: MUSEPI_LIGHT_SYNTAX,
		homeGlow: "rgba(198, 146, 56, 0.08)",
		link: "#9a6614",
		codeForeground: "#8a5a18",
	},
	"default-animated": {
		swatches: { bg: "#fcf9f7", card: "#ffffff", fg: "#2f2115", accent: "#9e6b1e" },
		syntax: MUSEPI_LIGHT_SYNTAX,
		homeGlow: "rgba(217, 164, 65, 0.14)",
		link: "#9a6614",
		codeForeground: "#8a5a18",
		homeWallpaper: THEME_WALLPAPERS.defaultAnimatedLightHome,
		chatWallpaper: THEME_WALLPAPERS.defaultAnimatedLightChat,
	},
	warm: {
		swatches: { bg: "#fef8f1", card: "#ffffff", fg: "#281d0f", accent: "#b97228" },
		syntax: {
			...MUSEPI_LIGHT_SYNTAX,
			codeBg: "#f4ece3",
			keyword: "#9e510e",
			operator: "#9e510e",
		},
		homeGlow: "rgba(224, 154, 74, 0.14)",
		link: "#9e510e",
		codeForeground: "#8f4e16",
		homeWallpaper: THEME_WALLPAPERS.warmLightHome,
	},
	cool: {
		swatches: { bg: "#f7fafd", card: "#ffffff", fg: "#15212a", accent: "#396dc4" },
		syntax: {
			codeBg: "#e8edf2",
			codeFg: "#15212a",
			comment: "#5e6b7f",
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
		homeWallpaper: THEME_WALLPAPERS.coolLightHome,
	},
	anthro: {
		swatches: { bg: "#faf9f5", card: "#ffffff", fg: "#1b1814", accent: "#b85c3d" },
		syntax: {
			...MUSEPI_LIGHT_SYNTAX,
			codeBg: "#f0eee8",
			keyword: "#a84a2c",
			operator: "#a84a2c",
		},
		homeGlow: "rgba(184, 92, 61, 0.11)",
		link: "#a84a2c",
		codeForeground: "#9e482b",
		homeWallpaper: THEME_WALLPAPERS.anthroLightHome,
	},
	openchamber: {
		swatches: { bg: "#f9f8f5", card: "#ffffff", fg: "#2d2b25", accent: "#9a732a" },
		syntax: { ...MUSEPI_LIGHT_SYNTAX, codeBg: "#efede9" },
		homeGlow: "rgba(154, 115, 42, 0.11)",
		link: "#8c651d",
		codeForeground: "#825d1a",
		homeWallpaper: THEME_WALLPAPERS.openchamberLightHome,
	},
	catppuccin: {
		swatches: { bg: "#eff2f9", card: "#fbfcff", fg: "#30334b", accent: "#8839ef" },
		syntax: {
			codeBg: "#e5e9f1",
			codeFg: "#30334b",
			comment: "#6c7086",
			keyword: "#8839ef",
			function: "#1e66f5",
			variable: "#30334b",
			string: "#40a02b",
			number: "#d65d0e",
			type: "#b57614",
			operator: "#048ec2",
			punctuation: "#5c5f77",
		},
		homeGlow: "rgba(136, 57, 239, 0.10)",
		link: "#1e66f5",
		codeForeground: "#8839ef",
		homeWallpaper: THEME_WALLPAPERS.catppuccinLightHome,
	},
	nord: {
		swatches: { bg: "#eef2f7", card: "#fbfcfe", fg: "#2a303d", accent: "#5e81ac" },
		syntax: {
			codeBg: "#e2e8ef",
			codeFg: "#2a303d",
			comment: "#647084",
			keyword: "#4a6fa0",
			function: "#2e6e88",
			variable: "#2a303d",
			string: "#4a7542",
			number: "#93598a",
			type: "#327a78",
			operator: "#4a6fa0",
			punctuation: "#4c566a",
		},
		homeGlow: "rgba(94, 129, 172, 0.12)",
		link: "#426a99",
		codeForeground: "#2e6e88",
		homeWallpaper: THEME_WALLPAPERS.nordLightHome,
	},
	tokyonight: {
		swatches: { bg: "#eef0f7", card: "#fbfcff", fg: "#262e4d", accent: "#2e7de9" },
		syntax: {
			codeBg: "#e2e4ee",
			codeFg: "#262e4d",
			comment: "#616780",
			keyword: "#7847bd",
			function: "#2e7de9",
			variable: "#262e4d",
			string: "#467035",
			number: "#b15c00",
			type: "#007197",
			operator: "#006a83",
			punctuation: "#535b78",
		},
		homeGlow: "rgba(46, 125, 233, 0.11)",
		link: "#2e7de9",
		codeForeground: "#7847bd",
		homeWallpaper: THEME_WALLPAPERS.tokyonightLightHome,
	},
	aura: {
		swatches: { bg: "#f6f3fd", card: "#fefdff", fg: "#2b243d", accent: "#7b4be0" },
		syntax: {
			codeBg: "#ece8f6",
			codeFg: "#2b243d",
			comment: "#6d6385",
			keyword: "#7b4be0",
			function: "#a45e00",
			variable: "#2b243d",
			string: "#1c7a5c",
			number: "#b32e98",
			type: "#12739e",
			operator: "#7b4be0",
			punctuation: "#5c5273",
		},
		homeGlow: "rgba(123, 75, 224, 0.11)",
		link: "#6a3bc9",
		codeForeground: "#7b4be0",
		homeWallpaper: THEME_WALLPAPERS.auraLightHome,
	},
	ayu: {
		swatches: { bg: "#fbf8f2", card: "#ffffff", fg: "#313942", accent: "#c77d14" },
		syntax: {
			codeBg: "#f1ede4",
			codeFg: "#313942",
			comment: "#6d7782",
			keyword: "#c45a00",
			function: "#a86c00",
			variable: "#313942",
			string: "#4f7712",
			number: "#7c4bc4",
			type: "#1d74a8",
			operator: "#c45a00",
			punctuation: "#5c6773",
		},
		homeGlow: "rgba(199, 125, 20, 0.12)",
		link: "#1d74a8",
		codeForeground: "#a86c00",
		homeWallpaper: THEME_WALLPAPERS.ayuLightHome,
	},
	dracula: {
		swatches: { bg: "#f7f6fc", card: "#ffffff", fg: "#222234", accent: "#7c4dff" },
		syntax: {
			codeBg: "#ebeaf3",
			codeFg: "#222234",
			comment: "#656c8c",
			keyword: "#c22183",
			function: "#1f7d3a",
			variable: "#222234",
			string: "#8a6d00",
			number: "#6f42c1",
			type: "#0c758f",
			operator: "#c22183",
			punctuation: "#55586d",
		},
		homeGlow: "rgba(124, 77, 255, 0.10)",
		link: "#6f42c1",
		codeForeground: "#c22183",
		homeWallpaper: THEME_WALLPAPERS.draculaLightHome,
	},
	gruvbox: {
		swatches: { bg: "#f9f5e2", card: "#fffdf2", fg: "#39312c", accent: "#b57614" },
		syntax: {
			codeBg: "#f0e9d0",
			codeFg: "#39312c",
			comment: "#72655a",
			keyword: "#9d0006",
			function: "#79740e",
			variable: "#39312c",
			string: "#79740e",
			number: "#8f3f71",
			type: "#a66b10",
			operator: "#af3a03",
			punctuation: "#60564e",
		},
		homeGlow: "rgba(181, 118, 20, 0.12)",
		link: "#076678",
		codeForeground: "#9d0006",
		homeWallpaper: THEME_WALLPAPERS.gruvboxLightHome,
	},
	kanagawa: {
		swatches: { bg: "#f6f3e2", card: "#fefdf4", fg: "#30323e", accent: "#c84053" },
		syntax: {
			codeBg: "#ece8d3",
			codeFg: "#30323e",
			comment: "#6c6858",
			keyword: "#624c83",
			function: "#4d699b",
			variable: "#30323e",
			string: "#5a7033",
			number: "#b35b79",
			type: "#4c7a73",
			operator: "#836f4a",
			punctuation: "#5d5a4e",
		},
		homeGlow: "rgba(200, 64, 83, 0.10)",
		link: "#4d699b",
		codeForeground: "#a83848",
		homeWallpaper: THEME_WALLPAPERS.kanagawaLightHome,
	},
	monokai: {
		swatches: { bg: "#faf8f0", card: "#ffffff", fg: "#2b261b", accent: "#c91b5e" },
		syntax: {
			codeBg: "#efece2",
			codeFg: "#2b261b",
			comment: "#6e6b5c",
			keyword: "#c91b5e",
			function: "#4e7c00",
			variable: "#2b261b",
			string: "#8a7500",
			number: "#6f42c1",
			type: "#007a94",
			operator: "#c91b5e",
			punctuation: "#59574e",
		},
		homeGlow: "rgba(201, 27, 94, 0.10)",
		link: "#007a94",
		codeForeground: "#c91b5e",
		homeWallpaper: THEME_WALLPAPERS.monokaiLightHome,
	},
	solarized: {
		swatches: { bg: "#fbf6e4", card: "#fffdf4", fg: "#294148", accent: "#268bd2" },
		syntax: {
			codeBg: "#f1ead5",
			codeFg: "#294148",
			comment: "#6c7c80",
			keyword: "#6c7f00",
			function: "#1f78b8",
			variable: "#294148",
			string: "#1f857d",
			number: "#b82d6f",
			type: "#997400",
			operator: "#b54210",
			punctuation: "#586d75",
		},
		homeGlow: "rgba(38, 139, 210, 0.11)",
		link: "#1f78b8",
		codeForeground: "#1f857d",
		homeWallpaper: THEME_WALLPAPERS.solarizedLightHome,
	},
	vesper: {
		swatches: { bg: "#f9f7f6", card: "#ffffff", fg: "#1d1a18", accent: "#b06526" },
		syntax: {
			codeBg: "#efebe9",
			codeFg: "#1d1a18",
			comment: "#6e6a67",
			keyword: "#a35a1d",
			function: "#a35a1d",
			variable: "#262321",
			string: "#1d7a64",
			number: "#a35a1d",
			type: "#8c4f1c",
			operator: "#565350",
			punctuation: "#635f5c",
		},
		homeGlow: "rgba(176, 101, 38, 0.11)",
		link: "#9c551a",
		codeForeground: "#1d7a64",
		homeWallpaper: THEME_WALLPAPERS.vesperLightHome,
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

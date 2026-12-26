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

function makeAnimatedSvg(body: string, styleCss = "", opacity = 0.92): ResolvedWallpaperSurface {
	const css = `${styleCss}\n${REDUCED_MOTION_CSS}`.trim();
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"><style>${css}</style>${body}</svg>`;
	return { dataUrl: svgDataUrl(svg), rendering: "auto", opacity, kind: "svg" };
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

/**
 * Edge-framed ambient SVG chat wallpaper: every visual element sits strictly in
 * the outer left (x < 180) and right (x > 1420) margins of viewBox="0 0 1600 1000"
 * so the central reading column (x = 180..1420) stays 100% pure and crisp.
 */
function makeEdgeFramedChatSvg(opts: {
	ribbonA: string;
	ribbonB: string;
	spark: string;
	isLight?: boolean;
}): ResolvedWallpaperSurface {
	const opA = opts.isLight ? "0.22" : "0.20";
	const opB = opts.isLight ? "0.14" : "0.14";
	const sparkOp = opts.isLight ? "0.42" : "0.48";
	return makeAnimatedSvg(
		`<defs>
			<linearGradient id="ml" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="${opts.ribbonA}" stop-opacity="0"/>
				<stop offset="28%" stop-color="${opts.ribbonA}" stop-opacity="${opA}"/>
				<stop offset="68%" stop-color="${opts.ribbonB}" stop-opacity="${opB}"/>
				<stop offset="100%" stop-color="${opts.ribbonB}" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="mr" x1="0%" y1="100%" x2="0%" y2="0%">
				<stop offset="0%" stop-color="${opts.ribbonA}" stop-opacity="0"/>
				<stop offset="32%" stop-color="${opts.ribbonA}" stop-opacity="${opA}"/>
				<stop offset="72%" stop-color="${opts.ribbonB}" stop-opacity="${opB}"/>
				<stop offset="100%" stop-color="${opts.ribbonB}" stop-opacity="0"/>
			</linearGradient>
		</defs>
		<g class="edge-l">
			<path d="M0 0 L84 0 C118 220 34 420 112 640 C150 755 96 890 66 1000 L0 1000 Z" fill="url(#ml)"/>
			<path d="M18 110 C86 300 26 520 98 760 C118 830 82 910 56 970" fill="none" stroke="${opts.ribbonA}" stroke-opacity="${opA}" stroke-width="1"/>
			<path d="M72 138 L76 150 L88 154 L76 158 L72 170 L68 158 L56 154 L68 150 Z" fill="${opts.spark}" fill-opacity="${sparkOp}" class="tw-a"/>
			<circle cx="44" cy="480" r="2.2" fill="${opts.spark}" fill-opacity="${sparkOp}" class="tw-b"/>
			<circle cx="92" cy="842" r="1.8" fill="${opts.ribbonB}" fill-opacity="${sparkOp}" class="tw-a"/>
		</g>
		<g class="edge-r">
			<path d="M1600 0 L1516 0 C1482 240 1566 440 1488 660 C1450 770 1504 895 1534 1000 L1600 1000 Z" fill="url(#mr)"/>
			<path d="M1582 90 C1514 290 1574 510 1502 750 C1482 820 1518 905 1544 965" fill="none" stroke="${opts.ribbonA}" stroke-opacity="${opA}" stroke-width="1"/>
			<path d="M1528 158 L1532 170 L1544 174 L1532 178 L1528 190 L1524 178 L1512 174 L1524 170 Z" fill="${opts.spark}" fill-opacity="${sparkOp}" class="tw-b"/>
			<circle cx="1556" cy="520" r="2.2" fill="${opts.spark}" fill-opacity="${sparkOp}" class="tw-a"/>
			<path d="M1512 830 L1515 839 L1524 842 L1515 845 L1512 854 L1509 845 L1500 842 L1509 839 Z" fill="${opts.spark}" fill-opacity="${sparkOp}" class="tw-a"/>
		</g>`,
		`@keyframes edgeDriftL { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(6px, -12px, 0); } }
		@keyframes edgeDriftR { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(-6px, 12px, 0); } }
		@keyframes twinkle { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.9; } }
		.edge-l { animation: edgeDriftL 22s ease-in-out infinite; }
		.edge-r { animation: edgeDriftR 26s ease-in-out infinite; }
		.tw-a { animation: twinkle 6s ease-in-out infinite; }
		.tw-b { animation: twinkle 8s ease-in-out 2s infinite; }`,
		opts.isLight ? 0.78 : 0.74,
	);
}

/** Curated CSS-animated SVG artworks for Default (Animated SVG) + all 17 built-in themes. */
const THEME_WALLPAPERS = {
	defaultAnimatedLightHome: makeAnimatedSvg(
		`<defs>
			<linearGradient id="sky" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#f7f1e5"/>
				<stop offset="55%" stop-color="#faf8f4"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0"/>
			</linearGradient>
			<radialGradient id="sun" cx="50%" cy="24%" r="36%">
				<stop offset="0%" stop-color="#f3d494" stop-opacity="0.46"/>
				<stop offset="38%" stop-color="#f2c49b" stop-opacity="0.22"/>
				<stop offset="72%" stop-color="#dce8d8" stop-opacity="0.09"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0"/>
			</radialGradient>
			<linearGradient id="silk1" x1="0%" y1="0%" x2="100%" y2="0%">
				<stop offset="0%" stop-color="#e5b869" stop-opacity="0"/>
				<stop offset="30%" stop-color="#e5b869" stop-opacity="0.28"/>
				<stop offset="65%" stop-color="#e8b298" stop-opacity="0.22"/>
				<stop offset="100%" stop-color="#b8cbb4" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="silk2" x1="100%" y1="0%" x2="0%" y2="0%">
				<stop offset="0%" stop-color="#b8cbb4" stop-opacity="0"/>
				<stop offset="38%" stop-color="#b8cbb4" stop-opacity="0.24"/>
				<stop offset="72%" stop-color="#ecc08f" stop-opacity="0.18"/>
				<stop offset="100%" stop-color="#ecc08f" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="hill1" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#eadfce" stop-opacity="0.48"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0.06"/>
			</linearGradient>
			<linearGradient id="hill2" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#dfd3be" stop-opacity="0.34"/>
				<stop offset="100%" stop-color="#faf8f4" stop-opacity="0"/>
			</linearGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#sky)"/>
		<circle cx="800" cy="240" r="340" fill="url(#sun)" class="halo"/>
		<path class="ribbon-a" d="M-120 320 C240 190 560 400 960 250 C1280 130 1480 270 1720 195 L1720 325 C1450 405 1230 270 910 385 C530 515 210 325 -120 445 Z" fill="url(#silk1)"/>
		<path class="ribbon-b" d="M-140 430 C280 300 620 515 1030 355 C1320 245 1510 355 1740 280 L1740 390 C1470 465 1260 365 970 475 C560 625 230 435 -140 545 Z" fill="url(#silk2)"/>
		<path d="M-60 740 Q320 630 740 705 T1660 660 L1660 1000 L-60 1000 Z" fill="url(#hill1)"/>
		<path d="M-60 800 Q440 705 920 775 T1660 735 L1660 1000 L-60 1000 Z" fill="url(#hill2)"/>
		<g fill="#b98734">
			<path class="spark-a" d="M430 212 L434 224 L446 228 L434 232 L430 244 L426 232 L414 228 L426 224 Z"/>
			<path class="spark-b" d="M1170 178 L1173 188 L1183 191 L1173 194 L1170 204 L1167 194 L1157 191 L1167 188 Z"/>
			<path class="spark-c" d="M1050 326 L1052.5 334 L1060 336.5 L1052.5 339 L1050 347 L1047.5 339 L1040 336.5 L1047.5 334 Z"/>
			<circle class="spark-b" cx="565" cy="312" r="2.2" fill-opacity="0.5"/>
			<circle class="spark-a" cx="920" cy="198" r="1.9" fill-opacity="0.46"/>
		</g>`,
		`@keyframes haloBreathe { 0%, 100% { transform: scale(0.96); opacity: 0.84; } 50% { transform: scale(1.06); opacity: 1; } }
		@keyframes ribbonDriftA { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(34px, -18px, 0); } }
		@keyframes ribbonDriftB { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(-30px, 16px, 0); } }
		@keyframes sparkTwinkle { 0%, 100% { opacity: 0.25; transform: scale(0.85); } 50% { opacity: 0.8; transform: scale(1.12); } }
		.halo { transform-origin: 800px 240px; animation: haloBreathe 12s ease-in-out infinite; }
		.ribbon-a { animation: ribbonDriftA 22s ease-in-out infinite; }
		.ribbon-b { animation: ribbonDriftB 28s ease-in-out infinite; }
		.spark-a { transform-origin: 430px 228px; animation: sparkTwinkle 5.8s ease-in-out infinite; }
		.spark-b { transform-origin: 1170px 191px; animation: sparkTwinkle 7.2s ease-in-out 1.8s infinite; }
		.spark-c { transform-origin: 1050px 336.5px; animation: sparkTwinkle 6.4s ease-in-out 3.2s infinite; }`,
		0.96,
	),
	defaultAnimatedDarkHome: makeAnimatedSvg(
		`<defs>
			<linearGradient id="night" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#14131a"/>
				<stop offset="48%" stop-color="#171614"/>
				<stop offset="100%" stop-color="#181817" stop-opacity="0"/>
			</linearGradient>
			<radialGradient id="aura" cx="50%" cy="24%" r="48%">
				<stop offset="0%" stop-color="#dca94a" stop-opacity="0.28"/>
				<stop offset="42%" stop-color="#7c87d4" stop-opacity="0.14"/>
				<stop offset="78%" stop-color="#221f1c" stop-opacity="0.04"/>
				<stop offset="100%" stop-color="#171614" stop-opacity="0"/>
			</radialGradient>
			<linearGradient id="wave1" x1="0%" y1="0%" x2="100%" y2="0%">
				<stop offset="0%" stop-color="#dca94a" stop-opacity="0"/>
				<stop offset="32%" stop-color="#dca94a" stop-opacity="0.24"/>
				<stop offset="68%" stop-color="#7e88d6" stop-opacity="0.22"/>
				<stop offset="100%" stop-color="#7e88d6" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="wave2" x1="100%" y1="0%" x2="0%" y2="0%">
				<stop offset="0%" stop-color="#8b96e0" stop-opacity="0"/>
				<stop offset="40%" stop-color="#8b96e0" stop-opacity="0.18"/>
				<stop offset="75%" stop-color="#e3ba68" stop-opacity="0.16"/>
				<stop offset="100%" stop-color="#e3ba68" stop-opacity="0"/>
			</linearGradient>
			<linearGradient id="ridge" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="#2a241d" stop-opacity="0.58"/>
				<stop offset="100%" stop-color="#181817" stop-opacity="0"/>
			</linearGradient>
		</defs>
		<rect width="1600" height="1000" fill="url(#night)"/>
		<rect width="1600" height="1000" fill="url(#aura)"/>
		<path class="wave-a" d="M-120 355 C240 210 560 420 980 265 C1290 155 1500 285 1720 210 L1720 345 C1450 425 1220 295 920 400 C530 535 210 340 -120 470 Z" fill="url(#wave1)"/>
		<path class="wave-b" d="M-140 465 C280 335 610 530 1030 375 C1320 270 1510 365 1740 295 L1740 400 C1470 475 1250 385 970 485 C560 635 230 460 -140 565 Z" fill="url(#wave2)"/>
		<g class="orbit">
			<circle cx="800" cy="235" r="142" fill="none" stroke="#dca94a" stroke-opacity="0.16" stroke-width="1" stroke-dasharray="4 10"/>
			<path d="M800 84 L804 96 L816 100 L804 104 L800 116 L796 104 L784 100 L796 96 Z" fill="#f0c975" fill-opacity="0.88"/>
		</g>
		<path d="M-60 760 Q360 650 800 725 T1660 675 L1660 1000 L-60 1000 Z" fill="url(#ridge)"/>
		<g fill="#f0d9a3">
			<circle class="dust-a" cx="280" cy="185" r="1.8"/>
			<circle class="dust-b" cx="465" cy="145" r="1.4"/>
			<circle class="dust-a" cx="1140" cy="160" r="2.1"/>
			<circle class="dust-b" cx="1325" cy="220" r="1.6"/>
			<circle class="dust-a" cx="1220" cy="340" r="1.5"/>
			<circle class="dust-b" cx="375" cy="330" r="1.9"/>
			<circle class="dust-a" cx="620" cy="265" r="1.2"/>
			<circle class="dust-b" cx="995" cy="250" r="1.3"/>
		</g>`,
		`@keyframes waveDriftA { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(32px, -18px, 0); } }
		@keyframes waveDriftB { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(-28px, 14px, 0); } }
		@keyframes museOrbit { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
		@keyframes dustPulse { 0%, 100% { opacity: 0.22; } 50% { opacity: 0.85; } }
		.wave-a { animation: waveDriftA 22s ease-in-out infinite; }
		.wave-b { animation: waveDriftB 28s ease-in-out infinite; }
		.orbit { transform-origin: 800px 235px; animation: museOrbit 60s linear infinite; }
		.dust-a { animation: dustPulse 5.2s ease-in-out infinite; }
		.dust-b { animation: dustPulse 7.4s ease-in-out 2.1s infinite; }`,
		0.95,
	),
	defaultAnimatedLightChat: makeEdgeFramedChatSvg({
		ribbonA: "#dca94a",
		ribbonB: "#b5c8b0",
		spark: "#9e6b1e",
		isLight: true,
	}),
	defaultAnimatedDarkChat: makeEdgeFramedChatSvg({
		ribbonA: "#dca94a",
		ribbonB: "#7e88d6",
		spark: "#f0c975",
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

import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { setPluginThemes, setWallpapersEnabled, ThemeWallpaperLayer, useUiThemePreferences } from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);
const CASCADE = [
	"gui-base.css",
	"gui-tone.css",
	"gui-chrome.css",
	"gui-composer.css",
	"gui-settings.css",
	"gui-chat.css",
	"gui-workspace.css",
	"gui-creation.css",
	"gui-pet.css",
	"gui-pixel-pet.css",
	"gui-board.css",
	"gui-widgets.css",
	"gui-misc.css",
	"gui-side-panel.css",
	"gui-welcome-stats.css",
	"gui-window-drag.css",
	"gui-glass.css",
]
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");

const UTILITIES = `
	* { box-sizing: border-box; }
	p { margin: 0; }
	.flex { display: flex; }
	.flex-row { flex-direction: row; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.w-full { width: 100%; }
	.h-full { height: 100%; }
	.items-center { align-items: center; }
	.justify-center { justify-content: center; }
	.px-8 { padding-left: 32px; padding-right: 32px; }
	.mb-4 { margin-bottom: 16px; }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
`;

const BASE_VARS = `
	:root {
		font-size: 16px;
		--bg: rgb(20, 20, 22);
		--bg-overlay: rgb(24, 24, 28);
		--bg-raised: rgb(36, 36, 42);
		--fg: rgb(235, 235, 240);
		--color-surface: rgb(30, 30, 34);
		--color-surface-sunken: rgb(24, 24, 28);
		--color-surface-raised: rgb(38, 38, 44);
		--color-text: rgb(235, 235, 240);
		--color-text-muted: rgb(160, 160, 170);
		--color-text-faint: rgb(120, 120, 130);
		--color-accent: rgb(90, 150, 240);
		--border: rgb(70, 70, 78);
		--radius-xs: 4px;
		--radius-sm: 6px;
		--radius-md: 8px;
		--radius-lg: 12px;
		--radius-xl: 16px;
		--radius-2xl: 20px;
		--radius-full: 9999px;
		--theme-wallpaper-veil: 0%;
	}
`;

const WIDE_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><circle cx="140" cy="640" r="90" fill="#ff9eb5"/><circle cx="1460" cy="640" r="90" fill="#9ed8ff"/></svg>`,
).toString("base64")}`;

const RASTER_DATA_URL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

const roots = new Set<Root>();
let browser: Browser;
let page: Page;

async function ensureBrowserPage(): Promise<Page> {
	if (!browser) {
		const executablePath = await ensureChromiumExecutable();
		if (!executablePath) throw new Error("No Chromium executable resolved");
		browser = await puppeteer.launch({ executablePath, headless: true });
		page = await browser.newPage();
	}
	return page;
}

async function mountReact(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

beforeEach(() => {
	setWallpapersEnabled(true);
});

afterEach(async () => {
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	setPluginThemes([], []);
	setNativeColorMode(null);
	localStorage.clear();
});

afterAll(async () => {
	if (browser) await browser.close();
}, 60_000);

describe("Wave 17D.1 — ThemeWallpaperLayer Antigravity /theme Surface Contract", () => {
	it("renders chat + chatColumn layers with fill for SVG column and cover for raster column", async () => {
		setNativeColorMode("dark");
		setPluginThemes([
			{
				id: "user:agy-svg-col",
				rawId: "agy-svg-col",
				label: "AGY SVG Column",
				mode: "dark",
				source: "user",
				pluginId: "agy",
				pluginName: "AGY",
				seeds: { background: "#1e2236", foreground: "#f4ead8", primary: "#f49ab5" },
				swatches: { bg: "#1e2236", card: "#262b42", fg: "#f4ead8", accent: "#f49ab5" },
				wallpapers: {
					chat: { dataUrl: WIDE_SVG_DATA_URL, rendering: "auto", opacity: 0.9, kind: "svg" },
					chatColumn: { dataUrl: WIDE_SVG_DATA_URL, rendering: "auto", opacity: 1, kind: "svg" },
				},
			},
			{
				id: "user:agy-raster-col",
				rawId: "agy-raster-col",
				label: "AGY Raster Column",
				mode: "dark",
				source: "user",
				pluginId: "agy",
				pluginName: "AGY",
				seeds: { background: "#181715", foreground: "#ede7db", primary: "#d9a441" },
				swatches: { bg: "#181715", card: "#22201d", fg: "#ede7db", accent: "#d9a441" },
				wallpapers: {
					chat: { dataUrl: RASTER_DATA_URL, rendering: "auto", opacity: 0.85, kind: "raster" },
					chatColumn: { dataUrl: RASTER_DATA_URL, rendering: "auto", opacity: 0.95, kind: "raster" },
				},
			},
		]);

		let switchTheme!: (id: string) => void;
		function Harness() {
			const { setDarkTheme } = useUiThemePreferences();
			switchTheme = setDarkTheme;
			useEffect(() => {
				setDarkTheme("user:agy-svg-col");
				return () => setDarkTheme("default");
			}, []);
			return <ThemeWallpaperLayer surface="chat" />;
		}

		const host = await mountReact(<Harness />);

		const svgChatImg = host.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--chat");
		const svgColImg = host.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--column");
		expect(svgChatImg !== null).toBe(true);
		expect(svgColImg !== null).toBe(true);
		expect(svgColImg?.classList.contains("gui-theme-wallpaper-img--fill")).toBe(true);
		expect(svgColImg?.classList.contains("gui-theme-wallpaper-img--cover")).toBe(false);

		await act(async () => switchTheme("user:agy-raster-col"));
		const rasterColImg = host.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--column");
		expect(rasterColImg !== null).toBe(true);
		expect(rasterColImg?.classList.contains("gui-theme-wallpaper-img--cover")).toBe(true);
		expect(rasterColImg?.classList.contains("gui-theme-wallpaper-img--fill")).toBe(false);
	});
});

describe("Wave 17D.2 — Lower Empty-State Greeting Horizon & Pet Clearance", () => {
	it("positions the greeting at the lower horizon across 900px and 720px heights while collapsing cleanly on compact 460px viewports", async () => {
		const p = await ensureBrowserPage();
		const measureWelcome = async (height: number, opts: { wallpaper?: boolean; focused?: boolean } = {}) => {
			const { wallpaper = true, focused = false } = opts;
			await p.setViewport({ width: 1080, height });
			await p.setContent(`
				<style>
					${BASE_VARS}
					${UTILITIES}
					${LAYOUT_TOKENS}
					${CASCADE}
				</style>
				<div style="width: 1080px; height: ${height}px; display: flex;">
					<div class="gui-welcome relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-8"
						${wallpaper ? 'data-home-wallpaper="1"' : ""}
						${focused ? 'data-focused="1"' : ""}>
						<div class="relative z-10 flex w-full flex-col items-center gui-welcome-inner" style="max-width: 720px;">
							<div class="gui-brand" style="height: 30px;">MusePi</div>
							<p class="gui-welcome-greet mb-4">下午好</p>
							<div class="gui-welcome-stats-morph">
								<div class="gui-welcome-stats-strip">
									<button type="button" class="gui-welcome-stats-pill">1.3B tok · 缓存 80.3%</button>
								</div>
							</div>
							<div class="gui-welcome-dock">
								<form class="gui-welcome-form relative w-full">
									<div class="gui-composer-shell relative" style="height: 112px;">
										<div class="gui-pet-stage" aria-hidden="true"></div>
									</div>
								</form>
								<p class="gui-tip">按提示词快速开始</p>
								<div class="gui-suggest-reveal">
									<div class="gui-suggest">
										<button type="button" class="gui-suggest-chip">探索代码库</button>
									</div>
								</div>
							</div>
						</div>
					</div>
				</div>
			`);
			return p.evaluate(() => {
				const welcome = document.querySelector<HTMLElement>(".gui-welcome")!.getBoundingClientRect();
				const greet = document.querySelector<HTMLElement>(".gui-welcome-greet")!.getBoundingClientRect();
				const stats = document.querySelector<HTMLElement>(".gui-welcome-stats-morph")!.getBoundingClientRect();
				const pet = document.querySelector<HTMLElement>(".gui-pet-stage")!.getBoundingClientRect();
				const dock = document.querySelector<HTMLElement>(".gui-welcome-dock")!.getBoundingClientRect();
				return {
					welcomeHeight: Math.round(welcome.height),
					greetTop: Math.round(greet.top - welcome.top),
					statsBottom: Math.round(stats.bottom - welcome.top),
					petTop: Math.round(pet.top - welcome.top),
					dockBottom: Math.round(dock.bottom - welcome.top),
				};
			});
		};

		// 900px desktop window: greeting lowered to horizon (~220-270px), bottom dock anchored, generous pet clearance.
		const tall = await measureWelcome(900);
		expect(tall.greetTop).toBeGreaterThanOrEqual(190);
		expect(tall.greetTop).toBeLessThanOrEqual(290);
		expect(tall.dockBottom).toBeGreaterThan(850);
		expect(tall.petTop).toBeGreaterThan(tall.statsBottom + 80);

		// 720px laptop height: greeting scales down smoothly (~170-235px) while keeping pet clearance.
		const laptop = await measureWelcome(720);
		expect(laptop.greetTop).toBeGreaterThanOrEqual(150);
		expect(laptop.greetTop).toBeLessThanOrEqual(245);
		expect(laptop.dockBottom).toBeGreaterThan(670);
		expect(laptop.petTop).toBeGreaterThan(laptop.statsBottom + 40);

		// Compact 460px viewport: flex spacer collapses cleanly so pets never collide with stats pill.
		const compact = await measureWelcome(460);
		expect(compact.greetTop).toBeLessThan(110);
		expect(compact.petTop).toBeGreaterThanOrEqual(compact.statsBottom);
	});
});

describe("Wave 17D.3 — Strict Antigravity /theme Chat Wallpaper Parity", () => {
	it("keeps wallpapers.chat strictly cover+center with exact opacity, chatColumn at reading column + 3rem each side, and normal-contrast veil at 0% (55% Strong Contrast)", async () => {
		const p = await ensureBrowserPage();
		const inspect = async (
			paneWidth: number,
			opts: { veil?: string; fullWidth?: boolean; inPreview?: boolean; columnKind?: "svg" | "raster" } = {},
		) => {
			const { veil = "0%", fullWidth = false, inPreview = false, columnKind = "svg" } = opts;
			await p.setViewport({ width: Math.max(paneWidth + 80, 600), height: 820 });
			await p.setContent(`
				<html${fullWidth ? ' data-chat-width="full"' : ""}>
				<head>
					<style>
						${BASE_VARS}
						:root { --theme-wallpaper-veil: ${veil}; }
						${UTILITIES}
						${LAYOUT_TOKENS}
						${CASCADE}
					</style>
				</head>
				<body>
					<div class="${inPreview ? "gui-effect-preview gui-effect-preview--session" : "gui-chat-body"}"
						style="position: relative; width: ${paneWidth}px; height: 760px;">
						<div class="gui-theme-wallpaper gui-theme-wallpaper--chat" data-wallpaper-surface="chat">
							<img class="gui-theme-wallpaper-img gui-theme-wallpaper-img--chat"
								src="${WIDE_SVG_DATA_URL}"
								style="--gui-wallpaper-opacity: 0.9;" />
							<div class="gui-theme-wallpaper-column">
								<img class="gui-theme-wallpaper-img gui-theme-wallpaper-img--column ${
									columnKind === "svg" ? "gui-theme-wallpaper-img--fill" : "gui-theme-wallpaper-img--cover"
								}" src="${columnKind === "svg" ? WIDE_SVG_DATA_URL : RASTER_DATA_URL}" style="opacity: 1;" />
							</div>
							<div class="gui-theme-wallpaper-veil"></div>
						</div>
					</div>
				</body>
				</html>
			`);
			return p.evaluate(() => {
				const chatImg = document.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--chat")!;
				const col = document.querySelector<HTMLElement>(".gui-theme-wallpaper-column")!;
				const colImg = document.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--column")!;
				const veilEl = document.querySelector<HTMLElement>(".gui-theme-wallpaper-veil")!;
				const chatCs = getComputedStyle(chatImg);
				const colCs = getComputedStyle(colImg);
				const veilCs = getComputedStyle(veilEl);
				return {
					chatObjectFit: chatCs.objectFit,
					chatObjectPosition: chatCs.objectPosition,
					chatOpacity: Number.parseFloat(chatCs.opacity),
					colWidth: Math.round(col.getBoundingClientRect().width),
					colObjectFit: colCs.objectFit,
					veilBgColor: veilCs.backgroundColor,
					veilBgImage: veilCs.backgroundImage,
				};
			});
		};

		// Wide pane (1200px): cover+center, exact declared opacity (0.9), column = 820px + 6rem (916px), 0% veil.
		const wide = await inspect(1200);
		expect(wide.chatObjectFit).toBe("cover");
		expect(wide.chatObjectPosition).toBe("50% 50%");
		expect(wide.chatOpacity).toBeCloseTo(0.9, 2);
		expect(wide.colWidth).toBe(916);
		expect(wide.colObjectFit).toBe("fill");
		expect(wide.veilBgImage).toBe("none");
		expect(wide.veilBgColor).toMatch(/(?:oklab|color)\([^/]+\/ 0\)|rgba?\([^)]*, 0\)/);

		// Medium / Right-Panel-open pane (680px): NO unsolicited opacity dimming (stays 0.9) and NO unsolicited 24% veil!
		const medium = await inspect(680);
		expect(medium.chatObjectFit).toBe("cover");
		expect(medium.chatOpacity).toBeCloseTo(0.9, 2);
		expect(medium.colWidth).toBe(680);
		expect(medium.veilBgImage).toBe("none");
		expect(medium.veilBgColor).toMatch(/(?:oklab|color)\([^/]+\/ 0\)|rgba?\([^)]*, 0\)/);

		// Strong Contrast (55% veil): flat 55% veil applies cleanly across the pane.
		const strong = await inspect(680, { veil: "55%" });
		expect(strong.veilBgImage).toBe("none");
		expect(strong.veilBgColor).not.toMatch(/\/ 0\)|, 0\)$/);

		// Raster chatColumn uses object-fit: cover, and full-width chat mode stretches column to 100%.
		const fullRaster = await inspect(1200, { fullWidth: true, columnKind: "raster" });
		expect(fullRaster.colWidth).toBe(1200);
		expect(fullRaster.colObjectFit).toBe("cover");

		// Appearance Hero preview matches real ChatView opacity (0.9) and flat veil (no legacy 0.42 dim / fake gradient).
		const preview = await inspect(520, { inPreview: true });
		expect(preview.chatOpacity).toBeCloseTo(0.9, 2);
		expect(preview.veilBgImage).toBe("none");
	});

	it("disables wallpaper transitions when .gui-motion-off is active", async () => {
		const p = await ensureBrowserPage();
		await p.setViewport({ width: 760, height: 640 });
		await p.setContent(`
			<style>
				${BASE_VARS}
				${UTILITIES}
				${LAYOUT_TOKENS}
				${CASCADE}
			</style>
			<div class="gui-motion-off" style="position: relative; width: 700px; height: 600px;">
				<div class="gui-theme-wallpaper gui-theme-wallpaper--chat" data-wallpaper-surface="chat">
					<img class="gui-theme-wallpaper-img gui-theme-wallpaper-img--chat" src="${WIDE_SVG_DATA_URL}" />
					<div class="gui-theme-wallpaper-veil"></div>
				</div>
			</div>
		`);
		const transitions = await p.evaluate(() => {
			const img = document.querySelector<HTMLElement>(".gui-theme-wallpaper-img--chat")!;
			const veil = document.querySelector<HTMLElement>(".gui-theme-wallpaper-veil")!;
			return {
				img: getComputedStyle(img).transitionDuration,
				veil: getComputedStyle(veil).transitionDuration,
			};
		});
		expect(transitions.img).toBe("0s");
		expect(transitions.veil).toBe("0s");
	});
});

describe("Wave 20B — Full Theme Surface Parity (Sidebars, Rails, Header & Full-Width Canvas)", () => {
	it("defaults --theme-sidebar-bg to --bg-inset and removes legacy @container wallpaper dimming/veil rules", () => {
		const tokensCss = fs.readFileSync(
			path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/tokens.css"),
			"utf8",
		);
		const chatCss = fs.readFileSync(path.join(STYLES, "gui-chat.css"), "utf8");
		expect(tokensCss).toContain("--theme-sidebar-bg: var(--bg-inset);");
		expect(chatCss).not.toContain("--gui-wallpaper-scale-opacity: 0.");
		expect(chatCss).not.toContain("max(var(--theme-wallpaper-veil");
	});

	it("tints sidebars, rails, header, and right dock with --theme-sidebar-bg while painting chat surfaces edge-to-edge with --bg", async () => {
		const p = await ensureBrowserPage();
		const inspectSurfaces = async (opts: {
			platform: "win32" | "darwin";
			transparent?: boolean;
			split?: boolean;
		}) => {
			const { platform, transparent = false, split = false } = opts;
			await p.setViewport({ width: 1280, height: 800 });
			await p.setContent(`
				<html data-platform="${platform}"${transparent ? ' data-transparent-window="1"' : ""}>
				<head>
					<style>
						${BASE_VARS}
						:root {
							--bg: #fff8ec;
							--bg-raised: #fffdf7;
							--bg-inset: #f5ebd8;
							--color-surface: #fffdf7;
							--theme-sidebar-bg: #fbefdc;
						}
						${UTILITIES}
						${LAYOUT_TOKENS}
						${CASCADE}
					</style>
				</head>
				<body>
					<div class="gui-shell">
						<header class="gui-header${split ? " gui-header--split" : ""}"></header>
						<div class="gui-main">
							<aside class="gui-rail"></aside>
							<div class="gui-side-keeper">
								<aside class="gui-pane-side"></aside>
								<div data-contributed-panel="1">
									<aside class="gui-pane-side gui-pane-side--immersive"></aside>
								</div>
							</div>
							<div class="gui-settings-nav-col"></div>
							<div class="gui-workbench-frame"${split ? ' data-split-active="true"' : ""}>
								<div class="gui-chat-column"></div>
								<div class="gui-welcome-card"></div>
								<div class="gui-split-pane-card">
									<div class="gui-split-leaf">
										<div class="gui-chat-surface"></div>
									</div>
								</div>
								<div class="gui-workbench-right-dock">
									<aside class="gui-pane-right--inner"></aside>
									<aside class="gui-right-rail"></aside>
								</div>
							</div>
						</div>
					</div>
				</body>
				</html>
			`);
			return p.evaluate(() => {
				const bgOf = (sel: string) => {
					const el = document.querySelector<HTMLElement>(sel);
					return el ? getComputedStyle(el).backgroundColor : null;
				};
				return {
					body: bgOf("body"),
					main: bgOf(".gui-main"),
					header: bgOf(".gui-header"),
					rail: bgOf(".gui-rail"),
					paneSide: bgOf(".gui-side-keeper > .gui-pane-side"),
					contributedSide: bgOf("[data-contributed-panel] > .gui-pane-side"),
					settingsNav: bgOf(".gui-settings-nav-col"),
					paneRight: bgOf(".gui-workbench-frame .gui-pane-right--inner"),
					rightRail: bgOf(".gui-workbench-frame .gui-right-rail"),
					splitRightDock: bgOf('.gui-workbench-frame[data-split-active="true"] > .gui-workbench-right-dock'),
					workbenchFrame: bgOf(".gui-workbench-frame"),
					chatColumn: bgOf(".gui-workbench-frame .gui-chat-column"),
					welcomeCard: bgOf(".gui-workbench-frame .gui-welcome-card"),
					splitCard: bgOf(".gui-split-pane-card"),
					splitLeafSurface: bgOf(".gui-split-leaf .gui-chat-surface"),
				};
			});
		};

		const sidebarColor = "rgb(251, 239, 220)";
		const canvasColor = "rgb(255, 248, 236)";

		const win = await inspectSurfaces({ platform: "win32" });
		expect(win.body).toBe(sidebarColor);
		expect(win.main).toBe(sidebarColor);
		expect(win.header).toBe("rgba(0, 0, 0, 0)");
		expect(win.rail).toBe(sidebarColor);
		expect(win.paneSide).toBe(sidebarColor);
		expect(win.contributedSide).toBe(sidebarColor);
		expect(win.settingsNav).toBe(sidebarColor);
		expect(win.paneRight).toBe(sidebarColor);
		expect(win.rightRail).toBe(sidebarColor);
		expect(win.workbenchFrame).toBe(canvasColor);
		expect(win.chatColumn).toBe(canvasColor);
		expect(win.welcomeCard).toBe(canvasColor);
		expect(win.splitCard).toBe(canvasColor);
		expect(win.splitLeafSurface).toBe(canvasColor);

		const winSplit = await inspectSurfaces({ platform: "win32", split: true });
		expect(winSplit.header).toBe("rgba(0, 0, 0, 0)");
		expect(winSplit.splitRightDock).toBe("rgba(0, 0, 0, 0)");
		expect(winSplit.rightRail).toBe(sidebarColor);
		expect(winSplit.splitLeafSurface).toBe(canvasColor);

		const mac = await inspectSurfaces({ platform: "darwin", transparent: true });
		expect(mac.body).toBe("rgba(0, 0, 0, 0)");
		expect(mac.header).toBe("rgba(0, 0, 0, 0)");
		expect(mac.rail).toBe(sidebarColor);
		expect(mac.workbenchFrame).toBe(canvasColor);
	});
});

describe("Wave 21A — Top-Bar Seam Elimination & Settings Nav Shadow Unclipping", () => {
	it("composites left titlebar and right .gui-header to identical RGB (delta === 0) on opaque win32/linux in light and dark modes", async () => {
		const p = await ensureBrowserPage();
		const sample = async (opts: {
			platform: "win32" | "linux" | "darwin";
			theme: "light" | "dark";
			sidebarBg: string;
			overlayBg: string;
			transparent?: boolean;
			split?: boolean;
		}) => {
			const { platform, theme, sidebarBg, overlayBg, transparent = false, split = false } = opts;
			await p.setViewport({ width: 1280, height: 800 });
			await p.setContent(`
				<html data-platform="${platform}" data-theme="${theme}"${transparent ? ' data-transparent-window="1"' : ""}>
				<head>
					<style>
						${BASE_VARS}
						:root {
							--bg: ${theme === "dark" ? "#1c1c20" : "#f7f5f0"};
							--bg-overlay: ${overlayBg};
							--theme-sidebar-bg: ${sidebarBg};
							--gui-glass-alpha: 0.55;
							--gui-header-h: 38px;
							--gui-side-w: 256px;
							--gui-rail-w: 52px;
						}
						${UTILITIES}
						${LAYOUT_TOKENS}
						${CASCADE}
					</style>
				</head>
				<body>
					<div class="gui-shell">
						<div class="gui-main relative flex min-h-0 flex-1">
							<div class="gui-window-titleband"></div>
							<aside class="gui-rail"></aside>
							<div class="gui-settings-nav-wrap">
								<div id="gui-settings-nav-slot" class="gui-settings-nav-slot">
									<div class="gui-settings-nav-col flex h-full w-full flex-shrink-0 flex-col overflow-hidden"></div>
								</div>
							</div>
							<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
								<header class="gui-header${split ? " gui-header--split" : ""} flex flex-shrink-0"></header>
								<div class="gui-settings-surface"></div>
							</div>
						</div>
					</div>
				</body>
				</html>
			`);
			return p.evaluate(() => {
				const parseRgba = (color: string): [number, number, number, number] => {
					const canvas = document.createElement("canvas");
					canvas.width = 1;
					canvas.height = 1;
					const ctx = canvas.getContext("2d");
					if (!ctx) throw new Error("2D canvas context unavailable");
					ctx.fillStyle = color;
					ctx.fillRect(0, 0, 1, 1);
					const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
					return [r ?? 0, g ?? 0, b ?? 0, (a ?? 255) / 255];
				};
				const over = (
					fg: [number, number, number, number],
					bg: [number, number, number, number],
				): [number, number, number, number] => {
					const a = fg[3] + bg[3] * (1 - fg[3]);
					if (a === 0) return [0, 0, 0, 0];
					return [
						Math.round((fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a),
						Math.round((fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a),
						Math.round((fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a),
						a,
					];
				};
				const bodyBg = getComputedStyle(document.body).backgroundColor;
				const mainBg = getComputedStyle(document.querySelector<HTMLElement>(".gui-main")!).backgroundColor;
				const titlebandBg = getComputedStyle(
					document.querySelector<HTMLElement>(".gui-window-titleband")!,
				).backgroundColor;
				const headerEl = document.querySelector<HTMLElement>(".gui-header")!;
				const headerBg = getComputedStyle(headerEl).backgroundColor;
				const headerBeforeBg = getComputedStyle(headerEl, "::before").backgroundColor;

				const mainComp = over(parseRgba(mainBg), parseRgba(bodyBg));
				const leftTopbar = over(parseRgba(titlebandBg), mainComp);
				const rightHeader = over(parseRgba(headerBeforeBg), over(parseRgba(headerBg), mainComp));
				const delta = Math.max(
					Math.abs(leftTopbar[0] - rightHeader[0]),
					Math.abs(leftTopbar[1] - rightHeader[1]),
					Math.abs(leftTopbar[2] - rightHeader[2]),
				);
				return {
					mainBg,
					headerBg,
					headerBeforeBg,
					leftTopbar,
					rightHeader,
					delta,
				};
			});
		};

		const cases = [
			{
				platform: "win32" as const,
				theme: "light" as const,
				sidebarBg: "#fbefdc",
				overlayBg: "rgb(255, 0, 170)",
				expected: [251, 239, 220, 1],
			},
			{
				platform: "win32" as const,
				theme: "dark" as const,
				sidebarBg: "#1f2433",
				overlayBg: "rgb(0, 204, 255)",
				expected: [31, 36, 51, 1],
			},
			{
				platform: "linux" as const,
				theme: "light" as const,
				sidebarBg: "#e8f1ee",
				overlayBg: "rgb(255, 0, 170)",
				expected: [232, 241, 238, 1],
			},
			{
				platform: "linux" as const,
				theme: "dark" as const,
				sidebarBg: "#221e28",
				overlayBg: "rgb(0, 204, 255)",
				expected: [34, 30, 40, 1],
			},
			{
				platform: "win32" as const,
				theme: "dark" as const,
				sidebarBg: "#1f2433",
				overlayBg: "rgb(0, 204, 255)",
				split: true,
				expected: [31, 36, 51, 1],
			},
		];

		for (const c of cases) {
			const res = await sample(c);
			expect(res.headerBg).toBe("rgba(0, 0, 0, 0)");
			expect(res.headerBeforeBg).toBe("rgba(0, 0, 0, 0)");
			expect(res.leftTopbar).toEqual(c.expected);
			expect(res.rightHeader).toEqual(c.expected);
			expect(res.delta).toBe(0);
		}

		// macOS transparent vibrancy windows preserve the dark-mode translucent wash.
		const macDark = await sample({
			platform: "darwin",
			theme: "dark",
			sidebarBg: "#1f2433",
			overlayBg: "rgb(0, 204, 255)",
			transparent: true,
		});
		expect(macDark.headerBg).toBe("rgba(0, 0, 0, 0)");
		expect(macDark.mainBg).not.toBe("rgb(31, 36, 51)");
		expect(macDark.delta).toBe(0);
	});

	it("keeps .gui-settings-nav-slot overflow visible and aligned to the 4-column sidebar geometry", async () => {
		const p = await ensureBrowserPage();
		await p.setViewport({ width: 1280, height: 800 });
		await p.setContent(`
			<html data-platform="win32" data-theme="light">
			<head>
				<style>
					${BASE_VARS}
					:root {
						--gui-header-h: 38px;
						--gui-side-w: 256px;
						--gui-rail-w: 52px;
					}
					${UTILITIES}
					${LAYOUT_TOKENS}
					${CASCADE}
				</style>
			</head>
			<body>
				<div class="gui-shell">
					<div class="gui-main relative flex min-h-0 flex-1">
						<aside class="gui-rail"></aside>
						<div class="gui-side-keeper" data-panel="home">
							<aside class="gui-pane-side"></aside>
						</div>
						<div class="gui-settings-nav-wrap">
							<div id="gui-settings-nav-slot" class="gui-settings-nav-slot">
								<div class="gui-settings-nav-col flex h-full w-full flex-shrink-0 flex-col overflow-hidden"></div>
							</div>
						</div>
						<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
							<div class="gui-workbench-frame"></div>
							<div class="gui-settings-surface"></div>
						</div>
					</div>
				</div>
			</body>
			</html>
		`);
		const geo = await p.evaluate(() => {
			const slot = getComputedStyle(document.querySelector<HTMLElement>(".gui-settings-nav-slot")!);
			const navCol = getComputedStyle(document.querySelector<HTMLElement>(".gui-settings-nav-col")!);
			const sidePane = getComputedStyle(document.querySelector<HTMLElement>(".gui-side-keeper > .gui-pane-side")!);
			const workbench = getComputedStyle(document.querySelector<HTMLElement>(".gui-workbench-frame")!);
			const settingsSurface = getComputedStyle(document.querySelector<HTMLElement>(".gui-settings-surface")!);
			return {
				slotOverflow: slot.overflow,
				slotOverflowX: slot.overflowX,
				slotOverflowY: slot.overflowY,
				slotPadding: [slot.paddingTop, slot.paddingRight, slot.paddingBottom, slot.paddingLeft],
				sideMargin: [sidePane.marginTop, sidePane.marginRight, sidePane.marginBottom, sidePane.marginLeft],
				navColOverflow: navCol.overflow,
				navColRadius: navCol.borderRadius,
				workbenchMargin: [workbench.marginTop, workbench.marginRight, workbench.marginBottom, workbench.marginLeft],
				settingsMargin: [
					settingsSurface.marginTop,
					settingsSurface.marginRight,
					settingsSurface.marginBottom,
					settingsSurface.marginLeft,
				],
			};
		});
		expect(geo.slotOverflow).toBe("visible");
		expect(geo.slotOverflowX).toBe("visible");
		expect(geo.slotOverflowY).toBe("visible");
		expect(geo.slotPadding).toEqual(geo.sideMargin);
		expect(geo.navColOverflow).toBe("hidden");
		expect(geo.navColRadius).toBe("20px");
		expect(geo.settingsMargin).toEqual(geo.workbenchMargin);
	});
});

import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	setLocale,
	setPluginThemes,
	setWallpapersEnabled,
	useUiThemePreferences,
} from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import { MockConversationPreview } from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { writeSeasonalEnabled, writeSeasonalMode } from "@musepi/client-ui-primitives";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const GUI_CHAT_CSS = fs.readFileSync(path.join(STYLES, "gui-chat.css"), "utf8");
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

const HOME_SVG_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><rect width="800" height="450" fill="#ffeedd"/></svg>`,
).toString("base64")}`;

const CHAT_SVG_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><rect width="800" height="450" fill="#ddeeff"/></svg>`,
).toString("base64")}`;

const roots = new Set<Root>();
let browser: Browser | null = null;
let page: Page | null = null;

async function ensureBrowserPage(): Promise<Page> {
	if (!browser || !page) {
		const executablePath = await ensureChromiumExecutable();
		if (!executablePath) throw new Error("No Chromium executable resolved");
		browser = await puppeteer.launch({ executablePath, headless: true });
		page = await browser.newPage();
		await page.setViewport({ width: 1200, height: 900 });
	}
	return page;
}

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

function SelectTheme({ id }: { id: string }): null {
	const { setDarkTheme, setLightTheme } = useUiThemePreferences();
	useEffect(() => {
		setLightTheme(id);
		setDarkTheme(id);
	}, [id, setLightTheme, setDarkTheme]);
	return null;
}

beforeEach(() => {
	localStorage.clear();
	setLocale("zh-CN");
	setWallpapersEnabled(true);
	writeSeasonalEnabled(true);
	writeSeasonalMode("winter");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	setPluginThemes([], []);
	localStorage.clear();
	setLocale("en-US");
});

afterAll(async () => {
	if (browser) {
		await browser.close();
		browser = null;
		page = null;
	}
});

describe("appearance preview fidelity", () => {
	it("renders seasonal snow cap and frost corners in framed Hero & Sticky previews and hides them when disabled", async () => {
		const hero = await mount(<MockConversationPreview framed heroScene="reply" />);
		const heroShell = hero.querySelector(".gui-effect-preview-composer-shell");
		expect(heroShell?.getAttribute("data-snow")).toBe("true");
		expect(heroShell?.getAttribute("data-season")).toBe("winter");
		expect(hero.querySelector(".gui-composer-snow-canvas") !== null).toBe(true);
		expect(hero.querySelector(".gui-composer-frost") !== null).toBe(true);

		const sticky = await mount(<MockConversationPreview framed activity="collapsed" />);
		const stickyShell = sticky.querySelector(".gui-effect-preview-composer-shell");
		expect(stickyShell?.getAttribute("data-snow")).toBe("true");
		expect(stickyShell?.getAttribute("data-season")).toBe("winter");
		expect(sticky.querySelector(".gui-composer-snow-canvas") !== null).toBe(true);
		expect(sticky.querySelector(".gui-composer-frost") !== null).toBe(true);

		// Switching seasons updates both live previews immediately.
		await act(async () => {
			writeSeasonalMode("spring");
		});
		expect(heroShell?.getAttribute("data-season")).toBe("spring");
		expect(stickyShell?.getAttribute("data-season")).toBe("spring");

		// Disabling seasonal touches removes overlays from both framed previews.
		await act(async () => {
			writeSeasonalEnabled(false);
		});
		expect(heroShell?.hasAttribute("data-snow")).toBe(false);
		expect(stickyShell?.hasAttribute("data-snow")).toBe(false);
		expect(hero.querySelector(".gui-composer-snow-canvas") === null).toBe(true);
		expect(hero.querySelector(".gui-composer-frost") === null).toBe(true);
		expect(sticky.querySelector(".gui-composer-snow-canvas") === null).toBe(true);
		expect(sticky.querySelector(".gui-composer-frost") === null).toBe(true);
	});

	it("switches ThemeWallpaperLayer between home (welcome beat) and chat (conversation beats & sticky)", async () => {
		setNativeColorMode("dark");
		setPluginThemes(
			[
				{
					id: "plugin:preview-wp:duo",
					rawId: "duo",
					label: "Duo",
					mode: "dark",
					source: "plugin",
					pluginId: "preview-wp",
					pluginName: "Preview WP",
					seeds: {
						bg: "#1f2430",
						fg: "#f0f4f8",
						accent: "#59c2ff",
					},
					syntax: {},
					tokens: {},
					swatches: {
						bg: "#1f2430",
						card: "#282e3d",
						accent: "#59c2ff",
						fg: "#f0f4f8",
					},
					wallpapers: {
						home: {
							dataUrl: HOME_SVG_URL,
							kind: "svg",
							opacity: 0.9,
						},
						chat: {
							dataUrl: CHAT_SVG_URL,
							kind: "svg",
							opacity: 0.85,
						},
					},
				},
			],
			[],
		);

		const welcomeHost = await mount(
			<>
				<SelectTheme id="plugin:preview-wp:duo" />
				<MockConversationPreview framed heroScene="prompt" />
			</>,
		);
		const homeLayer = welcomeHost.querySelector('[data-wallpaper-surface="home"]');
		expect(homeLayer !== null).toBe(true);
		const homeImg = welcomeHost.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--home");
		expect(homeImg?.getAttribute("src")).toBe(HOME_SVG_URL);
		expect(welcomeHost.querySelector('[data-wallpaper-surface="chat"]') === null).toBe(true);

		const chatHost = await mount(
			<>
				<SelectTheme id="plugin:preview-wp:duo" />
				<MockConversationPreview framed heroScene="reply" />
			</>,
		);
		const chatLayer = chatHost.querySelector('[data-wallpaper-surface="chat"]');
		expect(chatLayer !== null).toBe(true);
		const chatImg = chatHost.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--chat");
		expect(chatImg?.getAttribute("src")).toBe(CHAT_SVG_URL);
		expect(chatHost.querySelector('[data-wallpaper-surface="home"]') === null).toBe(true);

		const stickyHost = await mount(
			<>
				<SelectTheme id="plugin:preview-wp:duo" />
				<MockConversationPreview framed activity="collapsed" />
			</>,
		);
		const stickyChatImg = stickyHost.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--chat");
		expect(stickyChatImg?.getAttribute("src")).toBe(CHAT_SVG_URL);
	});

	it("removes legacy 0.42 dimming and fake 64%-92% veil from gui-chat.css", () => {
		expect(GUI_CHAT_CSS).not.toContain("var(--gui-wallpaper-opacity, 1) * 0.42");
		expect(GUI_CHAT_CSS).not.toContain("color-mix(in oklab, var(--color-surface) 64%, transparent)");
		expect(GUI_CHAT_CSS).not.toContain("color-mix(in oklab, var(--color-surface) 74%, transparent)");
		expect(GUI_CHAT_CSS).not.toContain("color-mix(in oklab, var(--color-surface) 92%, transparent)");
		expect(GUI_CHAT_CSS).toContain(
			".gui-effect-preview--session .gui-theme-wallpaper-veil {\n\tbackground: color-mix(in oklab, var(--bg) var(--theme-wallpaper-veil, 0%), transparent);",
		);
		expect(GUI_CHAT_CSS).toContain(".gui-effect-preview.gui-effect-preview--session {");
		expect(GUI_CHAT_CSS).toContain("background-color: var(--bg);");
		expect(GUI_CHAT_CSS).toContain("background: var(--theme-sidebar-bg, var(--bg));");
	});

	it("paints active theme surfaces, full wallpaper fidelity, and zero Sticky overlap in Chromium", async () => {
		const p = await ensureBrowserPage();
		const host = await mount(<MockConversationPreview framed activity="collapsed" />);
		const stickyMarkup = host.innerHTML;

		const html = `<!doctype html>
<html>
<head>
<style>
	:root {
		font-size: 15px;
		--bg: rgb(39, 40, 34);
		--theme-sidebar-bg: rgb(30, 31, 26);
		--glass-card-bg: rgba(255, 255, 255, 0.25);
		--glass-hairline: rgba(255, 255, 255, 0.14);
		--glass-rim-hi: rgba(255, 255, 255, 0.08);
		--glass-rim-lo: rgba(0, 0, 0, 0.16);
		--glass-card-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
		--color-surface: rgb(50, 52, 44);
		--color-surface-sunken: rgb(28, 29, 24);
		--color-surface-raised: rgb(62, 64, 54);
		--color-text: rgb(248, 248, 242);
		--color-text-muted: rgb(166, 166, 152);
		--color-text-faint: rgb(117, 113, 94);
		--color-accent: rgb(166, 226, 46);
		--color-accent-fg: rgb(20, 20, 18);
		--border: rgba(255, 255, 255, 0.16);
		--radius-xs: 4px;
		--radius-sm: 6px;
		--radius-md: 8px;
		--radius-lg: 12px;
		--radius-xl: 16px;
		--radius-2xl: 20px;
		--radius-full: 9999px;
		--radius-composer-pill-shell: 9999px;
		--radius-composer-pill: 9999px;
		--gui-density: 1;
		--theme-wallpaper-veil: 20%;
	}
	${CASCADE}
	.gui-agent-island { display: flex; align-items: center; gap: 8px; padding: 8px 12px; }
	.gui-rail { width: 52px; flex: none; }
	.gui-right-rail { width: 40px; flex: none; }
</style>
</head>
<body>
	<div id="hero" class="gui-appearance-hero-window" style="width: 760px;">
		<div class="gui-rail"></div>
		<div class="gui-effect-preview gui-effect-preview--session">
			<div class="gui-theme-wallpaper gui-theme-wallpaper--chat" data-wallpaper-surface="chat">
				<img class="gui-theme-wallpaper-img gui-theme-wallpaper-img--chat" src="${CHAT_SVG_URL}" style="--gui-wallpaper-opacity: 0.9" />
				<div class="gui-theme-wallpaper-veil"></div>
			</div>
		</div>
		<div class="gui-right-rail"></div>
	</div>
	<div id="sticky" class="gui-appearance-sticky-preview" style="width: 680px; margin-top: 24px;">
		<div class="gui-appearance-sticky-bar">
			<span class="gui-appearance-sticky-title">外观预览</span>
		</div>
		<div class="gui-appearance-sticky-canvas">${stickyMarkup}</div>
	</div>
</body>
</html>`;

		await p.setContent(html, { waitUntil: "load" });
		const metrics = await p.evaluate(() => {
			const heroWin = document.querySelector("#hero")!;
			const heroRail = document.querySelector("#hero .gui-rail")!;
			const heroRight = document.querySelector("#hero .gui-right-rail")!;
			const heroSession = document.querySelector("#hero .gui-effect-preview--session")!;
			const wpImg = document.querySelector("#hero .gui-theme-wallpaper-img--chat")!;
			const wpVeil = document.querySelector("#hero .gui-theme-wallpaper-veil")!;
			const heroAfter = getComputedStyle(heroSession, "::after");

			const stickySession = document.querySelector("#sticky .gui-effect-preview--session")!;
			const stickyBody = stickySession.querySelector(".gui-effect-preview-body")!;
			const island = stickySession.querySelector(".gui-effect-preview-identity")!;
			const userRow = stickySession.querySelector(".tr-row--user")!;
			const activity = stickySession.querySelector(".tr-round-fold")!;
			const composer = stickySession.querySelector(".gui-effect-preview-composer-shell")!;

			const r = (el: Element) => {
				const b = el.getBoundingClientRect();
				return { top: b.top, bottom: b.bottom, height: b.height };
			};

			return {
				heroWinBg: getComputedStyle(heroWin).backgroundColor,
				heroRailBg: getComputedStyle(heroRail).backgroundColor,
				heroRightBg: getComputedStyle(heroRight).backgroundColor,
				heroSessionBg: getComputedStyle(heroSession).backgroundColor,
				stickySessionBg: getComputedStyle(stickySession).backgroundColor,
				heroAfterContent: heroAfter.content,
				wpImgOpacity: Number.parseFloat(getComputedStyle(wpImg).opacity),
				wpVeilBgImage: getComputedStyle(wpVeil).backgroundImage,
				island: r(island),
				body: r(stickyBody),
				userRow: r(userRow),
				activity: r(activity),
				composer: r(composer),
			};
		});

		// Active theme surfaces beat gui-glass.css's --glass-card-bg wash.
		expect(metrics.heroWinBg).toBe("rgb(30, 31, 26)");
		expect(metrics.heroRailBg).toBe("rgb(30, 31, 26)");
		expect(metrics.heroRightBg).toBe("rgb(30, 31, 26)");
		expect(metrics.heroSessionBg).toBe("rgb(39, 40, 34)");
		expect(metrics.stickySessionBg).toBe("rgb(39, 40, 34)");
		expect(metrics.heroAfterContent).toBe("none");

		// Real wallpaper opacity & veil (no 0.42 multiplier, no fake gradient).
		expect(metrics.wpImgOpacity).toBeCloseTo(0.9, 2);
		expect(metrics.wpVeilBgImage).toBe("none");

		// Zero vertical overlap or clipping inside the Floating Sticky preview.
		expect(metrics.island.bottom).toBeLessThanOrEqual(metrics.body.top + 1);
		expect(metrics.userRow.bottom).toBeLessThanOrEqual(metrics.activity.top + 1);
		expect(metrics.activity.bottom).toBeLessThanOrEqual(metrics.body.bottom + 1);
		expect(metrics.body.bottom).toBeLessThanOrEqual(metrics.composer.top - 4);
		expect(metrics.activity.height).toBeGreaterThan(16);
	});
});

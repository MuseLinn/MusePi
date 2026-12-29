import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	applyInterfaceLayoutToDocument,
	INTERFACE_LAYOUT_KEY,
	setInterfaceLayout,
} from "@musepi/client-core/src/lib/interface-layout";
import { saveSuggestions } from "@musepi/client-core/src/lib/suggestions";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { MockConversationPreview } from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { writeSeasonalEnabled, writeSeasonalMode } from "@musepi/client-ui-primitives";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";
import type { RpcClient } from "../src/lib/rpc";
import AppearanceSettingsPage from "../src/plugins/ui-settings-appearance/page";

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
	.flex { display: flex; }
	.flex-row { flex-direction: row; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.flex-shrink-0 { flex-shrink: 0; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.w-full { width: 100%; }
	.h-9 { height: 36px; }
	.h-full { height: 100%; }
	.items-center { align-items: center; }
	.justify-center { justify-content: center; }
	.gap-2 { gap: 8px; }
	.px-4 { padding-left: 16px; padding-right: 16px; }
	.px-8 { padding-left: 32px; padding-right: 32px; }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
`;

const BASE_VARS = `
	:root {
		--bg: rgb(20, 20, 22);
		--bg-overlay: rgb(24, 24, 28);
		--bg-raised: rgb(36, 36, 42);
		--color-surface: rgb(30, 30, 34);
		--color-surface-sunken: rgb(24, 24, 28);
		--color-surface-raised: rgb(38, 38, 44);
		--color-text: rgb(235, 235, 240);
		--color-text-muted: rgb(160, 160, 170);
		--color-text-faint: rgb(120, 120, 130);
		--color-accent: rgb(90, 150, 240);
		--color-accent-soft: rgb(60, 90, 140);
		--color-accent-bd: rgb(80, 110, 160);
		--color-accent-fg: rgb(255, 255, 255);
		--border: rgb(70, 70, 78);
		--border-strong: rgb(100, 100, 110);
		--glass-hairline: rgb(72, 72, 82);
		--glass-card-bg: rgb(30, 30, 34);
		--glass-rim-hi: rgba(255, 255, 255, 0.08);
		--glass-rim-lo: rgba(0, 0, 0, 0.18);
		--glass-card-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
		--gui-card-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
		--radius-xs: 4px;
		--radius-sm: 6px;
		--radius-md: 8px;
		--radius-lg: 12px;
		--radius-xl: 16px;
		--radius-2xl: 20px;
		--radius-full: 9999px;
		--spring: ease;
		--ui-font-size-xs: 12px;
		--ui-font-size-sm: 13px;
		--gui-glass-alpha: 1;
		--gui-glass-blur: 12px;
		--gui-glass-saturate: 140%;
	}
`;

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();
const stubRpc = {
	request: async () => null,
	addEventListener: () => () => {},
} as unknown as RpcClient;

let browser: Browser;
let page: Page;

beforeEach(() => {
	localStorage.clear();
	setLocale("zh-CN");
	applyInterfaceLayoutToDocument("engineering");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	localStorage.clear();
	applyInterfaceLayoutToDocument("engineering");
});

afterAll(async () => {
	setLocale(previousLocale);
	if (browser) await browser.close();
}, 60_000);

async function ensureBrowserPage(): Promise<Page> {
	if (!browser) {
		const executablePath = await ensureChromiumExecutable();
		if (!executablePath) throw new Error("No Chromium executable resolved");
		browser = await puppeteer.launch({ executablePath, headless: true });
		page = await browser.newPage();
	}
	return page;
}

async function mountReact(node: React.ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

describe("Wave 16C.1 — Main Shell 4-Column Geometric Alignment & Unified Edge Texture", () => {
	it("aligns all 4 columns to one top/bottom line with 6px rail-to-sidebar-to-workbench cadence and unified right rail", async () => {
		const p = await ensureBrowserPage();
		await p.setViewport({ width: 1280, height: 800 });
		await p.setContent(`
			<style>
				${BASE_VARS}
				${UTILITIES}
				${LAYOUT_TOKENS}
				${CASCADE}
			</style>
			<div class="gui-shell" style="width: 1280px; height: 800px;">
				<div class="gui-main relative flex min-h-0 flex-1">
					<nav class="gui-rail" aria-label="rail">
						<div class="gui-rail-top"></div>
						<button class="gui-rail-btn" type="button">A</button>
					</nav>
					<div class="gui-side-keeper" data-panel="home">
						<button class="gui-sidebar-toggle" type="button">T</button>
						<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden">
							<div class="gui-side-panel" style="flex: 1; min-height: 0;"></div>
						</div>
					</div>
					<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
						<div class="gui-chat-col-keeper flex min-h-0 flex-1 flex-col">
							<header class="gui-header flex flex-shrink-0 items-center gap-2 px-4"></header>
							<div class="gui-surface-area relative flex min-h-0 flex-1 flex-col">
								<main class="gui-pane-center relative flex min-h-0 min-w-0 flex-1 flex-col">
									<div class="gui-workbench-frame gui-workbench-stage relative flex h-full min-h-0 min-w-0 flex-1 flex-row" data-workbench-frame="true">
										<div class="gui-workbench-panes relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
											<div class="gui-chat-surface flex min-h-0 flex-1 flex-col" style="margin: var(--gui-card-gutter)">
												<div class="flex min-h-0 flex-1">
													<div class="gui-scenes relative min-h-0 min-w-0 flex-1">
														<div class="gui-welcome-card flex min-h-0 flex-1 flex-col" style="margin: var(--gui-card-gutter) 0;"></div>
													</div>
													<aside class="gui-right-rail" aria-label="right rail">
														<div class="gui-right-rail-group">
															<button class="gui-right-rail-btn" type="button">R</button>
														</div>
													</aside>
												</div>
											</div>
										</div>
									</div>
								</main>
							</div>
						</div>
					</div>
				</div>
			</div>
		`);
		await p.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))));

		const metrics = await p.evaluate(() => {
			const shell = document.querySelector<HTMLElement>(".gui-shell")!;
			const origin = shell.getBoundingClientRect();
			const rectOf = (sel: string) => {
				const el = document.querySelector<HTMLElement>(sel)!;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return {
					top: Math.round(r.top - origin.top),
					bottom: Math.round(r.bottom - origin.top),
					left: Math.round(r.left - origin.left),
					right: Math.round(r.right - origin.left),
					height: Math.round(r.height),
					radius: cs.borderRadius,
					borderTop: cs.borderTopWidth,
					borderRight: cs.borderRightWidth,
					borderBottom: cs.borderBottomWidth,
					borderLeft: cs.borderLeftWidth,
				};
			};
			return {
				shellHeight: Math.round(origin.height),
				header: rectOf(".gui-header"),
				rail: rectOf(".gui-rail"),
				pane: rectOf(".gui-pane-side"),
				frame: rectOf(".gui-workbench-frame"),
				rightRail: rectOf(".gui-right-rail"),
			};
		});

		// All outer columns start on ONE horizontal line (header 38px + 8px top inset = 46px).
		expect(metrics.rail.top).toBe(46);
		expect(metrics.pane.top).toBe(46);
		expect(metrics.frame.top).toBe(46);
		// Right rail is cleanly integrated inside the 1px workbench frame border.
		expect(metrics.rightRail.top).toBe(metrics.frame.top + 1);

		// All outer columns end on ONE horizontal line (800px - 8px bottom inset = 792px).
		expect(metrics.rail.bottom).toBe(metrics.shellHeight - 8);
		expect(metrics.pane.bottom).toBe(metrics.shellHeight - 8);
		expect(metrics.frame.bottom).toBe(metrics.shellHeight - 8);
		expect(metrics.rightRail.bottom).toBe(metrics.frame.bottom - 1);

		// Equal height across Col 1, Col 2, and Col 3+4 frame.
		expect(metrics.rail.height).toBe(metrics.pane.height);
		expect(metrics.frame.height).toBe(metrics.rail.height);

		// Crisp 6px gap cadence between Col 1 <-> Col 2 and Col 2 <-> Col 3.
		expect(metrics.pane.left - metrics.rail.right).toBe(6);
		expect(metrics.frame.left - metrics.pane.right).toBe(6);

		// Unified outer corner radius and zero double borders on integrated right rail.
		expect(metrics.frame.radius).toBe(metrics.rail.radius);
		expect(metrics.rightRail.borderTop).toBe("0px");
		expect(metrics.rightRail.borderRight).toBe("0px");
		expect(metrics.rightRail.borderBottom).toBe("0px");
		expect(metrics.rightRail.borderLeft).toBe("1px");
	});
});

describe("Wave 16C.2 — AGY Bottom-Anchored Empty Home & Pet-Stage Clearance", () => {
	it("anchors composer + starter chips toward the bottom and prevents stats pill collision with pixel pets across viewport heights", async () => {
		const p = await ensureBrowserPage();
		const renderWelcome = async (height: number) => {
			await p.setViewport({ width: 1000, height });
			await p.setContent(`
				<style>
					${BASE_VARS}
					${UTILITIES}
					${LAYOUT_TOKENS}
					${CASCADE}
				</style>
				<div style="width: 1000px; height: ${height}px; display: flex;">
					<div class="gui-welcome relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-8" data-home-wallpaper="1">
						<div class="relative z-10 flex w-full flex-col items-center gui-welcome-inner" style="max-width: 720px;">
							<p class="gui-welcome-greet">下午好</p>
							<div class="gui-welcome-stats-morph">
								<div class="gui-welcome-stats-strip">
									<button type="button" class="gui-welcome-stats-pill">
										<span class="gui-welcome-stats-pill__item">1.3B tok</span>
										<span class="gui-welcome-stats-pill__sep">·</span>
										<span class="gui-welcome-stats-pill__item">缓存 80.3%</span>
									</button>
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

		// Tall viewport: greeting sits along the lowered horizon band, dock anchors cleanly near bottom, generous clearance above pets.
		const tall = await renderWelcome(800);
		expect(tall.greetTop).toBeGreaterThanOrEqual(180);
		expect(tall.greetTop).toBeLessThanOrEqual(290);
		expect(tall.dockBottom).toBeGreaterThan(740);
		expect(tall.petTop).toBeGreaterThan(tall.statsBottom + 80);

		// Short viewport: even when flex space collapses, pet-stage clearance still guarantees zero overlap.
		const compact = await renderWelcome(460);
		expect(compact.petTop).toBeGreaterThanOrEqual(compact.statsBottom);
	});

	it("mounts HeroComposer with the bottom-anchored .gui-welcome-dock container", async () => {
		const host = await mountReact(<HeroComposer onSubmit={() => {}} rpc={stubRpc} />);
		const dock = host.querySelector(".gui-welcome-dock");
		expect(dock !== null).toBe(true);
		expect(dock?.querySelector(".gui-welcome-form") !== null).toBe(true);
		expect(dock?.querySelector(".gui-suggest-reveal") !== null).toBe(true);
	});
});

describe("Wave 16C.3 — Appearance Hero Preview Redesign", () => {
	it("aligns the mini left rail, session card, and mini right rail inside a unified bezel with crisp top island spacing", async () => {
		const p = await ensureBrowserPage();
		await p.setViewport({ width: 1000, height: 640 });
		await p.setContent(`
			<style>
				${BASE_VARS}
				${UTILITIES}
				${LAYOUT_TOKENS}
				${CASCADE}
			</style>
			<div style="width: 820px; padding: 16px;">
				<div class="gui-appearance-hero">
					<div class="gui-appearance-hero-window" data-hero-bezel="true">
						<nav class="gui-rail"></nav>
						<div class="gui-effect-preview gui-effect-preview--session" data-hero-framed="true">
							<div class="gui-effect-preview-identity">
								<div class="gui-agent-island-body" style="height: 36px; width: 160px;"></div>
							</div>
							<div class="gui-effect-preview-body"></div>
							<div class="gui-composer-shell gui-effect-preview-composer-shell" style="height: 68px;"></div>
						</div>
						<aside class="gui-right-rail"></aside>
					</div>
				</div>
			</div>
		`);

		const geom = await p.evaluate(() => {
			const box = (sel: string) => {
				const el = document.querySelector<HTMLElement>(sel)!;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return {
					top: Math.round(r.top),
					bottom: Math.round(r.bottom),
					left: Math.round(r.left),
					right: Math.round(r.right),
					height: Math.round(r.height),
					radius: cs.borderRadius,
				};
			};
			return {
				window: box(".gui-appearance-hero-window"),
				leftRail: box(".gui-appearance-hero-window > .gui-rail"),
				session: box(".gui-appearance-hero-window > .gui-effect-preview--session"),
				rightRail: box(".gui-appearance-hero-window > .gui-right-rail"),
				identity: box(".gui-effect-preview-identity"),
			};
		});

		// All three mini panes share exact top, bottom, height, and corner radius inside the bezel.
		expect(geom.leftRail.top).toBe(geom.session.top);
		expect(geom.rightRail.top).toBe(geom.session.top);
		expect(geom.leftRail.bottom).toBe(geom.session.bottom);
		expect(geom.rightRail.bottom).toBe(geom.session.bottom);
		expect(geom.leftRail.height).toBe(geom.session.height);
		expect(geom.rightRail.height).toBe(geom.session.height);
		expect(geom.leftRail.radius).toBe(geom.session.radius);
		expect(geom.rightRail.radius).toBe(geom.session.radius);
		// Tight 6px gaps between mini panes.
		expect(geom.session.left - geom.leftRail.right).toBe(6);
		expect(geom.rightRail.left - geom.session.right).toBe(6);
		// Agent island sits cleanly inside the top header band, never straddling the bezel top border.
		expect(geom.identity.top).toBeGreaterThanOrEqual(geom.session.top + 8);
	});

	it("renders seasonal touches faithfully inside the framed Appearance Hero preview and exposes refined pill strip", async () => {
		writeSeasonalEnabled(true);
		writeSeasonalMode("winter");
		const host = await mountReact(<AppearanceSettingsPage showAvatars onToggleAvatars={() => {}} rpc={null} />);

		const bezel = host.querySelector(".gui-appearance-hero-window");
		expect(bezel?.getAttribute("data-hero-bezel")).toBe("true");
		expect(bezel?.hasAttribute("inert")).toBe(true);

		const framed = host.querySelector(".gui-effect-preview--session");
		expect(framed?.getAttribute("data-hero-framed")).toBe("true");
		// Framed preview mirrors real seasonal snow cap & corner frost when enabled.
		expect(framed?.querySelector(".gui-composer-snow-canvas") !== null).toBe(true);
		expect(framed?.querySelector(".gui-composer-frost") !== null).toBe(true);

		const reel = host.querySelector(".gui-appearance-hero-reel");
		expect(reel?.getAttribute("data-hero-reel")).toBe("pill-strip");
		const tabs = host.querySelectorAll<HTMLButtonElement>('.gui-appearance-hero-scenes [role="tab"]');
		expect(tabs.length).toBe(5);

		// Turning seasonal touches off clears them from the framed preview immediately.
		await act(async () => {
			writeSeasonalEnabled(false);
		});
		expect(framed?.querySelector(".gui-composer-snow-canvas") === null).toBe(true);
		expect(framed?.querySelector(".gui-composer-frost") === null).toBe(true);

		// Unframed MockConversationPreview also mirrors seasonal snow when enabled.
		await act(async () => {
			writeSeasonalEnabled(true);
		});
		const unframed = await mountReact(<MockConversationPreview showAvatars framed={false} />);
		expect(unframed.querySelector(".gui-composer-snow-canvas") !== null).toBe(true);
	});
});

describe("Wave 16C.4 — Real 知识工作 (knowledge) vs 软件工程 (engineering) Workspace Behavior", () => {
	it("live-switches empty-state starter chips on INTERFACE_LAYOUT_CHANGED_EVENT while preserving custom user chips", async () => {
		saveSuggestions([
			{ labelKey: "general.chipExploreCodebase", promptKey: "general.suggestExploreCodebase" },
			{ labelKey: "general.chipDebugIssue", promptKey: "general.suggestDebugIssue" },
			{ labelKey: "general.chipReviewChanges", promptKey: "general.suggestReviewChanges" },
			{ label: "我的专属模板", prompt: "帮我按模板整理周报" },
		]);

		const host = await mountReact(<HeroComposer onSubmit={() => {}} rpc={stubRpc} />);
		const labels = () =>
			[...host.querySelectorAll<HTMLElement>(".gui-suggest-chip-label")].map(el => el.textContent ?? "");

		// Engineering mode (default): renders developer starter chips.
		expect(host.querySelector(".gui-welcome")?.getAttribute("data-interface-layout")).toBe("engineering");
		expect(labels()).toContain("探索代码库");
		expect(labels()).toContain("定位 Bug");
		expect(labels()).not.toContain("整理资料要点");

		// Switch to knowledge mode: updates live without remounting!
		await act(async () => {
			setInterfaceLayout("knowledge");
		});
		expect(document.documentElement.dataset.interfaceLayout).toBe("knowledge");
		expect(localStorage.getItem(INTERFACE_LAYOUT_KEY)).toBe("knowledge");
		expect(host.querySelector(".gui-welcome")?.getAttribute("data-interface-layout")).toBe("knowledge");

		const knowledgeCollapsed = labels();
		expect(knowledgeCollapsed).toContain("整理资料要点");
		expect(knowledgeCollapsed).toContain("撰写结构化文档");
		expect(knowledgeCollapsed).toContain("权衡与对比方案");
		expect(knowledgeCollapsed).toContain("润色与改写");
		expect(knowledgeCollapsed).not.toContain("探索代码库");
		expect(knowledgeCollapsed).not.toContain("定位 Bug");

		// Expanding `+` reveals additional knowledge chips AND preserves custom user literal suggestions.
		const moreBtn = host.querySelector<HTMLButtonElement>(".gui-suggest-chip--more");
		expect(moreBtn !== null).toBe(true);
		await act(async () => {
			moreBtn?.click();
		});
		const knowledgeExpanded = labels();
		expect(knowledgeExpanded).toContain("制定推进目标");
		expect(knowledgeExpanded).toContain("我的专属模板");

		// Switching back to engineering restores developer starter chips cleanly.
		await act(async () => {
			setInterfaceLayout("engineering");
		});
		expect(host.querySelector(".gui-welcome")?.getAttribute("data-interface-layout")).toBe("engineering");
		expect(labels()).toContain("探索代码库");
		expect(labels()).not.toContain("整理资料要点");
	});

	it("applies calmer reading width and hides dev-only welcome stats details in knowledge layout", async () => {
		const p = await ensureBrowserPage();
		await p.setViewport({ width: 1200, height: 760 });
		await p.setContent(`
			<style>
				${BASE_VARS}
				${UTILITIES}
				${LAYOUT_TOKENS}
				${CASCADE}
			</style>
			<div class="gui-welcome" data-interface-layout="knowledge">
				<div class="gui-welcome-inner" style="width: 100%;">
					<div class="gui-welcome-stats-morph">
						<div class="gui-welcome-stats-strip">
							<button type="button" class="gui-welcome-stats-pill">
								<span class="gui-welcome-stats-pill__item" data-part="tokens">1.3B tok</span>
								<span class="gui-welcome-stats-pill__sep" data-part="cache-sep">·</span>
								<span class="gui-welcome-stats-pill__item" data-part="cache">缓存 80.3%</span>
								<span class="gui-welcome-stats-pill__sep gui-welcome-stats-pill__book" data-part="book-sep">·</span>
								<span class="gui-welcome-stats-pill__book" data-part="book">≈ 12× 书本</span>
							</button>
						</div>
					</div>
					<div class="gui-welcome-stats__kpi gui-welcome-stats__eng-only">缓存命中率</div>
				</div>
			</div>
			<div class="gui-session-skeleton-inner" data-part="chat-col"></div>
		`);

		const readState = () =>
			p.evaluate(() => ({
				chatMaxW: getComputedStyle(document.querySelector('[data-part="chat-col"]')!).maxWidth,
				welcomeMaxW: getComputedStyle(document.querySelector(".gui-welcome-inner")!).maxWidth,
				cacheDisplay: getComputedStyle(document.querySelector('[data-part="cache"]')!).display,
				cacheSepDisplay: getComputedStyle(document.querySelector('[data-part="cache-sep"]')!).display,
				bookDisplay: getComputedStyle(document.querySelector('[data-part="book"]')!).display,
				engOnlyDisplay: getComputedStyle(document.querySelector(".gui-welcome-stats__eng-only")!).display,
			}));

		await p.evaluate(() => {
			document.documentElement.dataset.interfaceLayout = "engineering";
		});
		const eng = await readState();
		expect(eng.chatMaxW).toBe("820px");
		expect(eng.cacheDisplay).not.toBe("none");
		expect(eng.engOnlyDisplay).not.toBe("none");

		await p.evaluate(() => {
			document.documentElement.dataset.interfaceLayout = "knowledge";
		});
		const know = await readState();
		expect(know.chatMaxW).toBe("720px");
		expect(know.welcomeMaxW).toBe("660px");
		expect(know.cacheDisplay).toBe("none");
		expect(know.cacheSepDisplay).toBe("none");
		expect(know.bookDisplay).not.toBe("none");
		expect(know.engOnlyDisplay).toBe("none");
	});
});

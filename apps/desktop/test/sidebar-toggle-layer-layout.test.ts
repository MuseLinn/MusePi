import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Second-tier panel fold/expand toggle (W493): one persistent control at a
 * stable rect, on the slot's LOCAL layer (never the global overlay ladder),
 * centred on the active panel's first control line, with the page header
 * reserving its leading lane while the panel is folded. The reference is the
 * session-list panel toggle: absolute in the stable slot in both states, the
 * pane header reserves its column, and its z-index is local to the pane.
 */

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const CORE_STYLES = path.resolve(import.meta.dir, "../../../packages/client-core/src/styles");
const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), "utf8");

const CSS = [
	read(CORE_STYLES, "tokens.css"),
	read(CORE_STYLES, "generated", "layout-tokens.css"),
	"CASCADE_FILES",
].join("\n");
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
	"gui-board.css",
	"gui-widgets.css",
	"gui-misc.css",
	"gui-side-panel.css",
	"gui-window-drag.css",
	"gui-glass.css",
]
	.map(file => read(STYLES, file))
	.join("\n");
const CASCADE_WITH_TOKENS = CSS.replace("CASCADE_FILES", CASCADE);

const UTILITIES = `
	.flex { display: flex; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.flex-shrink-0 { flex-shrink: 0; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.h-full { height: 100%; }
	.h-9 { height: 36px; }
	.h-12 { height: 48px; }
	.px-4 { padding-left: 16px; padding-right: 16px; }
	.items-center { align-items: center; }
	.justify-end { justify-content: flex-end; }
	.pr-2 { padding-right: 8px; }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
	.gui-workspace-keeper { width: 1100px; height: 640px; }
`;

const TOGGLE = `<button class="gui-sidebar-toggle" data-collapsed="false" type="button" aria-label="折叠侧栏"><span class="icon">◧</span></button>`;

const HOME_PANE = `
	<aside class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden" style="width: 256px">
		<div class="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2"></div>
		<div class="gui-sidebar-header">
			<span class="gui-sidebar-toggle-seat" aria-hidden="true"></span>
			<span class="gui-sidebar-title">会话</span>
		</div>
	</aside>`;

const SCHEDULED_PANE = `
	<aside class="gui-pane-side gui-pane-side--immersive gui-scheduled-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden" style="width: 256px">
		<div class="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2"></div>
		<div class="gui-side-panel-head">
			<button class="gui-side-panel-primary" type="button" style="height: var(--gui-side-panel-control-h)">＋ 新建例行任务</button>
		</div>
	</aside>`;

const CONTRIBUTED_PANE = `
	<aside class="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden" style="width: 256px">
		<div class="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2"></div>
		<div class="gui-side-panel-head gui-bot-head">
			<span class="gui-bot-head-title">Bot</span>
			<button class="gui-bot-add" type="button">+</button>
		</div>
	</aside>`;

const CHAT_COLUMN = `
	<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
		<div class="gui-header flex h-12 flex-shrink-0 items-center px-4"></div>
		<div class="gui-chat-surface flex min-h-0 flex-1 flex-col" style="margin: var(--gui-card-gutter)">
			<div class="gui-page-card flex min-h-0 flex-1 flex-col">
				<header class="gui-workspace-header">
					<div class="gui-workspace-header-main">
						<span class="gui-workspace-header-icon">◷</span>
						<span class="gui-workspace-header-title">任务中心</span>
					</div>
				</header>
			</div>
		</div>
	</div>`;

function shell(main: string, mainAttrs = ""): string {
	return `<style>${CASCADE_WITH_TOKENS}\n${UTILITIES}</style>
		<div class="gui-workspace-keeper flex flex-col">
			<div class="gui-main relative flex min-h-0 flex-1" ${mainAttrs}>
				<div class="gui-rail" style="width: 68px; flex: none"></div>
				${main}
				${CHAT_COLUMN}
			</div>
		</div>`;
}

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

async function paint(html: string): Promise<void> {
	await page.setContent(html, { waitUntil: "load" });
	await page.evaluate(() =>
		Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))),
	);
}

interface Metrics {
	toggle: { x: number; y: number; w: number; h: number; cx: number; cy: number; right: number; bottom: number };
	toggleZ: string;
	toggleHit: string;
	keeperZ: string;
	keeperIsolation: string;
	head: { x: number; y: number; w: number; h: number; top: number } | null;
	headPadLeft: string;
	firstChildMarginLeft: string;
	paneBox: { x: number; y: number; w: number; h: number } | null;
	paneZ: string | null;
	firstControl: { x: number; y: number; w: number; h: number } | null;
	headerPadLeft: string | null;
	title: { x: number; y: number; w: number; h: number } | null;
}

async function metrics(): Promise<Metrics> {
	return page.evaluate(() => {
		const box = (el: Element | null) => {
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return {
				x: r.x,
				y: r.y,
				w: r.width,
				h: r.height,
				right: r.right,
				bottom: r.bottom,
				cx: r.x + r.width / 2,
				cy: r.y + r.height / 2,
			};
		};
		const q = (sel: string) => document.querySelector(sel);
		const toggle = q(".gui-sidebar-toggle");
		const keeper = q(".gui-side-keeper");
		const panes = [...document.querySelectorAll(".gui-pane-side")].filter(p => p.getBoundingClientRect().width > 40);
		const pane = panes[0] ?? null;
		const head = pane?.querySelector(".gui-sidebar-header, .gui-side-panel-head") ?? null;
		const drag = pane?.querySelector(".gui-pane-drag") ?? null;
		const control = head?.querySelector("button") ?? null;
		const t = box(toggle);
		const hit = t ? document.elementFromPoint(t.x + t.w / 2, t.y + t.h / 2) : null;
		const header = q(".gui-workspace-header");
		return {
			toggle: t as Metrics["toggle"],
			toggleZ: toggle ? getComputedStyle(toggle).zIndex : "",
			toggleHit: hit?.closest(".gui-sidebar-toggle")
				? "toggle"
				: hit?.hasAttribute("data-probe-overlay")
					? "overlay"
					: (hit?.className ?? ""),
			keeperZ: keeper ? getComputedStyle(keeper).zIndex : "",
			keeperIsolation: keeper ? getComputedStyle(keeper).isolation : "",
			head: head ? (box(head) as Metrics["head"]) : null,
			headPadLeft: head ? getComputedStyle(head).paddingLeft : "",
			firstChildMarginLeft: head?.firstElementChild ? getComputedStyle(head.firstElementChild).marginLeft : "",
			dragH: drag ? getComputedStyle(drag).height : null,
			paneBox: pane ? (box(pane) as Metrics["paneBox"]) : null,
			paneZ: pane ? getComputedStyle(pane).zIndex : null,
			firstControl: control ? (box(control) as Metrics["firstControl"]) : null,
			headerPadLeft: header ? getComputedStyle(header).paddingLeft : null,
			title: box(q(".gui-workspace-header-title")),
		};
	});
}

beforeEach(async () => {
	await page.setViewport({ width: 1200, height: 700 });
});

afterAll(async () => {
	await browser.close();
}, 60_000);

describe("fold toggle local layer", () => {
	it("sits on the keeper's local layer and aligns with the session panel's header", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper" data-panel="home" style="--gui-side-w: 256px">${TOGGLE}${HOME_PANE}</div>`,
			),
		);
		const m = await metrics();
		expect(m.keeperIsolation).toBe("isolate");
		// The docked slot rides at z-index 10 so the left seam resize handle
		// stays hit-testable over the chat surface margin; it remains far
		// below the overlay ladder (dialogs/menus/splash), verified below.
		expect(m.keeperZ).toBe("10");
		expect(m.toggleZ).toBe("2");
		expect(m.toggleHit).toBe("toggle");
		expect(m.head).not.toBeNull();
		expect(m.toggle.w).toBe(26);
		expect(m.toggle.h).toBe(26);
		// The toggle's centre is on the 30px control line (header top + 15).
		expect(Math.abs(m.toggle.cy - (m.head!.y + 15))).toBeLessThanOrEqual(1);
	});

	it("stays under a plain full-screen overlay even at z-index 400 (old splash layer)", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper" data-panel="home" style="--gui-side-w: 256px">${TOGGLE}${HOME_PANE}</div>`,
			),
		);
		const before = await metrics();
		expect(before.toggleHit).toBe("toggle");
		// The pre-fix toggle rode `--z-overlay` (2500), so a 260–400 overlay
		// could not cover it. Inside the keeper's own context (auto) it is now
		// below any positioned overlay; 400 stands in for the boot splash layer.
		await page.evaluate(() => {
			const overlay = document.createElement("div");
			overlay.setAttribute("data-probe-overlay", "");
			overlay.style.cssText = "position:fixed;inset:0;z-index:400;background:#000";
			document.body.appendChild(overlay);
		});
		expect((await metrics()).toggleHit).toBe("overlay");
		await page.evaluate(() => document.querySelector("[data-probe-overlay]")?.remove());
	});

	it("lifts only the folded slot above the page column, still under modal overlays", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper gui-side-keeper--peek" data-panel="home" data-peek="true" data-peek-open="true" style="--gui-side-w: 256px">${TOGGLE}${HOME_PANE}</div>`,
			),
		);
		const m = await metrics();
		expect(m.keeperIsolation).toBe("isolate");
		expect(m.keeperZ).toBe("1000");
		expect(m.paneZ).toBe("1");
		expect(m.toggleZ).toBe("2");
		expect(m.toggleHit).toBe("toggle");
		expect(m.paneBox!.w).toBeGreaterThan(200);
		// A modal-layer surface (3000 in tokens.css) still paints over the slot.
		await page.evaluate(() => {
			const overlay = document.createElement("div");
			overlay.setAttribute("data-probe-overlay", "");
			overlay.style.cssText = "position:fixed;inset:0;z-index:3000;background:#000";
			document.body.appendChild(overlay);
		});
		expect((await metrics()).toggleHit).toBe("overlay");
	});
});

describe("fold toggle head alignment across panels", () => {
	it("aligns with the scheduled panel's primary control row and keeps its reserved column", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper" data-panel="scheduled" style="--gui-side-w: 256px">${TOGGLE}${SCHEDULED_PANE}</div>`,
			),
		);
		const m = await metrics();
		expect(m.head).not.toBeNull();
		expect(m.dragH).toBe("8px");
		expect(Math.abs(m.toggle.cy - (m.head!.y + 15))).toBeLessThanOrEqual(1);
		expect(m.firstControl).not.toBeNull();
		expect(m.firstControl!.x).toBeGreaterThanOrEqual(m.toggle.right + 5);
		expect(m.firstChildMarginLeft).toBe("32px");
	});

	it("aligns with a contributed panel head (bot lane) inside its resident wrapper", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper" data-panel="bot" style="--gui-side-w: 256px">${TOGGLE}<div data-contributed-panel="bot" data-promoted="true">${CONTRIBUTED_PANE}</div></div>`,
			),
		);
		const m = await metrics();
		expect(m.paneBox).not.toBeNull();
		// The wrapper takes `--gui-side-w`; the pane fills it (hairline borders
		// may add the 2px border box in this fixture's box model).
		expect(m.paneBox!.w).toBeGreaterThanOrEqual(256);
		expect(m.paneBox!.w).toBeLessThanOrEqual(258);
		// The wrapper carries the same 8px top clearance as direct panes, so
		// the bot head starts on the toggle's row instead of 28px below it.
		expect(m.dragH).toBe("8px");
		expect(m.head).not.toBeNull();
		expect(Math.abs(m.head!.y - m.toggle.y)).toBeLessThanOrEqual(10);
		expect(Math.abs(m.toggle.cy - (m.head!.y + 15))).toBeLessThanOrEqual(1);
		expect(m.firstChildMarginLeft).toBe("32px");
		const firstTitle = await page.evaluate(
			() => document.querySelector(".gui-bot-head-title")!.getBoundingClientRect().x,
		);
		expect(firstTitle).toBeGreaterThanOrEqual(m.toggle.right + 5);
	});
});

describe("folded panel toggle lane and folded capsule geometry", () => {
	it("reserves the toggle's leading lane in the page header while the panel is folded", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper gui-side-keeper--peek" data-peek="true" style="--gui-side-w: 256px">${TOGGLE.replace('data-collapsed="false"', 'data-collapsed="true"')}</div>`,
				'data-side-folded="true"',
			),
		);
		const m = await metrics();
		expect(m.paneBox).toBeNull();
		expect(m.keeperZ).toBe("1000");
		expect(m.headerPadLeft).toBe("42px");
		expect(m.title).not.toBeNull();
		// Toggle at x≈86..112; the page title now starts after the button.
		expect(m.title!.x).toBeGreaterThanOrEqual(m.toggle.right + 5);
		// A `--z-overlay` (2500) surface covers the folded slot.
		await page.evaluate(() => {
			const overlay = document.createElement("div");
			overlay.setAttribute("data-probe-overlay", "");
			overlay.style.cssText = "position:fixed;inset:0;z-index:2500;background:#000";
			document.body.appendChild(overlay);
		});
		expect((await metrics()).toggleHit).toBe("overlay");
	});

	it("keeps page headers untouched without the folded-toggle marker (pages without a panel)", async () => {
		await paint(shell(``, ""));
		const m = await metrics();
		expect(m.toggleHit).not.toBe("toggle");
		expect(m.headerPadLeft).toBe("20px");
	});

	it("capsule width reaches a contributed pane inside its promoted wrapper", async () => {
		await paint(
			shell(
				`<div class="gui-side-keeper" data-panel="bot" data-capsule="true" style="--gui-side-w: 256px">${TOGGLE.replace('data-collapsed="false"', 'data-collapsed="true"')}<div data-contributed-panel="bot" data-promoted="true" data-probe-wrapper>${CONTRIBUTED_PANE.replace("width: 256px", "width: 56px")}</div></div>`,
			),
		);
		const sizes = await page.evaluate(() => {
			const wrapper = document.querySelector("[data-probe-wrapper]")!.getBoundingClientRect();
			const pane = document.querySelector(".gui-contributed-slot")!.getBoundingClientRect();
			return { wrapper: Math.round(wrapper.width), pane: Math.round(pane.width) };
		});
		expect(sizes.wrapper).toBe(56);
		// The pane fills the 56px wrapper (its 1px hairlines may round to 58).
		expect(sizes.pane).toBeGreaterThanOrEqual(56);
		expect(sizes.pane).toBeLessThanOrEqual(58);
	});
});

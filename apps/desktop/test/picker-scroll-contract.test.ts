import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Shared floating-picker scroll contract (W441).
 *
 * Every picker that renders through useFloatingMenu(..., { scroll: "inner" })
 * keeps its chrome fixed and lets ONE inner list scroll: the clamped wrapper
 * never scrolls, tabs/search/footer never move, the segmented tab strip clips
 * its spring overshoot, and the list owns the only vertical scrollbar. The
 * rules live in ui-primitives FloatingPicker.css + the hook, so BotChoicePicker
 * and GuiSelect share them and a new picker inherits them with the shared
 * classes instead of another per-surface override.
 */

const REPO = path.resolve(import.meta.dir, "../../..");
const read = (relative: string): string => fs.readFileSync(path.join(REPO, relative), "utf8");

const CSS = read("packages/client/ui-primitives/src/client/FloatingPicker.css");
const HOOK = read("packages/client/ui-primitives/src/client/use-floating-menu.tsx");
const MODEL_PICKER = read("packages/client/ui-agents/src/client/model-picker.tsx");
const SELECT = read("packages/client/ui-primitives/src/client/GuiSelect.tsx");
const SIDE_PANEL_CSS = read("apps/desktop/src/styles/gui-side-panel.css");

const ROWS = Array.from({ length: 40 }, (_, i) => `<button type="button">Option ${i + 1}</button>`).join("");

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

async function load(html: string): Promise<void> {
	await page.setViewport({ width: 480, height: 360 });
	await page.setContent(`<style>
		body { margin: 0; font: 13px system-ui, sans-serif; }
		button { flex: none; height: 32px; }
		${CSS}
	</style>${html}`);
}

interface Metrics {
	outerClass: string;
	outerOverflow: string;
	outerDisplay: string;
	outerDirection: string;
	outerClientHeight: number;
	outerScrollHeight: number;
	outerScrollTopAfterSet: number;
	outerClientWidth: number;
	outerScrollWidth: number;
	listClientHeight: number;
	listScrollHeight: number;
	listScrollTopBefore: number;
	listScrollTopAfter: number;
	listOverflowY: string;
	listOverflowX: string;
	listOverscroll: string;
	listGutter: string;
	tabsOverflow: string;
	segOverflow: string;
	tabsTopBefore: number;
	tabsTopAfter: number;
	searchTopBefore: number;
	searchTopAfter: number;
	footerTopBefore: number;
	footerTopAfter: number;
	footerVisible: boolean;
}

async function metrics(): Promise<Metrics> {
	return page.evaluate(() => {
		const outer = document.querySelector<HTMLElement>("#outer")!;
		const list = document.querySelector<HTMLElement>("#list")!;
		const tabs = document.querySelector<HTMLElement>("#tabs")!;
		const seg = document.querySelector<HTMLElement>("#seg")!;
		const search = document.querySelector<HTMLElement>("#search")!;
		const footer = document.querySelector<HTMLElement>("#footer")!;
		const outerCs = getComputedStyle(outer);
		const listCs = getComputedStyle(list);
		outer.scrollTop = 120;
		const outerScrollTopAfterSet = outer.scrollTop;
		// Scroll the list to its bottom and confirm the fixed chrome did not move.
		const before = {
			tabs: tabs.getBoundingClientRect().top,
			search: search.getBoundingClientRect().top,
			footer: footer.getBoundingClientRect().top,
		};
		const listScrollTopBefore = list.scrollTop;
		list.scrollTop = list.scrollHeight;
		const listScrollTopAfter = list.scrollTop;
		const after = {
			tabs: tabs.getBoundingClientRect().top,
			search: search.getBoundingClientRect().top,
			footer: footer.getBoundingClientRect().top,
		};
		return {
			outerClass: outer.className,
			outerOverflow: outerCs.overflow,
			outerDisplay: outerCs.display,
			outerDirection: outerCs.flexDirection,
			outerClientHeight: outer.clientHeight,
			outerScrollHeight: outer.scrollHeight,
			outerScrollTopAfterSet,
			outerClientWidth: outer.clientWidth,
			outerScrollWidth: outer.scrollWidth,
			listClientHeight: list.clientHeight,
			listScrollHeight: list.scrollHeight,
			listScrollTopBefore,
			listScrollTopAfter,
			listOverflowY: listCs.overflowY,
			listOverflowX: listCs.overflowX,
			listOverscroll: listCs.overscrollBehavior,
			listGutter: listCs.scrollbarGutter,
			tabsOverflow: getComputedStyle(tabs).overflow,
			segOverflow: getComputedStyle(seg).overflow,
			tabsTopBefore: before.tabs,
			tabsTopAfter: after.tabs,
			searchTopBefore: before.search,
			searchTopAfter: after.search,
			footerTopBefore: before.footer,
			footerTopAfter: after.footer,
			footerVisible: footer.getBoundingClientRect().bottom <= outer.getBoundingClientRect().bottom + 1,
		};
	});
}

describe("shared picker scroll contract", () => {
	it("ships the rule in the shared ui-primitives stylesheet and the floating hook", () => {
		// One owner for the scroll contract: not a Bot-picker local override.
		expect(CSS).toMatch(
			/\.gui-menu-scroll--inner\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/s,
		);
		expect(CSS).toMatch(
			/\.gui-picker-body\s*\{[^}]*display:\s*flex[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0[^}]*flex-direction:\s*column/s,
		);
		expect(CSS).toMatch(/\.gui-picker-list\s*\{[^}]*flex:\s*0 1 auto/s);
		expect(CSS).toMatch(/\.gui-picker-list\s*\{[^}]*overflow-y:\s*auto/s);
		expect(CSS).toMatch(/\.gui-picker-list\s*\{[^}]*overflow-x:\s*clip/s);
		expect(CSS).toMatch(/\.gui-picker-list\s*\{[^}]*overscroll-behavior:\s*contain[^}]*scrollbar-gutter:\s*stable/s);
		expect(CSS).toMatch(/\.gui-picker-tabs\s*\{[^}]*overflow:\s*clip/s);
		expect(CSS).toMatch(/\.gui-picker-tabs\s+\.gui-seg\s*\{[^}]*overflow:\s*clip/s);
		expect(SIDE_PANEL_CSS).not.toContain(".gui-bot-picker-panel > .gui-menu-scroll");

		expect(HOOK).toContain('scroll?: "wrapper" | "inner"');
		expect(HOOK).toContain('scroll === "inner"');
		expect(HOOK).toContain("gui-menu-scroll--inner");
		expect(HOOK).toContain('overflow: "hidden"');
		expect(HOOK).toContain('import "./FloatingPicker.css"');

		// Every shared picker opts into the rule with the shared classes.
		expect(MODEL_PICKER).toContain('scroll: "inner"');
		expect(MODEL_PICKER).toContain("gui-picker-body gui-bot-picker-body");
		expect(MODEL_PICKER).toContain("gui-picker-search gui-bot-picker-search");
		expect(MODEL_PICKER).toContain("gui-picker-list gui-bot-picker-list");
		// W549: the engine tabs became the agent category rail (shared workbench
		// model-menu rail classes + the same sliding thumb contract); tabs chrome
		// left the bot picker, while the shared `.gui-picker-tabs` contract above
		// still owns any other picker using tabs.
		expect(MODEL_PICKER).toContain("gui-model-rail gui-bot-picker-rail");
		expect(MODEL_PICKER).toContain("gui-slide-thumb gui-model-rail-thumb");
		expect(MODEL_PICKER).not.toContain("gui-bot-picker-tabs");
		expect(MODEL_PICKER).toContain("gui-picker-footer gui-bot-picker-footer");
		expect(SELECT).toContain('scroll: "inner"');
		expect(SELECT).toContain("gui-picker-body");
		expect(SELECT).toContain("gui-picker-list gui-select-list");
	});

	it("renders tall tab content + search + footer with no outer scroll and only the list scrolling", async () => {
		await load(`
			<div class="gui-menu-scroll gui-menu-scroll--inner" id="outer" style="width: 300px; height: 300px">
				<div class="gui-picker-body" id="body">
					<div class="gui-picker-tabs" id="tabs" style="height: 28px">
						<div class="gui-seg" id="seg" style="width: 140%; height: 24px"></div>
					</div>
					<div class="gui-picker-search" id="search" style="height: 40px">search</div>
					<div class="gui-picker-list" id="list">${ROWS}</div>
					<div class="gui-picker-footer" id="footer" style="height: 36px">footer</div>
				</div>
			</div>`);
		const m = await metrics();
		// The wrapper is flex column with overflow hidden: no scrollbar, no scroll range.
		expect(m.outerClass).toContain("gui-menu-scroll--inner");
		expect(m.outerDisplay).toBe("flex");
		expect(m.outerDirection).toBe("column");
		expect(m.outerOverflow).toBe("hidden");
		expect(m.outerScrollTopAfterSet).toBe(0);
		expect(m.outerScrollHeight).toBeLessThanOrEqual(m.outerClientHeight + 1);
		// Tab overshoot is clipped so it cannot widen the popup's scrollable overflow.
		expect(m.tabsOverflow).toBe("clip");
		expect(m.segOverflow).toBe("clip");
		expect(m.outerScrollWidth).toBeLessThanOrEqual(m.outerClientWidth + 1);
		// Only the list scrolls — tall content overflows inside it.
		expect(m.listScrollHeight).toBeGreaterThan(m.listClientHeight + 1);
		expect(m.listScrollTopBefore).toBe(0);
		expect(m.listScrollTopAfter).toBeGreaterThan(0);
		expect(["auto", "scroll"]).toContain(m.listOverflowY);
		expect(m.listOverflowX).toBe("clip");
		expect(m.listOverscroll).toBe("contain");
		expect(m.listGutter).toBe("stable");
		// Fixed chrome (tabs / search / footer) did not move while the list scrolled,
		// and the footer stays inside the clamped panel.
		expect(m.tabsTopAfter).toBeCloseTo(m.tabsTopBefore, 1);
		expect(m.searchTopAfter).toBeCloseTo(m.searchTopBefore, 1);
		expect(m.footerTopAfter).toBeCloseTo(m.footerTopBefore, 1);
		expect(m.footerVisible).toBe(true);
	});
});

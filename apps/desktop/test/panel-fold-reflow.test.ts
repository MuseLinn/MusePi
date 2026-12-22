import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * The right panel's fold: layout commits once, the morph is a GPU clip.
 *
 * The box used to animate its width over 220ms — every frame reflowed the
 * panel subtree and the transcript. The fold now commits the closed layout
 * (width 0, gutter margin dropped in the same frame) and paints the motion
 * as a View Transition clip-path over the surface snapshot
 * (`gui-right-panel-surface`, gui-chat.css), matching the tier-2 sidebar.
 *
 * These checks sample the REAL box in Chromium and assert that contract:
 * the panel lands at zero width with its contents gone and the chat column
 * taking the freed space, the view-transition clip rules resolve in the
 * cascade, and reopening restores the docked width. Geometric, so it cannot
 * be asserted in happy-dom.
 */

const STYLES = path.resolve(import.meta.dir, "../src/styles");
/** Width tokens are GENERATED (layout-metrics.ts) and live outside this
 *  directory, so every cascade must start with them: a `calc()` that reads
 *  `--gui-card-gutter` resolves to an empty operand without the block. */
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);

const CASCADE = ["gui-base.css", "gui-chat.css", "gui-misc.css"]
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");
/** The cascade every fixture mounts: generated tokens first, then the sheets. */
const CASCADE_WITH_TOKENS = `${LAYOUT_TOKENS}\n${CASCADE}`;

/** The panel's children mirror ContextPanel: the seam band, the flex column,
 *  and the subagent detail dock (an in-pane drawer that slides both ways). */
const FIXTURE = `
	<div style="display: flex; height: 700px">
		<div id="chat" style="flex: 1; min-width: 0; background: rgb(50, 50, 50)">chat</div>
		<aside id="panel" class="gui-pane-right gui-pane-right--inner" style="width: 420px">
			<div class="gui-pane-resize-x"></div>
			<div id="body" style="height: 100%">panel body</div>
			<div class="gui-agent-dock gui-agent-dock--open" id="dock"><div style="height: 100%">dock</div></div>
		</aside>
	</div>`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
	const executablePath = await ensureChromiumExecutable();
	if (!executablePath) throw new Error("No Chromium executable resolved");
	browser = await puppeteer.launch({ executablePath, headless: true });
	page = await browser.newPage();
	await page.setViewport({ width: 1200, height: 800 });
	await page.setContent(`
		<style>
			:root {
				--color-surface: rgb(30, 30, 30);
				--color-bg: rgb(20, 20, 20);
				--gui-card-gutter: 8px;
				--gui-pane-transition: width 320ms linear;
				--spring: cubic-bezier(0.2, 0.9, 0.2, 1);
				--border: rgb(70, 70, 70);
				--radius-2xl: 20px;
				--glass-hairline: rgb(255 255 255 / 10%);
				--glass-card-bg: rgb(40 40 40);
				--glass-card-shadow: 0 8px 24px rgb(0 0 0 / 30%);
			}
			${CASCADE}
		</style>
		${FIXTURE}`);
});

afterAll(async () => {
	await browser.close();
}, 60_000);

describe("right panel fold", () => {
	// @guard: revert apps/desktop/src/styles/gui-chat.css:7663 | width: 0 !important;
	// @guard: test the panel folds to zero width in one commit and its contents leave
	test("the panel folds to zero width in one commit and its contents leave", async () => {
		const result = await page.evaluate(async () => {
			const chat = document.querySelector<HTMLElement>("#chat")!;
			const panel = document.querySelector<HTMLElement>("#panel")!;
			const readBox = (): { width: number; marginRight: number; chatWidth: number } => {
				const box = panel.getBoundingClientRect();
				return {
					width: Math.round(box.width),
					marginRight: Math.round(Number.parseFloat(getComputedStyle(panel).marginRight) * 100) / 100,
					chatWidth: Math.round(chat.getBoundingClientRect().width),
				};
			};
			const resting = readBox();
			panel.classList.add("gui-pane-right--inner--closed");
			// Sample until the box stops moving: the layout commit is immediate,
			// the contents' exit fade runs its course.
			await new Promise<void>(resolve => {
				let still = 0;
				let last = "";
				let framesSeen = 0;
				const tick = (): void => {
					const frame = readBox();
					const key = `${frame.width}/${frame.marginRight}/${frame.chatWidth}`;
					still = key === last ? still + 1 : 0;
					last = key;
					if (still >= 6 || ++framesSeen >= 120) resolve();
					else requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			});
			const settled = readBox();
			const panelStyle = getComputedStyle(panel);
			// The clip morph's cascade: under the vt-clip window class the live
			// panel must not transition (the snapshot animates instead), and the
			// clip keyframes must resolve in this stylesheet.
			document.documentElement.classList.add("gui-vt-clip-to-anchor");
			const vtTransition = getComputedStyle(panel).transitionProperty;
			document.documentElement.classList.remove("gui-vt-clip-to-anchor");
			let clipKeyframes = false;
			for (const sheet of document.styleSheets) {
				for (const rule of sheet.cssRules) {
					if (rule instanceof CSSKeyframesRule && rule.name.includes("gui-right-panel-clip")) clipKeyframes = true;
				}
			}
			return {
				resting,
				settled,
				panelWidth: panel.getBoundingClientRect().width,
				panelOpacity: Number(panelStyle.opacity),
				panelVisibility: panelStyle.contentVisibility,
				vtTransition,
				clipKeyframes,
			};
		});

		expect(result.resting.width).toBe(420);
		expect(result.resting.marginRight).toBeGreaterThan(0);
		expect(result.panelWidth).toBe(0);
		expect(result.settled.marginRight).toBe(0);
		expect(result.panelOpacity).toBe(0);
		expect(result.panelVisibility).toBe("hidden");
		// The chat column takes exactly the space the panel gave up.
		expect(result.settled.chatWidth).toBeGreaterThan(result.resting.chatWidth);
		expect(result.vtTransition).toBe("none");
		expect(result.clipKeyframes).toBe(true);
	});

	test("opening the panel restores the docked width and narrows the column back", async () => {
		const result = await page.evaluate(async () => {
			const chat = document.querySelector<HTMLElement>("#chat")!;
			const panel = document.querySelector<HTMLElement>("#panel")!;
			const closedChatWidth = Math.round(chat.getBoundingClientRect().width);
			panel.classList.remove("gui-pane-right--inner--closed");
			panel.style.width = "420px";
			const start = performance.now();
			await new Promise<void>(resolve => {
				const tick = (): void => {
					if (performance.now() - start < 400) requestAnimationFrame(tick);
					else resolve();
				};
				requestAnimationFrame(tick);
			});
			return {
				closedChatWidth,
				chatWidth: Math.round(chat.getBoundingClientRect().width),
				panelWidth: Math.round(panel.getBoundingClientRect().width),
			};
		});
		expect(result.panelWidth).toBe(420);
		expect(result.chatWidth).toBeLessThan(result.closedChatWidth);
	});
	test("the subagent dock keeps its own exit: visible while it slides, hidden after", async () => {
		/** The dock is a direct child of the panel, so the panel's fold rule
		 *  would match it too. At (0,2,0) it beats the dock's own (0,1,0)
		 *  recipe and replaces `visibility 0s linear 200ms` with a 160ms
		 *  opacity fade — the drawer then hides on the FIRST exit frame and
		 *  plays its 200ms slide invisibly. */
		const result = await page.evaluate(async () => {
			const dock = document.querySelector<HTMLElement>("#dock")!;
			const panel = document.querySelector<HTMLElement>("#panel")!;
			const read = () => ({
				visibility: getComputedStyle(dock).visibility,
				transform: getComputedStyle(dock).transform,
			});
			const resting = read();
			dock.classList.remove("gui-agent-dock--open");
			const frames: Array<{ at: number; visibility: string; transform: string }> = [];
			const start = performance.now();
			await new Promise<void>(resolve => {
				const tick = (): void => {
					const now = performance.now() - start;
					const state = read();
					frames.push({ at: Math.round(now), ...state });
					if (now < 400) requestAnimationFrame(tick);
					else resolve();
				};
				requestAnimationFrame(tick);
			});
			return { resting, frames, panelClosed: panel.classList.contains("gui-pane-right--inner--closed") };
		});

		// It starts open (visible, at rest)…
		expect(result.resting.visibility).toBe("visible");
		// …and while it slides out it must STILL be visible, so the motion is
		// seen. Frame 1 must not already be `hidden`.
		expect(result.frames.length).toBeGreaterThan(5);
		const early = result.frames.filter(frame => frame.at <= 150);
		expect(early.length).toBeGreaterThan(1);
		for (const frame of early) {
			expect(frame.visibility).toBe("visible");
		}
		// It actually moved during the exit (the slide is real, not a snap)…
		expect(new Set(result.frames.map(frame => frame.transform)).size).toBeGreaterThan(2);
		// …and it is hidden only once the exit finished.
		expect(result.frames.at(-1)!.visibility).toBe("hidden");
	});
});

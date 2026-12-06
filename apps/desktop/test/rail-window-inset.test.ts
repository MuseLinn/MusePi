import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Both destination rails sit the same distance inside the window.
 *
 * The left rail is a child of `.gui-main`, so its card gutter IS the window's
 * inset. The right rail is the last card inside `.gui-chat-surface`, which
 * already carries that same window gutter, so its own trailing gutter stacked
 * a second 8px on the window's right edge: the right rail read twice as far
 * from the window as the left one (user report 2026-12-06). The two rails are
 * mirrors, so their insets and their top/bottom edges must agree — measured
 * from the real cascade, because only the composed boxes show a stacked
 * gutter.
 */

const STYLES = path.resolve(import.meta.dir, "../src/styles");
/** Width tokens are GENERATED (layout-metrics.ts) and live outside this
 *  directory, so every cascade must start with them: a `calc()` that reads
 *  `--gui-card-gutter` resolves to an empty operand without the block. */
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);

/** The real cascade, in gui.css order: the winning rule for a card edge may
 *  come from any of these files. */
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
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");

/** The handful of Tailwind utilities the shell markup carries. */
const UTILITIES = `
	.flex { display: flex; }
	.flex-col { flex-direction: column; }
	.flex-1 { flex: 1 1 0%; }
	.flex-shrink-0 { flex-shrink: 0; }
	.min-h-0 { min-height: 0; }
	.min-w-0 { min-width: 0; }
	.h-12 { height: 48px; }
	.h-full { height: 100%; }
	.items-center { align-items: center; }
	.gap-2 { gap: 8px; }
	.px-4 { padding-left: 16px; padding-right: 16px; }
	.relative { position: relative; }
	.overflow-hidden { overflow: hidden; }
	.gui-fixture-shell { width: 1200px; height: 800px; }
`;

/** The shell as `app.tsx` and `ChatView` compose it: the left rail and the
 *  sidebar keeper beside the chat column, whose surface holds the scene, the
 *  chat card and the right rail. The right rail is last because it is the
 *  shell's trailing card. */
const FIXTURE = `
	<div class="gui-shell gui-fixture-shell">
		<div class="gui-main relative flex min-h-0 flex-1">
			<nav class="gui-rail" aria-label="rail">
				<div class="gui-rail-top"></div>
				<button class="gui-rail-btn" type="button">A</button>
			</nav>
			<div class="gui-side-keeper" data-panel="home">
				<div class="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden">
					<div class="gui-side-panel" style="flex: 1; min-height: 0"></div>
				</div>
			</div>
			<div class="gui-chat-col relative flex min-w-0 flex-1 flex-col">
				<div class="gui-chat-col-keeper">
					<header class="gui-header flex h-12 flex-shrink-0 items-center gap-2 px-4"></header>
					<div class="gui-surface-area relative flex min-h-0 flex-1 flex-col">
						<main class="gui-pane-center relative flex min-h-0 min-w-0 flex-1 flex-col">
							<div class="gui-chat-surface flex min-h-0 flex-1 flex-col" style="margin: var(--gui-card-gutter)">
								<div class="flex min-h-0 flex-1">
									<div class="gui-scenes relative min-h-0 min-w-0 flex-1">
										<div class="gui-scene gui-scene-chat flex min-h-0 flex-1 flex-col">
											<div class="flex min-h-0 flex-1">
												<div class="gui-chat-column gui-float-card flex min-h-0 min-w-0 flex-1 flex-col"></div>
											</div>
										</div>
									</div>
									<aside class="gui-right-rail" aria-label="right rail">
										<div class="gui-right-rail-group">
											<button class="gui-right-rail-btn" type="button">B</button>
										</div>
									</aside>
								</div>
							</div>
						</main>
					</div>
				</div>
			</div>
		</div>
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
				--bg-overlay: rgb(24, 24, 24);
				--color-surface: rgb(32, 32, 32);
				--color-surface-sunken: rgb(28, 28, 28);
				--color-surface-raised: rgb(40, 40, 40);
				--color-text: rgb(235, 235, 235);
				--color-text-muted: rgb(160, 160, 160);
				--color-text-faint: rgb(120, 120, 120);
				--color-accent: rgb(90, 150, 240);
				--color-accent-soft: rgb(60, 90, 140);
				--color-accent-bd: rgb(80, 110, 160);
				--color-accent-fg: rgb(255, 255, 255);
				--border: rgb(70, 70, 70);
				--backdrop: rgba(0, 0, 0, 0.5);
				--bg: rgb(20, 20, 20);
				--radius-md: 8px;
				--radius-lg: 12px;
				--radius-2xl: 20px;
				--spring: ease;
				--ui-font-size-sm: 13px;
				--gui-glass-alpha: 1;
				--gui-glass-blur: 12px;
				--gui-glass-saturate: 140%;
			}
			${UTILITIES}
			${LAYOUT_TOKENS}
			${CASCADE}
		</style>
		${FIXTURE}`);
	await page.evaluate(() =>
		Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))),
	);
});

afterAll(async () => {
	await browser.close();
}, 60_000);

interface Insets {
	left: { left: number; top: number; bottom: number };
	right: { right: number; top: number; bottom: number };
	gutter: number;
}

/** Both rails' distance to the window edges, relative to the shell. */
async function readInsets(): Promise<Insets> {
	return page.evaluate(() => {
		const shell = document.querySelector<HTMLElement>(".gui-shell")!;
		const origin = shell.getBoundingClientRect();
		const left = document.querySelector<HTMLElement>(".gui-rail")!.getBoundingClientRect();
		const right = document.querySelector<HTMLElement>(".gui-right-rail")!.getBoundingClientRect();
		return {
			left: {
				left: Math.round(left.left - origin.left),
				top: Math.round(left.top - origin.top),
				bottom: Math.round(origin.bottom - left.bottom),
			},
			right: {
				right: Math.round(origin.right - right.right),
				top: Math.round(right.top - origin.top),
				bottom: Math.round(origin.bottom - right.bottom),
			},
			gutter: Number.parseFloat(
				getComputedStyle(document.querySelector<HTMLElement>(".gui-chat-surface")!).marginLeft,
			),
		};
	});
}

describe("destination rails inside the window", () => {
	// @guard: revert apps/desktop/src/styles/gui-chat.css:7115 |	margin-right: var(--gui-card-gutter);
	// @guard: test the right rail keeps the same window inset as the left one
	it("gives the right rail the same window inset as the left rail", async () => {
		const { left, right, gutter } = await readInsets();
		// The left rail's card gutter IS the window inset; the right rail sits
		// inside the content surface, which already carries that same gutter.
		expect(left.left).toBe(gutter);
		expect(right.right).toBe(gutter);
		expect(right.right).toBe(left.left);
	});

	it("starts and ends both rails on the same lines", async () => {
		const { left, right } = await readInsets();
		expect(right.top).toBe(left.top);
		expect(right.bottom).toBe(left.bottom);
	});
});

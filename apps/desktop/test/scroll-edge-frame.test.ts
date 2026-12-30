import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const SCROLL_EDGE_CSS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client/ui-primitives/src/client/ScrollEdgeBlur.css"),
	"utf8",
);
const CSS = `${SCROLL_EDGE_CSS}\n${fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-base.css"), "utf8")}`;
const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

const BAND = `<span class="gui-edge-blur-tint"></span><span class="gui-edge-blur-layer gui-edge-blur-layer--1"></span>`;
const PROGRESSIVE_BAND = `<span class="gui-edge-blur-tint"></span>
	<span class="gui-edge-blur-layer gui-edge-blur-layer--p1"></span>
	<span class="gui-edge-blur-layer gui-edge-blur-layer--p2"></span>
	<span class="gui-edge-blur-layer gui-edge-blur-layer--p3"></span>
	<span class="gui-edge-blur-layer gui-edge-blur-layer--p4"></span>
	<span class="gui-edge-blur-layer gui-edge-blur-layer--p5"></span>`;

beforeEach(async () => {
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
	await page.setViewport({ width: 640, height: 480 });
	await page.setContent(`
		<style>
			:root {
				--gui-card-surface-fade: rgb(30, 30, 30);
				--gui-blur-progressive-2: 6px;
				--gui-blur-progressive-3: 14px;
			}
			${CSS}
			.fixture-panel {
				position: relative;
				width: 320px;
				height: 400px;
				background: rgb(34, 34, 34);
			}
			.fixture-frame {
				width: 240px;
				height: 300px;
				display: flex;
				flex-direction: column;
			}
			.fixture-scroller {
				flex: 1;
				min-height: 0;
				overflow-y: auto;
			}
			.fixture-page {
				position: relative;
				width: 300px;
				height: 200px;
			}
			.fixture-page .gui-edge-blur--overlay {
				display: block;
				top: 40px;
			}
			.fixture-frame .gui-edge-blur--overlay {
				top: 12px;
			}
		</style>
		<div class="fixture-panel">
			<div class="gui-scroll-frame fixture-frame">
				<div class="fixture-scroller" data-top-scroll="true" data-bottom-scroll="true">
					<div style="height: 1200px"></div>
				</div>
				<div class="gui-edge-blur gui-edge-blur--top" aria-hidden="true">${BAND}</div>
				<div class="gui-edge-blur gui-edge-blur--end" aria-hidden="true">${BAND}</div>
				<div
					class="gui-edge-blur gui-edge-blur--end gui-edge-blur--overlay fixture-frame-overlay"
					aria-hidden="true"
				>${BAND}</div>
			</div>
		</div>
		<div class="fixture-page">
			<div class="gui-edge-blur gui-edge-blur--end gui-edge-blur--overlay" aria-hidden="true">${BAND}</div>
		</div>`);
});

afterAll(async () => {
	await browser.close();
}, 60_000);

describe("scroll edge bands", () => {
	it("anchor to the frame, not the nearest positioned panel", async () => {
		const geometry = await page.evaluate(() => {
			const frame = document.querySelector<HTMLElement>(".fixture-frame")!;
			const band = document.querySelector<HTMLElement>(".gui-scroll-frame > .gui-edge-blur--top")!;
			const bounds = (element: HTMLElement) => {
				const rect = element.getBoundingClientRect();
				return { left: rect.left, width: rect.width };
			};
			return {
				frame: bounds(frame),
				band: bounds(band),
				anchoredToFrame: band.offsetParent === frame,
			};
		});

		expect(geometry.anchoredToFrame).toBe(true);
		expect(geometry.band.width).toBe(geometry.frame.width);
		expect(geometry.band.left).toBe(geometry.frame.left);
	});

	it("leave the overlay form to the page's own display and placement", async () => {
		const overlay = await page.evaluate(() => {
			const fixturePage = document.querySelector<HTMLElement>(".fixture-page")!;
			const band = document.querySelector<HTMLElement>(".fixture-page .gui-edge-blur--overlay")!;
			const inFrame = document.querySelector<HTMLElement>(".fixture-frame-overlay")!;
			const rect = band.getBoundingClientRect();
			return {
				display: getComputedStyle(band).display,
				top: Math.round(rect.top - fixturePage.getBoundingClientRect().top),
				anchoredToPage: band.offsetParent === fixturePage,
				inFrameDisplay: getComputedStyle(inFrame).display,
				inFrameTop: getComputedStyle(inFrame).top,
			};
		});

		expect(overlay).toEqual({
			display: "block",
			top: 40,
			anchoredToPage: true,
			inFrameDisplay: "none",
			inFrameTop: "12px",
		});
	});

	it("ramps progressive blur layers staggered by scroll offset and hides idle layers without a parent Backdrop Root", async () => {
		await page.setContent(`
			<style>${CSS}
				body { margin: 0; background: #1c1c1e; }
				.frame { width: 280px; height: 260px; display: flex; flex-direction: column; }
				.scroller {
					flex: 1;
					min-height: 0;
					overflow-y: auto;
					background: repeating-linear-gradient(
						to bottom,
						#f4f4f6 0px, #f4f4f6 8px,
						#14161b 8px, #14161b 16px
					);
				}
			</style>
			<div class="gui-scroll-frame gui-scroll-frame--dissolve frame" id="frame">
				<div class="scroller" id="scroller" data-scroll-dissolve-target="both">
					<div id="content" style="height: 1200px"></div>
				</div>
				<div class="gui-edge-blur gui-edge-blur--top gui-edge-blur--progressive" id="top">${PROGRESSIVE_BAND}</div>
				<div class="gui-edge-blur gui-edge-blur--end gui-edge-blur--progressive" id="end">${PROGRESSIVE_BAND}</div>
			</div>
		`);

		const sampleAt = async (scrollTop: number) =>
			page.evaluate(async y => {
				const scroller = document.querySelector<HTMLElement>("#scroller")!;
				scroller.scrollTop = y;
				await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
				const read = (bandSel: string) => {
					const band = document.querySelector<HTMLElement>(bandSel)!;
					const layers = Array.from(band.querySelectorAll<HTMLElement>(".gui-edge-blur-layer")).map(el => ({
						opacity: Number(getComputedStyle(el).opacity),
						visibility: getComputedStyle(el).visibility,
						height: Math.round(el.getBoundingClientRect().height * 100) / 100,
					}));
					return {
						wrapperOpacity: Number(getComputedStyle(band).opacity),
						wrapperMask: getComputedStyle(band).maskImage,
						layers,
					};
				};
				return {
					top: read("#top"),
					end: read("#end"),
					dissolveMask: getComputedStyle(scroller).maskImage,
					maxScroll: scroller.scrollHeight - scroller.clientHeight,
				};
			}, scrollTop);

		const at0 = await sampleAt(0);
		const at10 = await sampleAt(10);
		const at20 = await sampleAt(20);
		const at36 = await sampleAt(36);
		const atMid = await sampleAt(200);
		const atBottom = await sampleAt(at0.maxScroll);

		// Wrapper stays unmasked at opacity 1 so Chromium never establishes a parent Backdrop Root.
		for (const snap of [at0, at10, at20, at36, atMid, atBottom]) {
			expect(snap.top.wrapperOpacity).toBe(1);
			expect(snap.top.wrapperMask).toBe("none");
			expect(snap.end.wrapperOpacity).toBe(1);
			expect(snap.end.wrapperMask).toBe("none");
		}

		// At scrollTop = 0, top blur is completely inactive/hidden while end blur is full.
		for (const layer of at0.top.layers) {
			expect(layer.opacity).toBe(0);
			expect(layer.visibility).toBe("hidden");
		}
		for (const layer of at0.end.layers) {
			expect(layer.opacity).toBe(1);
			expect(layer.visibility).toBe("visible");
		}
		expect(at0.dissolveMask).toContain("rgb(0, 0, 0) 0px");
		expect(at0.dissolveMask).toContain("rgba(0, 0, 0, 0) 100%");

		// At scrollTop = 10px (early ramp): light layers fade in first, heavy p5 remains hidden.
		expect(at10.top.layers[0]!.opacity).toBeGreaterThan(0.5);
		expect(at10.top.layers[0]!.opacity).toBeLessThan(0.75);
		expect(at10.top.layers[1]!.opacity).toBeGreaterThan(at10.top.layers[2]!.opacity);
		expect(at10.top.layers[3]!.opacity).toBe(0);
		expect(at10.top.layers[4]!.opacity).toBe(0);
		expect(at10.top.layers[4]!.visibility).toBe("hidden");

		// Monotonic progression through 20px → 36px full ramp.
		expect(at20.top.layers[0]!.opacity).toBe(1);
		expect(at20.top.layers[2]!.opacity).toBeGreaterThan(at10.top.layers[2]!.opacity);
		expect(at20.top.layers[4]!.opacity).toBeGreaterThan(0);
		expect(at20.top.layers[4]!.opacity).toBeLessThan(0.3);
		for (const layer of at36.top.layers) {
			expect(layer.opacity).toBe(1);
			expect(layer.visibility).toBe("visible");
		}

		// Dissolve mask ramps smoothly instead of snapping at 2px/8px.
		expect(at10.dissolveMask).toContain("rgba(0, 0, 0, 0.72");
		expect(atMid.dissolveMask).toContain("rgba(0, 0, 0, 0) 0px");
		expect(atMid.dissolveMask).toContain("rgba(0, 0, 0, 0) 100%");

		// At bottom edge, end blur hides cleanly while top remains active.
		for (const layer of atBottom.end.layers) {
			expect(layer.opacity).toBe(0);
			expect(layer.visibility).toBe("hidden");
		}
		for (const layer of atBottom.top.layers) {
			expect(layer.opacity).toBe(1);
		}
		expect(atBottom.dissolveMask).toContain("rgb(0, 0, 0) 100%");

		// Tight per-layer heights match exact mask cutoffs (saves GPU overdraw).
		expect(at36.top.layers.map(l => Math.round(l.height))).toEqual([44, 36, 26, 16, 6]);
		expect(at36.end.layers.map(l => Math.round(l.height))).toEqual([44, 36, 26, 16, 6]);

		// Non-overflowing content leaves the scroll timeline inactive: zero blur & no mask surface.
		const nonOverflow = await page.evaluate(async () => {
			document.querySelector<HTMLElement>("#content")!.style.height = "100px";
			const scroller = document.querySelector<HTMLElement>("#scroller")!;
			scroller.dataset.topScroll = "false";
			scroller.dataset.bottomScroll = "false";
			scroller.scrollTop = 0;
			await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
			return {
				topVisible: Array.from(document.querySelectorAll<HTMLElement>("#top .gui-edge-blur-layer")).some(
					el => getComputedStyle(el).visibility !== "hidden" || Number(getComputedStyle(el).opacity) !== 0,
				),
				endVisible: Array.from(document.querySelectorAll<HTMLElement>("#end .gui-edge-blur-layer")).some(
					el => getComputedStyle(el).visibility !== "hidden" || Number(getComputedStyle(el).opacity) !== 0,
				),
				maskImage: getComputedStyle(scroller).maskImage,
			};
		});
		expect(nonOverflow).toEqual({ topVisible: false, endVisible: false, maskImage: "none" });
	});

	it("scales proportionally on short scroll ranges smaller than --edge-blur-ramp", async () => {
		await page.setContent(`
			<style>${CSS}
				body { margin: 0; }
				.frame { width: 240px; height: 200px; display: flex; flex-direction: column; }
				.scroller { flex: 1; min-height: 0; overflow-y: auto; }
			</style>
			<div class="gui-scroll-frame gui-scroll-frame--dissolve frame">
				<div class="scroller" id="scroller" data-scroll-dissolve-target="both">
					<div style="height: 220px"></div>
				</div>
				<div class="gui-edge-blur gui-edge-blur--top gui-edge-blur--progressive" id="top">${PROGRESSIVE_BAND}</div>
				<div class="gui-edge-blur gui-edge-blur--end gui-edge-blur--progressive" id="end">${PROGRESSIVE_BAND}</div>
			</div>
		`);
		const result = await page.evaluate(async () => {
			const scroller = document.querySelector<HTMLElement>("#scroller")!;
			scroller.scrollTop = 10;
			await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
			const ops = (sel: string) =>
				Array.from(document.querySelectorAll<HTMLElement>(`${sel} .gui-edge-blur-layer`)).map(el =>
					Number(getComputedStyle(el).opacity),
				);
			return { top: ops("#top"), end: ops("#end") };
		});
		// Halfway through a 20px total travel (10px from top and 10px from bottom),
		// p1 is well progressed while heavy p5 stays at 0 (never slams to full strength).
		expect(result.top[0]!).toBeGreaterThan(0.5);
		expect(result.top[4]!).toBe(0);
		expect(result.end[0]!).toBeGreaterThan(0.5);
		expect(result.end[4]!).toBe(0);
	});

	it("keeps end progressive blur at tail height when top solid height is set", async () => {
		const heights = await page.evaluate(() => {
			const frame = document.querySelector<HTMLElement>(".fixture-frame")!;
			const top = frame.querySelector<HTMLElement>(".gui-edge-blur--top")!;
			const end = frame.querySelector<HTMLElement>(".gui-edge-blur--end")!;
			top.classList.add("gui-edge-blur--progressive");
			end.classList.add("gui-edge-blur--progressive");
			frame.style.setProperty("--edge-blur-top-solid", "155px");
			return {
				topHeight: Math.round(top.getBoundingClientRect().height),
				endHeight: Math.round(end.getBoundingClientRect().height),
			};
		});

		expect(heights.topHeight).toBe(199);
		expect(heights.endHeight).toBe(44);
	});

	it("falls back cleanly to boolean edge visibility and dissolve under reduced motion", async () => {
		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
		const reduced = await page.evaluate(() => {
			const frame = document.querySelector<HTMLElement>(".fixture-frame")!;
			const scroller = document.querySelector<HTMLElement>(".fixture-scroller")!;
			const top = frame.querySelector<HTMLElement>(".gui-edge-blur--top")!;
			const topLayer = top.querySelector<HTMLElement>(".gui-edge-blur-layer")!;
			frame.classList.add("gui-scroll-frame--dissolve");
			scroller.dataset.scrollDissolveTarget = "both";

			scroller.dataset.topScroll = "true";
			scroller.dataset.bottomScroll = "false";
			const topOnly = getComputedStyle(scroller).maskImage;
			const topVis = getComputedStyle(top).visibility;
			const layerOp = Number(getComputedStyle(topLayer).opacity);

			scroller.dataset.topScroll = "false";
			scroller.dataset.bottomScroll = "true";
			const bottomOnly = getComputedStyle(scroller).maskImage;

			scroller.dataset.topScroll = "true";
			scroller.dataset.bottomScroll = "true";
			const both = getComputedStyle(scroller).maskImage;

			scroller.dataset.topScroll = "false";
			scroller.dataset.bottomScroll = "false";
			const hiddenVis = getComputedStyle(top).visibility;
			const neither = getComputedStyle(scroller).maskImage;

			return { topOnly, bottomOnly, both, neither, topVis, layerOp, hiddenVis };
		});

		expect(reduced.topVis).toBe("visible");
		expect(reduced.layerOp).toBe(1);
		expect(reduced.hiddenVis).toBe("hidden");
		expect(reduced.topOnly).toContain("rgba(0, 0, 0, 0) 0px");
		expect(reduced.topOnly).not.toContain("calc(100% - 24px)");
		expect(reduced.bottomOnly).toContain("to top");
		expect(reduced.both).toContain("calc(100% - 24px)");
		expect(reduced.neither).toBe("none");

		// Also verify `.gui-motion-off` class independently of media query.
		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
		const motionOff = await page.evaluate(() => {
			document.documentElement.classList.add("gui-motion-off");
			const frame = document.querySelector<HTMLElement>(".fixture-frame")!;
			const scroller = document.querySelector<HTMLElement>(".fixture-scroller")!;
			const top = frame.querySelector<HTMLElement>(".gui-edge-blur--top")!;
			const topLayer = top.querySelector<HTMLElement>(".gui-edge-blur-layer")!;
			scroller.dataset.topScroll = "true";
			scroller.dataset.bottomScroll = "false";
			return {
				topVis: getComputedStyle(top).visibility,
				layerOp: Number(getComputedStyle(topLayer).opacity),
				mask: getComputedStyle(scroller).maskImage,
			};
		});
		expect(motionOff.topVis).toBe("visible");
		expect(motionOff.layerOp).toBe(1);
		expect(motionOff.mask).toContain("rgba(0, 0, 0, 0) 0px");
	});
});

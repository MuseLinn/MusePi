import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const BASE_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-base.css"), "utf8");
const SCROLL_EDGE_BLUR_CSS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client/ui-primitives/src/client/ScrollEdgeBlur.css"),
	"utf8",
);
const WORKSPACE_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-workspace.css"), "utf8");
const COMPOSER_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8");
const SETTINGS_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-settings.css"), "utf8");

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

describe("capability sticky toolbar and plugin dialog geometry", () => {
	it("keeps sticky toolbar at exact 0px top delta when scrolling and layers top progressive blur underneath", async () => {
		await page.setViewport({ width: 960, height: 640 });
		await page.setContent(`
			<style>
				:root {
					--gui-page-top: 18px;
					--gui-page-inset: 20px;
					--gui-page-head-bottom: 10px;
					--gui-blur-progressive-3: 14px;
					--glass-card-bg: rgb(247, 245, 238);
					--control-height-field: 34px;
					--control-hairline: rgba(0,0,0,0.1);
					--control-fill: rgba(255,255,255,0.6);
					--control-rim: none;
					--radius-lg: 10px;
					--radius-md: 8px;
					--color-surface: #faf8f2;
					--color-text: #1c1b18;
					--color-text-muted: #666;
					--color-accent: #8b3a62;
				}
				${BASE_CSS}
				${SCROLL_EDGE_BLUR_CSS}
				${WORKSPACE_CSS}
				body { margin: 0; background: #e8e2d5; }
				.host { width: 900px; height: 480px; display: flex; flex-direction: column; background: rgba(255, 253, 248, 0.65); }
				.row { height: 64px; margin-bottom: 8px; background: rgba(0,0,0,0.06); }
			</style>
			<div class="host gui-capability-page">
				<div class="gui-scroll-frame gui-scroll-frame--dissolve gui-capability-scroll" id="scroll-frame">
					<div class="gui-scroll-floating-header">
						<div class="gui-scroll-floating-header-slot">
							<div class="gui-ext-plugins-toolbar" id="toolbar">
								<div style="height: 34px; flex: 1; background: rgba(255,255,255,0.8); border-radius: 10px;">Search</div>
								<button type="button" class="gui-cap-action gui-cap-action--primary">+ Add</button>
							</div>
						</div>
					</div>
					<div class="gui-capability-body" id="body" data-scroll-dissolve-target="top">
						<div class="gui-capability-pane gui-capability-pane--on">
							<div class="gui-ext-plugins">
								${Array.from({ length: 20 }, (_, i) => `<div class="row" style="background: rgba(20, 18, 16, 0.35);">Row ${i}</div>`).join("")}
							</div>
						</div>
					</div>
					<div class="gui-edge-blur gui-edge-blur--top gui-edge-blur--overlay gui-edge-blur--progressive" id="top-blur">
						<span class="gui-edge-blur-tint"></span>
						<span class="gui-edge-blur-layer gui-edge-blur-layer--p1"></span>
						<span class="gui-edge-blur-layer gui-edge-blur-layer--p2"></span>
						<span class="gui-edge-blur-layer gui-edge-blur-layer--p3"></span>
						<span class="gui-edge-blur-layer gui-edge-blur-layer--p4"></span>
						<span class="gui-edge-blur-layer gui-edge-blur-layer--p5"></span>
					</div>
					<div class="gui-edge-blur gui-edge-blur--end gui-edge-blur--overlay" id="end-blur">
						<span class="gui-edge-blur-tint"></span>
						<span class="gui-edge-blur-layer"></span>
					</div>
				</div>
			</div>
		`);

		const atTop = await page.evaluate(() => {
			const toolbar = document.querySelector<HTMLElement>("#toolbar")!;
			const body = document.querySelector<HTMLElement>("#body")!;
			const frame = document.querySelector<HTMLElement>("#scroll-frame")!;
			const h = Math.round(toolbar.getBoundingClientRect().height);
			frame.style.setProperty("--scroll-header-h", `${h}px`);
			frame.style.setProperty("--edge-blur-solid", `${h}px`);
			return {
				toolbarTop: toolbar.getBoundingClientRect().top,
				bodyTop: body.getBoundingClientRect().top,
				toolbarHeight: h,
				backdropFilter: getComputedStyle(toolbar).backdropFilter,
			};
		});

		const scrolled = await page.evaluate(() => {
			const body = document.querySelector<HTMLElement>("#body")!;
			const frame = document.querySelector<HTMLElement>("#scroll-frame")!;
			const toolbar = document.querySelector<HTMLElement>("#toolbar")!;
			const blur = document.querySelector<HTMLElement>("#top-blur")!;
			body.scrollTop = 240;
			frame.setAttribute("data-edge-start", "");
			frame.style.setProperty("--edge-blur-solid", `${Math.round(toolbar.getBoundingClientRect().height)}px`);
			return {
				toolbarTop: toolbar.getBoundingClientRect().top,
				blurDisplay: getComputedStyle(blur).display,
				blurMaskImage: getComputedStyle(blur).maskImage,
				bodyDissolveMask: getComputedStyle(body).maskImage,
				tintBgImage: getComputedStyle(blur.querySelector<HTMLElement>(".gui-edge-blur-tint")!).backgroundImage,
				progressiveLayerCount: blur.querySelectorAll(".gui-edge-blur-layer").length,
				blurZ: Number(getComputedStyle(blur).zIndex),
				toolbarZ: Number(getComputedStyle(toolbar.closest(".gui-scroll-floating-header")!).zIndex),
				scrollWidth: body.scrollWidth,
				clientWidth: body.clientWidth,
				bodyScrollPaddingTop: getComputedStyle(body).scrollPaddingTop,
			};
		});

		// Verify Chromium actually blurs scrolled rows beneath the progressive band
		// (mask-image on the parent wrapper would kill child backdrop-filter).
		const withBlur = await page.screenshot({ clip: { x: 0, y: 0, width: 900, height: 110 } });
		await page.evaluate(() => {
			for (const el of document.querySelectorAll<HTMLElement>("#top-blur .gui-edge-blur-layer")) {
				el.style.display = "none";
			}
		});
		const withoutBlur = await page.screenshot({ clip: { x: 0, y: 0, width: 900, height: 110 } });

		// Verify zero tint wash AND top-edge dissolve: over empty translucent card
		// background below the toolbar (away from subpixel text antialiasing),
		// hiding the entire progressive band must leave pixels identical within
		// 1-LSB software Skia rounding on GPU-less CI runners.
		await page.evaluate(() => {
			const body = document.querySelector<HTMLElement>("#body")!;
			const pane = body.querySelector<HTMLElement>(".gui-ext-plugins")!;
			for (const row of pane.querySelectorAll<HTMLElement>(".row")) row.style.visibility = "hidden";
			for (const el of document.querySelectorAll<HTMLElement>("#top-blur .gui-edge-blur-layer")) {
				el.style.display = "";
			}
			document.querySelector<HTMLElement>("#top-blur")!.style.display = "block";
		});
		const emptyWithBand = await page.screenshot({ clip: { x: 0, y: 60, width: 900, height: 50 } });
		await page.evaluate(() => {
			document.querySelector<HTMLElement>("#top-blur")!.style.display = "none";
		});
		const emptyWithoutBand = await page.screenshot({ clip: { x: 0, y: 60, width: 900, height: 50 } });
		const maxEmptyDelta = await page.evaluate(
			async ({ a, b }) => {
				const decode = async (b64: string) => {
					const img = new Image();
					img.src = `data:image/png;base64,${b64}`;
					await img.decode();
					const canvas = document.createElement("canvas");
					canvas.width = img.width;
					canvas.height = img.height;
					const ctx = canvas.getContext("2d")!;
					ctx.drawImage(img, 0, 0);
					return ctx.getImageData(0, 0, img.width, img.height).data;
				};
				const pa = await decode(a);
				const pb = await decode(b);
				if (pa.length !== pb.length) return 255;
				let max = 0;
				for (let i = 0; i < pa.length; i++) {
					const d = Math.abs(pa[i]! - pb[i]!);
					if (d > max) max = d;
				}
				return max;
			},
			{ a: Buffer.from(emptyWithBand).toString("base64"), b: Buffer.from(emptyWithoutBand).toString("base64") },
		);

		expect(Math.abs(scrolled.toolbarTop - atTop.toolbarTop)).toBeLessThanOrEqual(0.5);
		expect(atTop.backdropFilter).toBe("none");
		expect(scrolled.blurDisplay).toBe("block");
		expect(scrolled.blurMaskImage).toBe("none");
		expect(scrolled.bodyDissolveMask).not.toBe("none");
		expect(scrolled.tintBgImage).toBe("none");
		expect(scrolled.progressiveLayerCount).toBe(5);
		expect(scrolled.blurZ).toBeLessThan(scrolled.toolbarZ);
		expect(scrolled.scrollWidth).toBeLessThanOrEqual(scrolled.clientWidth + 1);
		expect(parseFloat(scrolled.bodyScrollPaddingTop)).toBeGreaterThanOrEqual(atTop.toolbarHeight);
		expect(Buffer.compare(withBlur, withoutBlur)).not.toBe(0);
		expect(maxEmptyDelta).toBeLessThanOrEqual(1);
	});

	it("keeps plugin dialog flex morph chain bounded with zero horizontal overflow", async () => {
		await page.setViewport({ width: 1024, height: 768 });
		await page.setContent(`
			<style>
				:root {
					--radius-2xl: 18px;
					--radius-xl: 14px;
					--radius-lg: 10px;
					--radius-md: 8px;
					--radius-sm: 6px;
					--radius-full: 999px;
					--glass-border: rgba(0,0,0,0.12);
					--glass-bg-strong: rgba(250,248,242,0.92);
					--glass-blur-thick: 14px;
					--gui-glass-saturate: 180%;
					--glass-shadow: 0 20px 60px rgba(0,0,0,0.2);
					--border: rgba(0,0,0,0.1);
					--color-surface: #faf8f2;
					--color-surface-raised: #fff;
					--color-text: #1c1b18;
					--color-text-muted: #666;
					--color-text-faint: #888;
					--color-accent: #8b3a62;
				}
				${BASE_CSS}
				${COMPOSER_CSS}
				${SETTINGS_CSS}
				*, *::before, *::after { box-sizing: border-box; }
				body { margin: 0; }
			</style>
			<div class="gui-dialog gui-plugin-dialog" id="dlg">
				<div class="gui-dialog-morph" id="outer-morph">
					<div class="gui-dialog-head gui-plugin-dialog-head">
						<div class="gui-plugin-dialog-titlewrap">
							<span class="gui-plugin-dialog-title">Android 设备中心</span>
						</div>
					</div>
					<div class="gui-plugin-tabs" id="tabs">
						<button class="gui-plugin-tab gui-plugin-tab--active">概览</button>
						<button class="gui-plugin-tab">Skill</button>
					</div>
					<div class="gui-plugin-dialog-morph gui-scroll-frame" id="inner-morph">
						<div class="gui-plugin-dialog-body" id="dlg-body">
							<div style="height: 900px; word-break: break-all;">${"x".repeat(200)}</div>
						</div>
					</div>
				</div>
			</div>
		`);

		const metrics = await page.evaluate(() => {
			const dlg = document.querySelector<HTMLElement>("#dlg")!;
			const outerMorph = document.querySelector<HTMLElement>("#outer-morph")!;
			const tabs = document.querySelector<HTMLElement>("#tabs")!;
			const body = document.querySelector<HTMLElement>("#dlg-body")!;
			return {
				dialogWidth: Math.round(dlg.getBoundingClientRect().width),
				dialogScrollWidth: dlg.scrollWidth,
				dialogClientWidth: dlg.clientWidth,
				outerMorphDisplay: getComputedStyle(outerMorph).display,
				outerMorphDir: getComputedStyle(outerMorph).flexDirection,
				tabsPosition: getComputedStyle(tabs).position,
				bodyOverflowY: getComputedStyle(body).overflowY,
				bodyOverflowX: getComputedStyle(body).overflowX,
				bodyScrolls: body.scrollHeight > body.clientHeight,
			};
		});

		expect(metrics.dialogWidth).toBe(720);
		expect(metrics.dialogScrollWidth).toBeLessThanOrEqual(metrics.dialogClientWidth + 1);
		expect(metrics.outerMorphDisplay).toBe("flex");
		expect(metrics.outerMorphDir).toBe("column");
		expect(metrics.tabsPosition).toBe("relative");
		expect(metrics.bodyOverflowY).toBe("auto");
		expect(metrics.bodyOverflowX).toBe("clip");
		expect(metrics.bodyScrolls).toBe(true);
	});
});

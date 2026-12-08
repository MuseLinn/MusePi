import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const ROOT = path.resolve(import.meta.dir, "../../..");
const ENTRY = path.join(ROOT, "packages/client-core/src/mobile.tsx");
const entry = fs.readFileSync(ENTRY, "utf8");
/** The sheets of the built mobile bundle, in the order that bundle actually
 *  carries them. `mobile.tsx` imports `App` before its own styles, so
 *  `shell.css` (imported by `app.tsx`) lands FIRST and `liquid-glass.css`
 *  comes later — verified in the emitted stylesheet. Reading only the entry's
 *  own imports would invert that order and hide the very conflict this file
 *  guards: two equal-specificity `position` rules where the later one wins. */
const entrySheets = [...entry.matchAll(/^import "(\.\/styles\/[^"]+\.css)";$/gm)].map(match =>
	path.resolve(path.dirname(ENTRY), match[1]!),
);
const cascade = [path.join(ROOT, "packages/client-core/src/components/shell/shell.css"), ...entrySheets]
	.map(file => fs.readFileSync(file, "utf8"))
	.join("\n");

let browser: Browser;
let page: Page;

beforeAll(async () => {
	const executablePath = await ensureChromiumExecutable();
	if (!executablePath) throw new Error("No Chromium executable resolved");
	browser = await puppeteer.launch({ executablePath, headless: true });
	page = await browser.newPage();
	await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
	await page.setContent(`
		<style>${cascade}</style>
		<div id="pane" class="gui-liquid-glass" style="width:240px;height:80px">
			<span class="gui-liquid-glass-warp"><span class="gui-liquid-glass-frost"></span></span>
		</div>
	`);
});

afterAll(async () => {
	await browser?.close();
});

describe("the mobile entry loads the shared liquid-glass material", () => {
	test("paints the pane and its fallback from the real mobile import graph", async () => {
		const read = () =>
			page.evaluate(() => {
				const pane = document.getElementById("pane")!;
				const frost = pane.querySelector(".gui-liquid-glass-frost")!;
				return {
					background: getComputedStyle(pane).backgroundColor,
					isolation: getComputedStyle(pane).isolation,
					shadow: getComputedStyle(pane).boxShadow,
					edge: getComputedStyle(pane, "::after").boxShadow,
					frost: getComputedStyle(frost).backdropFilter,
				};
			});

		const material = await read();
		// @guard: revert packages/client-core/src/mobile.tsx:6 |
		// @guard: test paints the pane and its fallback from the real mobile import graph
		expect(material.background).not.toBe("rgba(0, 0, 0, 0)");
		expect(material.isolation).toBe("isolate");
		expect(material.shadow).toContain("18px");
		expect(material.edge).toContain("inset");
		expect(material.frost).toContain("blur");

		// Puppeteer rejects this media feature even though Chromium supports it.
		const session = await page.createCDPSession();
		await session.send("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
		});
		const fallback = await read();
		expect(fallback.frost).toBe("none");
		expect(fallback.background).not.toBe("rgba(0, 0, 0, 0)");
	});

	// The pane has to be a containing block for its absolute warp, but the
	// material must never outrank the host's layout. This is not hypothetical:
	// the Android tab bar is `position: fixed`, and the pane's own
	// `position: relative` won on equal specificity because the mobile entry
	// loads this sheet after `shell.css`. The result was a floating pill that
	// fell into normal flow, hung 26px past the bottom edge, and cut off its
	// own labels — measured on an API 36 emulator, 412x915 CSS px.
	//
	// The host sheet goes FIRST in this document, matching the real bundle
	// order (shell.css at byte 1 751 129, liquid-glass.css at 1 809 152). A
	// host rule written after the material would win on source order alone and
	// the check would pass without the fix.
	test("never outranks the host's own positioning", async () => {
		await page.setContent(`
			<style>.host-fixed { position: fixed; top: 10px; }</style>
			<style>${cascade}</style>
			<div id="free" class="gui-liquid-glass" style="width:80px;height:40px"></div>
			<div id="hosted" class="gui-liquid-glass host-fixed" style="width:80px;height:40px"></div>
		`);
		const positions = await page.evaluate(() => ({
			// No host rule: the material still supplies the containing block.
			free: getComputedStyle(document.getElementById("free")!).position,
			// Host wins even though this sheet loads later.
			hosted: getComputedStyle(document.getElementById("hosted")!).position,
		}));
		expect(positions.free).toBe("relative");
		expect(positions.hosted).toBe("fixed");
	});
});

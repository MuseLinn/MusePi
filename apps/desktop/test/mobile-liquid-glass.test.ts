import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const ROOT = path.resolve(import.meta.dir, "../../..");
const ENTRY = path.join(ROOT, "packages/client-core/src/mobile.tsx");
const entry = fs.readFileSync(ENTRY, "utf8");
const cascade = [...entry.matchAll(/^import "(\.\/styles\/[^"]+\.css)";$/gm)]
	.map(match => match[1]!)
	.map(specifier => path.resolve(path.dirname(ENTRY), specifier))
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
});

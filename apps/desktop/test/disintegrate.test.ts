/**
 * `disintegrate` — the destructive exit, measured in a real browser.
 *
 * happy-dom does no layout and does not run anime's transform pipeline, so the
 * contract is checked where it matters: the element erodes through a mask, dust
 * appears with particles that actually move, the promise resolves only after
 * the erosion, the dust cleans itself up, and the off switches collapse the
 * performance to a fade.
 *
 * The shipped module is bundled first and injected as a blob module, so the
 * browser runs the same code the app does (including anime.js) instead of a
 * copy of its logic.
 */
import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { $ } from "bun";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const STYLES_DIR = path.resolve(import.meta.dir, "../src/styles");
const CSS = ["gui-base.css", "gui-widgets.css"]
	.map(file => fs.readFileSync(path.join(STYLES_DIR, file), "utf8"))
	.join("\n");

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");

const bundlePath = path.resolve(import.meta.dir, "..", ".tmp", "disintegrate.bundle.js");
await fs.promises.mkdir(path.dirname(bundlePath), { recursive: true });
await $`bun build ${path.resolve(import.meta.dir, "../../../packages/client-core/src/lib/disintegrate.ts")} --outfile ${bundlePath} --format=esm --target=browser`.quiet();
const SOURCE = fs.readFileSync(bundlePath, "utf8");

const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

const MARKUP = `
	<div style="padding: 40px">
		<div id="target" style="width:300px;height:90px;background:rgba(90,140,255,.35);color:rgb(240,240,240);border-radius:14px;padding:16px;box-sizing:border-box">Target</div>
		<div id="tiny" style="width:1px;height:1px"></div>
	</div>`;

/** Reset the page and hand the bundled module to `disintegrate` in scope. */
async function mount(extraClass = ""): Promise<void> {
	await page.setContent(`
		<style>
			:root { --radius-full: 999px; --color-text: rgb(235,235,235); }
			html, body { margin: 0; }
			${CSS}
		</style>
		${MARKUP}`);
	if (extraClass) {
		await page.evaluate(cls => document.documentElement.classList.add(cls), extraClass);
	}
	await page.evaluate(async source => {
		const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
		const module = (await import(url)) as { disintegrate: unknown };
		(window as unknown as { disintegrate: unknown }).disintegrate = module.disintegrate;
	}, SOURCE);
}

describe("disintegrate", () => {
	it("erodes through a mask while a dust layer lifts off", async () => {
		await mount();
		const result = await page.evaluate(async () => {
			const { disintegrate } = window as unknown as {
				disintegrate: (el: HTMLElement | null, options?: { duration?: number }) => Promise<void>;
			};
			const target = document.querySelector<HTMLElement>("#target")!;
			const done = disintegrate(target, { duration: 500 });
			await new Promise(resolve => setTimeout(resolve, 200));
			const mask = getComputedStyle(target).maskImage;
			const opacity = Number(getComputedStyle(target).opacity);
			const dust = Array.from(document.querySelectorAll<HTMLElement>(".gui-disintegrate-dust"));
			const moved = dust.filter(node => getComputedStyle(node).transform !== "none").length;
			const layer = document.querySelector<HTMLElement>(".gui-disintegrate-layer");
			const pointerEvents = layer ? getComputedStyle(layer).pointerEvents : "missing";
			const finished = await done.then(() => true);
			await new Promise(resolve => setTimeout(resolve, 900));
			return {
				mask,
				opacity,
				dust: dust.length,
				moved,
				pointerEvents,
				finished,
				cleanedUp: document.querySelector(".gui-disintegrate-layer") === null,
			};
		});
		// Eaten by a gradient, not merely faded.
		expect(result.mask).toContain("linear-gradient");
		expect(result.opacity).toBeLessThan(1);
		expect(result.opacity).toBeGreaterThan(0);
		expect(result.dust).toBeGreaterThan(40);
		expect(result.moved).toBeGreaterThan(0);
		// A full-screen layer that swallowed clicks would be worse than no effect.
		expect(result.pointerEvents).toBe("none");
		expect(result.finished).toBe(true);
		expect(result.cleanedUp).toBe(true);
	});

	it("resolves for no element, so a caller can always await it", async () => {
		await mount();
		const ok = await page.evaluate(async () => {
			const { disintegrate } = window as unknown as {
				disintegrate: (el: HTMLElement | null) => Promise<void>;
			};
			let refused = false;
			try {
				await disintegrate(null);
			} catch {
				refused = true;
			}
			return !refused;
		});
		expect(ok).toBe(true);
	});

	it("skips the performance when a box is too small to erode", async () => {
		await mount();
		const dust = await page.evaluate(async () => {
			const { disintegrate } = window as unknown as {
				disintegrate: (el: HTMLElement, options?: { duration?: number }) => Promise<void>;
			};
			await disintegrate(document.querySelector<HTMLElement>("#tiny")!, { duration: 200 });
			return document.querySelectorAll(".gui-disintegrate-dust").length;
		});
		expect(dust).toBe(0);
	});

	it("collapses to a fade under the motion off switch", async () => {
		await mount("gui-motion-off");
		const result = await page.evaluate(async () => {
			const { disintegrate } = window as unknown as {
				disintegrate: (el: HTMLElement, options?: { duration?: number }) => Promise<void>;
			};
			const target = document.querySelector<HTMLElement>("#target")!;
			const done = disintegrate(target, { duration: 400 });
			await new Promise(resolve => setTimeout(resolve, 80));
			const dust = document.querySelectorAll(".gui-disintegrate-dust").length;
			const opacity = Number(getComputedStyle(target).opacity);
			await done;
			return { dust, opacity };
		});
		// No dust, but the element still leaves: the switch removes the show,
		// not the deletion.
		expect(result.dust).toBe(0);
		expect(result.opacity).toBeLessThan(1);
	});
});

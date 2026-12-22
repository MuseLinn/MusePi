import "./happy-dom-shim";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const puppeteer = require("puppeteer-core");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { StartupSplash } = require("@musepi/client-ui-layout/src/client/StartupSplash");
const { ensureChromiumExecutable } = require("../../../packages/coding-agent/src/tools/browser/launch");
const CSS = ["gui-base.css", "gui-composer.css", "gui-window-drag.css"]
	.map(file => fs.readFileSync(path.resolve(import.meta.dir, "../src/styles", file), "utf8"))
	.join("\n");
// Load the shared shell motion ladder and StatusText's package-owned styles.
const SHELL_CSS = `${CSS}\n${fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/components/shell/shell.css"),
	"utf8",
)}\n${fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client/ui-status/src/client/status.css"),
	"utf8",
)}`;

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser = await puppeteer.launch({
	executablePath,
	headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 600 });

beforeEach(async () => {
	await page.setContent(`
		<style>${CSS}</style>
		<div class="gui-shell">
			<div class="gui-splash">
				<div class="gui-splash-inner"></div>
				<button type="button">Retry</button>
				<a href="https://example.com">Help</a>
			</div>
		</div>`);
});

afterAll(async () => {
	await browser.close();
}, 60_000);

describe("splash content", () => {
	it("uses only brand visuals and indeterminate progress", () => {
		const html = renderToStaticMarkup(React.createElement(StartupSplash));
		expect(html).toContain("<progress");
		expect(html).toContain('aria-label="Loading"');
		expect(/<progress[^>]*\svalue=/.test(html)).toBe(false);
		expect(html).not.toContain("gui-splash-tagline");
		expect(html).not.toContain("gui-splash-stall");
		expect(html).not.toContain("<button");
		// The old sliding indeterminate bar is gone: the string's notes are the
		// only progress visual, and it is stage-addressed.
		expect(html).not.toContain("gui-splash-progress-track");
		expect(html).not.toContain("gui-splash-progress-fill");
		expect(html).toContain("gui-splash-string");
	});

	it("paints the orb from the active pet palette with icon-matched pearl headphones", async () => {
		const html = renderToStaticMarkup(React.createElement(StartupSplash));
		await page.setContent(`<style>${CSS}</style>${html}`);
		const colors = await page.evaluate(() => {
			const root = document.documentElement;
			const variables = ["shell-a", "shell-b", "shell-c"];
			for (const [index, name] of variables.entries()) {
				root.style.setProperty(`--gui-pet-${name}`, `rgb(${index + 1}, 20, 40)`);
			}
			const stops = (id: string) =>
				Array.from(document.querySelectorAll(`#${id} stop`), stop => getComputedStyle(stop).stopColor);
			return { shell: stops("gui-brand-mark-shell"), wear: stops("gui-brand-mark-wear") };
		});
		expect(colors.shell).toEqual(["rgb(1, 20, 40)", "rgb(2, 20, 40)", "rgb(3, 20, 40)"]);
		expect(colors.wear).toEqual(["rgb(255, 253, 249)", "rgb(235, 227, 214)", "rgb(195, 184, 166)"]);
	});

	it("renders an animated pixel companion when configured via mascot prop", () => {
		const html = renderToStaticMarkup(
			React.createElement(StartupSplash, { phase: "compose", mascot: "pixel:musepi" }),
		);
		expect(html).toContain('data-pixel-pet="pixel:musepi"');
		expect(html).toContain("gui-pixel-anim--working");
	});

	it("keeps the bead breathing after the intro finishes, and stills it under reduced motion", async () => {
		const html = renderToStaticMarkup(React.createElement(StartupSplash, { phase: "probe" }));
		await page.setContent(`<style>${CSS}</style>${html}`);
		await page.evaluate(() => {
			const root = document.documentElement;
			root.style.setProperty("--color-accent", "rgb(217, 164, 65)");
			root.style.setProperty("--color-text", "rgb(240, 236, 228)");
		});
		// Let the intro (string-in 560ms + 140ms delay) settle, then sample the
		// bead's finite breathing animation.
		await Bun.sleep(900);
		const bead = await page.$(".gui-splash-string-bead");
		const box = await bead?.boundingBox();
		if (!box) throw new Error("splash bead has no visible bounds");
		const clip = { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 };
		const first = await page.screenshot({ clip });
		await Bun.sleep(500);
		const second = await page.screenshot({ clip });
		expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);

		const motion = await page.evaluate(() => {
			const styleOf = (selector: string) => {
				const element = document.querySelector(selector);
				if (!element) throw new Error(`missing ${selector}`);
				const style = getComputedStyle(element);
				return { name: style.animationName, iteration: style.animationIterationCount };
			};
			return {
				bead: styleOf(".gui-splash-string-bead"),
				track: styleOf(".gui-splash-string-track"),
				orb: styleOf(".gui-splash-orb"),
			};
		});
		expect(motion.bead.name).toBe("gui-splash-bead-hum");
		// Finite by contract: the splash can outlive its intro.
		expect(motion.bead.iteration).toBe("5");
		expect(motion.track.name).toBe("gui-splash-string-in");
		expect(motion.orb.name).toContain("gui-splash-orb-in");

		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
		try {
			await page.setContent(`<style>${CSS}</style>${html}`);
			const reduced = await page.evaluate(() => {
				const styleOf = (selector: string) => {
					const element = document.querySelector(selector);
					if (!element) throw new Error(`missing ${selector}`);
					const style = getComputedStyle(element);
					return { name: style.animationName, transition: style.transitionDuration };
				};
				return {
					bead: styleOf(".gui-splash-string-bead"),
					trail: styleOf(".gui-splash-string-trail"),
					track: styleOf(".gui-splash-string-track"),
					orb: styleOf(".gui-splash-orb"),
				};
			});
			expect(reduced.bead.name).toBe("none");
			expect(reduced.track.name).toBe("none");
			expect(reduced.orb.name).toBe("none");
			expect(reduced.bead.transition).toBe("0s");
			expect(reduced.trail.transition).toBe("0s");
		} finally {
			await page.emulateMediaFeatures([]);
		}
	});

	it("rests the bead on the note of the real stage, never on a timed fill", async () => {
		const geometry = async (phase: string) => {
			const html = renderToStaticMarkup(React.createElement(StartupSplash, { phase }));
			await page.setContent(`<style>${CSS}</style>${html}`);
			return page.evaluate(() => {
				const rect = (selector: string) => {
					const element = document.querySelector(selector);
					if (!element) throw new Error(`missing ${selector}`);
					const box = element.getBoundingClientRect();
					return { x: box.x, y: box.y, width: box.width, height: box.height };
				};
				const stage = Number(document.querySelector(".gui-splash")?.getAttribute("data-splash-stage"));
				const note = document.querySelectorAll(".gui-splash-string-note")[stage];
				const reached = document.querySelectorAll(".gui-splash-string-note--reached").length;
				return {
					stage,
					reached,
					bead: rect(".gui-splash-string-bead"),
					trail: rect(".gui-splash-string-trail"),
					note: note ? note.getBoundingClientRect().toJSON() : null,
					track: rect(".gui-splash-string-track"),
				};
			});
		};
		const probe = await geometry("probe");
		const gate = await geometry("gate");
		const compose = await geometry("compose");
		expect([probe.stage, gate.stage, compose.stage]).toEqual([0, 3, 4]);
		expect([probe.reached, gate.reached, compose.reached]).toEqual([1, 4, 5]);
		// Bead centre sits on the active note within half a pixel.
		for (const entry of [probe, gate, compose]) {
			expect(entry.note).not.toBeNull();
			const beadCenter = entry.bead.x + entry.bead.width / 2;
			const noteCenter =
				(entry.note as { x: number; width: number }).x + (entry.note as { width: number }).width / 2;
			expect(Math.abs(beadCenter - noteCenter)).toBeLessThan(0.5);
		}
		// The trail ends at the bead and never runs ahead of it.
		expect(probe.trail.width).toBeLessThan(1);
		expect(Math.abs(gate.trail.x + gate.trail.width - (gate.bead.x + gate.bead.width / 2))).toBeLessThan(1.5);
		// The last stage reaches the far note (a full string, earned only by compose).
		expect(Math.abs(compose.trail.x + compose.trail.width - (compose.bead.x + compose.bead.width / 2))).toBeLessThan(
			1.5,
		);
	});

	it("cross-fades status copy on the token ladder and drops it under motion-off", async () => {
		const html = renderToStaticMarkup(React.createElement(StartupSplash, { phase: "gate", status: "stalled" }));
		await page.setContent(`<style>${SHELL_CSS}</style>${html}`);
		const animation = (selector: string) =>
			page.evaluate(sel => {
				const element = document.querySelector(sel);
				if (!element) throw new Error(`missing ${sel}`);
				const style = getComputedStyle(element);
				return { name: style.animationName, duration: style.animationDuration };
			}, selector);

		// First paint rests without an entrance flash (gen 0 carries no
		// data-entering); the fade runs on the token ladder once copy changes.
		expect(await animation(".gui-status-text-current")).toEqual({ name: "none", duration: "0s" });
		await page.evaluate(() =>
			document.querySelector(".gui-status-text-current")?.setAttribute("data-entering", "true"),
		);
		expect(await animation(".gui-status-text-current")).toEqual({ name: "gui-status-in", duration: "0.16s" });
		expect(await animation(".gui-splash-recovery")).toEqual({ name: "gui-splash-recovery-in", duration: "0.16s" });

		await page.evaluate(() => document.documentElement.classList.add("gui-motion-off"));
		try {
			expect((await animation(".gui-status-text-current")).name).toBe("none");
			expect((await animation(".gui-splash-recovery")).name).toBe("none");
		} finally {
			await page.evaluate(() => document.documentElement.classList.remove("gui-motion-off"));
		}
	});

	it("keeps the status box fixed across phase and status changes", async () => {
		const box = async (phase: string, status?: string) => {
			const html = renderToStaticMarkup(React.createElement(StartupSplash, { phase, status }));
			await page.setContent(`<style>${SHELL_CSS}</style>${html}`);
			return page.evaluate(() => {
				const rect = document.querySelector(".gui-splash-status")?.getBoundingClientRect();
				return rect
					? { x: Math.round(rect.x), y: Math.round(rect.y), width: rect.width, height: rect.height }
					: null;
			});
		};
		// A progressing boot only changes copy: phase → phase and normal → slow
		// must not move or resize the column at all.
		const normal = await box("probe", "normal");
		expect(await box("gate", "slow")).toEqual(normal);
		// Stalled may add a wrapped notice line plus the recovery controls, but
		// the column never widens — every state shares one fixed track width.
		const stalled = await box("gate", "stalled");
		expect(stalled?.width).toBe(normal?.width);
		expect(stalled?.height).toBeGreaterThanOrEqual(normal?.height ?? 0);
	});
});

describe("splash drag layout", () => {
	it("fills the shell bounding rect so blank areas remain draggable", async () => {
		const rects = await page.evaluate(() => {
			const shell = document.querySelector(".gui-shell");
			const splash = document.querySelector(".gui-splash");
			if (!shell || !splash) throw new Error("splash fixture did not mount");
			const bounds = (element: Element) => {
				const rect = element.getBoundingClientRect();
				return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
			};
			return { shell: bounds(shell), splash: bounds(splash) };
		});

		expect(rects.splash).toEqual(rects.shell);
	});

	it("keeps buttons and links out of the drag surface", async () => {
		const regions = await page.evaluate(() => {
			const splash = document.querySelector(".gui-splash");
			if (!splash) throw new Error("splash fixture did not mount");
			return {
				splash: getComputedStyle(splash).getPropertyValue("-webkit-app-region"),
				controls: Array.from(splash.querySelectorAll("button, a"), control =>
					getComputedStyle(control).getPropertyValue("-webkit-app-region"),
				),
			};
		});

		expect(regions).toEqual({ splash: "drag", controls: ["no-drag", "no-drag"] });
	});
});

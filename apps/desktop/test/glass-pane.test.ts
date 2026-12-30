import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Floating-glass pane (puppeteer, real cascade).
 *
 * `.gui-liquid-glass` is the whole material; hosts add the class and a
 * radius and declare no fill, edge or shadow of their own:
 *
 *  1. **A tint, once.** The warp layer must not inherit the element's fill.
 *     Light is a grey tint, never white — a white pane on a white page leaves
 *     the lit bands nothing to stand out from.
 *  2. **Two lit edges, thin dark sides.** Top and bottom are 1px bands; left
 *     and right are 1px lines; each band is backed by a half-pixel dark
 *     hairline just outside it, and nothing draws around the corners.
 *  3. **The spill sits above the blur.** The 2px band plateau plus the 18px
 *     flare rides the pane's ::after, which paints over the warp layer.
 *  4. **One offset-free lift.** A soft 18px shadow, polarity-scaled.
 */

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const CORE = path.resolve(import.meta.dir, "../../../packages/client-core/src/styles");

/** Width tokens are GENERATED (layout-metrics.ts) and live outside this
 *  directory, so every cascade must start with them: a `calc()` that reads
 *  `--gui-card-gutter` resolves to an empty operand without the block. */
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);

const CASCADE = [
	path.join(CORE, "tokens.css"),
	path.join(CORE, "liquid-glass.css"),
	path.join(STYLES, "gui-base.css"),
	path.join(STYLES, "gui-composer.css"),
]
	.map(file => fs.readFileSync(file, "utf8"))
	.join("\n");

const MARKUP = `
	<div id="pane" class="gui-liquid-glass"></div>
	<div id="tray" class="gui-composer-shell gui-liquid-glass">
		<button id="chip" class="gui-project-chip">chip</button>
		<div id="frame" class="gui-composer-frame"></div>
	</div>
	<div id="probe"></div>`;

type PaneRead = {
	fill: string;
	warpBackground: string;
	frostBlur: string;
	warpOverflow: string;
	edgeBackground: string;
	edgeShadow: string;
	edgePadding: string;
	edgeMask: string;
	shadow: string;
	band: string;
	side: string;
	hairline: string;
};

let browser: Browser;
let page: Page;

async function readPane(): Promise<PaneRead> {
	return page.evaluate(() => {
		const frame = document.getElementById("pane") as HTMLElement;
		const probe = document.getElementById("probe") as HTMLElement;
		const edge = getComputedStyle(frame, "::after");
		const color = (token: string): string => {
			probe.style.color = `var(${token})`;
			return getComputedStyle(probe).color;
		};
		const frost = frame.querySelector<HTMLElement>(".gui-liquid-glass-frost");
		const warp = frame.querySelector<HTMLElement>(".gui-liquid-glass-warp");
		return {
			fill: getComputedStyle(frame).backgroundColor,
			warpBackground: getComputedStyle(frame, "::before").backgroundImage,
			frostBlur: frost ? getComputedStyle(frost).backdropFilter : "none",
			warpOverflow: warp ? getComputedStyle(warp).overflow : "none",
			edgeBackground: edge.backgroundImage,
			edgeShadow: edge.boxShadow,
			edgePadding: edge.paddingTop,
			edgeMask: edge.maskImage,
			shadow: getComputedStyle(frame).boxShadow,
			band: color("--glass-pane-band"),
			side: color("--glass-pane-side"),
			hairline: color("--glass-pane-hairline"),
		};
	});
}

beforeAll(async () => {
	const executablePath = await ensureChromiumExecutable();
	if (!executablePath) throw new Error("No Chromium executable resolved");
	browser = await puppeteer.launch({ executablePath, headless: true });
	page = await browser.newPage();
	// The pane's dark material is the default; the OS scheme decides whether
	// the system-light fallback applies, so pin the host preference instead of
	// inheriting whichever scheme this machine runs.
	await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
	await page.setContent(`<style>${LAYOUT_TOKENS}${CASCADE}</style>${MARKUP}`);
	// Theme and glass-tint flips trigger transitions on panes and nested controls
	// (e.g. `.gui-project-chip`); disable all transitions so tests read landed values.
	await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important}" });
	// The runtime inserts the warp/frost children (lib/liquid-glass.ts); this
	// fixture is static markup, so it seeds the same structure the runtime
	// builds. The measurement below is about the CSS contract, not the
	// observer: the composer-glass probe covers the injection path.
	await page.evaluate(() => {
		for (const pane of document.querySelectorAll<HTMLElement>(".gui-liquid-glass")) {
			const warp = document.createElement("span");
			warp.className = "gui-liquid-glass-warp";
			const frost = document.createElement("span");
			frost.className = "gui-liquid-glass-frost";
			warp.appendChild(frost);
			pane.insertBefore(warp, pane.firstChild);
			pane.style.setProperty("--gui-liquid-glass-inset", "48px");
		}
	});
});

afterAll(async () => {
	await browser?.close();
});

describe("floating-glass pane", () => {
	test("puts the material on the tray and leaves the inner card the edge", async () => {
		const composer = await page.evaluate(() => {
			// The tray is the surface that floats over the page, so IT carries the
			// material. The inner card is a child of the tray: a backdrop-filter
			// there would sample the tray's own flat fill and bend nothing, so the
			// material must not be repeated one level down. The blur also rides a
			// REAL child (`.gui-liquid-glass-frost`) inside a clipping warp layer,
			// not a pseudo-element.
			const tray = document.getElementById("tray")!;
			const frame = document.getElementById("frame")!;
			const frost = tray.querySelector<HTMLElement>(".gui-liquid-glass-frost");
			const warp = tray.querySelector<HTMLElement>(".gui-liquid-glass-warp");
			return {
				trayFill: getComputedStyle(tray).backgroundColor,
				trayFrost: frost ? getComputedStyle(frost).backdropFilter : "none",
				warpOverflow: warp ? getComputedStyle(warp).overflow : "none",
				trayEdge: getComputedStyle(tray, "::after").boxShadow,
				frameWarpCount: frame.querySelectorAll(".gui-liquid-glass-warp").length,
				frameEdge: getComputedStyle(frame, "::after").content,
				frameRim: getComputedStyle(frame).boxShadow,
				frameRadius: getComputedStyle(frame).borderTopLeftRadius,
			};
		});
		expect(composer.trayFill).not.toBe("rgba(0, 0, 0, 0)");
		expect(composer.trayFrost).toContain("blur");
		// The reference's thick step: 62% tint under a 14px frost, not a 30px
		// wall of white. Tint alpha and blur are pinned together as a contract.
		expect(composer.trayFrost).toContain("blur(14px)");
		expect(composer.trayFill).toContain("/ 0.68)");
		expect(composer.warpOverflow).toBe("hidden");
		// The lit edges are inset shadows so they curve through the corners; a
		// rectangular gradient was cut off at the arc.
		expect(composer.trayEdge).toContain("inset");
		// The inner card is concentric, not a second pane.
		expect(composer.frameWarpCount).toBe(0);
		expect(composer.frameEdge).toBe("none");
		// The inner card repeats the material's EDGE at 1px (lit top band, side
		// lines, dim bottom) so the field still reads as a glass frame inside the
		// tray's tint. A closed 1px ring would read as a border instead.
		expect(composer.frameRim).toContain("inset");
		expect(composer.frameRim).toContain("0px 1px 0px 0px inset");
		expect(composer.frameRim).toContain("1px 0px 0px 0px inset");
		expect(composer.frameRim).not.toContain("0px 0px 0px 1px inset");
		expect(composer.frameRadius).toBe("12px");
	});

	test("drops the glass tint on request, keeping frost and rim", async () => {
		const read = () =>
			page.evaluate(() => {
				const pane = document.getElementById("pane")!;
				const tray = document.getElementById("tray")!;
				const frame = document.getElementById("frame")!;
				const frost = tray.querySelector<HTMLElement>(".gui-liquid-glass-frost");
				return {
					paneFill: getComputedStyle(pane).backgroundColor,
					trayFill: getComputedStyle(tray).backgroundColor,
					frost: frost ? getComputedStyle(frost).backdropFilter : "none",
					rim: getComputedStyle(frame).boxShadow,
				};
			});
		const before = await read();
		expect(before.paneFill).not.toBe("rgba(0, 0, 0, 0)");
		await page.evaluate(() => {
			document.documentElement.dataset.glassTint = "off";
		});
		const off = await read();
		// 外观 → 玻璃底色 is one switch for the whole family, not just the tray.
		expect(off.paneFill).toBe("oklab(0 0 0 / 0)");
		expect(off.trayFill).toBe("oklab(0 0 0 / 0)");
		// It removes the fill, not the material's frost or edge.
		expect(off.frost).toContain("blur");
		expect(off.rim).toContain("inset");
		await page.evaluate(() => {
			document.documentElement.removeAttribute("data-glass-tint");
		});
	});

	test("lights and shades a control on the pane without a second frost", async () => {
		const chip = await page.evaluate(() => {
			const el = document.getElementById("chip")!;
			const s = getComputedStyle(el);
			return { fill: s.backgroundColor, edge: s.boxShadow, backdrop: s.backdropFilter };
		});
		// A control on a pane is one more step of the shared neutral. Thickness is
		// colour-neutral in this family, so the chip and the tray composite to the
		// same colour and the EDGE is what says "this is a control".
		expect(chip.fill).toBe("oklab(0.245 0 0 / 0.4)");
		// The material's own edge at 1px: both lit bands, both side lines, and the
		// pane's dim bevel. The bands break the side lines at top and bottom,
		// which is what keeps it from closing into a bordered pill.
		expect(chip.edge.match(/inset/g)?.length).toBe(5);
		expect(chip.edge).toContain("0px 1px 0px 0px inset");
		expect(chip.edge).toContain("0px -1px 0px 0px inset");
		expect(chip.edge).toContain("1px 0px 0px 0px inset");
		expect(chip.edge).toContain("-1px 0px 0px 0px inset");
		// A child of the pane would only bend its already-smoothed fill for the
		// price of a displacement map; the material stops at the tray.
		expect(chip.backdrop).toBe("none");
	});

	test("paints the tint once", async () => {
		const { fill, warpBackground, frostBlur } = await readPane();
		expect(fill).toContain("/ 0.4)");
		expect(warpBackground).toBe("none");
		// The whole family shares one frost value; a pane that needs a thinner
		// one sets --gui-liquid-glass-blur locally (the side panel uses 12px).
		expect(frostBlur).toContain("blur(14px)");
	});

	test("draws lit bands and dark sides, never a closed ring", async () => {
		const { edgeShadow, edgePadding, edgeMask, band, side, hairline } = await readPane();
		expect(edgePadding).toBe("0px");
		expect(edgeMask).toBe("none");
		expect(edgeShadow).toContain("1px 0px 0px 0px inset");
		// A 2px plateau, not one pixel: a single-pixel peak on a light page reads
		// as no band at all.
		expect(edgeShadow).toContain("0px 2px 0px 0px inset");
		expect(edgeShadow).toContain("0px -2px 0px 0px inset");
		expect(edgeShadow).toContain("0px -0.5px");
		expect(edgeShadow).toContain("0px 0.5px");
		expect(band).toContain("/ 0.22)");
		expect(side).toContain("/ 0.14)");
		expect(hairline).toContain("/ 0.5)");
	});

	test("carries the inner spill above the warp layer", async () => {
		const { edgeBackground, edgeShadow } = await readPane();
		// The spill is a blurred inset shadow now, so it follows the radius like
		// the bands do; the rectangular gradients carried it into the corner arc.
		expect(edgeBackground).toBe("none");
		expect(edgeShadow).toContain("inset");
		expect(edgeShadow.split(",").length).toBeGreaterThan(6);
	});

	test("lifts with one offset-free shadow", async () => {
		const { shadow } = await readPane();
		expect(shadow).toContain("0px 0px 18px");
		expect(shadow).toContain("/ 0.3)");
	});

	test("light panes are grey with white bands and dark sides", async () => {
		await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
		const { fill, edgeShadow, band, side, hairline, shadow } = await readPane();
		expect(fill).toContain("/ 0.45)");
		expect(band).toBe("oklch(1 0 0 / 0.6)");
		expect(side).toBe("oklch(0 0 0 / 0.24)");
		expect(hairline).toBe("oklch(0 0 0 / 0.3)");
		expect(edgeShadow).toContain("oklch(0 0 0 / 0.24) 1px 0px");
		expect(shadow).toContain("/ 0.06)");
		await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
	});
});

/**
 * W577: semantic card tone text contrast — the four `--gui-tone-label-*`
 * steps must clear WCAG AA (4.5:1) on each tone's surface and on the derived
 * sunken/hover surfaces, across representative worst cases from every theme
 * preset × accent combination measured in the `w577-tone-contrast` probe.
 *
 * The ink ramps are fixed per tone/scheme (no alpha-derived labels): label-4
 * carries real quiet information (clock state, todo rows, metric ticks, labels)
 * so it is a readable step, not decoration-only.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import chroma from "chroma-js";

const CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-tone.css"), "utf8");

function blockAt(marker: string): string {
	const start = CSS.indexOf(marker);
	expect(start, `missing gui-tone block: ${marker}`).toBeGreaterThanOrEqual(0);
	const open = CSS.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < CSS.length; i++) {
		if (CSS[i] === "{") depth += 1;
		else if (CSS[i] === "}") {
			depth -= 1;
			if (depth === 0) return CSS.slice(open + 1, i);
		}
	}
	throw new Error(`unclosed block after ${marker}`);
}

function labelsOf(block: string): Record<"label-1" | "label-2" | "label-3" | "label-4", string> {
	const out: Record<string, string> = {};
	for (const match of block.matchAll(/--gui-tone-label-([1-4]):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
		out[`label-${match[1]}`] = match[2]!.toLowerCase();
	}
	for (const key of ["label-1", "label-2", "label-3", "label-4"]) {
		expect(out[key], `missing ${key} in gui-tone.css block`).toBeDefined();
	}
	return out as Record<"label-1" | "label-2" | "label-3" | "label-4", string>;
}

function inkOf(block: string): string | null {
	const match = /--gui-tone-ink:\s*(#[0-9a-fA-F]{6})\s*;/.exec(block);
	return match ? match[1]!.toLowerCase() : null;
}

const rootBlock = blockAt(":root {");
const lightBlock = blockAt('[data-tone="light"] {');
const darkBlock = blockAt('[data-tone="dark"] {');
const blueBlock = blockAt('[data-tone="blue"] {');
const lightGenericBlock = blockAt('[data-theme="light"] [data-tone="default"]');
const lightBlueBlock = blockAt("A light-scheme blue card");

const RAMPS = {
	genericDark: labelsOf(rootBlock),
	genericLight: labelsOf(lightGenericBlock),
	blueDark: labelsOf(blueBlock),
	blueLight: labelsOf(lightBlueBlock),
	light: labelsOf(lightBlock),
	dark: labelsOf(darkBlock),
};

const INK = {
	light: inkOf(lightBlock)!,
	dark: inkOf(darkBlock)!,
	genericLight: inkOf(lightGenericBlock)!,
};

const oklch = (l: number, c: number, h: number) => chroma.oklch(l, c, h);

const CASES = [
	{
		name: "dark/default+theme",
		scheme: "dark" as const,
		bgRaised: oklch(0.245, 0.004, 95),
		fg: oklch(0.935, 0.018, 88),
		accent: oklch(0.7507, 0.1295, 79.85),
	},
	{
		name: "dark/anthro+mono",
		scheme: "dark" as const,
		bgRaised: oklch(0.3015, 0.0038, 84.6),
		fg: oklch(0.979, 0.0041, 91.4),
		accent: oklch(0.92, 0.005, 307),
	},
	{
		name: "dark/graphite+theme",
		scheme: "dark" as const,
		bgRaised: oklch(0.192, 0.006, 90),
		fg: oklch(0.93, 0.006, 90),
		accent: oklch(0.7507, 0.1295, 79.85),
	},
	{
		name: "light/default+theme",
		scheme: "light" as const,
		bgRaised: oklch(1, 0, 0),
		fg: oklch(0.26, 0.03, 60),
		accent: oklch(0.62, 0.115, 79.85),
	},
	{
		name: "light/tokyonight+theme",
		scheme: "light" as const,
		bgRaised: oklch(0.9135, 0.0068, 277.2),
		fg: oklch(0.3216, 0.0622, 270.2),
		accent: oklch(0.62, 0.115, 79.85),
	},
	{
		name: "light/tokyonight+mono",
		scheme: "light" as const,
		bgRaised: oklch(0.9135, 0.0068, 277.2),
		fg: oklch(0.3216, 0.0622, 270.2),
		accent: oklch(0.18, 0.01, 307),
	},
	{
		name: "light/solarized+theme",
		scheme: "light" as const,
		bgRaised: oklch(0.9735, 0.0261, 90.1),
		fg: oklch(0.523, 0.0283, 219.1),
		accent: oklch(0.62, 0.115, 79.85),
	},
];

type Case = (typeof CASES)[number];

interface Tone {
	step: chroma.Color;
	labels: Record<"label-1" | "label-2" | "label-3" | "label-4", string>;
	ink: chroma.Color;
}

function mix(first: chroma.Color, second: chroma.Color, secondShare: number): chroma.Color {
	// CSS `color-mix(in oklab, A 92%, B)`: B's share is 8%; chroma.mix's ratio is
	// the share of the SECOND colour.
	return chroma.mix(first, second, secondShare, "oklab");
}

/** Resolve one tone's surface step, ink and label ramp exactly as gui-tone.css
 *  declares them (including the light-scheme generic / blue overrides). */
function toneOf(c: Case, tone: "default" | "blue" | "light" | "dark"): Tone {
	if (tone === "light") {
		return {
			step: mix(chroma("#f5f5f2"), c.bgRaised, 0.1),
			labels: RAMPS.light,
			ink: chroma(INK.light),
		};
	}
	if (tone === "dark") {
		return {
			step: chroma("#1b1b20"),
			labels: RAMPS.dark,
			ink: chroma(INK.dark),
		};
	}
	if (tone === "blue") {
		return {
			step: mix(c.bgRaised, c.accent, 0.22),
			labels: c.scheme === "light" ? RAMPS.blueLight : RAMPS.blueDark,
			ink: c.scheme === "light" ? chroma(INK.genericLight) : c.fg,
		};
	}
	return {
		step: mix(c.bgRaised, c.fg, 0.08),
		labels: c.scheme === "light" ? RAMPS.genericLight : RAMPS.genericDark,
		ink: c.scheme === "light" ? chroma(INK.genericLight) : c.fg,
	};
}

describe("card tone text contrast (W577)", () => {
	const TONES = ["default", "blue", "light", "dark"] as const;

	test("every tone keeps all four label steps AA on step, sunken and hover surfaces", () => {
		for (const c of CASES) {
			for (const tone of TONES) {
				const t = toneOf(c, tone);
				// gui-tone.css: sunken = 92% step + 8% ink; hover = 88% step + 14% ink (normalised).
				const sunken = mix(t.step, t.ink, 0.08);
				const hover = mix(t.step, t.ink, 0.14 / 1.02);
				const surfaces = [
					["step", t.step],
					["sunken", sunken],
					["hover", hover],
				] as const;
				for (const level of ["label-1", "label-2", "label-3", "label-4"] as const) {
					const ink = chroma(t.labels[level]);
					for (const [surfaceName, surface] of surfaces) {
						const ratio = chroma.contrast(ink, surface);
						expect(
							ratio,
							`${c.name} ${tone} ${level} (${ink.hex()}) on ${surfaceName} (${surface.hex()})`,
						).toBeGreaterThanOrEqual(4.5);
					}
				}
				// The ramp keeps its strong→quiet ordering on the resting surface.
				const resting = (["label-1", "label-2", "label-3", "label-4"] as const).map(level =>
					chroma.contrast(chroma(t.labels[level]), t.step),
				);
				for (let i = 1; i < resting.length; i++) {
					expect(resting[i]!, `${c.name} ${tone} ramp order`).toBeLessThanOrEqual(resting[i - 1]! + 1e-9);
				}
				// label-4 is a readable quiet step with real headroom, never a
				// decorative low-contrast hex.
				expect(resting[3]!, `${c.name} ${tone} label-4 resting`).toBeGreaterThanOrEqual(4.5);
			}
		}
	});

	test("light card tone uses dark ink and dark tone uses light ink", () => {
		const c = CASES[0]!;
		const light = toneOf(c, "light");
		const dark = toneOf(c, "dark");
		expect(chroma(light.labels["label-1"]).luminance()).toBeLessThan(0.2);
		expect(chroma(dark.labels["label-1"]).luminance()).toBeGreaterThan(0.6);
		// Quiet steps are lighter for the dark card / darker for the light card.
		expect(chroma(light.labels["label-4"]).luminance()).toBeGreaterThan(chroma(light.labels["label-1"]).luminance());
		expect(chroma(dark.labels["label-4"]).luminance()).toBeLessThan(chroma(dark.labels["label-1"]).luminance());
	});

	test("alpha-derived low-contrast legacy tone labels are gone", () => {
		// Old label-3/4 ramps (light 52%/38% alpha over the surface, fixed hex
		// #8b8b94/#a6a6ae and #7a7a82/#5c5c64) must not return.
		expect(CSS.includes("color-mix(in oklab, var(--fg) 52%, var(--gui-tone-tint))")).toBe(false);
		expect(CSS.includes("color-mix(in oklab, var(--fg) 38%, var(--gui-tone-tint))")).toBe(false);
		for (const legacy of ["#8b8b94", "#a6a6ae", "#7a7a82", "#5c5c64"]) {
			expect(CSS.toLowerCase().includes(legacy)).toBe(false);
		}
	});
});

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract for the native chrome's icons.
 *
 * The web client draws lucide icons with `stroke`. ArkUI's `iconStyle`
 * recolours a resource's FILL and leaves `stroke` black, so a stroke icon in
 * the bottom tab bar renders as black shapes — or, where the stroke crosses
 * itself, as two disconnected dots. That is why the icons here are filled
 * outlines rather than lucide's own files.
 *
 * Three failures happened while getting this right, and none of them were
 * visible to anything except looking at the device:
 *
 *   - copying lucide's stroke SVG straight in (the link ring split in two)
 *   - a gear that came out as one stray curve
 *   - shortcut icons whose square frames were eaten by the launcher's circular
 *     mask, leaving a dash
 *
 * The rules below are what those screenshots taught.
 */
const MEDIA = join(import.meta.dir, "../../../apps/harmony/entry/src/main/resources/base/media");
const SHORTCUTS = JSON.parse(
	readFileSync(
		join(import.meta.dir, "../../../apps/harmony/entry/src/main/resources/base/profile/shortcuts_config.json"),
		"utf8",
	),
) as { shortcuts: Array<{ shortcutId: string; icon: string }> };

const SVG_SUFFIX = ".svg";

function readSvg(name: string): string {
	const file = name.endsWith(SVG_SUFFIX) ? name : name + SVG_SUFFIX;
	return readFileSync(join(MEDIA, file), "utf8");
}

/** The media name behind a `$media:` reference. */
function mediaName(icon: string): string {
	return icon.slice(icon.indexOf(":") + 1);
}

/**
 * One number in SVG path data.
 *
 * Path data may omit the leading zero (`.6`), which a plain `\d+` reads as
 * `6` — a real 10x error, so the leading-dot form is part of the pattern.
 */
const NUM = /-?(?:\d+(?:\.\d+)?|\.\d+)/g;

const numbersIn = (text: string): number[] =>
	[...text.matchAll(NUM)].map(m => Number(m[0])).filter(n => Number.isFinite(n));

/**
 * Absolute coordinates from path data.
 *
 * The launcher-mask rule is about where the shape IS, so relative commands
 * (`a`, `h`, `v`, `l`) contribute no absolute point on their own — only where
 * they land.
 */
function absolutePoints(pathData: string): Array<{ x: number; y: number }> {
	const points: Array<{ x: number; y: number }> = [];
	let x = 0;
	let y = 0;
	const runs = pathData.match(/[MmLlHhVvCcSsQqTtAaZz][^MmLlHhVvCcSsQqTtAaZz]*/g) ?? [];
	for (const run of runs) {
		const cmd = run[0]!;
		const values = numbersIn(run.slice(1));
		const relative = cmd === cmd.toLowerCase();
		const push = (nx: number, ny: number): void => {
			x = relative ? x + nx : nx;
			y = relative ? y + ny : ny;
			points.push({ x, y });
		};
		switch (cmd.toUpperCase()) {
			case "M":
			case "L":
			case "T":
				for (let i = 0; i + 1 < values.length; i += 2) push(values[i]!, values[i + 1]!);
				break;
			case "H":
				for (const n of values) {
					x = relative ? x + n : n;
					points.push({ x, y });
				}
				break;
			case "V":
				for (const n of values) {
					y = relative ? y + n : n;
					points.push({ x, y });
				}
				break;
			case "C":
				for (let i = 0; i + 5 < values.length; i += 6) push(values[i + 4]!, values[i + 5]!);
				break;
			case "S":
			case "Q":
				for (let i = 0; i + 3 < values.length; i += 4) push(values[i + 2]!, values[i + 3]!);
				break;
			case "A":
				// rx ry rot large sweep x y — only the endpoint is a point.
				for (let i = 0; i + 6 < values.length; i += 7) push(values[i + 5]!, values[i + 6]!);
				break;
			default:
				break;
		}
	}
	return points;
}

const pathDataOf = (source: string): string => [...source.matchAll(/\bd="([^"]+)"/g)].map(m => m[1]!).join(" ");

describe("tab bar icons are fill-only", () => {
	const tabIcons = readdirSync(MEDIA).filter(name => name.startsWith("tab_") && name.endsWith(SVG_SUFFIX));

	test("every tab icon exists", () => {
		expect(tabIcons.length).toBeGreaterThanOrEqual(3);
	});

	test("no tab icon relies on stroke for its shape", () => {
		// `fill="none"` is the lucide shape where the path contributes nothing
		// but its stroke — exactly the thing that cannot be tinted.
		for (const name of tabIcons) {
			expect(readSvg(name), `${name} draws with fill="none"`).not.toContain('fill="none"');
		}
	});

	test("no tab icon hard-codes a colour on a path", () => {
		// `iconStyle` tints the resource's fill; a per-path colour would ignore
		// the theme and stay black on a dark bar.
		for (const name of tabIcons) {
			const colours = [...readSvg(name).matchAll(/<path[^>]*\bfill="([^"]+)"/g)].map(m => m[1]);
			for (const colour of colours) {
				expect(colour, `${name} hard-codes a path fill`).toBe("#000000");
			}
		}
	});
});

describe("shortcut icons survive the launcher's circular mask", () => {
	test("both shortcuts point at an icon that exists", () => {
		expect(SHORTCUTS.shortcuts).toHaveLength(2);
		for (const shortcut of SHORTCUTS.shortcuts) {
			const media = mediaName(shortcut.icon);
			expect(media, `${shortcut.shortcutId} has no media name`).not.toBe("");
			expect(() => readSvg(media), `${shortcut.shortcutId} -> ${media}`).not.toThrow();
		}
	});

	test("no shortcut icon draws outside the safe circle", () => {
		// The launcher masks a shortcut icon to a circle. A full-bleed square
		// frame loses its corners and reads as a broken arc — which is what a
		// `square-pen` and a four-corner `scan-line` both did.
		for (const shortcut of SHORTCUTS.shortcuts) {
			const media = mediaName(shortcut.icon);
			const points = absolutePoints(pathDataOf(readSvg(media)));
			expect(points.length, `${media} has no path data`).toBeGreaterThan(0);
			for (const point of points) {
				expect(point.x, `${media} x=${point.x} leaves the safe circle`).toBeGreaterThanOrEqual(3);
				expect(point.x, `${media} x=${point.x} leaves the safe circle`).toBeLessThanOrEqual(21);
				expect(point.y, `${media} y=${point.y} leaves the safe circle`).toBeGreaterThanOrEqual(3);
				expect(point.y, `${media} y=${point.y} leaves the safe circle`).toBeLessThanOrEqual(21);
			}
		}
	});
});

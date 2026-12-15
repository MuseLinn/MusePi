/**
 * Convert lucide's stroke icons into filled outlines for the ArkUI tab bar.
 *
 * ArkUI's `iconStyle` recolours an SVG's FILL and leaves `stroke` black, so the
 * stroke icons the web client uses render as black shapes on a dark bar (or, on
 * a light bar, as two disconnected dots where the stroke crosses itself). The
 * hand-drawn "filled ring" SVGs worked around that, but they were approximations
 * of lucide rather than lucide — which is what the icons look like.
 *
 * This converts the real thing: each stroke is offset into a closed outline, so
 * the result is one filled path per source path and keeps lucide's geometry and
 * weight exactly. Run once, commit the output; this is not a build step.
 *
 *   bun add -d svg-path-outline && bun scripts/lucide-to-fill.ts
 *
 * The dependency is NOT in package.json on purpose: the script runs when an
 * icon changes, which is rare, and pulling makerjs (its only real dependency)
 * into every install of the monorepo for a one-off tool is not worth it. Two
 * paths (`settings`, `square-pen`) cannot be offset by makerjs at all — they
 * dead-end at a tooth/nib join — so those two SVGs are hand-drawn and this
 * script will report them as skipped rather than silently emit a wrong shape.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// The package is CommonJS with a default export and no types; `distance` is the
// offset RADIUS, so lucide's 2px stroke is an offset of 1 on each side.
import outlineStroke from "svg-path-outline";

/** The icons the native chrome draws, and where each one is used. */
const ICONS = [
	{
		name: "tab_connect",
		lucide: "link-2",
		paths: ["M9 17H7A5 5 0 0 1 7 7h2", "M15 7h2a5 5 0 1 1 0 10h-2"],
		lines: [{ x1: 8, x2: 16, y1: 12, y2: 12 }],
	},
	{
		name: "tab_chat",
		lucide: "message-square",
		// lucide draws this as ONE compound path whose tail folds back on
		// itself; makerjs dead-end removal throws on it. Splitting at the
		// sub-path boundaries gives the same shape as separate outlines — the
		// corners still meet, and `fill-rule: evenodd` keeps the interior open.
		paths: [
			"M22 17a2 2 0 0 1-2 2H6.828",
			"M6.828 19a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286",
			"M2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2",
			"M2 5v16.286",
		],
		lines: [],
	},
	{
		name: "tab_settings",
		lucide: "settings",
		paths: [
			"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",
			"M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6",
		],
		lines: [],
	},
	{
		name: "shortcut_new_session",
		lucide: "square-pen",
		paths: [
			"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",
			"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",
		],
		lines: [],
	},
	{
		name: "composer_mic",
		lucide: "mic",
		paths: ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z", "M19 10v2a7 7 0 0 1-14 0v-2"],
		lines: [{ x1: 12, x2: 12, y1: 19, y2: 22 }],
	},
	{
		name: "composer_attach",
		lucide: "paperclip",
		// Lucide ships this one leading-relative (`m16 6-8.414 ...`), which
		// makerjs misreads (the outline leaves the 24-box); absolutised here
		// to the same geometry (relative arcs kept, m/l made absolute).
		paths: [
			"M16 6L7.586 14.586a2 2 0 0 0 2.829 2.829L18.829 8.829a4 4 0 1 0-5.657-5.657L4.793 11.723a6 6 0 1 0 8.485 8.485L21.657 11.657",
		],
		lines: [],
	},
	{
		name: "shortcut_scan",
		lucide: "scan-line",
		paths: [
			"M3 7V5a2 2 0 0 1 2-2h2",
			"M17 3h2a2 2 0 0 1 2 2v2",
			"M21 17v2a2 2 0 0 1-2 2h-2",
			"M7 21H5a2 2 0 0 1-2-2v-2",
			"M7 12h10",
		],
		lines: [],
	},
] as const;

/** lucide's own defaults, so the outline matches the web client's weight. */
const STROKE_WIDTH = 2;
/** The offset is a RADIUS: half the stroke, applied to both sides. */
const RADIUS = STROKE_WIDTH / 2;
const ROUND = { join: "round", cap: "round", miterLimit: 4 } as const;

const OUT_DIR = join(import.meta.dir, "..", "entry/src/main/resources/base/media");

function outline(d: string): string {
	return outlineStroke(d, RADIUS, { ...ROUND, outside: true, inside: true });
}

for (const icon of ICONS) {
	const parts: string[] = [];
	// One path at a time: makerjs throws on some complex sub-paths, and a whole
	// icon failing would otherwise hide which path was the problem.
	for (const d of icon.paths) {
		try {
			parts.push(outline(d));
		} catch (err) {
			console.error(`${icon.name}: path failed — ${(err as Error).message}`);
		}
	}
	for (const line of icon.lines) {
		try {
			parts.push(outline(`M${line.x1} ${line.y1}L${line.x2} ${line.y2}`));
		} catch (err) {
			console.error(`${icon.name}: line failed — ${(err as Error).message}`);
		}
	}
	if (parts.length === 0) {
		console.error(`${icon.name}: SKIPPED (no path converted)`);
		continue;
	}
	const svg = [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#000000" fill-rule="evenodd">`,
		`  <!-- lucide "${icon.lucide}", stroke offset into fill. ArkUI's iconStyle`,
		`       tints fill and leaves stroke black, so the web client's stroke icon`,
		`       cannot be used as-is; this is the same geometry as a closed outline,`,
		`       generated by scripts/lucide-to-fill.ts. Do not hand-edit. -->`,
		...parts.map(p => `  <path d="${p}"/>`),
		`</svg>`,
		``,
	].join("\n");
	mkdirSync(OUT_DIR, { recursive: true });
	writeFileSync(join(OUT_DIR, `${icon.name}.svg`), svg, "utf8");
	console.log(`${icon.name}.svg <- lucide ${icon.lucide} (${parts.length} paths)`);
}

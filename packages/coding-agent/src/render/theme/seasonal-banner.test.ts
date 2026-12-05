import { describe, expect, test } from "bun:test";
import { getScene } from "./seasonal";
import {
	renderSceneRows,
	SeasonalArtComponent,
	sceneCellHeight,
	sceneCellHeightForWidth,
	sceneCellWidth,
} from "./seasonal-banner";
import { initThemeSync } from "./theme";

// The art paints through the global theme, which the host initializes before
// the first frame; tests do the same so symbol and color lookups are live.
initThemeSync();

/** Count visible cells in a styled row, ignoring ANSI escapes. */
function visibleCells(row: string): number {
	return row.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").length;
}

describe("renderSceneRows", () => {
	test("emits one cell per column at native width", () => {
		const scene = getScene("first-snow");
		const rows = renderSceneRows("first-snow", scene.width, "truecolor");
		expect(rows.length).toBe(sceneCellHeight("first-snow"));
		for (const row of rows) expect(visibleCells(row)).toBe(scene.width);
	});

	test("scales down to a narrower column, keeping every row the same width", () => {
		const rows = renderSceneRows("first-snow", 20, "truecolor");
		for (const row of rows) expect(visibleCells(row)).toBe(20);
		// Aspect is preserved, so a 20-column scene keeps its proportions instead
		// of being cropped flat.
		expect(rows.length).toBe(sceneCellHeightForWidth(20));
	});

	test("a scaled scene keeps its proportions against the native grid", () => {
		const native = sceneCellHeight("first-snow");
		expect(sceneCellHeightForWidth(sceneCellWidth("first-snow"))).toBe(native);
		// Half the width is roughly half the height.
		expect(Math.abs(sceneCellHeightForWidth(36) - native / 2)).toBeLessThanOrEqual(1);
	});

	test("never drops below a legible height", () => {
		expect(sceneCellHeightForWidth(1)).toBeGreaterThanOrEqual(3);
	});

	test("uses 256-color escapes when truecolor is unavailable", () => {
		const rows = renderSceneRows("first-snow", 40, "256color");
		const painted = rows.join("");
		expect(painted.includes("\x1b[38;5;")).toBe(true);
		expect(painted.includes("\x1b[38;2;")).toBe(false);
	});

	test("uses 24-bit escapes when truecolor is available", () => {
		const rows = renderSceneRows("first-snow", 40, "truecolor");
		expect(rows.join("").includes("\x1b[38;2;")).toBe(true);
	});
});

describe("SeasonalArtComponent", () => {
	test("renders art at the width it is handed, then a blank line and tagline", () => {
		const art = new SeasonalArtComponent({ scene: "first-snow", taglineKey: "seasonal.tagline.firstSnow" });
		const lines = art.render(30);
		expect(lines.length).toBe(sceneCellHeightForWidth(30) + 2);
		for (const row of lines.slice(0, -2)) expect(visibleCells(row)).toBe(30);
	});

	test("the tagline is its own single row, truncated rather than wrapped", () => {
		const art = new SeasonalArtComponent({ scene: "fireside", taglineKey: "seasonal.tagline.fireside" });
		const lines = art.render(24);
		expect(visibleCells(lines.at(-1)!)).toBeLessThanOrEqual(24);
	});

	test("renders nothing below the minimum legible width", () => {
		const art = new SeasonalArtComponent({ scene: "moonrise", taglineKey: "seasonal.tagline.moonrise" });
		expect(art.render(6)).toEqual([]);
	});

	test("caches per width and recomputes when the column changes", () => {
		const art = new SeasonalArtComponent({ scene: "fireside", taglineKey: "seasonal.tagline.fireside" });
		const first = art.render(28);
		expect(art.render(28)).toBe(first);
		expect(art.render(36)).not.toBe(first);
	});

	test("settles immediately so it never pins the live-region seam", () => {
		const art = new SeasonalArtComponent({ scene: "moonrise", taglineKey: "seasonal.tagline.moonrise" });
		expect(art.isTranscriptBlockFinalized()).toBe(true);
	});
});

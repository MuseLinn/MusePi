import { describe, expect, test } from "bun:test";
import { getScene, setActiveSeason } from "./seasonal";
import { renderSceneRows, SeasonalBannerComponent, sceneCellHeight, sceneCellWidth } from "./seasonal-banner";
import { initThemeSync } from "./theme";

// The banner paints through the global theme, which the host initializes before
// the first frame; tests do the same so symbol and color lookups are live.
initThemeSync();

/** Count visible cells in a styled row, ignoring ANSI escapes. */
function visibleCells(row: string): number {
	return row.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").length;
}

describe("renderSceneRows", () => {
	test("folds two pixel rows into one cell row", () => {
		const scene = getScene("first-snow");
		const rows = renderSceneRows("first-snow", scene.width);
		expect(rows.length).toBe(Math.ceil(scene.height / 2));
	});

	test("emits one cell per pixel column", () => {
		const scene = getScene("first-snow");
		const rows = renderSceneRows("first-snow", scene.width, "truecolor");
		for (const row of rows) expect(visibleCells(row)).toBe(scene.width);
	});

	test("clamps to the requested width", () => {
		const rows = renderSceneRows("fireside", 20, "truecolor");
		for (const row of rows) expect(visibleCells(row)).toBe(20);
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

	test("cell dimensions describe the grid the rows produce", () => {
		const scene = getScene("moonrise");
		expect(sceneCellWidth("moonrise")).toBe(scene.width);
		expect(sceneCellHeight("moonrise")).toBe(Math.ceil(scene.height / 2));
	});
});

describe("SeasonalBannerComponent", () => {
	test("draws art and a tagline when wide enough", () => {
		setActiveSeason(undefined);
		const banner = new SeasonalBannerComponent({ scene: "first-snow", taglineKey: "seasonal.tagline.firstSnow" });
		const lines = banner.render(sceneCellWidth("first-snow") + 4);
		expect(lines.length).toBe(sceneCellHeight("first-snow") + 1);
	});

	test("drops the art but keeps the tagline on a narrow terminal", () => {
		const banner = new SeasonalBannerComponent({ scene: "first-snow", taglineKey: "seasonal.tagline.firstSnow" });
		const lines = banner.render(20);
		expect(lines.length).toBe(1);
		expect(visibleCells(lines[0]!)).toBeLessThanOrEqual(20);
	});

	test("caches the render for an unchanged width and recomputes on resize", () => {
		const banner = new SeasonalBannerComponent({ scene: "fireside", taglineKey: "seasonal.tagline.fireside" });
		const first = banner.render(80);
		expect(banner.render(80)).toBe(first);
		expect(banner.render(60)).not.toBe(first);
	});

	test("retires to native scrollback immediately (static art)", () => {
		const banner = new SeasonalBannerComponent({ scene: "moonrise", taglineKey: "seasonal.tagline.moonrise" });
		expect(banner.isTranscriptBlockFinalized()).toBe(true);
	});

	test("centers the art on a wide terminal instead of gluing it left", () => {
		const banner = new SeasonalBannerComponent({ scene: "first-snow", taglineKey: "seasonal.tagline.firstSnow" });
		const artWidth = sceneCellWidth("first-snow");
		const termWidth = artWidth + 40;
		const lines = banner.render(termWidth);
		const rows = lines.slice(0, sceneCellHeight("first-snow"));
		const expectedGutter = Math.floor((termWidth - artWidth) / 2);
		// Leading blanks per row: the gutter, and no trailing pad that would make
		// the block look ragged.
		for (const row of rows) expect(row.length - row.trimStart().length).toBe(expectedGutter);
	});

	test("does not indent when the terminal is exactly the art width", () => {
		const artWidth = sceneCellWidth("fireside");
		const banner = new SeasonalBannerComponent({ scene: "fireside", taglineKey: "seasonal.tagline.fireside" });
		const firstArtRow = banner.render(artWidth)[0]!;
		expect(firstArtRow.length - firstArtRow.trimStart().length).toBe(0);
	});
});

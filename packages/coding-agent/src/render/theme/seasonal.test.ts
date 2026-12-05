import { describe, expect, test } from "bun:test";
import {
	getActiveSeason,
	getScene,
	getSeasonalThemeOverride,
	isWithinWindow,
	resolveSeason,
	SEASONS,
	setActiveSeason,
} from "./seasonal";

/** Build a local-time date; the month is 1-based here to match the windows. */
function date(year: number, month: number, day: number): Date {
	return new Date(year, month - 1, day, 12, 0, 0);
}

describe("isWithinWindow", () => {
	const winter = { start: { month: 12, day: 5 }, end: { month: 1, day: 1 } };

	test("includes both endpoints of a year-wrapping window", () => {
		expect(isWithinWindow(12, 5, winter)).toBe(true);
		expect(isWithinWindow(1, 1, winter)).toBe(true);
		expect(isWithinWindow(12, 31, winter)).toBe(true);
	});

	test("excludes the days just outside a year-wrapping window", () => {
		expect(isWithinWindow(12, 4, winter)).toBe(false);
		expect(isWithinWindow(1, 2, winter)).toBe(false);
	});

	test("handles a window that does not wrap the year", () => {
		const october = { start: { month: 10, day: 24 }, end: { month: 11, day: 1 } };
		expect(isWithinWindow(10, 24, october)).toBe(true);
		expect(isWithinWindow(10, 31, october)).toBe(true);
		expect(isWithinWindow(11, 2, october)).toBe(false);
		expect(isWithinWindow(10, 23, october)).toBe(false);
	});
});

describe("resolveSeason", () => {
	test("selects winter across the new year", () => {
		expect(resolveSeason(date(2026, 12, 5))?.name).toBe("winter");
		expect(resolveSeason(date(2027, 1, 1))?.name).toBe("winter");
	});

	test("selects halloween in late October", () => {
		expect(resolveSeason(date(2026, 10, 30))?.name).toBe("halloween");
	});

	test("returns undefined out of season", () => {
		expect(resolveSeason(date(2026, 6, 15))).toBeUndefined();
		expect(resolveSeason(date(2026, 12, 4))).toBeUndefined();
	});

	test("every declared season has a window that resolves to itself", () => {
		for (const season of SEASONS) {
			expect(resolveSeason(date(2026, season.window.start.month, season.window.start.day))?.name).toBe(season.name);
		}
	});
});

describe("seasonal theme override", () => {
	test("is absent until a season is set, and clears again", () => {
		setActiveSeason(undefined);
		expect(getSeasonalThemeOverride()).toBeUndefined();
		setActiveSeason(SEASONS[0]!);
		expect(getSeasonalThemeOverride()?.colors?.accent).toBe(SEASONS[0]!.colors.accent);
		setActiveSeason(undefined);
		expect(getActiveSeason()).toBeUndefined();
		expect(getSeasonalThemeOverride()).toBeUndefined();
	});

	test("carries spinner frames for both spinner types", () => {
		setActiveSeason(SEASONS[0]!);
		const frames = getSeasonalThemeOverride()?.spinnerFrames;
		expect(frames?.status?.length).toBeGreaterThan(1);
		expect(frames?.activity?.length).toBeGreaterThan(1);
		setActiveSeason(undefined);
	});
});

describe("pixel scenes", () => {
	test("every frame of every scene is a complete rectangular grid", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			expect(scene.frames.length).toBeGreaterThan(1);
			for (const frame of scene.frames) {
				expect(frame.length).toBe(scene.height);
				for (const row of frame) expect(row.length).toBe(scene.width);
			}
		}
	});

	test("every pixel in every frame resolves to a palette color", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			for (const frame of scene.frames) {
				for (const row of frame) {
					for (const letter of row) {
						expect(letter === "-" || scene.palette[letter] !== undefined).toBe(true);
					}
				}
			}
		}
	});

	test("frames differ, so the loop actually moves", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			const distinct = new Set(scene.frames.map(frame => frame.join("\n")));
			expect(distinct.size).toBe(scene.frames.length);
		}
	});

	test("consecutive frames change only a minority of cells", () => {
		// A loop whose every frame is a full repaint reads as a slideshow; the
		// point is small local motion (snow drifting, windows flickering).
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			for (let f = 1; f < scene.frames.length; f++) {
				let changed = 0;
				const a = scene.frames[f - 1]!;
				const b = scene.frames[f]!;
				for (let y = 0; y < scene.height; y++) {
					for (let x = 0; x < scene.width; x++) {
						if (a[y]![x] !== b[y]![x]) changed++;
					}
				}
				expect(changed).toBeGreaterThan(0);
				expect(changed).toBeLessThan(scene.width * scene.height * 0.35);
			}
		}
	});

	test("scenes are stable across calls (memoized, deterministic)", () => {
		const first = getScene("first-snow");
		const second = getScene("first-snow");
		expect(second).toBe(first);
		expect(second.frames).toEqual(first.frames);
	});

	test("scenes are not blank", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			const painted = scene.frames[0]!.join("").replace(/-/g, "").length;
			expect(painted).toBeGreaterThan(scene.width * 5);
		}
	});
});

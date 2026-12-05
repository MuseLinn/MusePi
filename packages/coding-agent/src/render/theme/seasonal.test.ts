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
	test("every declared scene builds a complete rectangular grid", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			expect(scene.rows.length).toBe(scene.height);
			for (const row of scene.rows) expect(row.length).toBe(scene.width);
		}
	});

	test("every pixel resolves to a palette color", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			for (const row of scene.rows) {
				for (const letter of row) {
					expect(letter === "-" || scene.palette[letter] !== undefined).toBe(true);
				}
			}
		}
	});

	test("scenes are stable across calls (memoized, deterministic)", () => {
		const first = getScene("first-snow");
		const second = getScene("first-snow");
		expect(second).toBe(first);
		expect(second.rows).toEqual(first.rows);
	});

	test("scenes are not blank", () => {
		for (const season of SEASONS) {
			const scene = getScene(season.scene);
			const painted = scene.rows.join("").replace(/-/g, "").length;
			expect(painted).toBeGreaterThan(scene.width * 5);
		}
	});
});

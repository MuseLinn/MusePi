import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	checkExpectations,
	collectStylesheetPaths,
	extractScenarioMeta,
	PRESETS,
	resolveScenarioViewport,
	scenarioNames,
} from "../scripts/gui-probe";

describe("gui-probe runner helpers", () => {
	test("scenarioNames ignores braces in comments and string literals and handles nested objects", () => {
		const source = `
			const helper = { ignored: true };
			const scenarios = {
				// comment with { fake: { a: 1 } }
				"alpha-case": {
					capture: ".card { inner }",
					preset: "phone",
					async render(root: HTMLElement) {
						const obj = { nested: "{ not a scenario }" };
						void obj;
					},
					/* block comment } } */
					expect: {
						count: 1,
						text: "a: { b }",
					},
				},
				beta: {
					width: 640,
					height: 480,
					async render() {},
				},
			};
			export default scenarios;
		`;
		expect(scenarioNames(source)).toEqual(["alpha-case", "beta"]);
	});

	test("extractScenarioMeta reads top-level preset, width, height, and capture without matching nested keys", () => {
		const source = `
			export default {
				"mobile-case": {
					preset: "phone",
					capture: ".sh-header",
					async render() {
						const inner = { width: 999, height: 888, preset: "desktop" };
						void inner;
					},
				},
				"custom-dims": {
					width: 720,
					height: 540,
					async render() {},
				},
				bare: {
					async render() {},
				},
			};
		`;
		expect(extractScenarioMeta(source, "mobile-case")).toEqual({
			capture: ".sh-header",
			preset: "phone",
		});
		expect(extractScenarioMeta(source, "custom-dims")).toEqual({
			capture: "#root",
			width: 720,
			height: 540,
		});
		expect(extractScenarioMeta(source, "bare")).toEqual({
			capture: "#root",
		});
	});

	test("resolveScenarioViewport prioritizes CLI overrides over scenario meta over default", () => {
		const phoneMeta = { capture: ".sh-app", preset: "phone" as const };
		expect(resolveScenarioViewport(phoneMeta, {})).toEqual({
			preset: "phone",
			width: PRESETS.phone.width,
			height: PRESETS.phone.height,
			isMobile: true,
			hasTouch: true,
		});

		const customMeta = { capture: "#root", preset: "phone" as const, width: 412, height: 915 };
		expect(resolveScenarioViewport(customMeta, {})).toEqual({
			preset: "phone",
			width: 412,
			height: 915,
			isMobile: true,
			hasTouch: true,
		});

		expect(resolveScenarioViewport(customMeta, { preset: "desktop" })).toEqual({
			preset: "desktop",
			width: PRESETS.desktop.width,
			height: PRESETS.desktop.height,
			isMobile: false,
			hasTouch: false,
		});

		expect(resolveScenarioViewport(customMeta, { preset: "tablet", width: 800, height: 600 })).toEqual({
			preset: "tablet",
			width: 800,
			height: 600,
			isMobile: true,
			hasTouch: true,
		});

		expect(resolveScenarioViewport({ capture: "#root" }, {})).toEqual({
			preset: undefined,
			width: 900,
			height: 1100,
			isMobile: false,
			hasTouch: false,
		});
	});

	test("collectStylesheetPaths deduplicates sheets imported by gui.css and extra scans", () => {
		const tailwindOut = resolve(import.meta.dir, "../src/styles/tailwind.out.css");
		if (!existsSync(tailwindOut)) {
			const built = Bun.spawnSync(["bun", "run", "tailwind"], {
				cwd: resolve(import.meta.dir, ".."),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(built.exitCode).toBe(0);
		}
		const paths = collectStylesheetPaths();
		const normalized = paths.map(item => resolve(item).toLowerCase());
		expect(new Set(normalized).size).toBe(normalized.length);
		const scrollEdgeMatches = normalized.filter(item => item.endsWith("scrolledgeblur.css"));
		expect(scrollEdgeMatches).toHaveLength(1);
	});

	test("checkExpectations checks exact values, numeric bounds, and reports mismatches", () => {
		const measured = {
			count: 3,
			height: 120,
			tags: ["a", "b"],
			elements: {
				panel: {
					display: "flex",
					box: { h: 400, w: 320 },
				},
			},
		};
		expect(
			checkExpectations(
				{
					count: 3,
					height: { min: 100, max: 140 },
					tags: ["a", "b"],
					panel: { display: "flex", "box.h": { max: 460 }, "box.w": { min: 300 } },
				},
				measured,
			),
		).toEqual([]);

		const failures = checkExpectations(
			{
				missing: true,
				count: 4,
				height: { max: 100 },
				panel: { display: "block", "box.h": { max: 300 } },
			},
			measured,
		);
		expect(failures).toEqual([
			"missing: not measured",
			"count: expected 4, got 3",
			"height: 120 exceeds 100",
			'panel.display: expected "block", got "flex"',
			"panel.box.h: 400 exceeds 300",
		]);
	});
});

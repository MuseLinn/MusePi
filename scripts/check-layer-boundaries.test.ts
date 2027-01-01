import { describe, expect, test } from "bun:test";
import { buildBaseline, checkLayerBoundaries, extractRuntimeRelativeSpecifiers } from "./check-layer-boundaries";

describe("scripts/check-layer-boundaries", () => {
	test("extractRuntimeRelativeSpecifiers ignores pure type imports and captures runtime imports", () => {
		const sample = `
			import type { Foo } from "../tools/foo";
			export type { Bar } from "../daemon/bar";
			import { type Alpha, type Beta } from "../tools/types-only";
			import { realValue, type Mixed } from "../tools/mixed";
			import DefaultThing from "../daemon/thing";
			export { helper } from "../slash-commands/helper";
			// import { commented } from "../tools/commented";
			/* import { blockCommented } from "../daemon/block"; */
			const lazy = await import("../tools/dynamic");
			import { externalPkg } from "@musepi/pi-utils";
		`;
		expect(extractRuntimeRelativeSpecifiers(sample)).toEqual([
			"../tools/mixed",
			"../daemon/thing",
			"../slash-commands/helper",
			"../tools/dynamic",
		]);
	});

	test("passes against committed baseline and flags regressions when baseline is tightened", () => {
		const live = checkLayerBoundaries();
		expect(live.regressions).toEqual([]);
		expect(live.violations.length).toBeGreaterThan(0);

		const emptyBaselineCheck = checkLayerBoundaries(undefined, {});
		expect(emptyBaselineCheck.regressions.length).toBeGreaterThan(0);

		const exactBaseline = buildBaseline(live.violations);
		expect(checkLayerBoundaries(undefined, exactBaseline).regressions).toEqual([]);
	});
});

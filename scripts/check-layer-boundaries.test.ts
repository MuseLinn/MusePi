import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

	test("passes with zero reverse-layer violations in the live repo", () => {
		const live = checkLayerBoundaries();
		expect(live.regressions).toEqual([]);
		expect(live.violations).toEqual([]);
		expect(buildBaseline(live.violations)).toEqual({});
	});

	test("flags reverse-layer runtime imports as regressions against an empty baseline", () => {
		const fixtureRoot = mkdtempSync(join(tmpdir(), "musepi-layer-boundary-"));
		try {
			const taskDir = join(fixtureRoot, "packages/coding-agent/src/task");
			mkdirSync(taskDir, { recursive: true });
			writeFileSync(
				join(taskDir, "bad.ts"),
				'import { forbidden } from "../tools/secret";\nexport const x = forbidden;\n',
				"utf8",
			);

			const result = checkLayerBoundaries(fixtureRoot, {});
			expect(result.violations.length).toBe(1);
			expect(result.violations[0]?.rule).toBe("reverse-to-tools");
			expect(result.regressions.length).toBe(1);

			const baselined = checkLayerBoundaries(fixtureRoot, buildBaseline(result.violations));
			expect(baselined.regressions).toEqual([]);
		} finally {
			rmSync(fixtureRoot, { recursive: true, force: true });
		}
	});
});

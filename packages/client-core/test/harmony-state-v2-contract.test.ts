import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract for state management in the HarmonyOS shell.
 *
 * The shell is V2 throughout (`@ComponentV2` / `@Local` / `@Param` / `@Event` /
 * `@Monitor`). A V1 decorator does not merely "still work" next to them — the
 * compiler refuses the mix outright:
 *
 *   10905213  A V2 component cannot be used with any member property
 *             decorated by '@Link' in a V1 component.
 *
 * and the official components are split the same way: `SegmentButton` takes its
 * selection through `@Link` and therefore cannot be hosted by a V2 component at
 * all, which is why the segmented control moved to `CapsuleSegmentButtonV2`.
 * This test keeps the boundary from drifting back one file at a time.
 */
const ETS_ROOT = join(import.meta.dir, "../../../apps/harmony/entry/src/main/ets");

/** Every `.ets` under the shell, with its source. */
function etsSources(): Array<{ name: string; code: string }> {
	const out: Array<{ name: string; code: string }> = [];
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith(".ets")) {
				out.push({ name: entry.name, code: readFileSync(full, "utf8") });
			}
		}
	};
	walk(ETS_ROOT);
	return out;
}

/**
 * Files exempt from the V2 rule, with the reason.
 *
 * A desktop card is not a page: Form Kit renders it in the card service's own
 * VM, and that runtime is a restricted subset — `@ComponentV2` is not part of
 * it. The card therefore has to stay V1 (`@Entry @Component` + `@State`), and
 * the exemption is by filename so a second card inherits the same reasoning
 * instead of silently widening the hole.
 */
const V1_BY_NECESSITY = new Set(["widget_card.ets"]);

/** Drop block and line comments, so prose ABOUT the old decorators is not a hit. */
function stripComments(code: string): string {
	return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

describe("the shell uses state management V2 only", () => {
	const sources = etsSources()
		.filter(file => !V1_BY_NECESSITY.has(file.name))
		.map(file => ({ name: file.name, code: stripComments(file.code) }));

	test("no V1 component decorator", () => {
		for (const file of sources) {
			// `@ComponentV2` contains `@Component`, so the lookahead matters.
			expect(file.code, file.name).not.toMatch(/@Component(?!V2)\b/);
		}
	});

	test("no V1 member decorators", () => {
		for (const file of sources) {
			expect(file.code, file.name).not.toMatch(/@State\b/);
			expect(file.code, file.name).not.toMatch(/@Prop\b/);
			expect(file.code, file.name).not.toMatch(/@Link\b/);
			expect(file.code, file.name).not.toMatch(/@Watch\b/);
			expect(file.code, file.name).not.toMatch(/@StorageLink\b/);
			expect(file.code, file.name).not.toMatch(/@StorageProp\b/);
		}
	});

	test("no V1 AppStorage in a V2 component", () => {
		// `AppStorage` is the V1 store; the V2 equivalent is AppStorageV2. A V2
		// component reading AppStorage mixes the two systems, which is the same
		// class of defect the decorator checks above catch.
		for (const file of sources) {
			expect(file.code, file.name).not.toMatch(/\bAppStorage\./);
		}
	});

	test("the segmented control is the V2 one", () => {
		// `SegmentButton` is driven by `@Link`/`@ObjectLink` and cannot be used
		// inside `@ComponentV2`; `CapsuleSegmentButtonV2` is the same control
		// rebuilt for V2 (items + selectedIndex + a change event).
		const settings = sources.find(file => file.name === "MuseSettings.ets");
		expect(settings).toBeDefined();
		expect(settings!.code).toContain("CapsuleSegmentButtonV2");
		expect(settings!.code).not.toMatch(/[^a-zA-Z]SegmentButton\s*\(\s*\{/);
	});
});

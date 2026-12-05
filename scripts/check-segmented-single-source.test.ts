/**
 * The guard's own tests.
 *
 * A check that fires on compliant code gets ignored, and a check that misses
 * the violation it exists for is decoration. Both directions are asserted here
 * against the exact shapes that exist in the tree, so tuning the regex later
 * cannot quietly widen or narrow it.
 */
import { describe, expect, test } from "bun:test";
import { findSegmentedDuplicates } from "./check-segmented-single-source";

const one = (file: string, source: string) => findSegmentedDuplicates([{ file, source }]);

describe("segmented single source", () => {
	test("flags a new top-level container — the violation the rule names", () => {
		// This is exactly what was written for the bot panel: a fresh
		// `.gui-segmented` row instead of the shared control.
		expect(one("apps/desktop/src/styles/new.css", ".gui-segmented {\n  display: inline-flex;\n}\n")).toHaveLength(1);
	});

	test("flags a component that builds its own thumb", () => {
		expect(one("apps/desktop/src/components/X.tsx", 'return <span className="gui-seg-thumb" />;\n')).toHaveLength(1);
	});

	test("allows a scoped override of the shared control", () => {
		// `.sh-connect-preferences .gui-seg { background: transparent }` is a
		// consumer tuning the control, not a second one.
		expect(one("a.css", ".sh-prefs .gui-seg {\n  background: transparent;\n}\n")).toEqual([]);
	});

	test("allows a nested density rule", () => {
		// Touch density inside a media query: correct, and it is not a container.
		expect(one("b.css", "@media (pointer: coarse) {\n\t.gui-seg-item {\n\t\tmin-height: 48px;\n\t}\n}\n")).toEqual(
			[],
		);
	});

	test("allows bare segment buttons for the rows the thumb cannot express", () => {
		// Multi-select chips and paged strips share the visual vocabulary without
		// being a two-way choice.
		expect(one("c.css", ".gui-seg-btn {\n  flex: 1 1 0;\n}\n")).toEqual([]);
	});

	test("exempts the owner sheet and the owner component", () => {
		expect(one("packages/client-core/src/styles/tokens.css", ".gui-seg {\n}\n")).toEqual([]);
		expect(one("packages/client-core/src/components/shell/Segmented.tsx", 'className="gui-seg-thumb"')).toEqual([]);
	});

	test("ignores a mention inside a comment", () => {
		expect(one("d.css", "/* the old .gui-segmented row lived here */\n.x {\n}\n")).toEqual([]);
	});

	test("reports the first offending line, not every match", () => {
		const found = one("e.css", "\n\n.gui-segmented {\n}\n.gui-segmented {\n}\n");
		expect(found).toHaveLength(1);
		expect(found[0]?.line).toBe(3);
	});
});

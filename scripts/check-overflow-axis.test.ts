/**
 * `check-overflow-axis` contract tests.
 *
 * The gate only earns its place if it fails on the exact defect it was written
 * for — a container that declares one scroll axis and silently gets the other
 * one as `auto` — and stays quiet on declarations that already name both axes
 * or legitimately scroll sideways from the allowlist. Each case names the
 * failure it prevents.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	auditClippedControls,
	auditOverflowAxis,
	auditSettledRelease,
	collectDeclarations,
	HORIZONTAL_SCROLLERS,
	SETTLED_RELEASE_SELECTORS,
	scanStylesheets,
	selectStylesheets,
	unusedAllowlistEntries,
} from "./check-overflow-axis";

const rules = (source: string) => auditOverflowAxis("a.css", source);

describe("auditOverflowAxis", () => {
	test("flags a vertical-only scroller — the project card's shape", () => {
		// The shipped defect: `overflow-y: auto` alone makes the other axis
		// `auto` too, so a nowrap path row grew a horizontal scrollbar on a card
		// whose content was complete.
		const problems = rules(".card-list {\n  overflow-y: auto;\n}");
		expect(problems).toHaveLength(1);
		expect(problems[0]?.selector).toBe(".card-list");
		expect(problems[0]?.axis).toBe("overflow-y");
		expect(problems[0]?.reason).toBe("missing-counterpart");
	});

	test("flags a horizontal-only scroller that is not on the allowlist", () => {
		const problems = rules(".new-strip {\n  overflow-x: auto;\n}");
		expect(problems).toHaveLength(1);
		expect(problems[0]?.reason).toBe("unlisted-horizontal-scroller");
		// The message must say what to do, or the next reader drops the scroll.
		expect(problems[0]?.detail).toContain("HORIZONTAL_SCROLLERS");
	});

	test("accepts both axes declared", () => {
		expect(rules(".list {\n  overflow-y: auto;\n  overflow-x: clip;\n}")).toHaveLength(0);
	});

	test("accepts the shorthand, which sets both axes by definition", () => {
		expect(rules(".box {\n  overflow: hidden;\n}")).toHaveLength(0);
		expect(rules(".box {\n  overflow: hidden auto;\n}")).toHaveLength(0);
	});

	test("accepts an allowlisted horizontal scroller", () => {
		const selector = Object.keys(HORIZONTAL_SCROLLERS)[0] as string;
		expect(rules(`${selector} {\n  overflow-x: auto;\n  overflow-y: clip;\n}`)).toHaveLength(0);
	});

	test("rejects an allowlist entry that stopped scrolling sideways", () => {
		// The allowlist must not become a place a bug hides: an entry whose rule
		// now clips horizontally is a stale exemption, not an intentional scroller.
		const selector = Object.keys(HORIZONTAL_SCROLLERS)[0] as string;
		const problems = rules(`${selector} {\n  overflow-x: hidden;\n  overflow-y: clip;\n}`);
		expect(problems).toHaveLength(1);
		expect(problems[0]?.reason).toBe("unused-allowlist-entry");
	});

	test("reports each selector of a selector list separately", () => {
		const problems = rules(".list-a, .list-b {\n  overflow-y: auto;\n}");
		expect(problems.map(problem => problem.selector)).toEqual([".list-a", ".list-b"]);
	});

	test("ignores declarations inside comments", () => {
		// A commented-out line is not a declaration; counting it would report a
		// defect that is not there and train everyone to ignore the gate.
		const source = "/* .old { overflow-y: auto; } */\n.list {\n  overflow-y: auto;\n  overflow-x: clip;\n}";
		expect(rules(source)).toHaveLength(0);
	});

	test("reads at-rule blocks through to the rules inside them", () => {
		const problems = rules("@media (min-width: 720px) {\n  .list {\n    overflow-y: auto;\n  }\n}");
		expect(problems).toHaveLength(1);
		expect(problems[0]?.selector).toBe(".list");
	});

	test("does not confuse overflow-x with overflow-y", () => {
		// A prefix check would accept `overflow-y` as the counterpart of
		// `overflow-x` and wave the defect through.
		const problems = rules(".list {\n  overflow-y: auto;\n  overflow-x: clip;\n  overflow-x: clip;\n}");
		expect(problems).toHaveLength(0);
	});
});

describe("unusedAllowlistEntries", () => {
	test("reports an entry whose selector no longer exists", () => {
		const problems = unusedAllowlistEntries([{ file: "a.css", source: ".other {\n  color: red;\n}" }]);
		expect(problems.map(problem => problem.selector).sort()).toEqual(Object.keys(HORIZONTAL_SCROLLERS).sort());
		for (const problem of problems) expect(problem.reason).toBe("unused-allowlist-entry");
	});

	test("stays quiet when every entry still exists", () => {
		const source = Object.keys(HORIZONTAL_SCROLLERS)
			.map(selector => `${selector} { color: red; }`)
			.join("\n");
		expect(unusedAllowlistEntries([{ file: "a.css", source }])).toHaveLength(0);
	});
});

describe("selectStylesheets", () => {
	test("drops a stylesheet git ignores — the build artifact that made the gate red", () => {
		// The shipped defect: `tailwind.out.css` is generated, gitignored, and its
		// `.overflow-y-auto` utility declares one axis by construction. Scanning it
		// turned a developer's built tree red while clean CI stayed green.
		const candidates = ["apps/desktop/src/styles/gui-chat.css", "apps/desktop/src/styles/tailwind.out.css"];
		const selected = selectStylesheets(candidates, new Set(["apps/desktop/src/styles/tailwind.out.css"]));
		expect(selected).toEqual(["apps/desktop/src/styles/gui-chat.css"]);
	});

	test("keeps an untracked stylesheet that is not ignored", () => {
		// The skip must be about git's ignore rules, not about "not tracked":
		// a new sheet under review is scanned like any other.
		const candidates = ["apps/desktop/src/styles/new-sheet.css"];
		expect(selectStylesheets(candidates, new Set())).toEqual(candidates);
	});

	test("ignores non-CSS files and duplicates", () => {
		const candidates = ["a.css", "a.css", "b.ts", "c.css"];
		expect(selectStylesheets(candidates, new Set())).toEqual(["a.css", "c.css"]);
	});

	test("is order-independent, so the report does not depend on enumeration", () => {
		expect(selectStylesheets(["b.css", "a.css"], new Set())).toEqual(["a.css", "b.css"]);
	});
});

describe("scanStylesheets", () => {
	test("skips the built sheet in this tree and names the rule that skipped it", () => {
		// Runs against the real repository: the generated sheet is either present
		// (a developer built first) or absent (clean checkout), and either way it
		// must never be audited. Asserting the rule text proves the skip is git's
		// answer rather than a path hardcoded in the guard.
		const scan = scanStylesheets(join(import.meta.dir, ".."));
		expect(scan.files.length).toBeGreaterThan(10);
		for (const file of scan.files) expect(file.endsWith(".css")).toBe(true);
		expect(scan.files).not.toContain("apps/desktop/src/styles/tailwind.out.css");
		if (existsSync(join(import.meta.dir, "..", "apps/desktop/src/styles/tailwind.out.css"))) {
			const entry = scan.skipped.find(item => item.file === "apps/desktop/src/styles/tailwind.out.css");
			expect(entry?.rule).toContain("apps/desktop/.gitignore");
		}
	});

	test("still audits every tracked stylesheet under the root", () => {
		const scan = scanStylesheets(join(import.meta.dir, ".."));
		expect(scan.files).toContain("apps/desktop/src/styles/gui-chat.css");
		expect(scan.files).toContain("apps/desktop/src/styles/gui-settings.css");
	});
});

describe("auditClippedControls", () => {
	const rules = (entries: Record<string, Record<string, string>>): Map<string, Map<string, string>> =>
		new Map(
			Object.entries(entries).map(([selector, declarations]) => [selector, new Map(Object.entries(declarations))]),
		);

	test("fails a listed control that lets its content escape", () => {
		// The defect this was written for: a 20px dismiss button reporting a 54px
		// scroll width, which widened the card and then the sheet's list.
		const problems = auditClippedControls(rules({ ".gui-notification-row-dismiss": { overflow: "visible" } }));
		expect(problems).toHaveLength(1);
		expect(problems[0]?.reason).toBe("fixed-box-leaks-overflow");
		expect(problems[0]?.selector).toBe(".gui-notification-row-dismiss");
	});

	test("fails a listed control that declares no overflow at all", () => {
		const problems = auditClippedControls(
			rules({ ".gui-notification-row-dismiss": { "overflow-y": "auto", "overflow-x": "clip" } }),
		);
		// overflow-x is a clip: the extent is contained either way.
		expect(problems).toHaveLength(0);
		const bare = auditClippedControls(rules({ ".gui-notification-row-dismiss": { position: "absolute" } }));
		expect(bare).toHaveLength(1);
	});

	test("passes a listed control that clips", () => {
		for (const value of ["clip", "hidden", "scroll"]) {
			const problems = auditClippedControls(rules({ ".gui-notification-icon-btn": { overflow: value } }));
			expect(problems).toHaveLength(0);
		}
	});

	test("reads the winning declaration when a selector has several rules", () => {
		const collected = collectDeclarations([
			{ file: "a.css", source: ".gui-notification-icon-btn { overflow: visible; }" },
			{ file: "a.css", source: ".gui-notification-icon-btn { overflow: clip; }" },
		]);
		expect(auditClippedControls(collected)).toHaveLength(0);
	});
});

describe("auditSettledRelease", () => {
	const rules = (entries: Record<string, Record<string, string>>): Map<string, Map<string, string>> =>
		new Map(
			Object.entries(entries).map(([selector, declarations]) => [selector, new Map(Object.entries(declarations))]),
		);
	const released = (): Record<string, Record<string, string>> =>
		Object.fromEntries(SETTLED_RELEASE_SELECTORS.map(selector => [selector, { overflow: "visible" }]));

	test("passes when every settled-open container releases its clip", () => {
		expect(auditSettledRelease(rules(released()))).toHaveLength(0);
		// Per-axis visible counts as released too.
		const perAxis = Object.fromEntries(
			SETTLED_RELEASE_SELECTORS.map(selector => [selector, { "overflow-x": "visible", "overflow-y": "visible" }]),
		);
		expect(auditSettledRelease(rules(perAxis))).toHaveLength(0);
	});

	test("flags a container that still clips at rest — the sliced hover shadow", () => {
		// Reveal's shipped shape: overflow hidden in the base rule and nothing
		// releasing it when open, so a button's hover shadow was cut at the
		// section's foot.
		const problems = auditSettledRelease(rules({ ...released(), ".gui-collapse--open": { overflow: "hidden" } }));
		expect(problems).toHaveLength(1);
		expect(problems[0]?.reason).toBe("settled-clip-not-released");
		expect(problems[0]?.selector).toBe(".gui-collapse--open");
	});

	test("flags a settled rule that no longer exists", () => {
		const problems = auditSettledRelease(rules({}));
		expect(problems).toHaveLength(SETTLED_RELEASE_SELECTORS.length);
		expect(problems.every(problem => problem.reason === "settled-clip-not-released")).toBe(true);
	});
});

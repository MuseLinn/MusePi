import { describe, expect, test } from "bun:test";
import {
	APPROVAL_LEVELS,
	approvalLevelOf,
	approvalWidens,
	availableLevels,
	stricterThan,
	levelWithin,
} from "../../src/tools/approval-tiers";

/**
 * One definition of the approval levels, and the orderings that make them useful.
 *
 * The list was in two places (composer button, bot panel) and had already drifted: three
 * levels in one, four in the other, so `review` was unreachable from the composer. These
 * tests pin the list AND the comparisons, because a list alone would keep drifting — what
 * makes it a contract is that the rest of the host can ask ordered questions of it.
 */
describe("the level list", () => {
	test("holds the four levels in ascending order", () => {
		expect(APPROVAL_LEVELS.map(tier => tier.value)).toEqual(["always-ask", "write", "review", "yolo"]);
		expect(APPROVAL_LEVELS.map(tier => tier.rank)).toEqual([0, 1, 2, 3]);
	});

	test("a host without a reviewer cannot offer review", () => {
		// Offering it would produce a session that promises review and then just prompts.
		expect(availableLevels(false).map(tier => tier.value)).toEqual(["always-ask", "write", "yolo"]);
		expect(availableLevels(true).map(tier => tier.value)).toEqual(["always-ask", "write", "review", "yolo"]);
	});

	test("unknown values are not levels", () => {
		expect(approvalLevelOf("nope")).toBeUndefined();
		expect(approvalLevelOf(undefined)).toBeUndefined();
		expect(approvalLevelOf("yolo")?.rank).toBe(3);
	});
});

describe("ordering", () => {
	test("widening means granting more", () => {
		expect(approvalWidens("always-ask", "yolo")).toBe(true);
		expect(approvalWidens("write", "review")).toBe(true);
		expect(approvalWidens("yolo", "always-ask")).toBe(false);
		// Same level is not a widening: nothing was granted.
		expect(approvalWidens("write", "write")).toBe(false);
	});

	test("an unrecognised value never reads as a widening", () => {
		// Treating unknown as the strictest is the only safe direction: a typo in a
		// stored value must not silently look like a permission grant.
		expect(approvalWidens("nope", "yolo")).toBe(true);
		expect(approvalWidens("yolo", "nope")).toBe(false);
	});

	test("a level is within a ceiling at or below it", () => {
		expect(levelWithin("write", "write")).toBe(true);
		expect(levelWithin("always-ask", "write")).toBe(true);
		expect(levelWithin("yolo", "write")).toBe(false);
		expect(levelWithin("review", "write")).toBe(false);
	});

	test("nothing is wider than yolo, and always-ask is inside everything", () => {
		expect(stricterThan("yolo")).toBeUndefined();
		for (const tier of APPROVAL_LEVELS) {
			expect(levelWithin("always-ask", tier.value)).toBe(true);
		}
	});

	test("the next level up follows the list", () => {
		expect(stricterThan("always-ask")?.value).toBe("write");
		expect(stricterThan("write")?.value).toBe("review");
		expect(stricterThan("review")?.value).toBe("yolo");
	});
});

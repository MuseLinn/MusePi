import { describe, expect, it } from "bun:test";
import {
	branchToTitle,
	countLabels,
	prVisualState,
	rollupCheckCounts,
	rollupCheckState,
	sortPrs,
	stripHtmlComments,
} from "@musepi/client-core/src/lib/pr-status";

describe("rollupCheckState", () => {
	it("returns null for missing or empty rollups", () => {
		expect(rollupCheckState(undefined) === null).toBe(true);
		expect(rollupCheckState(null) === null).toBe(true);
		expect(rollupCheckState([]) === null).toBe(true);
	});

	it("folds all-success check runs into success", () => {
		expect(
			rollupCheckState([
				{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
				{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" },
				{ __typename: "StatusContext", state: "SUCCESS" },
			]),
		).toBe("success");
	});

	it("a single failure wins over everything else", () => {
		expect(
			rollupCheckState([
				{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
				{ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" },
				{ __typename: "CheckRun", status: "IN_PROGRESS" },
			]),
		).toBe("failure");
	});

	it("treats timed-out and action-required as failure", () => {
		expect(rollupCheckState([{ conclusion: "TIMED_OUT" }])).toBe("failure");
		expect(rollupCheckState([{ conclusion: "ACTION_REQUIRED" }])).toBe("failure");
	});

	it("keeps the rollup pending while any entry still runs", () => {
		expect(
			rollupCheckState([
				{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
				{ __typename: "CheckRun", status: "IN_PROGRESS" },
				{ __typename: "StatusContext", state: "PENDING" },
			]),
		).toBe("pending");
		expect(rollupCheckState([{ __typename: "CheckRun", status: "QUEUED" }])).toBe("pending");
	});

	it("treats unknown or malformed entries as pending, not as pass", () => {
		expect(rollupCheckState([{}])).toBe("pending");
		expect(rollupCheckState([null])).toBe("pending");
	});

	it("treats an errored status context as failure, matching the counts", () => {
		expect(rollupCheckState([{ state: "ERROR" }])).toBe("failure");
		expect(rollupCheckCounts([{ state: "ERROR" }]).failure).toBe(1);
	});
});

describe("rollupCheckCounts", () => {
	it("tallies each bucket over the whole rollup", () => {
		expect(
			rollupCheckCounts([
				{ conclusion: "SUCCESS" },
				{ conclusion: "SKIPPED" },
				{ state: "SUCCESS" },
				{ conclusion: "FAILURE" },
				{ conclusion: "TIMED_OUT" },
				{ status: "IN_PROGRESS" },
				{},
				null,
			]),
		).toEqual({ total: 8, success: 3, failure: 2, pending: 3 });
	});

	it("tallies a missing rollup to all-zero, never a phantom pass", () => {
		expect(rollupCheckCounts(undefined)).toEqual({ total: 0, success: 0, failure: 0, pending: 0 });
		expect(rollupCheckCounts([])).toEqual({ total: 0, success: 0, failure: 0, pending: 0 });
	});

	it("agrees with the folded state: an all-success rollup has no pending tail", () => {
		const rollup = [{ conclusion: "SUCCESS" }, { conclusion: "NEUTRAL" }];
		expect(rollupCheckState(rollup)).toBe("success");
		expect(rollupCheckCounts(rollup)).toEqual({ total: 2, success: 2, failure: 0, pending: 0 });
	});
});

describe("sortPrs", () => {
	const prs = [
		{ number: 3, createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" },
		{ number: 9, createdAt: "2026-01-09T00:00:00Z", updatedAt: "2026-01-10T00:00:00Z" },
		{ number: 5, createdAt: "2026-01-05T00:00:00Z", updatedAt: "2026-03-01T00:00:00Z" },
	];

	it("orders by number descending", () => {
		expect(sortPrs(prs, "number").map(p => p.number)).toEqual([9, 5, 3]);
	});

	it("orders by last update, falling back to creation then number", () => {
		expect(sortPrs(prs, "updated").map(p => p.number)).toEqual([5, 3, 9]);
		expect(sortPrs(prs, "created").map(p => p.number)).toEqual([9, 5, 3]);
		const sparse = [
			{ number: 2 },
			{ number: 7, updatedAt: "not-a-date" },
			{ number: 4, createdAt: "2026-01-01T00:00:00Z" },
		];
		expect(sortPrs(sparse, "updated").map(p => p.number)).toEqual([4, 7, 2]);
	});

	it("does not mutate the input order", () => {
		sortPrs(prs, "number");
		expect(prs.map(p => p.number)).toEqual([3, 9, 5]);
	});
});

describe("countLabels", () => {
	it("counts per label, busiest first, carrying the tint colour", () => {
		expect(
			countLabels([
				{ labels: [{ name: "bug", color: "d73a4a" }, { name: "docs" }] },
				{ labels: [{ name: "bug" }] },
				{},
				{ labels: [{ name: "area/gui", color: "0e8a16" }] },
			]),
		).toEqual([
			{ name: "bug", color: "d73a4a", count: 2 },
			{ name: "area/gui", color: "0e8a16", count: 1 },
			{ name: "docs", color: undefined, count: 1 },
		]);
	});

	it("is empty when no item carries labels", () => {
		expect(countLabels([{}, { labels: [] }])).toEqual([]);
	});
});

describe("stripHtmlComments", () => {
	it("removes agent marker comments from a body", () => {
		expect(stripHtmlComments("<!-- CURSOR_AGENT_PR_BODY_BEGIN -->\n\n## What\ntext")).toBe("\n\n## What\ntext");
	});

	it("removes multi-line comments and collapses the blank run they leave", () => {
		expect(stripHtmlComments("a\n\n<!-- one\ntwo -->\n\nb")).toBe("a\n\nb");
	});

	it("leaves an unterminated comment and comment-free text untouched", () => {
		expect(stripHtmlComments("a <!-- open\nb")).toBe("a <!-- open\nb");
		expect(stripHtmlComments("## Plain\nno markers")).toBe("## Plain\nno markers");
	});
});

describe("prVisualState", () => {
	it("draft wins over state", () => {
		expect(prVisualState({ isDraft: true, state: "OPEN" })).toBe("draft");
	});
	it("maps terminal states", () => {
		expect(prVisualState({ isDraft: false, state: "MERGED" })).toBe("merged");
		expect(prVisualState({ isDraft: false, state: "CLOSED" })).toBe("closed");
		expect(prVisualState({ isDraft: false, state: "OPEN" })).toBe("open");
		expect(prVisualState({})).toBe("open");
	});
});

describe("branchToTitle", () => {
	it("turns branch names into title case", () => {
		expect(branchToTitle("feat/my-cool_branch")).toBe("Feat My Cool Branch");
		expect(branchToTitle("fix/login--bug")).toBe("Fix Login Bug");
	});
	it("strips the refs prefix and collapses whitespace", () => {
		expect(branchToTitle("refs/heads/chore/  bump__deps")).toBe("Chore Bump Deps");
	});
	it("leaves an already-clean name alone", () => {
		expect(branchToTitle("Release")).toBe("Release");
	});
});

import { describe, expect, it } from "bun:test";
import {
	buildPrStackMap,
	clampPrListWidth,
	computeMergeReadiness,
	formatPrsAsMarkdown,
	isItemUnread,
	matchesAudience,
	parseSavedViews,
	parseSeenMap,
	rangeKeysBetween,
} from "../src/plugins/pr-board/pr-board-helpers";

describe("pr-board helpers", () => {
	it("clamps resizable PR list column width within bounds", () => {
		expect(clampPrListWidth(100)).toBe(300);
		expect(clampPrListWidth(900)).toBe(560);
		expect(clampPrListWidth(420.4)).toBe(420);
		expect(clampPrListWidth(Number.NaN)).toBe(380);
	});

	it("tracks unread items based on updatedAt cursors", () => {
		const seen = parseSeenMap(JSON.stringify({ "r#1": "2026-12-01T00:00:00Z", bad: 42 }));
		expect(seen).toEqual({ "r#1": "2026-12-01T00:00:00Z" });
		expect(isItemUnread(seen, "r#1", "2026-12-01T00:00:00Z")).toBe(false);
		expect(isItemUnread(seen, "r#1", "2026-12-02T00:00:00Z")).toBe(true);
		expect(isItemUnread(seen, "r#2", "2026-12-01T00:00:00Z")).toBe(true);
		expect(isItemUnread(seen, "r#2", undefined)).toBe(false);
	});

	it("parses valid saved views and drops malformed rows", () => {
		const views = parseSavedViews(
			JSON.stringify([
				{ id: "v1", name: "  My bugs ", scope: "open", sort: "created", labelFilter: "bug", query: "fix" },
				{ id: "", name: "Bad" },
				null,
			]),
		);
		expect(views).toEqual([
			{ id: "v1", name: "My bugs", scope: "open", sort: "created", labelFilter: "bug", query: "fix" },
		]);
	});

	it("detects stacked PR dependencies without infinite loops on cycles", () => {
		const prs = [
			{ number: 1, title: "Base", state: "OPEN", headRefName: "feat/a", baseRefName: "main" },
			{ number: 2, title: "Child", state: "OPEN", headRefName: "feat/b", baseRefName: "feat/a" },
			{ number: 3, title: "Grandchild", state: "OPEN", headRefName: "feat/c", baseRefName: "feat/b" },
			{ number: 10, title: "Cycle A", state: "OPEN", headRefName: "cyc/a", baseRefName: "cyc/b" },
			{ number: 11, title: "Cycle B", state: "OPEN", headRefName: "cyc/b", baseRefName: "cyc/a" },
		];
		const map = buildPrStackMap(prs, p => `#${p.number}`);
		expect(map.get("#1")).toBeUndefined();
		expect(map.get("#2")).toMatchObject({ number: 1, key: "#1", depth: 1 });
		expect(map.get("#3")).toMatchObject({ number: 2, key: "#2", depth: 2 });
		expect(map.get("#10")?.number).toBe(11);
		expect(map.get("#11")?.number).toBe(10);
	});

	it("synthesizes merge readiness priority accurately", () => {
		expect(computeMergeReadiness({ state: "MERGED" }).labelKey).toBe("pr ready merged");
		expect(computeMergeReadiness({ state: "OPEN", isDraft: true }).labelKey).toBe("pr ready draft");
		expect(computeMergeReadiness({ state: "OPEN", mergeStateStatus: "CONFLICTING" }).labelKey).toBe(
			"pr ready conflicts",
		);
		expect(
			computeMergeReadiness({
				state: "OPEN",
				statusCheckRollup: [{ conclusion: "FAILURE" }],
				reviewDecision: "APPROVED",
			}).labelKey,
		).toBe("pr ready ci failing");
		expect(computeMergeReadiness({ state: "OPEN", reviewDecision: "CHANGES_REQUESTED" }).labelKey).toBe(
			"pr ready changes requested",
		);
		expect(computeMergeReadiness({ state: "OPEN", statusCheckRollup: [{ status: "IN_PROGRESS" }] }).labelKey).toBe(
			"pr ready ci pending",
		);
		expect(computeMergeReadiness({ state: "OPEN", reviewDecision: "REVIEW_REQUIRED" }).labelKey).toBe(
			"pr ready review required",
		);
		expect(computeMergeReadiness({ state: "OPEN", reviewDecision: "APPROVED" }).labelKey).toBe("pr ready mergeable");
	});

	it("formats markdown lists, range selection, and audience filtering", () => {
		expect(formatPrsAsMarkdown([{ number: 7, title: "Ship it", url: "https://github.com/o/r/pull/7" }])).toBe(
			"- [#7 Ship it](https://github.com/o/r/pull/7)",
		);
		const items = [{ k: "a" }, { k: "b" }, { k: "c" }, { k: "d" }];
		expect(rangeKeysBetween(items, x => x.k, "d", "b")).toEqual(["b", "c", "d"]);
		const isBot = (login?: string) => Boolean(login?.endsWith("[bot]"));
		expect(matchesAudience("musepibot[bot]", "bot", isBot)).toBe(true);
		expect(matchesAudience("musepibot[bot]", "human", isBot)).toBe(false);
		expect(matchesAudience("MuseLinn", "human", isBot)).toBe(true);
	});
});

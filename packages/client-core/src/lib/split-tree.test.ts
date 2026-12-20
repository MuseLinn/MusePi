import { describe, expect, test } from "bun:test";
import {
	clampSplitRatio,
	closePane,
	collectLeafPanes,
	countLeafPanes,
	createSinglePane,
	DEFAULT_SPLIT_RATIO,
	MAX_SPLIT_RATIO,
	MIN_SPLIT_RATIO,
	setSplitRatio,
	splitPane,
	updatePaneSession,
} from "./split-tree";

describe("split-tree", () => {
	test("creates a single leaf pane and refuses to close the last pane", () => {
		const root = createSinglePane("sess-1", "Main", "p1");
		expect(countLeafPanes(root)).toBe(1);
		expect(closePane(root, "p1")).toBe(root);
	});

	test("splits right and down recursively, then collapses siblings on close", () => {
		const root0 = createSinglePane("sess-1", "Main", "p1");
		const r1 = splitPane(root0, "p1", "row", "sess-2", "Second");
		expect(r1.newPaneId).not.toBeNull();
		expect(r1.root.kind).toBe("split");
		expect(countLeafPanes(r1.root)).toBe(2);

		const r2 = splitPane(r1.root, r1.newPaneId!, "col", "sess-3", "Third");
		expect(r2.newPaneId).not.toBeNull();
		expect(countLeafPanes(r2.root)).toBe(3);
		expect(collectLeafPanes(r2.root).map(p => p.sessionId)).toEqual(["sess-1", "sess-2", "sess-3"]);

		const collapsed = closePane(r2.root, r1.newPaneId!);
		expect(countLeafPanes(collapsed)).toBe(2);
		expect(collectLeafPanes(collapsed).map(p => p.sessionId)).toEqual(["sess-1", "sess-3"]);

		const backToSingle = closePane(collapsed, r2.newPaneId!);
		expect(backToSingle.kind).toBe("leaf");
		if (backToSingle.kind === "leaf") {
			expect(backToSingle.sessionId).toBe("sess-1");
		}
	});

	test("clamps split ratios safely and ignores unknown split ids", () => {
		const root0 = createSinglePane("sess-1", "Main", "p1");
		const { root } = splitPane(root0, "p1", "row", "sess-2", "Second");
		expect(root.kind).toBe("split");
		if (root.kind !== "split") return;

		expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
		expect(clampSplitRatio(0.01)).toBe(MIN_SPLIT_RATIO);
		expect(clampSplitRatio(0.99)).toBe(MAX_SPLIT_RATIO);

		const resized = setSplitRatio(root, root.id, 0.72);
		expect(resized.kind).toBe("split");
		if (resized.kind === "split") {
			expect(resized.ratio).toBe(0.72);
		}

		expect(setSplitRatio(root, "missing", 0.3)).toBe(root);
	});

	test("updates target leaf session immutably", () => {
		const root0 = createSinglePane("sess-1", "Main", "p1");
		const { root, newPaneId } = splitPane(root0, "p1", "row", "sess-2", "Second");
		const updated = updatePaneSession(root, newPaneId!, "sess-9", "Renamed");
		expect(collectLeafPanes(updated).map(p => [p.sessionId, p.label])).toEqual([
			["sess-1", "Main"],
			["sess-9", "Renamed"],
		]);
		expect(collectLeafPanes(root).map(p => p.sessionId)).toEqual(["sess-1", "sess-2"]);
	});
});

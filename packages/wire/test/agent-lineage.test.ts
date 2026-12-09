/**
 * The shared lineage projection.
 *
 * Both the TUI hub and the client rail draw this tree, so the tests here cover what the
 * two must agree on (parent-before-child, contiguous subtrees, depth, last-sibling) plus
 * the two ordering policies they deliberately differ on.
 */
import { describe, expect, test } from "bun:test";
import { type LineageRow, lineageContinuations, projectAgentTree, subtreeFirstOrder } from "@musepi/pi-wire";

const row = (id: string, over: Partial<LineageRow> = {}): LineageRow => ({
	id,
	status: "idle",
	lastActivity: 0,
	...over,
});

const ids = (rows: readonly LineageRow[]) => rows.map(r => r.id);

describe("projectAgentTree", () => {
	test("puts a parent before its children", () => {
		const tree = projectAgentTree([row("kid", { parentId: "root" }), row("root")]);

		expect(ids(tree.rows)).toEqual(["root", "kid"]);
		expect(tree.depthById.get("kid")).toBe(1);
		expect(tree.parentById.get("kid")).toBe("root");
	});

	test("keeps a subtree contiguous", () => {
		const tree = projectAgentTree([
			row("a", { parentId: "root" }),
			row("b", { parentId: "root" }),
			row("a1", { parentId: "a" }),
			row("root"),
		]);

		expect(ids(tree.rows)).toEqual(["root", "a", "a1", "b"]);
	});

	test("marks the last child of each group", () => {
		const tree = projectAgentTree([row("root"), row("a", { parentId: "root" }), row("b", { parentId: "root" })]);

		expect(tree.lastSiblingById.get("a")).toBe(false);
		expect(tree.lastSiblingById.get("b")).toBe(true);
	});

	test("shows an orphan as a root", () => {
		const tree = projectAgentTree([row("orphan", { parentId: "gone" })]);

		expect(ids(tree.rows)).toEqual(["orphan"]);
		expect(tree.depthById.get("orphan")).toBe(0);
	});

	test("survives a parent cycle", () => {
		const tree = projectAgentTree([row("x", { parentId: "y" }), row("y", { parentId: "x" })]);

		expect(ids(tree.rows).sort()).toEqual(["x", "y"]);
	});

	test("treats a self-parent as a root", () => {
		expect(ids(projectAgentTree([row("self", { parentId: "self" })]).rows)).toEqual(["self"]);
	});

	test("default order puts running first, then most recently active", () => {
		const tree = projectAgentTree([
			row("root"),
			row("idle-old", { parentId: "root", lastActivity: 10 }),
			row("run-old", { parentId: "root", status: "running", lastActivity: 5 }),
			row("idle-new", { parentId: "root", lastActivity: 99 }),
		]);

		expect(ids(tree.rows)).toEqual(["root", "run-old", "idle-new", "idle-old"]);
	});

	test("isRoot overrides parentId", () => {
		// The TUI hub treats "spawned by main" as a root because main is not in its roster.
		const tree = projectAgentTree([row("root"), row("byMain", { parentId: "root" })], {
			isRoot: r => r.id === "byMain",
		});

		// Both are roots now; root siblings fall to the default order, which ties on
		// recency here and then orders by id.
		expect(ids(tree.rows).sort()).toEqual(["byMain", "root"]);
		expect(tree.depthById.get("byMain")).toBe(0);
		expect(tree.parentById.has("byMain")).toBe(false);
	});
});

describe("subtreeFirstOrder", () => {
	test("a parent takes the position of an early child", () => {
		// This is the TUI's rule: the roster sorted Child first, so Parent must be drawn
		// at the top even though Parent's own row sorted last.
		const rows = [
			row("Child", { parentId: "Parent" }),
			row("Peer", { parentId: "Main" }),
			row("Parent", { parentId: "Main" }),
		];
		const tree = projectAgentTree(rows, {
			orderSiblings: subtreeFirstOrder,
			isRoot: r => r.parentId === "Main",
		});

		expect(ids(tree.rows)).toEqual(["Parent", "Child", "Peer"]);
	});

	test("falls back to own position when a subtree has no earlier row", () => {
		const rows = [row("a"), row("b")];
		const tree = projectAgentTree(rows, { orderSiblings: subtreeFirstOrder });

		expect(ids(tree.rows)).toEqual(["a", "b"]);
	});
});

describe("lineageContinuations", () => {
	test("continues a column while that ancestor has a later sibling", () => {
		const tree = projectAgentTree([
			row("root"),
			row("a", { parentId: "root" }),
			row("b", { parentId: "root" }),
			row("a1", { parentId: "a" }),
		]);

		// `continuations[0]` describes the depth-0 group, which draws no indent.
		expect(lineageContinuations("a1", tree.parentById, tree.lastSiblingById).slice(1)).toEqual([true]);
	});

	test("stops the column at the last parent", () => {
		const tree = projectAgentTree([row("root"), row("a", { parentId: "root" }), row("a1", { parentId: "a" })]);

		expect(lineageContinuations("a1", tree.parentById, tree.lastSiblingById).slice(1)).toEqual([false]);
	});

	test("returns nothing for a root and cannot loop on a cycle", () => {
		const tree = projectAgentTree([row("root")]);
		expect(lineageContinuations("root", tree.parentById, tree.lastSiblingById)).toEqual([]);

		// A hand-built cyclic map must not hang the renderer.
		const parentById = new Map([
			["a", "b"],
			["b", "a"],
		]);
		expect(lineageContinuations("a", parentById, new Map()).length).toBeLessThan(3);
	});
});

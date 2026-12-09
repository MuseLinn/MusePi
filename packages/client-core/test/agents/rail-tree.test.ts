import { describe, expect, test } from "bun:test";
import type { AgentSnapshot } from "@musepi/pi-wire";
import { buildAgentRail } from "../../src/components/agents/rail-tree";

function agent(id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot {
	return {
		id,
		displayName: id,
		kind: "sub",
		status: "idle",
		hasSessionFile: false,
		createdAt: 0,
		lastActivity: 0,
		...over,
	};
}

const ids = (rows: ReturnType<typeof buildAgentRail>) => rows.map(row => row.agent.id);

describe("agent rail lineage", () => {
	test("puts a parent before its children and indents each generation", () => {
		const rows = buildAgentRail([agent("kid", { parentId: "root" }), agent("root", { kind: "main" })]);

		// The child was listed first; the rail must still read parent-then-child.
		expect(ids(rows)).toEqual(["root", "kid"]);
		expect(rows.map(row => row.depth)).toEqual([0, 1]);
	});

	test("keeps a subtree contiguous instead of interleaving siblings", () => {
		// root -> [a, b]; a -> [a1, a2]. A flat roster would put b between a and a1.
		const rows = buildAgentRail([
			agent("a", { parentId: "root" }),
			agent("b", { parentId: "root" }),
			agent("a1", { parentId: "a" }),
			agent("a2", { parentId: "a" }),
			agent("root", { kind: "main" }),
		]);

		expect(ids(rows)).toEqual(["root", "a", "a1", "a2", "b"]);
		expect(rows.map(row => row.depth)).toEqual([0, 1, 2, 2, 1]);
	});

	test("marks the last child so the rail can draw an elbow", () => {
		const rows = buildAgentRail([
			agent("root", { kind: "main" }),
			agent("a", { parentId: "root" }),
			agent("b", { parentId: "root" }),
		]);

		expect(rows.map(row => [row.agent.id, row.lastSibling])).toEqual([
			["root", true],
			["a", false],
			["b", true],
		]);
	});

	test("continues an ancestor's rule only while that ancestor has later siblings", () => {
		// root -> [a, b]; a -> [a1]. Under a1, the "a" column must keep running
		// because b follows a; the root column itself never draws a rule (depth 0
		// has no indent), so the renderer reads `continuations.slice(1)`.
		const rows = buildAgentRail([
			agent("root", { kind: "main" }),
			agent("a", { parentId: "root" }),
			agent("b", { parentId: "root" }),
			agent("a1", { parentId: "a" }),
		]);
		const a1 = rows.find(row => row.agent.id === "a1");

		expect(a1?.continuations.slice(1)).toEqual([true]);

		// The last child of the last parent draws an elbow, not a continuing rule.
		const rows2 = buildAgentRail([
			agent("root", { kind: "main" }),
			agent("a", { parentId: "root" }),
			agent("a1", { parentId: "a" }),
		]);
		expect(rows2.find(row => row.agent.id === "a1")?.continuations.slice(1)).toEqual([false]);
	});

	test("orders siblings running-first, then most recently active", () => {
		const rows = buildAgentRail([
			agent("root", { kind: "main" }),
			agent("idle-old", { parentId: "root", status: "idle", lastActivity: 10 }),
			agent("run-old", { parentId: "root", status: "running", lastActivity: 5 }),
			agent("idle-new", { parentId: "root", status: "idle", lastActivity: 99 }),
		]);

		expect(ids(rows)).toEqual(["root", "run-old", "idle-new", "idle-old"]);
	});

	test("shows an orphan as a root instead of dropping it", () => {
		// A persisted row can outlive the parent that spawned it; hiding it would
		// make a live agent invisible in the rail.
		const rows = buildAgentRail([agent("orphan", { parentId: "gone" })]);

		expect(ids(rows)).toEqual(["orphan"]);
		expect(rows[0]?.depth).toBe(0);
	});

	test("survives a persisted parent cycle without recursing forever", () => {
		// Corrupt lineage must not hang the rail; both rows still appear.
		const rows = buildAgentRail([agent("x", { parentId: "y" }), agent("y", { parentId: "x" })]);

		expect(ids(rows).sort()).toEqual(["x", "y"]);
	});

	test("treats a self-parent as a root", () => {
		const rows = buildAgentRail([agent("self", { parentId: "self" })]);

		expect(ids(rows)).toEqual(["self"]);
	});
});

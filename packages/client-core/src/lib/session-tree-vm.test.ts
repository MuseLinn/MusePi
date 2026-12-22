import { describe, expect, it } from "bun:test";
import { buildSessionTreeViewModel, revertPathEntryIds } from "./session-tree-vm";

function msg(id: string, parentId: string | null, role: "user" | "assistant", text: string) {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-12-23T00:00:00Z",
		message: { role, content: [{ type: "text", text }] },
	};
}

describe("buildSessionTreeViewModel", () => {
	it("walks non-message ancestors cleanly, detects branch points, and isolates sibling branches on revert", () => {
		const entries = [
			msg("u1", null, "user", "first"),
			{ type: "thinking_level_change", id: "meta1", parentId: "u1", timestamp: "2026-12-23T00:00:01Z" },
			msg("a1", "meta1", "assistant", "reply 1"),
			// Branch A (active leaf: a2)
			msg("u2a", "a1", "user", "branch A"),
			msg("a2a", "u2a", "assistant", "reply A"),
			// Branch B (sibling — must NOT enter active path or revert set!)
			msg("u2b", "a1", "user", "branch B"),
			msg("a2b", "u2b", "assistant", "reply B"),
		];

		const vm = buildSessionTreeViewModel(entries, "a2a");
		expect(vm.roots).toHaveLength(1);
		expect(vm.branchPointIds.has("a1")).toBe(true);
		expect(vm.revertableTurnIds).toEqual(["u1", "u2a"]);
		expect(vm.activePathIds.has("meta1")).toBe(true);
		expect(vm.activePathIds.has("u2b")).toBe(false);

		expect([...revertPathEntryIds(vm, "u2a")]).toEqual(["a2a", "u2a"]);
		// Sibling node is strictly excluded.
		expect(revertPathEntryIds(vm, "u2b").size).toBe(0);
	});

	it("terminates cleanly on cyclic parent links", () => {
		const entries = [
			msg("x", "y", "user", "cycle 1"),
			msg("y", "x", "assistant", "cycle 2"),
		];
		const vm = buildSessionTreeViewModel(entries, "y");
		expect(vm.activePathIds.size).toBe(2);
		expect(vm.revertableTurnIds).toEqual(["x"]);
	});
});

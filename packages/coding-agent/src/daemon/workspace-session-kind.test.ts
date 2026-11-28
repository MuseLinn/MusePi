import { describe, expect, it } from "bun:test";
import { workspaceKindOf } from "./workspace-session-kind";

describe("workspace session card kind", () => {
	it("carries the recorded kind", () => {
		expect(workspaceKindOf({ kind: "bot", owner: { kind: "bot", id: "marvin" } })).toEqual({
			kind: "bot",
			owner: { kind: "bot", id: "marvin" },
		});
	});

	it("leaves a legacy row without an owner", () => {
		expect(workspaceKindOf({ kind: "coding", owner: null })).toEqual({ kind: "coding", owner: undefined });
	});
});

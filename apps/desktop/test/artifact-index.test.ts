import { describe, expect, it } from "bun:test";
import { sessionArtifactFiles } from "@musepi/client-core/src/lib/artifact-index";
import type { SessionEntry } from "@musepi/pi-wire";

function assistantEntry(id: string, calls: Array<{ id: string; name: string; arguments: unknown }>): SessionEntry {
	return {
		type: "message",
		id,
		timestamp: "2026-12-12T00:00:00.000Z",
		message: {
			role: "assistant",
			content: calls.map(c => ({ type: "toolCall", id: c.id, name: c.name, arguments: c.arguments })),
		},
	} as unknown as SessionEntry;
}

function resultEntry(toolCallId: string, details?: unknown): SessionEntry {
	return {
		type: "message",
		id: `r-${toolCallId}`,
		timestamp: "2026-12-12T00:00:01.000Z",
		message: { role: "toolResult", toolCallId, isError: false, details, content: [] },
	} as unknown as SessionEntry;
}

describe("sessionArtifactFiles", () => {
	it("aggregates the session newest-first, last write wins per path", () => {
		const entries: SessionEntry[] = [
			assistantEntry("a1", [
				{ id: "c1", name: "write", arguments: { path: "src/old.ts" } },
				{ id: "c2", name: "write", arguments: { path: "src/shared.ts" } },
			]),
			resultEntry("c1"),
			resultEntry("c2"),
			{
				type: "message",
				id: "u2",
				timestamp: "2026-12-12T00:01:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "again" }] },
			} as unknown as SessionEntry,
			assistantEntry("a2", [
				{
					id: "c3",
					name: "edit",
					arguments: {
						path: "src/shared.ts",
						content: "[src/shared.ts]\nreplace 1 old\nwith:\nnew\n",
					},
				},
				{ id: "c4", name: "write", arguments: { path: "src/new.ts" } },
			]),
			resultEntry("c3", { path: "src/shared.ts", diff: "@@\n+one\n+two\n-three\n" }),
			resultEntry("c4"),
		];

		const files = sessionArtifactFiles(entries);
		// Newest turn first; shared.ts appears once, carrying the LAST turn's
		// diff stats — the transcript cards' final-state rule at session scope.
		expect(files.map(f => f.path)).toEqual(["src/shared.ts", "src/new.ts", "src/old.ts"]);
		expect(files[0]).toEqual({ path: "src/shared.ts", added: 2, removed: 1, hasDiff: true });
		expect(files[1]?.hasDiff).toBe(false);
	});

	it("excludes internal-scheme and temp paths", () => {
		const entries: SessionEntry[] = [
			assistantEntry("a1", [
				{ id: "c1", name: "write", arguments: { path: "skill://demo/SKILL.md" } },
				{ id: "c2", name: "write", arguments: { path: "/tmp/scratch.ts" } },
				{ id: "c3", name: "write", arguments: { path: "real/out.ts" } },
			]),
			resultEntry("c1"),
			resultEntry("c2"),
			resultEntry("c3"),
		];
		expect(sessionArtifactFiles(entries).map(f => f.path)).toEqual(["real/out.ts"]);
	});
});

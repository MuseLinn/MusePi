import { describe, expect, it } from "bun:test";
import { computeRevertPlan, type TurnFileSnapshot, type TurnSnapshot } from "../../src/daemon/changes-snapshot";

function makeFile(
	path: string,
	original: string | null,
	modified: string | null,
	flags?: Partial<Pick<TurnFileSnapshot, "binary" | "oversized">>,
): TurnFileSnapshot {
	return {
		path,
		display: path,
		added: 1,
		deleted: 0,
		binary: flags?.binary ?? false,
		oversized: flags?.oversized ?? false,
		original,
		modified,
	};
}

function makeSnap(seq: number, turnEntryId: string | undefined, files: TurnFileSnapshot[]): TurnSnapshot {
	return {
		seq,
		...(turnEntryId ? { turnEntryId } : {}),
		startedAt: seq * 1000,
		endedAt: seq * 1000 + 500,
		cwd: "/repo",
		files,
	};
}

describe("computeRevertPlan (tree-linked snapshots)", () => {
	it("merges earliest pre-image and latest post-image along the active path only", () => {
		const snaps: TurnSnapshot[] = [
			makeSnap(1, "entry-a1", [makeFile("/repo/a.ts", "v0", "v1")]),
			// Sibling branch touched the same file — MUST be ignored!
			makeSnap(2, "entry-sibling", [
				makeFile("/repo/a.ts", "v1", "v-sibling"),
				makeFile("/repo/sib.ts", null, "sib"),
			]),
			makeSnap(3, "entry-a2", [makeFile("/repo/a.ts", "v1", "v2")]),
		];
		const live = new Map<string, string | null>([["/repo/a.ts", "v2"]]);
		const plan = computeRevertPlan(
			snaps,
			new Set(["entry-a1", "entry-a2"]),
			(_snap, file) => ({ original: file.original, modified: file.modified }),
			p => live.get(p) ?? null,
		);

		expect(plan).toEqual([
			{
				path: "/repo/a.ts",
				display: "/repo/a.ts",
				action: "restore",
				targetContent: "v0",
				expectedCurrent: "v2",
				conflict: false,
				unsafe: false,
			},
		]);
	});

	it("classifies delete, recreate, external conflicts, and unsafe binary/oversized files", () => {
		const snaps: TurnSnapshot[] = [
			makeSnap(1, "t1", [
				makeFile("/repo/created.ts", null, "new content"),
				makeFile("/repo/deleted.ts", "old content", null),
				makeFile("/repo/edited.ts", "base", "agent-edit"),
				makeFile("/repo/img.png", null, null, { binary: true }),
			]),
		];
		const live = new Map<string, string | null>([
			["/repo/created.ts", "new content"],
			["/repo/deleted.ts", null],
			["/repo/edited.ts", "user-edited-after-turn"],
			["/repo/img.png", null],
		]);
		const plan = computeRevertPlan(
			snaps,
			new Set(["t1"]),
			(_snap, file) => ({ original: file.original, modified: file.modified }),
			p => live.get(p) ?? null,
		);

		const byPath = new Map(plan.map(p => [p.path, p]));
		expect(byPath.get("/repo/created.ts")).toMatchObject({ action: "delete", conflict: false, targetContent: null });
		expect(byPath.get("/repo/deleted.ts")).toMatchObject({
			action: "recreate",
			conflict: false,
			targetContent: "old content",
		});
		expect(byPath.get("/repo/edited.ts")).toMatchObject({
			action: "restore",
			conflict: true,
			expectedCurrent: "agent-edit",
			targetContent: "base",
		});
		expect(byPath.get("/repo/img.png")).toMatchObject({ unsafe: true, conflict: false });
	});
});

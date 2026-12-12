import { describe, expect, it } from "bun:test";
import { parseNumstat, TurnChangeRecorder } from "../src/daemon/changes-snapshot";

/**
 * TurnChangeRecorder contract: pre-images are first-touch-wins, unchanged
 * files drop out at finalize, oversized files keep no texts, and the turn
 * list is capped. The numstat fn is injected so counts are deterministic;
 * the real git-backed default is exercised only through parseNumstat here.
 */

const fakeNumstat = async (files: { display: string; original: string | null; modified: string | null }[]) =>
	new Map(
		files.map(f => [
			f.display,
			{
				added: f.modified === null ? 0 : 1,
				deleted: f.original === null ? 0 : 1,
				binary: false,
			},
		]),
	);

describe("parseNumstat", () => {
	it("parses added/deleted/binary rows", () => {
		const parsed = parseNumstat("3\t1\tsrc/a.ts\n-\t-\timg/logo.png\n0\t0\tdocs/readme.md\n");
		expect(parsed.get("src/a.ts")).toEqual({ added: 3, deleted: 1, binary: false });
		expect(parsed.get("img/logo.png")).toEqual({ added: 0, deleted: 0, binary: true });
		expect(parsed.get("docs/readme.md")).toEqual({ added: 0, deleted: 0, binary: false });
	});
});

describe("TurnChangeRecorder", () => {
	it("keeps first-touch pre-images and drops unchanged files at finalize", async () => {
		const recorder = new TurnChangeRecorder(fakeNumstat);
		recorder.begin("/repo");
		recorder.notePreImage("/repo/src/a.ts", "before");
		recorder.notePreImage("/repo/src/a.ts", "before-again"); // first wins
		recorder.notePreImage("/repo/src/same.ts", "same");
		recorder.notePreImage("/repo/src/new.ts", null);

		const snapshot = await recorder.finalize(async absPath => {
			if (absPath.endsWith("a.ts")) return "after";
			if (absPath.endsWith("same.ts")) return "same";
			if (absPath.endsWith("new.ts")) return "created";
			return null;
		});

		expect(snapshot).not.toBeNull();
		expect(snapshot?.files.map(f => f.display)).toEqual(["src/a.ts", "src/new.ts"]);
		const a = snapshot?.files[0];
		expect(a?.original).toBe("before");
		expect(a?.modified).toBe("after");
		expect(a?.added).toBe(1);
		expect(recorder.summaries()).toHaveLength(1);
		expect(recorder.getFile(snapshot!.seq, "src/a.ts")?.modified).toBe("after");
	});

	it("marks oversized captures and strips their texts", async () => {
		const recorder = new TurnChangeRecorder(fakeNumstat);
		recorder.begin("/repo");
		recorder.notePreImage("/repo/big.bin", null, true);
		const snapshot = await recorder.finalize(async () => "x".repeat(10));
		const file = snapshot?.files[0];
		expect(file?.oversized).toBe(true);
		expect(file?.original).toBeNull();
		expect(file?.modified).toBeNull();
	});

	it("a second begin abandons the unfinished turn; finalize without begin is null", async () => {
		const recorder = new TurnChangeRecorder(fakeNumstat);
		expect(await recorder.finalize(async () => null)).toBeNull();
		recorder.begin("/repo");
		recorder.notePreImage("/repo/a.ts", "one");
		recorder.begin("/repo");
		recorder.notePreImage("/repo/b.ts", "two");
		const snapshot = await recorder.finalize(async absPath => (absPath.endsWith("b.ts") ? "changed" : "one"));
		expect(snapshot?.files.map(f => f.display)).toEqual(["b.ts"]);
	});

	it("caps retained turns at 20, oldest first out", async () => {
		const recorder = new TurnChangeRecorder(fakeNumstat);
		for (let i = 0; i < 25; i += 1) {
			recorder.begin("/repo");
			recorder.notePreImage("/repo/a.ts", `v${i}`);
			await recorder.finalize(async () => "changed");
		}
		const summaries = recorder.summaries();
		expect(summaries).toHaveLength(20);
		expect(summaries[0]?.files[0]?.path).toBe("/repo/a.ts");
	});
});

import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseNumstat, type TreeCapture, TurnChangeRecorder } from "../src/daemon/changes-snapshot";

/**
 * TurnChangeRecorder contract: pre-images are first-touch-wins, unchanged
 * files drop out at finalize, oversized files keep no texts, the turn list
 * is capped, whole-tree diffs supplement tool capture (tool wins), and
 * turns persist to the sidecar across recorder instances. Numstat/tree
 * fns are injected so everything is deterministic; the real git-backed
 * defaults are exercised only through parseNumstat here.
 */

const noTree = async (): Promise<TreeCapture | null> => null;
const fastRecorder = (extra: { persistPath?: string } = {}): TurnChangeRecorder =>
	new TurnChangeRecorder({ numstat: fakeNumstat, captureTree: noTree, ...extra });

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
		const recorder = fastRecorder();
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
		const recorder = fastRecorder();
		recorder.begin("/repo");
		recorder.notePreImage("/repo/big.bin", null, true);
		const snapshot = await recorder.finalize(async () => "x".repeat(10));
		const file = snapshot?.files[0];
		expect(file?.oversized).toBe(true);
		expect(file?.original).toBeNull();
		expect(file?.modified).toBeNull();
	});

	it("a second begin abandons the unfinished turn; finalize without begin is null", async () => {
		const recorder = fastRecorder();
		expect(await recorder.finalize(async () => null)).toBeNull();
		recorder.begin("/repo");
		recorder.notePreImage("/repo/a.ts", "one");
		recorder.begin("/repo");
		recorder.notePreImage("/repo/b.ts", "two");
		const snapshot = await recorder.finalize(async absPath => (absPath.endsWith("b.ts") ? "changed" : "one"));
		expect(snapshot?.files.map(f => f.display)).toEqual(["b.ts"]);
	});

	it("merges whole-tree diffs for non-tool changes; tool capture wins overlaps", async () => {
		const startCapture: TreeCapture = { sha: "a", untracked: new Map(), oversized: new Set() };
		const endCapture: TreeCapture = { sha: "b", untracked: new Map(), oversized: new Set() };
		let captures = 0;
		const recorder = new TurnChangeRecorder({
			numstat: fakeNumstat,
			captureTree: async () => (++captures === 1 ? startCapture : endCapture),
			treeDiff: async () => [
				{ path: "/repo/shell.txt", original: "s0", modified: "s1", oversized: false },
				{ path: "/repo/src/a.ts", original: "tree-wrong", modified: "tree-modified", oversized: false },
			],
		});
		recorder.begin("/repo");
		recorder.notePreImage("/repo/src/a.ts", "before");
		const snapshot = await recorder.finalize(async () => "after");

		expect(snapshot?.files.map(f => f.display)).toEqual(["src/a.ts", "shell.txt"]);
		expect(snapshot?.files[0]?.original).toBe("before");
		expect(snapshot?.files[1]?.original).toBe("s0");
		expect(snapshot?.files[1]?.modified).toBe("s1");
	});

	it("a tree-only turn (no tool touches) still records a snapshot", async () => {
		const recorder = new TurnChangeRecorder({
			numstat: fakeNumstat,
			captureTree: async () => ({ sha: "x", untracked: new Map(), oversized: new Set() }),
			treeDiff: async () => [{ path: "/repo/only.txt", original: null, modified: "made", oversized: false }],
		});
		recorder.begin("/repo");
		const snapshot = await recorder.finalize(async () => null);
		expect(snapshot?.files.map(f => f.display)).toEqual(["only.txt"]);
	});

	it("persists turns to the sidecar and reloads them in a new recorder", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-turnsnap-"));
		const persistPath = path.join(dir, "s1.turnchanges.jsonl");
		try {
			const first = fastRecorder({ persistPath });
			first.begin("/repo");
			first.notePreImage("/repo/a.ts", "v1");
			const snap = await first.finalize(async () => "v2");
			expect(snap).not.toBeNull();

			// Save is fire-and-forget; poll briefly for the write to land.
			for (let i = 0; i < 50 && !fs.existsSync(persistPath); i += 1) {
				await new Promise(r => setTimeout(r, 10));
			}
			expect(fs.readFileSync(persistPath, "utf8")).toContain('"seq":1');

			const second = fastRecorder({ persistPath });
			expect(second.summaries()).toHaveLength(1);
			expect(second.getFile(1, "a.ts")?.modified).toBe("v2");

			// Seq continues after reload instead of colliding with history.
			second.begin("/repo");
			second.notePreImage("/repo/a.ts", "v2");
			const next = await second.finalize(async () => "v3");
			expect(next?.seq).toBe(2);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("serializes finalizes: a slow first turn cannot be overtaken by the next", async () => {
		const recorder = fastRecorder();
		recorder.begin("/repo");
		recorder.notePreImage("/repo/a.ts", "v1");
		const slow = recorder.finalize(async () => {
			await new Promise(r => setTimeout(r, 40));
			return "v2";
		});
		recorder.begin("/repo");
		recorder.notePreImage("/repo/a.ts", "v2");
		const fast = recorder.finalize(async () => "v3");
		const [first, second] = await Promise.all([slow, fast]);
		expect(first?.seq).toBe(1);
		expect(second?.seq).toBe(2);
		// Append order follows turn order, not completion order.
		expect(recorder.summaries().map(t => t.seq)).toEqual([1, 2]);
	});

	it("displays repo files above the turn cwd with ../ and outside files absolute", async () => {
		const capture: TreeCapture = { sha: "x", root: "/repo", untracked: new Map(), oversized: new Set() };
		const recorder = new TurnChangeRecorder({
			numstat: fakeNumstat,
			captureTree: async () => capture,
			treeDiff: async () => [],
		});
		recorder.begin("/repo/sub");
		recorder.notePreImage("/repo/top.ts", "a");
		recorder.notePreImage("/repo/sub/in.ts", "a");
		recorder.notePreImage("/elsewhere/out.ts", "a");
		const snapshot = await recorder.finalize(async () => "b");
		const byDisplay = new Map(snapshot?.files.map(f => [f.display, f]));
		expect(byDisplay.has("../top.ts")).toBe(true);
		expect(byDisplay.has("in.ts")).toBe(true);
		const outside = [...byDisplay.keys()].find(d => d.endsWith("out.ts"));
		expect(outside?.startsWith("..")).toBe(false);
		expect(outside).toContain("elsewhere");
	});

	it("real git: records shell-only changes from a subdirectory cwd", async () => {
		const { execFileSync } = await import("node:child_process");
		const git = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" });
		const base = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-turnsnap-git-"));
		try {
			git(base, ["init", "-q"]);
			git(base, ["config", "user.email", "t@t"]);
			git(base, ["config", "user.name", "t"]);
			fs.writeFileSync(path.join(base, "tracked.txt"), "one\n");
			fs.mkdirSync(path.join(base, "sub"));
			git(base, ["add", "."]);
			git(base, ["commit", "-q", "-m", "init"]);

			const persistPath = path.join(base, "sidecar.jsonl");
			const recorder = new TurnChangeRecorder({ numstat: fakeNumstat, persistPath });
			recorder.begin(path.join(base, "sub"));
			// Let the async turn-start tree capture land first — in a real turn
			// the model's think time covers this window; here writes are sync.
			await new Promise(r => setTimeout(r, 600));
			// Shell-only changes during the turn: tracked modify + new untracked.
			fs.writeFileSync(path.join(base, "tracked.txt"), "one\ntwo\n");
			fs.writeFileSync(path.join(base, "created.txt"), "fresh\n");

			const snapshot = await recorder.finalize(async () => null);
			expect(snapshot).not.toBeNull();
			const displays = snapshot?.files.map(f => f.display) ?? [];
			expect(displays).toHaveLength(2);
			const tracked = snapshot?.files.find(f => f.display.endsWith("tracked.txt"));
			const created = snapshot?.files.find(f => f.display.endsWith("created.txt"));
			expect(created?.original).toBeNull();
			// Repo-backed turns object-store their texts as git blobs: the
			// retained record carries shas, not inline text.
			expect(tracked?.original).toBeNull();
			expect(tracked?.originalSha).toMatch(/^[0-9a-f]{40,64}$/);
			expect(tracked?.modifiedSha).toMatch(/^[0-9a-f]{40,64}$/);
			expect(created?.modified).toBeNull();
			expect(created?.modifiedSha).toMatch(/^[0-9a-f]{40,64}$/);

			// Resolved on demand from the object store…
			const seq = snapshot!.seq;
			const resolved = await recorder.resolveFileTexts(seq, tracked!.display);
			expect(resolved?.original).toBe("one\n");
			expect(resolved?.modified).toBe("one\ntwo\n");

			// …and after a sidecar reload in a fresh recorder (blobs live in
			// the repo, so they survive the daemon-side instance).
			for (let i = 0; i < 50 && !fs.existsSync(persistPath); i += 1) {
				await new Promise(r => setTimeout(r, 10));
			}
			const reloaded = new TurnChangeRecorder({ numstat: fakeNumstat, persistPath });
			const again = await reloaded.resolveFileTexts(seq, tracked!.display);
			expect(again?.original).toBe("one\n");
			expect(again?.modified).toBe("one\ntwo\n");
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});

	it("pre-read post-images win over the lazy reader (attribution freeze)", async () => {
		const recorder = fastRecorder();
		recorder.begin("/repo");
		recorder.notePreImage("/repo/a.ts", "v1");
		const [key] = recorder.pendingPaths();
		expect(key).toBeTruthy();
		const preRead = new Map<string, string | null>([[key!, "v2-turn-end"]]);
		const snapshot = await recorder.finalize(async () => "v3-next-turn", preRead);
		expect(snapshot?.files[0]?.modified).toBe("v2-turn-end");
	});

	it("queueEndCapture supplies the end capture finalize diffs against", async () => {
		const startCapture: TreeCapture = { sha: "start", untracked: new Map(), oversized: new Set() };
		const endCapture: TreeCapture = { sha: "end", untracked: new Map(), oversized: new Set() };
		let captures = 0;
		const seen: { end: TreeCapture | null } = { end: null };
		const recorder = new TurnChangeRecorder({
			numstat: fakeNumstat,
			captureTree: async () => (++captures === 1 ? startCapture : endCapture),
			treeDiff: async (_cwd, _start, end) => {
				seen.end = end;
				return [{ path: "/repo/only.txt", original: "a", modified: "b", oversized: false }];
			},
		});
		recorder.begin("/repo");
		recorder.queueEndCapture();
		recorder.queueEndCapture(); // idempotent
		const snapshot = await recorder.finalize(async () => null);
		expect(snapshot?.files).toHaveLength(1);
		expect(seen.end?.sha).toBe("end");
		expect(captures).toBe(2);
	});

	it("caps retained turns at 20, oldest first out", async () => {
		const recorder = fastRecorder();
		for (let i = 0; i < 25; i += 1) {
			recorder.begin("/repo");
			recorder.notePreImage("/repo/a.ts", `v${i}`);
			await recorder.finalize(async () => "changed");
		}
		const summaries = recorder.summaries();
		expect(summaries).toHaveLength(20);
		// Path is canonicalized (realpath form); compare separator-insensitively.
		expect(summaries[0]?.files[0]?.path.replaceAll("\\", "/")).toMatch(/\/a\.ts$/);
	});
});

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gitCaptureTree, gitTreeDiff } from "../src/daemon/changes-snapshot";
import { parseCatFileBatch } from "../src/daemon/git-cat-file-batch";
import { runGitReadBytes } from "../src/daemon/git-runner";

describe("parseCatFileBatch", () => {
	test("reads sized blobs and missing records in order", () => {
		const encoder = new TextEncoder();
		const stdout = encoder.encode("abc blob 5\nhello\nHEAD:gone missing\ndef blob 2\nok\n");
		expect(parseCatFileBatch(stdout, 3)).toEqual([
			{ text: "hello", size: 5, missing: false },
			{ text: null, size: 0, missing: true },
			{ text: "ok", size: 2, missing: false },
		]);
	});
});

describe("turn tree diff batch read", () => {
	test("reads every changed blob through one cat-file batch per revision", async () => {
		const repo = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-batch-diff-"));
		const git = (args: string[]): void => {
			const res = Bun.spawnSync({ cmd: ["git", ...args], cwd: repo, stdout: "pipe", stderr: "pipe" });
			if (res.exitCode !== 0) throw new Error(res.stderr.toString());
		};
		git(["init", "-q", "-b", "main"]);
		git(["config", "user.email", "t@t"]);
		git(["config", "user.name", "t"]);
		for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(repo, `f${i}.txt`), `before-${i}\n`);
		git(["add", "."]);
		git(["commit", "-q", "-m", "base"]);

		const start = await gitCaptureTree(repo);
		expect(start).not.toBeNull();
		for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(repo, `f${i}.txt`), `after-${i}\n`);
		const end = await gitCaptureTree(repo);
		expect(end).not.toBeNull();
		const diff = await gitTreeDiff(repo, start!, end!);
		expect(diff.length).toBe(12);
		expect(diff.find(file => file.path.endsWith("f3.txt"))?.original).toBe("before-3\n");
		expect(diff.find(file => file.path.endsWith("f3.txt"))?.modified).toBe("after-3\n");

		const batch = await runGitReadBytes(repo, ["cat-file", "--batch"], `${end!.sha}:f0.txt\n`);
		expect(batch.exitCode).toBe(0);
		expect(parseCatFileBatch(batch.stdout, 1)[0]?.text).toBe("after-0\n");
	});
});

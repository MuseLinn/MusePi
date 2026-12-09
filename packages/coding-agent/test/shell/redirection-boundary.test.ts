/**
 * Known boundary: a shell REDIRECTION does not pass through the launch prefix.
 *
 * `launch_override` is consulted only while composing an external command's spawn
 * (`crates/vendor/brush-core/src/commands.rs:195`). A redirection opens its file in-process
 * (`crates/vendor/brush-core/src/shell/fs.rs:185`), under the harness's own token, so the
 * runner prefix cannot reach it — and the ACL backend restricts by process token, not by
 * path, so an in-process write is unrestricted.
 *
 * **These tests assert the CURRENT behaviour, not the desired one.** They exist so the gap
 * is measured rather than assumed, and so that closing it is noticed: the day the open path
 * gains a hook, the first test fails and whoever fixed it must invert it.
 *
 * The control below is what makes the first test meaningful. With a bogus runner the
 * external command exits 127 — so the prefix IS applied where it is supposed to be, and the
 * write in the first test is not passing merely because the prefix is broken everywhere.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Shell } from "@musepi/pi-natives";

/** A runner that cannot exist: if it is consulted, the operation fails. */
const BOGUS_RUNNER = "definitely-not-a-real-runner-xyz";
const onWindows = process.platform === "win32";

describe("redirection boundary", () => {
	test("a redirection writes even under a runner that cannot exist", async () => {
		const dir = mkdtempSync(join(tmpdir(), "redirect-boundary-"));
		const target = join(dir, "out.txt");
		const shell = new Shell();
		try {
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			// `echo` is a builtin (no spawn); `>` opens the file in-process.
			await shell.run({ command: `echo hello > "${target.replaceAll("\\", "/")}"`, cwd: dir });

			// Bypassed the runner — the harness process wrote with its own token.
			expect(existsSync(target)).toBe(true);
			expect(readFileSync(target, "utf8").trim()).toBe("hello");
		} finally {
			await shell.abort().catch(() => undefined);
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("control: an external command under the same runner does fail", async () => {
		const shell = new Shell();
		try {
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			const result = await shell.run({
				command: onWindows ? "cmd.exe /c ver" : "/bin/echo hello",
				cwd: process.cwd(),
			});
			// 127 = the runner could not be found, i.e. the prefix WAS consulted.
			expect(result.exitCode).not.toBe(0);
		} finally {
			await shell.abort().catch(() => undefined);
		}
	});
});

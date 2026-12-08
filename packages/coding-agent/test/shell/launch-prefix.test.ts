/**
 * `bash` pushes the confinement prefix before every command, and a level change reaches the
 * next command without rebuilding anything.
 *
 * These assert the wiring, not the kernel: whether `bwrap`/ACL actually blocks a write is
 * proven by `@musepi/sandbox-windows-acl`'s own tests. What can silently break here is the
 * prefix never being consulted, or being set once and going stale — and both look exactly
 * like a working feature until someone checks.
 *
 * **The commands must be EXTERNAL.** `echo` is a shell builtin here, so it never spawns and
 * the prefix is never consulted — which is how a first version of these tests "passed" while
 * proving nothing.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Shell } from "@musepi/pi-natives";

const onWindows = process.platform === "win32";

/** A command the shell must spawn a process for — the only kind the prefix can affect. */
const EXTERNAL = onWindows ? "cmd.exe /c ver" : "/bin/echo hello";
/** A runner that cannot exist: if it is consulted, the spawn fails. */
const BOGUS_RUNNER = "definitely-not-a-real-runner-xyz";

describe("the shell's launch prefix", () => {
	test("defaults to empty, so a plain shell runs commands normally", async () => {
		const shell = new Shell();
		try {
			const result = await shell.run({ command: EXTERNAL, cwd: process.cwd() });
			expect(result.exitCode).toBe(0);
		} finally {
			await shell.abort().catch(() => undefined);
		}
	});

	test("a prefix set later is consulted by the very next external command", async () => {
		// The property that matters for a level change: no rebuild, and the next command sees
		// the new value. A runner that does not exist makes the spawn fail, which is the proof
		// the prefix was consulted rather than ignored.
		const shell = new Shell();
		try {
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			const result = await shell.run({ command: EXTERNAL, cwd: process.cwd() });
			expect(result.exitCode).not.toBe(0);
		} finally {
			await shell.abort().catch(() => undefined);
		}
	});

	test("clearing the prefix restores plain execution", async () => {
		// The other half of a level change: going back to unconfined must also take effect
		// without touching the session.
		const shell = new Shell();
		try {
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			const blocked = await shell.run({ command: EXTERNAL, cwd: process.cwd() });
			expect(blocked.exitCode).not.toBe(0);

			shell.setLaunchPrefix([]);
			const restored = await shell.run({ command: EXTERNAL, cwd: process.cwd() });
			expect(restored.exitCode).toBe(0);
		} finally {
			await shell.abort().catch(() => undefined);
		}
	});

	test("a builtin is unaffected, because it never spawns", async () => {
		// Documents the boundary of the mechanism rather than testing the kernel: `echo` runs
		// inside the interpreter, so no prefix can reach it. A test asserting otherwise would
		// have to be satisfied by something that does not actually happen.
		const shell = new Shell();
		try {
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			const result = await shell.run({ command: "echo hello", cwd: process.cwd() });
			expect(result.exitCode).toBe(0);
		} finally {
			await shell.abort().catch(() => undefined);
		}
	});

	test("cwd survives a prefix change", async () => {
		// The reason this design exists: a level change must not cost the session's state.
		const dir = mkdtempSync(join(tmpdir(), "prefix-cwd-"));
		const shell = new Shell();
		try {
			await shell.run({
				command: `cd "${dir.replaceAll("\\", "/")}"`,
				cwd: process.cwd(),
			});
			// Change the level twice; the shell must not be rebuilt.
			shell.setLaunchPrefix([BOGUS_RUNNER]);
			shell.setLaunchPrefix([]);
			// No \`cwd\` argument: passing one re-anchors the shell, which is the documented
			// behaviour of `run` and would mask whether the session survived.
			const after = await shell.run({ command: onWindows ? "cd" : "pwd" });
			// The shell is still in the directory it was moved to — nothing was rebuilt.
			expect(after.workingDir?.replaceAll("\\\\", "/").toLowerCase()).toContain(
				dir.replaceAll("\\\\", "/").toLowerCase().split("/").pop()!,
			);
		} finally {
			await shell.abort().catch(() => undefined);
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

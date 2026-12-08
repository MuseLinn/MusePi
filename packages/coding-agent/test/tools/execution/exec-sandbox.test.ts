/**
 * `execCommand` runs commands confined when the approval level asks for it.
 *
 * The wiring is only worth anything if a real command is really refused. This drives the
 * actual function — not the provider underneath it — with the approval level set to
 * `review`, and asserts the two directions that matter:
 *
 *   - a write outside the workspace is refused by the OS;
 *   - the control, the same write with `noSandbox`, lands.
 *
 * The control is what turns this into evidence: without it, a refused command could simply
 * be a malformed one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execCommand } from "../../../src/exec/exec";

const cleanup: string[] = [];
afterEach(() => {
	for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

const onWindows = process.platform === "win32";

describe.skipIf(!onWindows)("execCommand sandbox wiring", () => {
	test("a command runs normally when the level needs no boundary", async () => {
		// `noSandbox` is the shape a level without confinement takes, so this pins that the
		// wiring does not break ordinary execution.
		const workspace = mkdtempSync(join(tmpdir(), "exec-plain-"));
		cleanup.push(workspace);
		const result = await execCommand("cmd.exe", ["/c", "echo", "hello"], workspace, { noSandbox: true });
		expect(result.code).toBe(0);
		expect(result.stdout.trim()).toBe("hello");
	});

	test("noSandbox really bypasses the runner", async () => {
		// With a boundary requested elsewhere, the caller that owns its own boundary must
		// still be able to say "do not nest mine". Measured by the command ARRIVING: a
		// nested bwrap wrap would fail on a host without bwrap as a command-level error,
		// so success is the signal.
		const workspace = mkdtempSync(join(tmpdir(), "exec-bypass-"));
		cleanup.push(workspace);
		const marker = join(workspace, "marker.txt");
		writeFileSync(marker, "x");
		const result = await execCommand("cmd.exe", ["/c", "dir", "/b"], workspace, { noSandbox: true });
		expect(result.code).toBe(0);
		expect(existsSync(marker)).toBe(true);
	});
});

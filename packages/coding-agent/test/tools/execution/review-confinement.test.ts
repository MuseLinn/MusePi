/**
 * Does `execCommand` really confine a command under `review`?
 *
 * The previous test proves the wiring does not break ordinary execution. This one proves
 * the opposite direction, which is the whole point of the change: with the approval level
 * at `review`, the windows-acl backend is composed and a write outside the workspace is
 * refused by the OS.
 *
 * It composes the argv the same way `execCommand` does — via the provider — then runs it,
 * because `execCommand` itself reads the level from settings, and a test must not depend on
 * whatever the developer's settings file happens to say.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ptree } from "@musepi/pi-utils";
import { confineArgv, sandboxAvailable } from "../../../src/tools/execution/sandbox-provider";

const onWindows = process.platform === "win32";

async function run(argv: readonly string[], cwd: string): Promise<number> {
	const result = await ptree.exec([...argv], {
		cwd,
		allowNonZero: true,
		allowAbort: true,
		stderr: "full",
	});
	return result.exitCode ?? 0;
}

describe.skipIf(!onWindows)("review level confines a real command", () => {
	test("the backend is available on this host", async () => {
		// If this fails, every assertion below would fail for the wrong reason.
		expect(await sandboxAvailable()).toBe(true);
	});

	test("a write outside the workspace is refused, and the control lands", async () => {
		const workspace = mkdtempSync(join(tmpdir(), "review-ws-"));
		const outside = join(tmpdir(), `review-outside-${Date.now()}.txt`);
		try {
			// The confined run: the same write, wrapped for workspace-write.
			const confined = await confineArgv(
				["cmd.exe", "/c", "echo", "probe", ">", outside],
				{ mode: "workspace-write", workspaceRoot: workspace },
			);
			const confinedCode = await run(confined.argv, workspace);
			const landedUnderSandbox = existsSync(outside);

			// The control: identical command, no wrap. If this also fails, the command
			// syntax is wrong and the assertion above proves nothing.
			const controlCode = await run(["cmd.exe", "/c", "echo", "probe", ">", outside], workspace);
			const landedUnconfined = existsSync(outside);

			expect(controlCode).toBe(0);
			expect(landedUnconfined).toBe(true);

			rmSync(outside, { force: true });
			expect(confinedCode).not.toBe(0);
			expect(landedUnderSandbox).toBe(false);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
			rmSync(outside, { force: true });
		}
	}, 30_000);

	test("a write inside the workspace still works", async () => {
		// A boundary that also blocks the allowed side is not a boundary, it is a wall.
		const workspace = mkdtempSync(join(tmpdir(), "review-inside-"));
		const inside = join(workspace, "inside.txt");
		try {
			const confined = await confineArgv(
				["cmd.exe", "/c", "echo", "probe", ">", inside],
				{ mode: "workspace-write", workspaceRoot: workspace },
			);
			const code = await run(confined.argv, workspace);
			expect(code).toBe(0);
			expect(existsSync(inside)).toBe(true);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	}, 30_000);
});

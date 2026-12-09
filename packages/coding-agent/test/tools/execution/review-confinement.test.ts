/**
 * `review` mode really confines a command — driven through the PLUGIN, not around it.
 *
 * The sandbox is a plugin (`musepi-sandbox`) publishing a Cordis service, and the tool
 * pipeline receives that service through its context. Testing by importing a provider
 * directly would skip the part most likely to break: whether the plugin publishes something
 * a consumer can actually call.
 *
 * The decisive case is the control: the same write WITHOUT the wrap must land. Without it, a
 * refused command could just be a malformed one — an earlier attempt had both sides fail on
 * `cmd.exe` quoting and would have "proved" confinement while proving nothing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { ptree } from "@musepi/pi-utils";
import { SandboxPlugin } from "../../../src/plugins/runtime/sandbox/index";
import { confineArgv, sandboxAvailable } from "../../../src/tools/execution/sandbox-provider";

const onWindows = process.platform === "win32";

/** A plugin instance, as the host would hold it after mounting. */
function mountSandbox(): { plugin: SandboxPlugin; ctx: Context } {
	const ctx = new Context();
	const plugin = new SandboxPlugin(ctx, {});
	return { plugin, ctx };
}

afterEach(() => {
	// Nothing global is held: the service lives on the plugin instance the test owns.
});

async function run(argv: readonly string[], cwd: string): Promise<number> {
	const result = await ptree.exec([...argv], { cwd, allowNonZero: true, allowAbort: true, stderr: "full" });
	return result.exitCode ?? 0;
}

describe.skipIf(!onWindows)("the sandbox plugin", () => {
	test("is reachable as the service a consumer calls", async () => {
		const { plugin } = mountSandbox();
		expect(await plugin.available()).toBe(true);
		expect(await sandboxAvailable({ sandbox: plugin })).toBe(true);
	});

	test("no plugin means no boundary, and a confined mode refuses", async () => {
		// Fail closed. Returning the argv unchanged would remove the boundary the mode
		// promised, which is the one outcome this layer exists to prevent.
		await expect(
			confineArgv(
				{},
				["cmd.exe", "/c", "echo", "x"],
				{ mode: "workspace-write", workspaceRoot: process.cwd() },
			),
		).rejects.toThrow(/not mounted/);
	});

	test("a write outside the workspace is refused, and the control lands", async () => {
		const { plugin } = mountSandbox();
		const workspace = mkdtempSync(join(tmpdir(), "review-ws-"));
		const outside = join(tmpdir(), `review-outside-${Date.now()}.txt`);
		try {
			const confined = await confineArgv(
				{ sandbox: plugin },
				["cmd.exe", "/c", "echo", "probe", ">", outside],
				{ mode: "workspace-write", workspaceRoot: workspace },
			);
			const confinedCode = await run(confined.argv, workspace);
			const landedUnderSandbox = existsSync(outside);

			// Control: identical command, no wrap.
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
		const { plugin } = mountSandbox();
		const workspace = mkdtempSync(join(tmpdir(), "review-inside-"));
		const inside = join(workspace, "inside.txt");
		try {
			const confined = await confineArgv(
				{ sandbox: plugin },
				["cmd.exe", "/c", "echo", "probe", ">", inside],
				{ mode: "workspace-write", workspaceRoot: workspace },
			);
			expect(await run(confined.argv, workspace)).toBe(0);
			expect(existsSync(inside)).toBe(true);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	}, 30_000);
});

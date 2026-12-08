/**
 * `review` mode really confines a command — mounted through the PLUGIN, not around it.
 *
 * The sandbox is a plugin (`musepi-sandbox`) that provides the `sandbox` service. Testing it
 * by importing the provider directly would skip the part most likely to break: whether the
 * plugin publishes the service a consumer reads. So this mounts the real plugin entry,
 * publishes its return value exactly as the host does, and then drives a real command.
 *
 * The decisive case is the control: the same write WITHOUT the wrap must land. Without it, a
 * refused command could just be a malformed one — an earlier attempt had both sides fail on
 * `cmd.exe` quoting and would have "proved" confinement while proving nothing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ptree } from "@musepi/pi-utils";
import { apply } from "../../../src/plugins/runtime/sandbox/index";
import type { PluginAPI } from "../../../src/extensibility/extensions/types";
import {
	clearHostServices,
	provideHostService,
} from "../../../src/extensibility/plugins/runtime/host-services";
import { confineArgv, sandboxAvailable } from "../../../src/tools/execution/sandbox-provider";

const onWindows = process.platform === "win32";

/** Mount the plugin the way the host does: call apply, publish what it returns. */
function mountSandbox(): () => void {
	const returned = apply({} as PluginAPI) as Record<string, unknown>;
	const disposers = Object.entries(returned).map(([name, service]) => provideHostService(name, service));
	return () => {
		for (const dispose of disposers) dispose();
	};
}

afterEach(() => {
	clearHostServices();
});

async function run(argv: readonly string[], cwd: string): Promise<number> {
	const result = await ptree.exec([...argv], { cwd, allowNonZero: true, allowAbort: true, stderr: "full" });
	return result.exitCode ?? 0;
}

describe.skipIf(!onWindows)("the sandbox plugin", () => {
	test("provides the service a consumer reads", async () => {
		// The whole point of the plugin shape: mount it, and the consumer finds it.
		const unmount = mountSandbox();
		try {
			expect(await sandboxAvailable()).toBe(true);
		} finally {
			unmount();
		}
	});

	test("no plugin means no boundary, and a confined mode refuses", async () => {
		// Fail closed. Returning the argv unchanged would remove the boundary the mode
		// promised, which is the one outcome this layer exists to prevent.
		await expect(
			confineArgv(["cmd.exe", "/c", "echo", "x"], { mode: "workspace-write", workspaceRoot: process.cwd() }),
		).rejects.toThrow(/not mounted/);
	});

	test("a write outside the workspace is refused, and the control lands", async () => {
		const unmount = mountSandbox();
		const workspace = mkdtempSync(join(tmpdir(), "review-ws-"));
		const outside = join(tmpdir(), `review-outside-${Date.now()}.txt`);
		try {
			const confined = await confineArgv(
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
			unmount();
		}
	}, 30_000);

	test("a write inside the workspace still works", async () => {
		const unmount = mountSandbox();
		const workspace = mkdtempSync(join(tmpdir(), "review-inside-"));
		const inside = join(workspace, "inside.txt");
		try {
			const confined = await confineArgv(
				["cmd.exe", "/c", "echo", "probe", ">", inside],
				{ mode: "workspace-write", workspaceRoot: workspace },
			);
			expect(await run(confined.argv, workspace)).toBe(0);
			expect(existsSync(inside)).toBe(true);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
			unmount();
		}
	}, 30_000);
});

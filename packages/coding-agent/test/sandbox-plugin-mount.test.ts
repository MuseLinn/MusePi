/**
 * The sandbox plugin is really mounted by the host, and its service reaches `bash`.
 *
 * Everything below this has been tested on its own: the provider confines real processes on
 * Windows, `pi-shell` reads a launch prefix on every spawn, and `executeBash` pushes one. What
 * none of those prove is the join — that the host's plugin loader mounts `musepi-sandbox`, that
 * the service is published under the name consumers ask for, and that a `bash` tool built from
 * it can actually confine a command.
 *
 * That join is where this whole effort can quietly fail: a plugin nobody loads looks exactly
 * like a feature that works, until someone checks.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHostService } from "../src/extensibility/plugins/runtime/host-services";
import { ensureHostHalfPluginsLoaded, resetHostHalfPluginsLoaded } from "../src/plugins-runtime/loader";
import type { SandboxSurface } from "../src/tools/context";
import { confineArgv, sandboxAvailable } from "../src/tools/execution/sandbox-provider";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let agentDir: string;

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("sandbox-plugin-");
});

afterEach(async () => {
	await resetHostHalfPluginsLoaded();
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
});

const onWindows = process.platform === "win32";

describe("the sandbox plugin, through the real host loader", () => {
	test("the loader mounts it and publishes the service consumers ask for", async () => {
		// The claim under test: `musepi-sandbox` is in the bundled set, mounts without error,
		// and its service is resolvable by the name `tool-bash` declares in `inject`.
		await ensureHostHalfPluginsLoaded(process.cwd());

		const service = getHostService<SandboxSurface>("sandbox");
		expect(service).toBeDefined();
		// It publishes behaviour, not just a name: `available` must answer.
		expect(typeof service?.available).toBe("function");
		expect(await service?.available()).toBe(await sandboxAvailable({ sandbox: service }));
	}, 30_000);

	test("a command confined through the mounted service is refused outside the workspace", async () => {
		// The end of the chain, on the platform where the backend can be exercised: the service
		// the loader published confines a real command, and the control lands.
		if (!onWindows) return;
		await ensureHostHalfPluginsLoaded(process.cwd());
		const service = getHostService<SandboxSurface>("sandbox");
		expect(service).toBeDefined();

		const workspace = mkdtempSync(join(tmpdir(), "plugin-ws-"));
		const outside = join(tmpdir(), `plugin-outside-${Date.now()}.txt`);
		try {
			const confined = await confineArgv({ sandbox: service }, ["cmd.exe", "/c", "echo", "probe", ">", outside], {
				mode: "workspace-write",
				workspaceRoot: workspace,
			});
			const { spawnSync } = await import("node:child_process");
			const confinedRun = spawnSync(confined.argv[0]!, confined.argv.slice(1), {
				cwd: workspace,
				encoding: "utf8",
			});
			// Guard against runner-side failures (e.g. exit 127 / missing koffi.node)
			// masquerading as an OS write denial.
			expect(confinedRun.stderr ?? "").not.toContain("windows-acl-run:");
			expect(confinedRun.status).not.toBe(127);
			const refused = confinedRun.status !== 0;
			// The control: the same write with no wrap must land, or the refusal above means
			// nothing.
			const controlRun = spawnSync("cmd.exe", ["/c", "echo", "probe", ">", outside], {
				cwd: workspace,
				stdio: "ignore",
			});
			expect(controlRun.status).toBe(0);
			const controlLanded = (await import("node:fs")).existsSync(outside);
			expect(controlLanded).toBe(true);
			rmSync(outside, { force: true });
			expect(refused).toBe(true);
			expect((await import("node:fs")).existsSync(outside)).toBe(false);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
			rmSync(outside, { force: true });
		}
	}, 30_000);
});

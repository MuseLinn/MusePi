import { afterEach, describe, expect, it } from "bun:test";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { YAML } from "bun";
import { normalizeSessionEngineInput, resolveDefaultSessionEngine } from "../../src/local-agents/binding";
import { disposeLocalDrivers } from "../../src/local-agents/provider";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

isolateDaemonDirForTest("dsh-c2-daemon-", import.meta.dir, "Phase C2 runtime defaultEngine tests");
const { DaemonSessionHost } = await import("../../src/daemon/session-host");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	await disposeLocalDrivers();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setupHostWithSettings(settings: Record<string, unknown>) {
	const configRoot = await isolateConfigRootForTest("dsh-c2-config-");
	const agentDir = await isolateAgentDirForTest("dsh-c2-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	await fsp.mkdir(agentDir, { recursive: true });
	const yamlSettings: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(settings)) {
		const [head, ...rest] = key.split(".");
		if (rest.length === 0) {
			yamlSettings[head!] = value;
		} else {
			const existing = yamlSettings[head!];
			const container = (existing ?? {}) as Record<string, unknown>;
			yamlSettings[head!] = container;
			container[rest.join(".")] = value;
		}
	}
	await fsp.writeFile(path.join(agentDir, "config.yml"), YAML.stringify(yamlSettings));
	const host = new DaemonSessionHost({ cwd: agentDir });
	cleanups.push(() => {
		host.dispose();
	});
	return { host, agentDir };
}

async function withStubbedDshOnPath(present: boolean): Promise<void> {
	const prevPath = process.env.PATH ?? "";
	const prevPathext = process.env.PATHEXT;
	const stubBin = await fsp.mkdtemp(path.join(os.tmpdir(), "musepi-dsh-c2-bin-"));
	if (present) {
		if (process.platform === "win32") {
			await fsp.writeFile(path.join(stubBin, "dsh.cmd"), "@echo off\r\nexit /b 0\r\n");
		} else {
			const binPath = path.join(stubBin, "dsh");
			await fsp.writeFile(binPath, "#!/bin/sh\nexit 0\n");
			await fsp.chmod(binPath, 0o755);
		}
		process.env.PATH = `${stubBin}${path.delimiter}${prevPath}`;
	} else {
		// Isolate PATH to an empty directory so `findExecutable("dsh")` reports missing.
		process.env.PATH = stubBin;
	}
	cleanups.push(async () => {
		process.env.PATH = prevPath;
		if (prevPathext === undefined) delete process.env.PATHEXT;
		else process.env.PATHEXT = prevPathext;
		await fsp.rm(stubBin, { recursive: true, force: true });
	});
}

describe("Phase C2: runtime.defaultEngine startup routing", () => {
	it("treats musepi as an alias for native in normalizeSessionEngineInput", () => {
		expect(normalizeSessionEngineInput({ engine: "musepi" })).toBe("native");
		expect(normalizeSessionEngineInput({ engine: "MusePi" })).toBe("native");
		expect(normalizeSessionEngineInput({ engine: "native" })).toBe("native");
		expect(normalizeSessionEngineInput({ engine: "dsh" })).toBe("local:dsh");
		expect(normalizeSessionEngineInput({ engine: "local:dsh/deepseek-chat" })).toBe("local:dsh/deepseek-chat");
	});

	it("resolves precedence: explicit > workspace > configured default", () => {
		expect(
			resolveDefaultSessionEngine({
				explicitEngine: "musepi",
				workspaceDefaultEngine: "local:claude",
				configuredDefaultEngine: "dsh",
			}),
		).toEqual({ route: "native", source: "explicit" });

		expect(
			resolveDefaultSessionEngine({
				explicitEngine: "dsh",
				configuredDefaultEngine: "musepi",
			}),
		).toEqual({ route: "local:dsh", source: "explicit" });

		expect(
			resolveDefaultSessionEngine({
				workspaceDefaultEngine: "local:claude",
				configuredDefaultEngine: "dsh",
			}),
		).toEqual({ route: "local:claude", source: "workspace" });

		expect(
			resolveDefaultSessionEngine({
				configuredDefaultEngine: "dsh",
			}),
		).toEqual({ route: "local:dsh", source: "default" });

		expect(
			resolveDefaultSessionEngine({
				configuredDefaultEngine: "musepi",
			}),
		).toEqual({ route: "native", source: "default" });

		expect(resolveDefaultSessionEngine({})).toEqual({ route: "native", source: "default" });
	});

	it("routes new workbench sessions to local:dsh when runtime.defaultEngine=dsh and dsh is detected", async () => {
		await withStubbedDshOnPath(true);
		const { host, agentDir } = await setupHostWithSettings({
			"runtime.defaultEngine": "dsh",
		});

		const { sessionId } = await host.createSession({ cwd: agentDir });
		const engineInfo = await host.getSessionEngine(sessionId);
		expect(engineInfo.engine).toBe("local:dsh");
		expect(engineInfo.localAgent?.engineId).toBe("dsh");
		expect(engineInfo.localAgent?.kind).toBe("acp");
		expect(engineInfo.localAgent?.driver).toBe("acp");

		// Explicit native/musepi override still bypasses runtime.defaultEngine=dsh.
		const nativeOverride = await host.createSession({ cwd: agentDir, engine: "musepi" });
		const nativeInfo = await host.getSessionEngine(nativeOverride.sessionId);
		expect(nativeInfo.engine).toBe("native");
		expect(nativeInfo.localAgent).toBeNull();
	}, 15_000);

	it("falls back to native MusePi when runtime.defaultEngine=dsh is missing, while explicit engine=dsh fails fast", async () => {
		await withStubbedDshOnPath(false);
		const { host, agentDir } = await setupHostWithSettings({
			"runtime.defaultEngine": "dsh",
		});

		const { sessionId } = await host.createSession({ cwd: agentDir });
		const engineInfo = await host.getSessionEngine(sessionId);
		expect(engineInfo.engine).toBe("native");
		expect(engineInfo.localAgent).toBeNull();

		await expect(host.createSession({ cwd: agentDir, engine: "dsh" })).rejects.toThrow(/not detected/i);
	}, 15_000);
});

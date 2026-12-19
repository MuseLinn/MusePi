import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, removeWithRetries, setAgentDir } from "@musepi/pi-utils";
import { Settings } from "../../src/config/settings";
import { DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import type { DaemonConnection, LiveSession } from "../../src/daemon/session-host";
import { getGlobalMemoryRoot, IMPORTED_MEMORIES_FILE } from "../../src/memories";

describe("daemon memory.importMemories RPC", () => {
	let tmp: string;
	let agentDir: string;
	let originalAgentDir: string;

	beforeEach(async () => {
		originalAgentDir = getAgentDir();
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-memory-import-rpc-"));
		agentDir = path.join(tmp, "agent");
		setAgentDir(agentDir);
	});

	afterEach(async () => {
		setAgentDir(originalAgentDir);
		await removeWithRetries(tmp);
	});

	function harness(overrides: Record<string, unknown> = {}) {
		const settings = Settings.isolated({ "memory.backend": "musemem", ...overrides });
		const host = {
			cwd: () => settings.getCwd(),
			settings: () => settings,
			get: () => undefined,
			allSessions: () => ([] as LiveSession[]).values(),
			emitEvent: () => {},
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "test" } as unknown as DaemonConnection;
		return (method: string, params?: Record<string, unknown>) => server.handle(method, params, conn);
	}

	it("writes imported memories through the daemon RPC and advertises the import capability", async () => {
		const rpc = harness();
		const status = (await rpc("memory.status", {})) as {
			status: { capabilities?: Record<string, boolean> };
		};
		expect(status.status.capabilities?.import).toBe(true);

		const result = (await rpc("memory.importMemories", {
			provider: "gemini",
			text: "1. 人口统计信息：常用名字、职业、教育程度和常住地。\n* 用户的名字是Whale。",
		})) as { added: number; skipped: number; source: string; file: string };
		expect(result).toMatchObject({ added: 1, skipped: 0, source: "Gemini" });
		const filePath = path.join(getGlobalMemoryRoot(agentDir), IMPORTED_MEMORIES_FILE);
		const content = await Bun.file(filePath).text();
		expect(content).toContain("## Gemini · ");
		expect(content).toContain("- [人口统计信息] 用户的名字是Whale。");

		// Re-importing the same reply is idempotent through the RPC surface.
		const again = (await rpc("memory.importMemories", {
			provider: "gemini",
			text: "* 用户的名字是Whale。",
		})) as { added: number; skipped: number };
		expect(again).toMatchObject({ added: 0, skipped: 1 });
	});

	it("rejects bad provider, empty text, oversized text/entries and non-musemem or global-off configurations", async () => {
		const rpc = harness();
		await expect(rpc("memory.importMemories", { provider: "bogus", text: "- fact" })).rejects.toThrow(
			/Unsupported assistant provider/,
		);
		await expect(rpc("memory.importMemories", { provider: "grok", text: "" })).rejects.toThrow(
			/Paste the assistant's reply first/,
		);
		await expect(rpc("memory.importMemories", { provider: "grok", text: "x".repeat(100_001) })).rejects.toThrow(
			/too long/,
		);

		const filePath = path.join(getGlobalMemoryRoot(agentDir), IMPORTED_MEMORIES_FILE);
		expect(await Bun.file(filePath).exists()).toBe(false);

		const offRpc = harness({ "memory.backend": "off" });
		const offStatus = (await offRpc("memory.status", {})) as {
			status: { capabilities?: Record<string, boolean> };
		};
		expect(offStatus.status.capabilities?.import).toBe(false);
		await expect(offRpc("memory.importMemories", { provider: "grok", text: "- fact" })).rejects.toThrow(/MuseMem/);

		const globalOffRpc = harness({ "musemem.globalScope": false });
		const globalOffStatus = (await globalOffRpc("memory.status", {})) as {
			status: { globalScope?: boolean; capabilities?: Record<string, boolean> };
		};
		expect(globalOffStatus.status.globalScope).toBe(false);
		expect(globalOffStatus.status.capabilities?.import).toBe(true);
		await expect(globalOffRpc("memory.importMemories", { provider: "grok", text: "- fact" })).rejects.toThrow(
			/Cross-project memory is disabled/,
		);
	});
});

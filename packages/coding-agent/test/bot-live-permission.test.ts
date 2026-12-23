import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathIsWithin } from "@musepi/pi-utils";
import { writeBot } from "../src/bots/store";
import { isolateDaemonDirForTest } from "./helpers/daemon-dir";
import { MODELS_YML } from "./helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "./helpers/isolate-agent-dir";

const daemon = isolateDaemonDirForTest("bot-live-perm-daemon-", import.meta.dir, "bot live permission tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../src/daemon/session-host");
const { daemonDir } = daemon;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("DaemonSessionHost.refreshBotSessionPermission", () => {
	it("updates tools.approvalMode live and resolves pending tool approvals on yolo without touching pendingSecrets", async () => {
		if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
			throw new Error(`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside ${daemonDir}`);
		}
		const configRoot = await isolateConfigRootForTest("bot-live-perm-config-");
		const agentDir = await isolateAgentDirForTest("bot-live-perm-agent-");
		cleanups.push(async () => {
			await restoreAgentDirForTest(agentDir);
			await restoreConfigRootForTest(configRoot);
		});
		await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
		const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "bot-live-perm-cwd-"));
		cleanups.push(() => fs.promises.rm(cwd, { recursive: true, force: true }));

		const host = new DaemonSessionHost({ cwd });
		cleanups.push(() => host.dispose());

		writeBot({ id: "perm-bot", name: "PermBot", permission: "review" }, agentDir);
		const { sessionId } = await host.createSession({ botId: "perm-bot", modelPattern: "mock/mock-model" });
		const live = host.get(sessionId);
		if (!live) throw new Error("expected live bot session");
		expect(live.agentSession.settings.get("tools.approvalMode")).toBe("review");

		let toolResolved: boolean | undefined;
		let secretResolved = false;
		live.approvals.pending.set("req-tool-1", {
			requestId: "req-tool-1",
			tool: "bash",
			prompt: "Allow bash?",
			args: { command: "echo hi" },
			requestedAt: Date.now(),
			resolve: (approved: boolean) => {
				toolResolved = approved;
				live.approvals.pending.delete("req-tool-1");
			},
		} as never);
		live.approvals.pendingSecrets.set("req-secret-1", {
			requestId: "req-secret-1",
			name: "API_KEY",
			prompt: "Enter API_KEY",
			requestedAt: Date.now(),
			resolve: () => {
				secretResolved = true;
				live.approvals.pendingSecrets.delete("req-secret-1");
			},
		} as never);

		// Tightening/switching to always-ask applies live without resolving approvals.
		writeBot({ id: "perm-bot", name: "PermBot", permission: "always-ask" }, agentDir);
		host.refreshBotSessionPermission("perm-bot");
		expect(live.agentSession.settings.get("tools.approvalMode")).toBe("always-ask");
		expect(toolResolved).toBeUndefined();
		expect(secretResolved).toBe(false);

		// Switching to yolo updates live and resolves pending tool approvals only.
		writeBot({ id: "perm-bot", name: "PermBot", permission: "yolo" }, agentDir);
		host.refreshBotSessionPermission("perm-bot");
		expect(live.agentSession.settings.get("tools.approvalMode")).toBe("yolo");
		expect(toolResolved).toBe(true);
		expect(secretResolved).toBe(false);
		expect(live.approvals.pending.size).toBe(0);
		expect(live.approvals.pendingSecrets.size).toBe(1);
	});
});

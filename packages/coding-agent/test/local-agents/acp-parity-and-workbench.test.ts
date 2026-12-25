/**
 * Wave-7 Stream 7A contract tests (zero mock.module()):
 * 1. Daemon permission bridge & Bot ACP approval card flow (yolo / write / always-ask / review / abort)
 * 2. Live ACP model & mode switching + bot.upsert engine/effort live sync
 * 3. Context window & usage reporting (usage-update-only + snake_case / _meta.usage)
 * 4. Abort, ignore-cancel grace reaping, and stderr crash diagnostics
 * 5. MCP bridge Bearer auth + Bot workspace cwd & persona injection
 * 6. `localAgents.probe` real ACP handshake diagnostics
 * 7. Workbench session runtime switching (`native <-> acp`), snapshot metadata, & resume persistence
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionNotification } from "@musepi/pi-utils/acp";
import { YAML } from "bun";
import { AcpDriver, AcpDriverError } from "../../src/local-agents/acp-driver";
import { createDaemonPermissionBridge } from "../../src/local-agents/permission-bridge";
import { disposeLocalDrivers } from "../../src/local-agents/provider";
import { LocalAgentsService } from "../../src/local-agents/service";
import { normalizeAcpPromptUsage, parseUsageUpdate } from "../../src/local-agents/usage";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

isolateDaemonDirForTest("acp-wave7-daemon-", import.meta.dir, "wave-7 ACP parity tests");
const { DaemonSessionHost } = await import("../../src/daemon/session-host");
const { BotService } = await import("../../src/daemon/services/bot-service");
const { createApprovalBridge } = await import("../../src/daemon/approval-bridge");

const FAKE_ACP = path.join(import.meta.dir, "../fixtures/fake-acp-agent.ts");
const FAKE_ACP_EXT = path.join(import.meta.dir, "fixtures/fake-acp-extended.ts");

interface AssistantText {
	role: string;
	content: Array<{ type?: string; text?: string }> | string;
}

function assistantTexts(live: { agentSession: { sessionManager: { getBranch(): unknown[] } } }): string {
	const branch = live.agentSession.sessionManager.getBranch() as Array<{ type?: string; message?: AssistantText }>;
	const texts: string[] = [];
	for (const entry of branch) {
		const message = entry.message ?? (entry as unknown as AssistantText);
		if (message?.role !== "assistant") continue;
		if (typeof message.content === "string") texts.push(message.content);
		else if (Array.isArray(message.content)) {
			for (const part of message.content) {
				if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
			}
		}
	}
	return texts.join("");
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	await disposeLocalDrivers();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setupHost(
	settings: Record<string, unknown>,
	bots: Array<Record<string, unknown>> = [],
	personas: Record<string, { identity?: string; soul?: string }> = {},
) {
	const configRoot = await isolateConfigRootForTest("acp-wave7-config-");
	const agentDir = await isolateAgentDirForTest("acp-wave7-agent-");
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
	let hostRef: InstanceType<typeof DaemonSessionHost> | undefined;
	const botsService = new BotService(agentDir, {
		botSession: botId => hostRef?.findBotSession(botId) ?? null,
		deleteSession: async sessionId => {
			await hostRef?.deleteSession(sessionId);
		},
		onBotModelWritten: async botId => {
			await hostRef?.refreshBotSessionModel(botId);
		},
		onBotPermissionWritten: botId => {
			hostRef?.refreshBotSessionPermission(botId);
		},
	});
	for (const bot of bots) botsService.upsert(bot);
	for (const [botId, parts] of Object.entries(personas)) {
		const botDir = path.join(agentDir, "bots", botId);
		await fsp.mkdir(botDir, { recursive: true });
		if (parts.identity) await fsp.writeFile(path.join(botDir, "IDENTITY.md"), parts.identity);
		if (parts.soul) await fsp.writeFile(path.join(botDir, "SOUL.md"), parts.soul);
	}
	const host = new DaemonSessionHost({ cwd: agentDir });
	hostRef = host;
	cleanups.push(() => {
		host.dispose();
	});
	return { host, agentDir, botsService };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	return await Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
	]);
}

describe("createDaemonPermissionBridge", () => {
	const options = [
		{ optionId: "allow-once", name: "Allow once", kind: "allow_once" as const },
		{ optionId: "reject-once", name: "Reject", kind: "reject_once" as const },
	];

	it("honors yolo/full, write, always-ask/read, review, and abort without hanging", async () => {
		let mode = "yolo";
		const requests: Array<{ requestId: string; tool: string; resolve(approved: boolean): void }> = [];
		const approvals = createApprovalBridge(
			record => requests.push(record),
			() => {},
		);
		const bridge = createDaemonPermissionBridge({
			getApprovalMode: () => mode,
			approvals,
		});

		// yolo auto-allows execute without opening a card
		const yoloRes = await bridge.requestPermission!(
			{ toolCallId: "1", toolName: "bash", title: "run ls", kind: "execute" },
			options,
		);
		expect(yoloRes).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });
		expect(requests).toHaveLength(0);

		// write auto-allows read & edit, prompts on execute
		mode = "write";
		const editRes = await bridge.requestPermission!(
			{ toolCallId: "2", toolName: "edit", title: "edit file", kind: "edit" },
			options,
		);
		expect(editRes).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });
		expect(requests).toHaveLength(0);

		const execPending = bridge.requestPermission!(
			{ toolCallId: "3", toolName: "bash", title: "run rm", kind: "execute", rawInput: { cmd: "rm -rf tmp" } },
			options,
		);
		expect(requests).toHaveLength(1);
		expect(requests[0]!.tool).toBe("bash");
		requests[0]!.resolve(false);
		expect(await execPending).toEqual({ outcome: "selected", optionId: "reject-once", kind: "reject_once" });

		// always-ask / read prompts on edit, auto-allows read
		mode = "always-ask";
		const readRes = await bridge.requestPermission!(
			{ toolCallId: "4", toolName: "read", title: "read file", kind: "read" },
			options,
		);
		expect(readRes).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });

		const editPending = bridge.requestPermission!(
			{ toolCallId: "5", toolName: "edit", title: "edit file", kind: "edit" },
			options,
		);
		expect(requests).toHaveLength(2);
		requests[1]!.resolve(true);
		expect(await editPending).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });

		// Abort resolves cancelled immediately while a card is parked
		const ac = new AbortController();
		const abortedPending = bridge.requestPermission!(
			{ toolCallId: "6", toolName: "bash", title: "hang", kind: "execute" },
			options,
			ac.signal,
		);
		expect(requests).toHaveLength(3);
		ac.abort();
		expect(await abortedPending).toEqual({ outcome: "cancelled" });
	});

	it("delegates review mode to reviewApproval before opening a manual card", async () => {
		let verdict: "allow" | "reject" | "manual" = "allow";
		const requests: Array<{ resolve(approved: boolean): void }> = [];
		const approvals = createApprovalBridge(
			record => requests.push(record),
			() => {},
			undefined,
			undefined,
			{
				review: async () => ({
					decision: verdict,
					reasonCode:
						verdict === "allow"
							? ("policy-allowed" as const)
							: verdict === "reject"
								? ("policy-denied" as const)
								: ("policy-manual" as const),
					reason: `graded ${verdict}`,
				}),
			},
		);
		const bridge = createDaemonPermissionBridge({ getApprovalMode: () => "review", approvals });

		expect(
			await bridge.requestPermission!(
				{ toolCallId: "1", toolName: "bash", title: "echo ok", kind: "execute" },
				options,
			),
		).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });
		expect(requests).toHaveLength(0);

		verdict = "reject";
		expect(
			await bridge.requestPermission!(
				{ toolCallId: "2", toolName: "bash", title: "danger", kind: "execute" },
				options,
			),
		).toEqual({ outcome: "selected", optionId: "reject-once", kind: "reject_once" });
		expect(requests).toHaveLength(0);

		verdict = "manual";
		const manualPending = bridge.requestPermission!(
			{ toolCallId: "3", toolName: "bash", title: "unsure", kind: "execute" },
			options,
		);
		for (let i = 0; i < 50 && requests.length === 0; i++) await Bun.sleep(5);
		expect(requests).toHaveLength(1);
		requests[0]!.resolve(true);
		expect(await manualPending).toEqual({ outcome: "selected", optionId: "allow-once", kind: "allow_once" });
	});
});

describe("AcpDriver live mode/model sync, abort grace, and stderr diagnostics", () => {
	it("switches model and mode live via setModel / setMode", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(
			{
				id: "ext",
				command: "bun",
				args: ["run", FAKE_ACP_EXT],
				env: { FAKE_ACP_SCENARIO: "mode-select" },
				cwd: path.dirname(FAKE_ACP_EXT),
			},
			{ onUpdate: u => updates.push(u) },
		);
		try {
			await driver.start();
			expect(driver.availableModes.map(m => m.id)).toEqual(["code", "plan"]);
			expect(driver.currentModeId).toBe("code");
			expect(driver.availableModels.map(m => m.id)).toEqual(["m-default", "m-fast"]);
			expect(driver.currentModelId).toBe("m-default");

			expect(await driver.setMode("plan")).toBe(true);
			expect(await driver.setModel("m-fast")).toBe(true);
			expect(driver.currentModeId).toBe("plan");
			expect(driver.currentModelId).toBe("m-fast");

			await driver.prompt("check");
			const text = updates.map(u => (u.update as { content?: { text?: string } }).content?.text ?? "").join("");
			expect(text).toContain("mode:plan");
			expect(text).toContain("model:m-fast");
		} finally {
			await driver.dispose();
		}
	});

	it("bounds abort when an ACP child ignores session/cancel and terminates the child", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-ignore-cancel-"));
		const startedMarker = path.join(dir, "started.txt");
		const driver = new AcpDriver(
			{
				id: "stubborn",
				command: "bun",
				args: ["run", FAKE_ACP_EXT],
				env: { FAKE_ACP_SCENARIO: "ignore-cancel", FAKE_ACP_WAIT_STARTED_FILE: startedMarker },
				cwd: dir,
			},
			{},
		);
		try {
			await driver.start();
			const ac = new AbortController();
			const pending = driver.prompt("hang forever", { signal: ac.signal });
			for (let i = 0; i < 300 && !fs.existsSync(startedMarker); i++) await Bun.sleep(10);
			expect(fs.existsSync(startedMarker)).toBe(true);
			const t0 = performance.now();
			ac.abort();
			const outcome = await withTimeout(pending, 6_000, "stubborn cancel");
			expect(outcome.stopReason).toBe("cancelled");
			expect(performance.now() - t0).toBeLessThan(5_000);
			// Process was disposed after cancel grace elapsed
			expect(driver.sessionId).toBeUndefined();
		} finally {
			await driver.dispose();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}, 20_000);

	it("preserves actionable stderr diagnostics on init and mid-prompt crashes", async () => {
		const initCrash = new AcpDriver({
			id: "crash-init",
			command: "bun",
			args: ["run", FAKE_ACP_EXT],
			env: { FAKE_ACP_SCENARIO: "stderr-crash", FAKE_ACP_CRASH_PHASE: "init" },
		});
		let initErr: unknown;
		try {
			await initCrash.start();
		} catch (error) {
			initErr = error;
		} finally {
			await initCrash.dispose();
		}
		expect(initErr).toBeInstanceOf(AcpDriverError);
		expect((initErr as Error).message).toContain("FATAL_INIT_REASON: invalid credentials");

		const promptCrash = new AcpDriver({
			id: "crash-prompt",
			command: "bun",
			args: ["run", FAKE_ACP_EXT],
			env: { FAKE_ACP_SCENARIO: "stderr-crash", FAKE_ACP_CRASH_PHASE: "prompt" },
		});
		let promptErr: unknown;
		try {
			await promptCrash.start();
			await promptCrash.prompt("trigger");
		} catch (error) {
			promptErr = error;
		} finally {
			await promptCrash.dispose();
		}
		expect(promptErr).toBeInstanceOf(AcpDriverError);
		expect((promptErr as AcpDriverError).code).toBe("exited");
		expect((promptErr as Error).message).toContain("FATAL_PROMPT_REASON: upstream model refused");
	}, 20_000);
});

describe("usage normalization edge cases", () => {
	it("parses snake_case usage_update and PromptResponse usage variants", () => {
		expect(parseUsageUpdate({ context_window: 64_000, used_tokens: 4_200, cost_usd: 0.05 })).toEqual({
			size: 64_000,
			used: 4_200,
			costUsd: 0.05,
		});
		expect(
			normalizeAcpPromptUsage({
				prompt_tokens: 500,
				completion_tokens: 150,
				cache_read_tokens: 100,
				reasoning_tokens: 25,
				cost_usd: 0.01,
				context_window: 128_000,
			}),
		).toEqual({
			input: 500,
			output: 150,
			cacheRead: 100,
			cacheWrite: 0,
			totalTokens: 750,
			reasoningTokens: 25,
			costUsd: 0.01,
			contextWindow: 128_000,
		});
	});
});

describe("LocalAgentsService.probe (handshake diagnostics RPC)", () => {
	it("probes a real ACP custom agent and returns protocolVersion, agentInfo, capabilities, models, modes, latencyMs", async () => {
		const service = new LocalAgentsService({
			settings: {
				get: async key =>
					key === "localAgents.custom"
						? [
								{
									id: "custom-ext",
									name: "Fake Ext ACP",
									command: "bun",
									args: ["run", FAKE_ACP_EXT],
									kind: "acp",
									env: { FAKE_ACP_SCENARIO: "mode-select" },
								},
								{
									id: "custom-hang",
									name: "Hanging ACP",
									command: "bun",
									args: ["run", FAKE_ACP],
									kind: "acp",
									env: { FAKE_ACP_SCENARIO: "hang" },
								},
								{
									id: "custom-missing",
									name: "Missing ACP",
									command: "/definitely-missing-binary-wave7-xyz",
									args: [],
									kind: "acp",
								},
							]
						: [],
				set: async () => {},
			},
		});

		const okRes = await service.probe({ id: "custom-ext" });
		expect(okRes.ok).toBe(true);
		expect(okRes.engineId).toBe("custom-ext");
		expect(okRes.kind).toBe("acp");
		expect(okRes.protocolVersion).toBe(1);
		expect(okRes.agentInfo).toEqual({ name: "fake-acp-ext", title: "Fake ACP Extended", version: "2.1.0" });
		expect(okRes.capabilities).toMatchObject({
			streaming: true,
			tools: true,
			mcp: true,
			models: true,
			modes: true,
			loadSession: true,
			promptImage: true,
			embeddedContext: true,
		});
		expect(okRes.models).toEqual([
			{ id: "m-default", label: "Default" },
			{ id: "m-fast", label: "Fast" },
		]);
		expect(okRes.modes?.map(m => m.id)).toEqual(["code", "plan"]);
		expect(okRes.latencyMs).toBeGreaterThanOrEqual(0);

		const missingRes = await service.probe({ id: "custom-missing" });
		expect(missingRes.ok).toBe(false);
		expect(missingRes.error).toMatch(/not found/i);

		const hangRes = await service.probe({ id: "custom-hang", timeoutMs: 500 });
		expect(hangRes.ok).toBe(false);
		expect(hangRes.error).toMatch(/timed out/i);

		const unknownRes = await service.probe({ id: "nonexistent-engine-xyz" });
		expect(unknownRes.ok).toBe(false);
		expect(unknownRes.error).toMatch(/Unknown local agent/i);
	}, 30_000);
});

describe("Bot Mode ACP parity: approval cards, MCP bridge, persona/cwd, live sync, and resume", () => {
	it("routes ACP permission requests to real approval cards under write mode and auto-approves under yolo", async () => {
		const { host, botsService } = await setupHost(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FAKE_ACP],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "ok" },
					},
				],
			},
			[{ id: "permbot", name: "Perm Bot", engine: "local:custom-fake", permission: "write" }],
		);
		const { sessionId } = await host.createSession({ botId: "permbot" });
		const live = host.get(sessionId)!;

		// Turn 1: permission = "write" -> execute tool opens a real pending approval card
		const turn1 = live.agentSession.prompt("ask-me");
		let approvalId: string | undefined;
		for (let i = 0; i < 400 && !approvalId; i++) {
			const first = [...live.approvals.pending.values()][0];
			if (first) approvalId = first.requestId;
			else await Bun.sleep(25);
		}
		expect(approvalId).toBeDefined();
		live.approvals.resolve(approvalId!, true);
		await withTimeout(turn1, 20_000, "approved turn");
		expect(assistantTexts(live)).toContain("perm:allow-once");

		// Flip permission to yolo live via bot.upsert -> turn 2 auto-approves with zero cards
		botsService.upsert({ id: "permbot", name: "Perm Bot", engine: "local:custom-fake", permission: "yolo" });
		await withTimeout(live.agentSession.prompt("yolo-turn"), 20_000, "yolo turn");
		expect(live.approvals.pending.size).toBe(0);
	}, 60_000);

	it("forwards Bearer-authenticated loopback MCP bridge, Bot workspace cwd, and persona instructions", async () => {
		const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), "acp-bot-ws-"));
		cleanups.push(() => fsp.rm(workspace, { recursive: true, force: true }));
		const { host } = await setupHost(
			{
				"localAgents.custom": [
					{
						id: "custom-mcp",
						name: "MCP Verify ACP",
						command: "bun",
						args: ["run", FAKE_ACP_EXT],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "mcp-verify" },
					},
				],
			},
			[
				{
					id: "mcpbot",
					name: "MCP Bot",
					engine: "local:custom-mcp",
					workspace,
					permission: "yolo",
				},
			],
			{
				mcpbot: {
					identity: "I am Sentinel Persona Wave7",
					soul: "Always verify MCP bridge authentication.",
				},
			},
		);
		const { sessionId } = await host.createSession({ botId: "mcpbot" });
		const live = host.get(sessionId)!;
		await withTimeout(live.agentSession.prompt("verify-bridge"), 25_000, "mcp verify prompt");
		const raw = assistantTexts(live);
		const parsed = JSON.parse(raw) as {
			cwd: string;
			hasMetaPrompt: boolean;
			metaPromptSample: string;
			inlineHasInstructions: boolean;
			mcpType: string | null;
			mcpStatus: number;
			mcpToolCount: number;
			envHasToken: boolean;
		};
		expect(path.resolve(parsed.cwd)).toBe(path.resolve(workspace));
		expect(parsed.hasMetaPrompt).toBe(true);
		expect(parsed.inlineHasInstructions).toBe(true);
		expect(parsed.mcpType).toBe("http");
		expect(parsed.mcpStatus).toBe(200);
		expect(parsed.mcpToolCount).toBeGreaterThan(0);
		expect(parsed.envHasToken).toBe(true);
	}, 60_000);

	it("syncs bot.upsert model changes live and preserves ACP binding across close/activate resume", async () => {
		const { host, botsService } = await setupHost(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FAKE_ACP],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "model-effort" },
					},
				],
			},
			[
				{
					id: "syncbot",
					name: "Sync Bot",
					engine: "local:custom-fake/m-default",
					effort: "low",
					permission: "yolo",
				},
			],
		);
		const { sessionId } = await host.createSession({ botId: "syncbot" });
		const live = host.get(sessionId)!;
		await withTimeout(live.agentSession.prompt("t1"), 25_000, "bot t1");
		expect(assistantTexts(live)).toContain("model:m-default");
		expect(assistantTexts(live)).toContain("effort:low");

		// Update model + effort through bot.upsert (triggers onBotModelWritten)
		botsService.upsert({
			id: "syncbot",
			name: "Sync Bot",
			engine: "local:custom-fake/m-fast",
			effort: "high",
			permission: "yolo",
		});
		await Bun.sleep(100);
		await withTimeout(live.agentSession.prompt("t2"), 25_000, "bot t2");
		expect(assistantTexts(live)).toContain("model:m-fast");
		expect(assistantTexts(live)).toContain("effort:high");

		// Close & reactivate: resumed bot session must still bind to local ACP
		host.close(sessionId);
		const resumed = await host.activate(sessionId);
		expect(resumed.engine).toBe("local:custom-fake/m-fast");
		expect(resumed.agentSession.model?.provider).toBe("local");
		await withTimeout(resumed.agentSession.prompt("t3"), 25_000, "bot t3 after resume");
		expect(assistantTexts(resumed)).toContain("echo:t3");
		expect(assistantTexts(resumed)).toContain("model:m-fast");
	}, 90_000);
});

describe("Workbench session runtime switching (native <-> acp)", () => {
	it("switches a live Workbench session from native -> ACP -> live model sync -> resume -> native", async () => {
		const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), "acp-workbench-ws-"));
		cleanups.push(() => fsp.rm(workspace, { recursive: true, force: true }));
		const { host } = await setupHost({
			"localAgents.custom": [
				{
					id: "custom-fake",
					name: "Fake Workbench ACP",
					command: "bun",
					args: ["run", FAKE_ACP],
					kind: "acp",
					env: { FAKE_ACP_SCENARIO: "model-effort" },
				},
			],
		});

		const { sessionId } = await host.createSession({ cwd: workspace });
		const initial = await host.getSessionEngine(sessionId);
		expect(initial).toEqual({ ok: true, sessionId, engine: "native", localAgent: null });
		const snapNative = (await host.snapshot(sessionId)) as { state: { engine?: string; localAgent?: unknown } };
		expect(snapNative.state.engine).toBe("native");
		expect(snapNative.state.localAgent).toBeNull();

		// Switch Workbench session to custom ACP engine with model + effort
		const switched = await host.setSessionEngine({
			sessionId,
			engineId: "custom-fake",
			modelId: "m-fast",
			effort: "high",
		});
		expect(switched.ok).toBe(true);
		expect(switched.engine).toBe("local:custom-fake/m-fast");
		expect(switched.localAgent).toMatchObject({
			route: "local:custom-fake/m-fast",
			engineId: "custom-fake",
			bindingId: "custom-fake",
			name: "Fake Workbench ACP",
			kind: "acp",
			driver: "acp",
			modelId: "m-fast",
			effort: "high",
		});

		const snapAcp = (await host.snapshot(sessionId)) as {
			header: { engine?: string };
			state: { engine?: string; localAgent?: { engineId?: string } | null };
		};
		expect(snapAcp.header.engine).toBe("local:custom-fake/m-fast");
		expect(snapAcp.state.engine).toBe("local:custom-fake/m-fast");
		expect(snapAcp.state.localAgent?.engineId).toBe("custom-fake");

		// Prompt executes through the ACP runtime
		const live = host.get(sessionId)!;
		await withTimeout(live.agentSession.prompt("wb-turn-1"), 25_000, "wb turn 1");
		expect(assistantTexts(live)).toContain("echo:wb-turn-1");
		expect(assistantTexts(live)).toContain("model:m-fast");
		expect(assistantTexts(live)).toContain("effort:high");

		// Live model sync on Workbench ACP session
		expect(await host.syncLocalSessionModel(sessionId, "m-default")).toBe(true);
		await withTimeout(live.agentSession.prompt("wb-turn-2"), 25_000, "wb turn 2");
		expect(assistantTexts(live)).toContain("model:m-default");

		// Ensure on disk, close, and reactivate -> Workbench ACP binding persists
		await live.agentSession.sessionManager.ensureOnDisk();
		host.close(sessionId);
		const archivedEngine = await host.getSessionEngine(sessionId);
		expect(archivedEngine.engine).toBe("local:custom-fake/m-default");
		expect(archivedEngine.localAgent?.engineId).toBe("custom-fake");

		const reactivated = await host.activate(sessionId);
		expect(reactivated.engine).toBe("local:custom-fake/m-default");
		await withTimeout(reactivated.agentSession.prompt("wb-turn-3"), 25_000, "wb turn 3 after resume");
		expect(assistantTexts(reactivated)).toContain("echo:wb-turn-3");

		// Switch back to Native
		const backNative = await host.setSessionEngine({ sessionId, engine: "native" });
		expect(backNative).toEqual({ ok: true, sessionId, engine: "native", localAgent: null });
		expect(reactivated.engine).toBeUndefined();
		const snapAfter = (await host.snapshot(sessionId)) as { state: { engine?: string; localAgent?: unknown } };
		expect(snapAfter.state.engine).toBe("native");
		expect(snapAfter.state.localAgent).toBeNull();
	}, 90_000);

	it("supports creating a Workbench session directly on ACP and refuses setSessionEngine on bot sessions", async () => {
		const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), "acp-wb-create-"));
		cleanups.push(() => fsp.rm(workspace, { recursive: true, force: true }));
		const { host } = await setupHost(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FAKE_ACP],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "usage-update-only" },
					},
				],
			},
			[{ id: "guardbot", name: "Guard Bot", engine: "local:custom-fake", permission: "yolo" }],
		);

		// Create directly on ACP + verify usage-update-only context window reporting
		const { sessionId } = await host.createSession({ cwd: workspace, engine: "local:custom-fake" });
		const live = host.get(sessionId)!;
		expect(live.engine).toBe("local:custom-fake");
		await withTimeout(live.agentSession.prompt("direct-acp"), 25_000, "direct acp prompt");
		expect(assistantTexts(live)).toContain("echo:direct-acp");
		expect(live.agentSession.model?.contextWindow).toBe(128_000);

		// Bot session refuses setSessionEngine with guidance to use bot.upsert
		const { sessionId: botSessionId } = await host.createSession({ botId: "guardbot" });
		await expect(host.setSessionEngine({ sessionId: botSessionId, engine: "native" })).rejects.toThrow(/bot\.upsert/);
	}, 60_000);
});

import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getCustomApi } from "@musepi/pi-ai/api-registry";
import type { SessionUpdate } from "@musepi/pi-utils/acp";
import { AgentsService } from "../../src/daemon/services/agents-service";
import { readTranscriptSessionId, sessionProductDir } from "../../src/daemon/subagent-transcripts";
import { extractAcpSubagentUpdates, resolveAcpDialect } from "../../src/local-agents/acp-dialect";
import { ClaudeDriver } from "../../src/local-agents/claude-driver";
import { CodexDriver } from "../../src/local-agents/codex-driver";
import {
	disposeLocalDrivers,
	LOCAL_ACP_API,
	localAgentModel,
	registerLocalAcpDriver,
} from "../../src/local-agents/provider";
import { ExternalSubagentBridge, type LocalSubagentUpdate } from "../../src/local-agents/subagent-bridge";
import { subagentParentIdOf } from "../../src/session/session-listing";
import { readSubagentAgentName } from "../../src/session/subagent-agent-name";
import {
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "../../src/task/types";
import { EventBus } from "../../src/utils/event-bus";

const CLAUDE_FIXTURE = path.join(import.meta.dir, "fixtures", "mock-claude-stream-json.mjs");
const CODEX_FIXTURE = path.join(import.meta.dir, "fixtures", "mock-codex-app-server.mjs");

let tempDir: string | undefined;
let driver: ClaudeDriver | undefined;
let codexDriver: CodexDriver | undefined;

function makeTempParentSessionFile(): { dir: string; parentFile: string; parentSessionId: string } {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-ext-subagent-"));
	const parentSessionId = "parent-sess-abc123";
	const parentFile = path.join(tempDir, `2026-12-28T10-00-00-000Z_${parentSessionId}.jsonl`);
	fs.writeFileSync(
		parentFile,
		`${JSON.stringify({ type: "session", version: 3, id: parentSessionId, timestamp: new Date().toISOString(), cwd: tempDir })}\n`,
		"utf-8",
	);
	return { dir: tempDir, parentFile, parentSessionId };
}

afterEach(async () => {
	await disposeLocalDrivers().catch(() => {});
	await driver?.dispose().catch(() => {});
	driver = undefined;
	await codexDriver?.dispose().catch(() => {});
	codexDriver = undefined;
	if (tempDir) {
		fs.rmSync(tempDir, { recursive: true, force: true });
		tempDir = undefined;
	}
});

describe("ExternalSubagentBridge", () => {
	it("emits session-scoped EventBus lifecycle/progress payloads and writes readable v3 child transcripts", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		const progresses: SubagentProgressPayload[] = [];
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => lifecycles.push(data as SubagentLifecyclePayload));
		eventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, data => progresses.push(data as SubagentProgressPayload));

		const bridge = new ExternalSubagentBridge({
			eventBus,
			sessionId: parentSessionId,
			parentSessionFile: parentFile,
			cwd: dir,
			engineId: "claude",
			textEmitThrottleMs: 0,
		});

		bridge.apply({
			kind: "spawn",
			externalId: "call-explore-1",
			agent: "Explore",
			description: "Inspect routing",
			task: "Find all subagent routing files",
			parentToolCallId: "call-explore-1",
		});
		bridge.apply({
			kind: "progress",
			externalId: "call-explore-1",
			textDelta: "Scanning files...",
			currentTool: "Grep",
			currentToolArgs: "subagent",
		});
		bridge.apply({
			kind: "progress",
			externalId: "call-explore-1",
			completedTool: { tool: "Grep", args: "subagent", output: "3 matches" },
		});
		bridge.apply({
			kind: "finish",
			externalId: "call-explore-1",
			status: "completed",
			output: "Found 3 subagent files.",
		});

		expect(lifecycles.map(item => item.status)).toEqual(["started", "completed"]);
		expect(lifecycles[0]?.sessionId).toBe(parentSessionId);
		expect(lifecycles[0]?.agent).toBe("Explore");
		expect(lifecycles[0]?.parentToolCallId).toBe("call-explore-1");

		const finalProgress = progresses.at(-1);
		expect(finalProgress?.sessionId).toBe(parentSessionId);
		expect(finalProgress?.progress.status).toBe("completed");
		expect(finalProgress?.progress.toolCount).toBe(1);
		expect(finalProgress?.progress.recentTools[0]?.tool).toBe("Grep");

		const transcriptFile = bridge.getSessionFile("call-explore-1");
		expect(transcriptFile).toBeDefined();
		expect(path.dirname(transcriptFile!)).toBe(sessionProductDir(parentFile)!);
		expect(subagentParentIdOf(transcriptFile!)).toBe(parentSessionId);
		expect(await readTranscriptSessionId(transcriptFile!)).toBeTruthy();
		expect(await readSubagentAgentName(transcriptFile!)).toBe("Explore");

		const lines = fs
			.readFileSync(transcriptFile!, "utf-8")
			.trim()
			.split("\n")
			.map(line => JSON.parse(line));
		expect(lines[0]?.type).toBe("session");
		expect(lines[1]?.type).toBe("session_init");
		expect(lines[1]?.agent).toBe("Explore");
		expect(lines[2]?.type).toBe("message");
		expect(lines[2]?.message?.role).toBe("user");
		expect(lines.some(entry => entry.type === "message" && entry.message?.role === "assistant")).toBe(true);
	});

	it("avoids __advisor filename collision and settles unfinished subagents on abort", () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => lifecycles.push(data as SubagentLifecyclePayload));

		const bridge = new ExternalSubagentBridge({
			eventBus,
			sessionId: parentSessionId,
			parentSessionFile: parentFile,
			cwd: dir,
		});
		bridge.apply({ kind: "spawn", externalId: "adv-1", agent: "__advisor" });
		const transcriptFile = bridge.getSessionFile("adv-1");
		expect(path.basename(transcriptFile!)).not.toStartWith("__advisor");
		expect(bridge.activeCount).toBe(1);

		bridge.settleActive("aborted");
		expect(bridge.activeCount).toBe(0);
		expect(lifecycles.map(item => item.status)).toEqual(["started", "aborted"]);
	});
});

describe("ClaudeDriver subagent routing", () => {
	it("routes Task subagent frames via parent_tool_use_id without polluting parent text stream", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => lifecycles.push(data as SubagentLifecyclePayload));

		const bridge = new ExternalSubagentBridge({
			eventBus,
			sessionId: parentSessionId,
			parentSessionFile: parentFile,
			cwd: dir,
			engineId: "claude",
			textEmitThrottleMs: 0,
		});
		const parentUpdates: Array<Record<string, unknown>> = [];
		const subagentUpdates: LocalSubagentUpdate[] = [];

		driver = new ClaudeDriver(
			{ id: "claude", command: process.execPath, args: [CLAUDE_FIXTURE], env: { MOCK_CLAUDE_SUBAGENT: "1" } },
			{
				onUpdate: update => parentUpdates.push(update as Record<string, unknown>),
				onSubagentUpdate: update => {
					subagentUpdates.push(update);
					bridge.apply(update);
				},
			},
		);

		await driver.start();
		const result = await driver.prompt("inspect");
		expect(result.stopReason).toBe("stop");

		// Parent text stream must only contain parent answer, never the subagent's "Scanning local-agents" text.
		const parentTexts = parentUpdates
			.map(u =>
				(u.update as { sessionUpdate?: string; content?: { text?: string } })?.sessionUpdate ===
				"agent_message_chunk"
					? (u.update as { content?: { text?: string } })?.content?.text
					: undefined,
			)
			.filter(Boolean)
			.join("");
		expect(parentTexts).toBe("mock answer");

		// Subagent lifecycle and nested tool activity are captured cleanly.
		expect(subagentUpdates[0]).toMatchObject({
			kind: "spawn",
			externalId: "task-call-1",
			agent: "Explore",
			description: "Inspect routing code",
		});
		expect(subagentUpdates.some(u => u.kind === "progress" && u.textDelta === "Scanning ")).toBe(true);
		expect(subagentUpdates.some(u => u.kind === "progress" && u.textDelta === "local-agents")).toBe(true);
		expect(subagentUpdates.some(u => u.kind === "progress" && u.currentTool === "Grep")).toBe(true);
		expect(subagentUpdates.some(u => u.kind === "progress" && u.completedTool?.tool === "Grep")).toBe(true);
		expect(subagentUpdates.at(-1)).toMatchObject({
			kind: "finish",
			externalId: "task-call-1",
			status: "completed",
			output: "Found 3 subagent files.",
		});

		expect(lifecycles.map(item => item.status)).toEqual(["started", "completed"]);
		const childTranscript = bridge.getSessionFile("task-call-1");
		expect(childTranscript).toBeDefined();
		expect(await readSubagentAgentName(childTranscript!)).toBe("Explore");
	});
});

describe("ACP dialect subagent extraction", () => {
	it("extracts Grok subagent_spawned / subagent_progress / subagent_finished and strips machine blocks", () => {
		const dialect = resolveAcpDialect("grok");
		expect(dialect).toBeDefined();

		const spawned = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "subagent_spawned",
			subagent_id: "grok-sub-1",
			subagent_type: "researcher",
			description: "Audit ACP protocol",
			parent_prompt_id: "prompt-9",
		} as unknown as SessionUpdate);
		expect(spawned).toEqual([
			{
				kind: "spawn",
				externalId: "grok-sub-1",
				childSessionId: "grok-sub-1",
				agent: "researcher",
				task: "Audit ACP protocol",
				description: "Audit ACP protocol",
				parentToolCallId: "prompt-9",
			},
		]);

		const progress = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "subagent_progress",
			subagent_id: "grok-sub-1",
			tokens_used: 4200,
		} as unknown as SessionUpdate);
		expect(progress).toEqual([{ kind: "progress", externalId: "grok-sub-1", tokens: 4200 }]);

		const finished = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "subagent_finished",
			subagent_id: "grok-sub-1",
			status: "completed",
			tokens_used: 5100,
			output: "<subagent_meta>ok</subagent_meta>\nAll checks green.",
		} as unknown as SessionUpdate);
		expect(finished).toEqual([
			{
				kind: "finish",
				externalId: "grok-sub-1",
				status: "completed",
				output: "All checks green.",
				tokens: 5100,
			},
		]);
	});

	it("extracts OpenCode / generic ACP subagent tool_call and tool_call_update lifecycle", () => {
		const dialect = resolveAcpDialect("opencode");

		const started = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "tool_call",
			toolCallId: "oc-task-1",
			title: "Task",
			status: "in_progress",
			rawInput: {
				subagent_type: "explore",
				description: "Map sidebar tree",
				prompt: "Inspect multi-host-sidebar.ts",
			},
		} as unknown as SessionUpdate);
		expect(started).toEqual([
			{
				kind: "spawn",
				externalId: "oc-task-1",
				agent: "explore",
				task: "Inspect multi-host-sidebar.ts",
				description: "Map sidebar tree",
				parentToolCallId: "oc-task-1",
			},
		]);

		const completed = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "tool_call_update",
			toolCallId: "oc-task-1",
			title: "Task",
			status: "completed",
			rawInput: { subagent_type: "explore" },
			rawOutput: { output: "Sidebar tree verified." },
		} as unknown as SessionUpdate);
		expect(completed).toEqual([
			{
				kind: "finish",
				externalId: "oc-task-1",
				status: "completed",
				output: "Sidebar tree verified.",
			},
		]);

		// Ordinary non-subagent tool calls must not trigger subagent extraction.
		const ordinary = extractAcpSubagentUpdates(dialect, {
			sessionUpdate: "tool_call",
			toolCallId: "bash-1",
			title: "bash",
			status: "in_progress",
			rawInput: { command: "ls" },
		} as unknown as SessionUpdate);
		expect(ordinary).toEqual([]);
	});
});

describe("CodexDriver subagent routing", () => {
	it("tracks collabAgentToolCall spawns and isolates child-thread notifications from parent stream", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => lifecycles.push(data as SubagentLifecyclePayload));

		const bridge = new ExternalSubagentBridge({
			eventBus,
			sessionId: parentSessionId,
			parentSessionFile: parentFile,
			cwd: dir,
			engineId: "codex",
			textEmitThrottleMs: 0,
		});
		const parentUpdates: Array<Record<string, unknown>> = [];
		const subagentUpdates: LocalSubagentUpdate[] = [];

		codexDriver = new CodexDriver(
			{ id: "codex", command: process.execPath, args: [CODEX_FIXTURE], env: { MOCK_CODEX_SUBAGENT: "1" } },
			{
				onUpdate: update => parentUpdates.push(update as Record<string, unknown>),
				onSubagentUpdate: update => {
					subagentUpdates.push(update);
					bridge.apply(update);
				},
			},
		);

		await codexDriver.start();
		const result = await codexDriver.prompt("audit");
		expect(result.stopReason).toBe("stop");

		// Parent stream must only contain parent answer, never the child thread's message.
		const parentTexts = parentUpdates
			.map(u =>
				(u.update as { sessionUpdate?: string; content?: { text?: string } })?.sessionUpdate ===
				"agent_message_chunk"
					? (u.update as { content?: { text?: string } })?.content?.text
					: undefined,
			)
			.filter(Boolean);
		expect(parentTexts).toEqual(["mock answer"]);

		expect(subagentUpdates[0]).toMatchObject({
			kind: "spawn",
			externalId: "thread-child-99",
			agent: "codex-subagent",
			model: "gpt-5.4-mini",
		});
		expect(subagentUpdates.some(u => u.kind === "progress" && u.completedTool?.tool === "bash")).toBe(true);
		expect(subagentUpdates.some(u => u.kind === "progress" && u.textDelta === "Child found 2 issues.")).toBe(true);
		expect(
			subagentUpdates.some(
				u => u.kind === "finish" && u.externalId === "thread-child-99" && u.status === "completed",
			),
		).toBe(true);

		expect(lifecycles.map(item => item.status)).toEqual(["started", "completed"]);
		const childTranscript = bridge.getSessionFile("thread-child-99");
		expect(childTranscript).toBeDefined();
		expect(await readSubagentAgentName(childTranscript!)).toBe("codex-subagent");
	});
});

describe("External subagent single-agent cancellation", () => {
	it("ExternalSubagentBridge.cancelById forwards externalId and childSessionId and transitions state to aborted", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => lifecycles.push(data as SubagentLifecyclePayload));

		const canceled: Array<{ externalId: string; childSessionId?: string }> = [];
		const bridge = new ExternalSubagentBridge({
			eventBus,
			sessionId: parentSessionId,
			parentSessionFile: parentFile,
			cwd: dir,
			engineId: "grok",
			textEmitThrottleMs: 0,
			onCancelSubagent: async (externalId, options) => {
				canceled.push({ externalId, childSessionId: options?.childSessionId });
				return true;
			},
		});

		bridge.apply({
			kind: "spawn",
			externalId: "grok-sub-42",
			childSessionId: "grok-child-sess-42",
			agent: "researcher",
			description: "Inspect protocol",
		});

		const agentId = bridge.getAgentId("grok-sub-42");
		expect(agentId).toBeDefined();
		expect(bridge.hasAgent(agentId!)).toBe(true);
		expect(bridge.listRunning().map(item => item.id)).toEqual([agentId!]);
		expect(bridge.getSummary(agentId!)?.status).toBe("running");

		const ok = await bridge.cancelById(agentId!);
		expect(ok).toBe(true);
		expect(canceled).toEqual([{ externalId: "grok-sub-42", childSessionId: "grok-child-sess-42" }]);
		expect(bridge.listRunning()).toEqual([]);
		expect(bridge.getSummary(agentId!)).toBeUndefined();
		expect(lifecycles.map(item => item.status)).toEqual(["started", "aborted"]);
	});

	it("ClaudeDriver.cancelSubagent sends stop_task control_request without aborting the parent turn", async () => {
		const subagentUpdates: LocalSubagentUpdate[] = [];
		let resolveSpawned!: () => void;
		const spawned = new Promise<void>(resolve => {
			resolveSpawned = resolve;
		});

		driver = new ClaudeDriver(
			{ id: "claude", command: process.execPath, args: [CLAUDE_FIXTURE], env: { MOCK_CLAUDE_SUBAGENT_HANG: "1" } },
			{
				onSubagentUpdate: update => {
					subagentUpdates.push(update);
					if (update.kind === "spawn" && update.externalId === "task-call-hang") resolveSpawned();
				},
			},
		);

		await driver.start();
		const promptPromise = driver.prompt("run hang task");
		await spawned;

		const cancelled = await driver.cancelSubagent("task-call-hang");
		expect(cancelled).toBe(true);

		const result = await promptPromise;
		expect(result.stopReason).toBe("stop");
		expect(
			subagentUpdates.some(u => u.kind === "finish" && u.externalId === "task-call-hang" && u.status === "failed"),
		).toBe(true);
	});

	it("CodexDriver.cancelSubagent sends turn/interrupt for child thread without aborting the parent turn", async () => {
		const parentUpdates: Array<Record<string, unknown>> = [];
		const subagentUpdates: LocalSubagentUpdate[] = [];
		let resolveSpawned!: () => void;
		const spawned = new Promise<void>(resolve => {
			resolveSpawned = resolve;
		});

		codexDriver = new CodexDriver(
			{ id: "codex", command: process.execPath, args: [CODEX_FIXTURE], env: { MOCK_CODEX_SUBAGENT_HANG: "1" } },
			{
				onUpdate: update => parentUpdates.push(update as Record<string, unknown>),
				onSubagentUpdate: update => {
					subagentUpdates.push(update);
					if (update.kind === "spawn" && update.externalId === "thread-child-hang") resolveSpawned();
				},
			},
		);

		await codexDriver.start();
		const promptPromise = codexDriver.prompt("run hang child");
		await spawned;
		// Give the child turn/started notification a tick to populate #childTurns.
		await Bun.sleep(25);

		const cancelled = await codexDriver.cancelSubagent("thread-child-hang");
		expect(cancelled).toBe(true);

		const result = await promptPromise;
		expect(result.stopReason).toBe("stop");
		const parentTexts = parentUpdates
			.map(u =>
				(u.update as { sessionUpdate?: string; content?: { text?: string } })?.sessionUpdate ===
				"agent_message_chunk"
					? (u.update as { content?: { text?: string } })?.content?.text
					: undefined,
			)
			.filter(Boolean)
			.join("");
		expect(parentTexts).toBe("parent-continued:thread-child-hang:child-turn-77");
	});

	it("AgentsService.kill and AgentsService.list route external subagent cancellation through provider.ts", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const canceled: Array<{ externalId: string; childSessionId?: string }> = [];
		let releasePrompt!: () => void;
		const promptGate = new Promise<void>(resolve => {
			releasePrompt = resolve;
		});

		registerLocalAcpDriver({
			sessionId: parentSessionId,
			session: {} as never,
			eventBus,
			sessionFile: parentFile,
			cwd: dir,
			resolveKind: () => "acp",
			resolveSpec: id => ({ id, command: "bun", args: [], cwd: dir }),
			createDriver: (_spec, hooks) =>
				({
					sessionId: "acp-parent-1",
					async start() {
						return { sessionId: "acp-parent-1" };
					},
					async prompt() {
						hooks.onSubagentUpdate?.({
							kind: "spawn",
							externalId: "ext-sub-9",
							childSessionId: "acp-child-9",
							agent: "Explore",
							description: "Long search",
						});
						await promptGate;
						return { stopReason: "end_turn" };
					},
					async cancel() {
						releasePrompt();
					},
					async cancelSubagent(externalId: string, options?: { childSessionId?: string }) {
						canceled.push({ externalId, childSessionId: options?.childSessionId });
						releasePrompt();
						return true;
					},
					async dispose() {},
				}) as never,
		});

		const api = getCustomApi(LOCAL_ACP_API);
		expect(api).toBeDefined();
		const stream = api!.streamSimple(
			localAgentModel("grok"),
			{
				messages: [{ role: "user", content: "start", timestamp: Date.now() }],
			},
			{ sessionId: parentSessionId },
		);

		const agentsService = new AgentsService({
			get: () => undefined,
			knownSessions: async () => [],
		});

		let liveAgentId: string | undefined;
		for (let i = 0; i < 60; i++) {
			const listed = await agentsService.list();
			const match = listed.agents.find(a => a.parentId === parentSessionId);
			if (match && typeof match.id === "string") {
				liveAgentId = match.id;
				break;
			}
			await Bun.sleep(10);
		}
		expect(liveAgentId).toBeDefined();

		const killRes = await agentsService.kill({ agentId: liveAgentId! });
		expect(killRes).toEqual({ ok: true });
		expect(canceled).toEqual([{ externalId: "ext-sub-9", childSessionId: "acp-child-9" }]);

		// Wait for stream completion so cleanup is tidy.
		for await (const _ of stream) {
			// drain
		}
		const afterList = await agentsService.list();
		expect(afterList.agents.some(a => a.id === liveAgentId)).toBe(false);
	});

	it("Grok dialect builds _x.ai/subagent/cancel request and parses cancelled / already_finished / not_found", () => {
		const dialect = resolveAcpDialect("grok");
		expect(dialect?.subagentStop).toBeDefined();
		expect(dialect!.subagentStop!.request("parent-s1", "grok-sub-7")).toEqual({
			method: "_x.ai/subagent/cancel",
			params: { sessionId: "parent-s1", subagentId: "grok-sub-7" },
		});
		expect(
			dialect!.subagentStop!.parseResponse(
				{ result: { subagentId: "grok-sub-7", cancelled: true, outcome: { kind: "cancelled" } } },
				"grok-sub-7",
			),
		).toEqual({ cancelled: true });
		expect(
			dialect!.subagentStop!.parseResponse(
				{
					result: {
						subagentId: "grok-sub-7",
						cancelled: false,
						outcome: { kind: "already_finished", status: "completed" },
					},
				},
				"grok-sub-7",
			),
		).toEqual({ cancelled: false, alreadyFinished: true });
		expect(
			dialect!.subagentStop!.parseResponse(
				{ result: { subagentId: "grok-sub-7", cancelled: false, outcome: { kind: "not_found" } } },
				"grok-sub-7",
			),
		).toEqual({ cancelled: false });
	});

	it("CodexDriver.sendSubagentMessage sends turn/start to child thread without polluting parent stream", async () => {
		const parentUpdates: Array<Record<string, unknown>> = [];
		const subagentUpdates: LocalSubagentUpdate[] = [];

		codexDriver = new CodexDriver(
			{ id: "codex", command: process.execPath, args: [CODEX_FIXTURE], env: { MOCK_CODEX_SUBAGENT: "1" } },
			{
				onUpdate: update => parentUpdates.push(update as Record<string, unknown>),
				onSubagentUpdate: update => subagentUpdates.push(update),
			},
		);

		await codexDriver.start();
		const initial = await codexDriver.prompt("audit");
		expect(initial.stopReason).toBe("stop");

		const sent = await codexDriver.sendSubagentMessage("thread-child-99", "recheck edge cases");
		expect(sent).toBe(true);
		await Bun.sleep(40);

		expect(
			subagentUpdates.some(
				u =>
					u.kind === "progress" &&
					u.externalId === "thread-child-99" &&
					u.textDelta === "child-followup:recheck edge cases",
			),
		).toBe(true);
		const parentTexts = parentUpdates
			.map(u =>
				(u.update as { sessionUpdate?: string; content?: { text?: string } })?.sessionUpdate ===
				"agent_message_chunk"
					? (u.update as { content?: { text?: string } })?.content?.text
					: undefined,
			)
			.filter(Boolean);
		expect(parentTexts).toEqual(["mock answer"]);
	});

	it("AgentsService exposes per-subagent capabilities, routes Codex chat, rejects revive, and refuses parent-aborting kill", async () => {
		const { dir, parentFile, parentSessionId } = makeTempParentSessionFile();
		const eventBus = new EventBus();
		const sentMessages: Array<{ externalId: string; text: string }> = [];
		let parentCancelled = false;
		let releasePrompt!: () => void;
		const promptGate = new Promise<void>(resolve => {
			releasePrompt = resolve;
		});

		registerLocalAcpDriver({
			sessionId: parentSessionId,
			session: {} as never,
			eventBus,
			sessionFile: parentFile,
			cwd: dir,
			resolveKind: () => "acp",
			resolveSpec: id => ({ id, command: "bun", args: [], cwd: dir }),
			createDriver: (_spec, hooks) =>
				({
					sessionId: "acp-parent-1",
					async start() {
						return { sessionId: "acp-parent-1" };
					},
					async prompt() {
						hooks.onSubagentUpdate?.({
							kind: "spawn",
							externalId: "ext-codex-1",
							agent: "codex-subagent",
							description: "Follow-up capable child",
						});
						hooks.onSubagentUpdate?.({
							kind: "spawn",
							externalId: "ext-no-stop-2",
							agent: "Explore",
							description: "No child session id",
						});
						await promptGate;
						return { stopReason: "end_turn" };
					},
					async cancel() {
						parentCancelled = true;
						releasePrompt();
					},
					canCancelSubagent(externalId: string) {
						return externalId === "ext-codex-1";
					},
					async cancelSubagent(externalId: string) {
						return externalId === "ext-codex-1";
					},
					async sendSubagentMessage(externalId: string, text: string) {
						sentMessages.push({ externalId, text });
						return true;
					},
					async dispose() {},
				}) as never,
		});

		const api = getCustomApi(LOCAL_ACP_API);
		const stream = api!.streamSimple(
			localAgentModel("codex"),
			{ messages: [{ role: "user", content: "go", timestamp: Date.now() }] },
			{ sessionId: parentSessionId },
		);

		const agentsService = new AgentsService({
			get: () => undefined,
			knownSessions: async () => [],
		});

		let codexRow: Record<string, unknown> | undefined;
		let noStopRow: Record<string, unknown> | undefined;
		for (let i = 0; i < 60; i++) {
			const listed = await agentsService.list();
			codexRow = listed.agents.find(a => a.displayName === "Follow-up capable child");
			noStopRow = listed.agents.find(a => a.displayName === "No child session id");
			if (codexRow && noStopRow) break;
			await Bun.sleep(10);
		}
		expect(codexRow?.capabilities).toEqual({ canKill: true, canRevive: false, canChat: true });
		expect(noStopRow?.capabilities).toEqual({ canKill: false, canRevive: false, canChat: true });

		// Refusing to cancel an ACP subagent without an independent stop target must NOT abort the parent.
		const refusedKill = await agentsService.kill({ agentId: noStopRow!.id });
		expect(refusedKill.ok).toBe(false);
		expect(parentCancelled).toBe(false);

		// Follow-up chat routes to sendSubagentMessage.
		const chatRes = await agentsService.chat({ agentId: codexRow!.id, text: "check tests too" });
		expect(chatRes.ok).toBe(true);
		expect(sentMessages).toEqual([{ externalId: "ext-codex-1", text: "check tests too" }]);

		// Revive on external subagent throws a clear error instead of opaque registry miss.
		await expect(agentsService.revive({ agentId: codexRow!.id })).rejects.toThrow("does not support revive");

		releasePrompt();
		for await (const _ of stream) {
			// drain
		}
	});
});

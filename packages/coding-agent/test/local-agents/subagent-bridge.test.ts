import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readTranscriptSessionId, sessionProductDir } from "../../src/daemon/subagent-transcripts";
import { ClaudeDriver } from "../../src/local-agents/claude-driver";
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

let tempDir: string | undefined;
let driver: ClaudeDriver | undefined;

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
	await driver?.dispose().catch(() => {});
	driver = undefined;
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

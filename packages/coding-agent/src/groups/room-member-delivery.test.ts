import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@musepi/pi-agent-core";
import { createMockModel } from "@musepi/pi-ai/providers/mock";
import { getBundledModel } from "@musepi/pi-catalog/models";
import { getAgentDir, pathIsWithin, Snowflake } from "@musepi/pi-utils";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import { writeBot } from "../bots/store";
import { readGroup, writeGroup } from "./store";

// session-host freezes JOURNAL_DIR at import time; isolate it before loading.
const daemon = isolateDaemonDirForTest("room-member-delivery-daemon-", import.meta.dir, "room member delivery tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface FakeCall {
	text: string;
	options?: Record<string, unknown>;
}

interface FakeSessionState {
	streaming: boolean;
	promptCalls: FakeCall[];
	userCalls: FakeCall[];
	promptWhileStreaming: boolean[];
	promptDelayMs: number;
	reply: string;
	activePrompts: number;
	maxConcurrentPrompts: number;
	promptGate: Promise<void> | null;
	waitForIdleCalls: number;
}

interface Row {
	sessionId: string;
	seq: number;
	role: string;
	content: string;
	timestamp: number;
}

async function hostForTest() {
	if (!pathIsWithin(daemon.daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR outside ${daemon.daemonDir}`);
	}
	const configRoot = await isolateConfigRootForTest("room-member-config-");
	const agentDir = await isolateAgentDirForTest("room-member-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	expect(pathIsWithin(os.tmpdir(), agentDir)).toBe(true);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const host = new DaemonSessionHost({ botQueuedReplyTimeoutMs: 2_000 });
	cleanups.push(() => host.dispose());
	const rows = new Map<string, Row[]>();
	const storeSpy = spyOn(host.viewStore, "messagesFor").mockImplementation((sessionId, limit = 500, tail = false) => {
		const all = [...(rows.get(sessionId) ?? [])];
		return (tail ? all.slice(-limit) : all.slice(0, limit)) as never;
	});
	cleanups.push(() => storeSpy.mockRestore());
	return { host, agentDir, rows };
}

function pushRow(rows: Map<string, Row[]>, sessionId: string, role: string, content: string): Row {
	const list = rows.get(sessionId) ?? [];
	const row: Row = { sessionId, seq: list.length, role, content, timestamp: Date.now() };
	list.push(row);
	rows.set(sessionId, list);
	return row;
}

function fakeSession(sessionId: string, rows: Map<string, Row[]>, overrides: Partial<FakeSessionState> = {}) {
	const state: FakeSessionState = {
		streaming: false,
		promptCalls: [],
		userCalls: [],
		promptWhileStreaming: [],
		promptDelayMs: 0,
		reply: "房间回答",
		activePrompts: 0,
		maxConcurrentPrompts: 0,
		promptGate: null,
		waitForIdleCalls: 0,
		...overrides,
	};
	const agentSession = {
		get isStreaming() {
			return state.streaming;
		},
		async prompt(text: string, options?: Record<string, unknown>) {
			state.promptWhileStreaming.push(state.streaming);
			state.promptCalls.push({ text, options });
			state.activePrompts += 1;
			state.maxConcurrentPrompts = Math.max(state.maxConcurrentPrompts, state.activePrompts);
			try {
				if (state.promptGate) await state.promptGate;
				if (state.promptDelayMs > 0) await Bun.sleep(state.promptDelayMs);
				// Mirror a persisted developer prompt entry before its answer so
				// entry seq numbering matches a real session (baseline 0 → dev 0
				// → assistant 1).
				pushRow(rows, sessionId, "developer", text);
				pushRow(rows, sessionId, "assistant", state.reply);
				return true;
			} finally {
				state.activePrompts -= 1;
			}
		},
		async sendUserMessage(text: string, options?: Record<string, unknown>) {
			state.userCalls.push({ text, options });
		},
		async waitForIdle() {
			state.waitForIdleCalls += 1;
			while (state.streaming) await Bun.sleep(5);
		},
	};
	return {
		state,
		live: { sessionId, agentSession },
	};
}

function wireHost(
	host: InstanceType<typeof DaemonSessionHost>,
	liveFor: (botId: string) => { sessionId: string; agentSession: unknown },
) {
	const stub = host as unknown as Record<string, unknown>;
	stub.createSession = async ({ botId }: { botId: string }) => ({ sessionId: liveFor(botId).sessionId });
	const getLive = (sessionId: string) => {
		for (const botId of ["hagen", "leo", "real"]) {
			const live = liveFor(botId);
			if (live.sessionId === sessionId) return live;
		}
		return undefined;
	};
	stub.get = getLive;
	stub.activate = async (sessionId: string) => getLive(sessionId);
}

function writeDesignRoom(agentDir: string): void {
	writeBot({ id: "hagen", name: "Hagen" }, agentDir);
	writeBot({ id: "leo", name: "Leo" }, agentDir);
	writeGroup(
		{
			id: "design",
			name: "Design room",
			memberIds: ["hagen", "leo"],
			bulletin: "先对齐再动手",
			goal: { objective: "发布 0.8.2", status: "active", updatedAt: 1 },
			todos: [
				{ id: "t1", text: "修登录", createdAt: 1 },
				{ id: "t2", text: "写文档", done: true, createdAt: 2 },
			],
			tasks: [
				{
					id: "k1",
					title: "画图",
					botId: "hagen",
					status: "doing",
					progress: "一半",
					createdAt: 1,
					updatedAt: 2,
				},
			],
		},
		agentDir,
	);
}

describe("room member turn delivery", () => {
	it("delivers the room prompt through a hidden synthetic developer message and returns the reply", async () => {
		const { host, agentDir, rows } = await hostForTest();
		writeDesignRoom(agentDir);
		pushRow(rows, "sess-hagen", "assistant", "之前的话");
		const fake = fakeSession("sess-hagen", rows);
		wireHost(host, () => fake.live);

		const reply = await host.runRoomMemberTurn({
			botId: "hagen",
			groupId: "design",
			roomSessionId: "sess-room",
			text: "@Hagen 看一下配色",
			addressed: "mentioned",
		});

		expect(reply).toBe("房间回答");
		// The room turn must never enter the member's visible user conversation.
		expect(fake.state.userCalls).toHaveLength(0);
		expect(fake.state.promptCalls).toHaveLength(1);
		const call = fake.state.promptCalls[0]!;
		expect(call.options).toMatchObject({ synthetic: true, expandPromptTemplates: false });
		// The hidden turn still carries every room-context piece the model reads.
		for (const piece of [
			"[房间「Design room」]",
			"你正在一个群聊里",
			"房间说明：先对齐再动手",
			"房间目标（进行中）：发布 0.8.2",
			"房间共享待办（未完成 1 项",
			"- 修登录",
			"房间任务板（未完成 1 项",
			"- [进行中] 画图（@Hagen） — 进度：一半",
			"这一条直接点名了你，请由你回答。",
			"@Hagen 看一下配色",
		]) {
			expect(call.text).toContain(piece);
		}
		// Completed to-dos do not ride along.
		expect(call.text).not.toContain("写文档");
	});

	it("does not queue or steer a user message into a busy member; waits for idle, then runs the hidden prompt", async () => {
		const { host, agentDir, rows } = await hostForTest();
		writeDesignRoom(agentDir);
		const fake = fakeSession("sess-hagen", rows, { streaming: true });
		wireHost(host, () => fake.live);
		setTimeout(() => {
			fake.state.streaming = false;
		}, 40);

		const reply = await host.runRoomMemberTurn({
			botId: "hagen",
			groupId: "design",
			roomSessionId: "sess-room",
			text: "在吗",
		});

		expect(reply).toBe("房间回答");
		expect(fake.state.userCalls).toHaveLength(0);
		expect(fake.state.promptCalls).toHaveLength(1);
		expect(fake.state.promptWhileStreaming).toEqual([false]);
		expect(fake.state.waitForIdleCalls).toBeGreaterThanOrEqual(1);
	});

	it("dedupes the same room message while in flight and runs distinct room turns for one member one after another", async () => {
		const { host, agentDir, rows } = await hostForTest();
		writeDesignRoom(agentDir);
		const fake = fakeSession("sess-hagen", rows, { promptDelayMs: 20 });
		wireHost(host, () => fake.live);

		const input = { botId: "hagen", groupId: "design", roomSessionId: "sess-room", text: "同一句话" };
		const [a, b] = await Promise.all([host.runRoomMemberTurn(input), host.runRoomMemberTurn(input)]);
		expect(a).toBe("房间回答");
		expect(b).toBe("房间回答");
		expect(fake.state.promptCalls).toHaveLength(1);

		const [c, d] = await Promise.all([
			host.runRoomMemberTurn({ ...input, text: "第一句话" }),
			host.runRoomMemberTurn({ ...input, text: "第二句话" }),
		]);
		expect(c).toBe("房间回答");
		expect(d).toBe("房间回答");
		expect(fake.state.promptCalls).toHaveLength(3);
		expect(fake.state.maxConcurrentPrompts).toBe(1);
	});

	it("with a real AgentSession: a busy turn finishes unsteered; the room prompt is a hidden developer message and no user queue entry appears", async () => {
		const { host, agentDir } = await hostForTest();
		writeDesignRoom(agentDir);
		const tempDir = path.join(os.tmpdir(), `room-member-real-${Snowflake.next()}`);
		fs.mkdirSync(tempDir, { recursive: true });
		const model = getBundledModel("anthropic", "claude-sonnet-4-5")!;
		const mock = createMockModel({
			responses: [{ content: ["working on user task"], delayMs: 150 }, { content: ["room reply from model"] }],
		});
		const agent = new Agent({
			getApiKey: () => "test-key",
			initialState: { model, systemPrompt: ["Test"], tools: [] },
			streamFn: mock.stream,
		});
		const { AgentSession } = await import("../session/agent-session");
		const { Settings } = await import("../config/settings");
		const { AuthStorage } = await import("../session/auth-storage");
		const { ModelRegistry } = await import("../config/model-registry");
		const { SessionManager } = await import("../session/session-manager");
		const sessionManager = SessionManager.inMemory();
		const settings = Settings.isolated({ "compaction.enabled": false });
		const authStorage = await AuthStorage.create(path.join(tempDir, "auth.db"));
		authStorage.setRuntimeApiKey("anthropic", "test-key");
		const modelRegistry = new ModelRegistry(authStorage, path.join(tempDir, "models.yml"));
		const session = new AgentSession({ agent, sessionManager, settings, modelRegistry });
		cleanups.push(async () => {
			await session.dispose();
			authStorage.close();
			fs.rmSync(tempDir, { recursive: true, force: true });
		});

		// The host reply reader sees the real session's messages.
		const rows = new Map<string, Row[]>();
		const syncRows = (): void => {
			const list: Row[] = [];
			for (const entry of sessionManager.getEntries()) {
				if (entry.type !== "message") continue;
				const message = entry.message as { role?: string; content?: unknown };
				const content =
					typeof message.content === "string"
						? message.content
						: Array.isArray(message.content)
							? message.content
									.map(block =>
										block && typeof block === "object" && "text" in block
											? String((block as { text?: unknown }).text ?? "")
											: "",
									)
									.join("")
							: "";
				list.push({
					sessionId: "sess-real",
					seq: list.length,
					role: String(message.role ?? ""),
					content,
					timestamp: 0,
				});
			}
			rows.set("sess-real", list);
		};
		const realStoreSpy = spyOn(host.viewStore, "messagesFor").mockImplementation(
			(sessionId, limit = 500, tail = false) => {
				syncRows();
				const all = [...(rows.get(sessionId) ?? [])];
				return (tail ? all.slice(-limit) : all.slice(0, limit)) as never;
			},
		);
		cleanups.push(() => realStoreSpy.mockRestore());
		const stub = host as unknown as Record<string, unknown>;
		stub.createSession = async () => ({ sessionId: "sess-real" });
		const getRealLive = (sessionId: string) =>
			sessionId === "sess-real" ? { sessionId, agentSession: session } : undefined;
		stub.get = getRealLive;
		stub.activate = async (sessionId: string) => getRealLive(sessionId);

		const firstTurn = session.prompt("user starts a long task");
		// Wait for the first turn to be streaming.
		for (let i = 0; i < 100 && !session.isStreaming; i++) await Bun.sleep(5);
		expect(session.isStreaming).toBe(true);

		const roomTurn = host.runRoomMemberTurn({
			botId: "hagen",
			groupId: "design",
			roomSessionId: "sess-room",
			text: "@Hagen 房间里的问题",
			addressed: "mentioned",
		});
		// While the first turn is still running, the room prompt must not be
		// sitting in either user queue.
		await Bun.sleep(30);
		expect(session.getQueuedMessageSnapshot().steering).toEqual([]);
		expect(session.getQueuedMessageSnapshot().followUp).toEqual([]);

		await firstTurn;
		const roomReply = await roomTurn;
		expect(roomReply).toBe("room reply from model");

		const messages = sessionManager
			.getEntries()
			.flatMap(entry => (entry.type === "message" ? [entry.message as { role?: string; content?: unknown }] : []));
		const textOf = (content: unknown): string =>
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content
							.map(block =>
								block && typeof block === "object" && "text" in block
									? String((block as { text?: unknown }).text ?? "")
									: "",
							)
							.join("")
					: "";
		const userTexts = messages.filter(message => message.role === "user").map(message => textOf(message.content));
		expect(userTexts.join("\n")).toContain("user starts a long task");
		expect(userTexts.join("\n")).not.toContain("[房间");
		const developerTexts = messages
			.filter(message => message.role === "developer")
			.map(message => textOf(message.content));
		expect(
			developerTexts.some(text => text.includes("[房间「Design room」]") && text.includes("@Hagen 房间里的问题")),
		).toBe(true);
		// No tool result was skipped by a queued user steer (the hidden prompt
		// never occupies the steering queue).
		expect(session.getQueuedMessages().steering).toEqual([]);
		expect(readGroup("design", agentDir)?.id).toBe("design");
	}, 30_000);
});

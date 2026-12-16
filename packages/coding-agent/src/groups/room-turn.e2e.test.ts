import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as path from "node:path";
import * as ai from "@musepi/pi-ai";
import { getAgentDir, pathIsWithin } from "@musepi/pi-utils";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import { writeBot } from "../bots/store";
import { GroupService } from "../daemon/services/group-service";
import type { DaemonSessionHost as DaemonHost } from "../daemon/session-host";
import { ViewStore, viewStorePath } from "../daemon/view-store";
import { readGroup, writeGroup } from "./store";

/**
 * The room turn, end to end on a real daemon host.
 *
 * Everything below this line has unit tests: routing picks a member, the
 * orchestrator calls it, the host appends to the timeline. What was never
 * proven is that the three fit together — so this drives `GroupService.send`
 * on a real host and reads the ROOM's own transcript afterwards.
 *
 * The member's model call is stubbed at the host boundary: `runRoomMemberTurn`
 * is replaced, because a real turn needs a provider. Everything else — the
 * room session, the timeline append, routing, the service wiring — is the real
 * code path.
 */

const daemon = isolateDaemonDirForTest("room-turn-daemon-", import.meta.dir, "room turn e2e");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostForTest(): Promise<{ host: DaemonHost; agentDir: string }> {
	if (!pathIsWithin(daemon.daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR outside the isolated daemon dir`);
	}
	const configRoot = await isolateConfigRootForTest("room-turn-config-");
	const agentDir = await isolateAgentDirForTest("room-turn-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const host = new DaemonSessionHost();
	cleanups.push(() => host.dispose());
	return { host, agentDir };
}

describe("a room turn on a real host", () => {
	it("writes the person's line, runs the routed member, and writes its answer back", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "hagen", name: "Hagen" }, agentDir);
		writeBot({ id: "leo", name: "Leo" }, agentDir);
		writeGroup({ id: "routed", name: "Routed", memberIds: ["hagen", "leo"] }, agentDir);

		// The member's turn is the one thing a daemon test cannot run: it needs a
		// provider. Stub it at the host boundary and keep every other step real.
		const asked: string[] = [];
		const original = host.runRoomMemberTurn.bind(host);
		host.runRoomMemberTurn = async input => {
			asked.push(input.botId);
			return `已回答：${input.text}`;
		};

		const service = new GroupService(agentDir, {
			groupSession: id => host.findGroupSession(id),
			groupActivity: id => host.groupActivity(id),
			deleteSession: id => host.deleteSession(id),
			roomSession: async id => (await host.createSession({ groupId: id })).sessionId,
			runMemberTurn: input => host.runRoomMemberTurn(input),
			appendRoomMessage: (sessionId, message) => host.appendRoomMessage(sessionId, message),
		});

		try {
			const result = await service.send({ id: "routed", text: "@Leo 看一下配色" });
			// The routed member is the one that answered — routing, orchestration and
			// the service wiring all had to agree for this to be "leo".
			expect(asked).toEqual(["leo"]);
			expect(result.spoke).toEqual([{ botId: "leo", text: "已回答：@Leo 看一下配色" }]);
			expect(result.failed).toEqual([]);

			// And the ROOM's own transcript holds both lines: the person's message
			// and the member's answer, in that order.
			const sessionId = host.findGroupSession("routed");
			expect(sessionId).not.toBeNull();
			// The view-store write is throttled (100ms) and fire-and-forget, so the
			// transcript lands just after the turn settles — waiting for it is what
			// distinguishes "persisted" from "returned to the caller".
			await Bun.sleep(250);
			// Read the room's transcript from the same store `session.list` reads,
			// not from the host's memory.
			const store = new ViewStore(viewStorePath(JOURNAL_DIR));
			cleanups.push(() => store.close());
			// The snapshot's ENTRIES, not the `messages` projection: a room line is a
			// custom-message entry, and the projection only carries chat turns.
			const snap = store.load(sessionId!);
			// Both room lines are in the room's projection exactly once: the
			// person's message and the member's answer. A duplicate would render
			// the same room line twice in the group transcript (live custom events
			// AND a separately projected message_start used to each add an entry).
			const roomLines = (snap?.entries ?? []).filter(
				entry => (entry as { customType?: string }).customType === "room-message",
			);
			expect(roomLines.length).toBe(2);
			expect(roomLines.map(entry => (entry as { content?: unknown }).content)).toEqual([
				"@Leo 看一下配色",
				"已回答：@Leo 看一下配色",
			]);
		} finally {
			host.runRoomMemberTurn = original;
		}
	}, 30_000);

	it("records a message_bot DM in the pair's direct room once, not in the receiver's own room-less chat", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "alice", name: "Alice" }, agentDir);
		writeBot({ id: "bob", name: "Bob" }, agentDir);
		// A real receiver session + live view; stub only the model turn so the
		// delivery can run without a provider.
		const { sessionId: bobSession } = await host.createSession({ botId: "bob" });
		const bobLive = host.get(bobSession);
		expect(bobLive).toBeDefined();
		const delivered: unknown[] = [];
		bobLive!.agentSession.sendUserMessage = (async (...args: unknown[]) => {
			delivered.push(args);
		}) as never;
		const input = {
			fromBotId: "alice",
			botId: "bob",
			mode: "tell" as const,
			message: "只给你看",
			requestIdentity: "call-w443",
		};
		await host.sendBotMessage(input);
		// Same request identity again: the idempotency cache must not duplicate
		// the room line alongside the delivery.
		await host.sendBotMessage(input);
		expect(delivered).toHaveLength(1);

		// The pair's direct room exists under the deterministic id, with the
		// sorted member pair and dm:true so the UI opens the same timeline.
		const room = readGroup("dm-alice-bob", agentDir);
		expect(room?.dm).toBe(true);
		expect(room?.memberIds).toEqual(["alice", "bob"]);
		const dmSession = host.findGroupSession("dm-alice-bob");
		expect(dmSession).not.toBeNull();
		const all = host.get(dmSession!)?.view.snapshot().entries ?? [];
		// Exactly one live room line (the old duplicate came from both the
		// sendCustomMessage event and a manually projected message_start).
		const lines = all.filter(entry => (entry as { customType?: string }).customType === "room-message");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({
			content: "只给你看",
			details: { speakerKind: "bot", botId: "alice", name: "Alice" },
		});
		// The receiver's own 1v1 view gets no room line; its delivery goes
		// through the user-message seam (capsule in the UI).
		const bobEntries = host.get(bobSession)?.view.snapshot().entries ?? [];
		expect(bobEntries.some(entry => (entry as { customType?: string }).customType === "room-message")).toBe(false);
	}, 30_000);

	it("backfills a pre-W443 DM room from stored bot-message deliveries, once, and keeps new lines after them", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "alice-h", name: "Alice" }, agentDir);
		writeBot({ id: "bob-h", name: "Bob" }, agentDir);
		// The old room exists with an empty timeline (the user's blank
		// 「Alice ↔ Bob」 room); its history only lives in Bob's 1v1 session as
		// bot-message deliveries. Unique bot ids keep this test independent of
		// earlier tests sharing the process-wide journal dir.
		writeGroup({ id: "dm-alice-h-bob-h", name: "Alice ↔ Bob", memberIds: ["alice-h", "bob-h"], dm: true }, agentDir);
		const { sessionId: bobSession } = await host.createSession({ botId: "bob-h" });
		const bobLive = host.get(bobSession) ?? (await host.activate(bobSession));
		expect(bobLive).toBeDefined();
		bobLive.view.apply({
			type: "message_start",
			message: {
				role: "user",
				content: "[Alice]\n旧消息",
				displayContext: { kind: "bot-message", fromBotId: "alice-h", fromName: "Alice" },
				timestamp: 1000,
			},
		} as never);
		bobLive.view.apply({
			type: "message_start",
			message: {
				role: "user",
				content: "[Alice · 设计稿]\n第二条旧消息",
				displayContext: { kind: "bot-message", fromBotId: "alice-h", fromName: "Alice", context: "设计稿" },
				timestamp: 2000,
			},
		} as never);
		const { sessionId: roomSessionId } = await host.createSession({ groupId: "dm-alice-h-bob-h" });
		const roomContent = (snap: { entries?: readonly unknown[] }): string[] =>
			(snap.entries ?? [])
				.filter(entry => (entry as { customType?: string }).customType === "room-message")
				.map(entry => String((entry as { content?: unknown }).content ?? ""));
		// Opening/resuming the room serves its snapshot → backfill runs first.
		const first = await host.snapshot(roomSessionId);
		expect(roomContent(first)).toEqual(["旧消息", "第二条旧消息"]);
		// The speaker survives as the sender bot, not Bob (the receiver).
		const oldSpeaker = (first.entries ?? []).find(
			entry => (entry as { customType?: string }).customType === "room-message",
		) as { details?: { speakerKind?: string; botId?: string; name?: string } } | undefined;
		expect(oldSpeaker?.details).toMatchObject({ speakerKind: "bot", botId: "alice-h", name: "Alice" });
		// Re-opening does not duplicate the folded history.
		expect(roomContent(await host.snapshot(roomSessionId))).toEqual(["旧消息", "第二条旧消息"]);

		// A new message via the normal message_bot path lands after the history.
		bobLive.agentSession.sendUserMessage = (async () => {}) as never;
		await host.sendBotMessage({
			fromBotId: "alice-h",
			botId: "bob-h",
			mode: "tell",
			message: "新消息",
			requestIdentity: "w446-new-1",
		});
		const withNew = await host.snapshot(roomSessionId);
		expect(roomContent(withNew)).toEqual(["旧消息", "第二条旧消息", "新消息"]);
		// New bot → bot messages no longer carry the `[Sender]` header into the room.
		expect(roomContent(withNew).at(-1)).toBe("新消息");
	}, 30_000);

	it("gives each member its own session, never the room's", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "hagen", name: "Hagen" }, agentDir);
		writeBot({ id: "leo", name: "Leo" }, agentDir);
		writeGroup({ id: "separate", name: "Separate", memberIds: ["hagen", "leo"] }, agentDir);

		const service = new GroupService(agentDir, {
			groupSession: id => host.findGroupSession(id),
			roomSession: async id => (await host.createSession({ groupId: id })).sessionId,
			runMemberTurn: async () => null,
			appendRoomMessage: async () => {},
			deleteSession: async () => {},
		});

		await service.send({ id: "separate", text: "早上好" });
		const roomSession = host.findGroupSession("separate");
		const hagenSession = host.findBotSession("hagen");
		const leoSession = host.findBotSession("leo");

		// The room's timeline must be its own session: a room that reused a
		// member's conversation would put every member's voice in one bot's chat.
		expect(roomSession).not.toBeNull();
		expect(roomSession).not.toBe(hagenSession);
		expect(roomSession).not.toBe(leoSession);
	});

	it("keeps a member's failure from costing the room the others' answers", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "hagen", name: "Hagen" }, agentDir);
		writeBot({ id: "leo", name: "Leo" }, agentDir);
		writeGroup(
			{
				id: "everyone",
				name: "Everyone",
				memberIds: ["hagen", "leo"],
				responder: { kind: "everyone" },
			},
			agentDir,
		);

		const original = host.runRoomMemberTurn.bind(host);
		host.runRoomMemberTurn = async input => {
			if (input.botId === "leo") throw new Error("provider down");
			return `${input.botId} 回答`;
		};

		const service = new GroupService(agentDir, {
			groupSession: id => host.findGroupSession(id),
			roomSession: async id => (await host.createSession({ groupId: id })).sessionId,
			runMemberTurn: input => host.runRoomMemberTurn(input),
			appendRoomMessage: (sessionId, message) => host.appendRoomMessage(sessionId, message),
			deleteSession: async () => {},
		});

		try {
			const result = await service.send({ id: "everyone", text: "@所有人 报个到" });
			expect(result.spoke.map(entry => entry.botId)).toEqual(["hagen"]);
			expect(result.failed).toEqual([{ botId: "leo", reason: "provider down" }]);
		} finally {
			host.runRoomMemberTurn = original;
		}
	});

	/**
	 * The decision service's fallback, on the real call site.
	 *
	 * `pickDeciderModel` falls back to the room's own model, but the fallback is
	 * only as good as the caller passing it in — and the caller did not, so with
	 * neither `groups.deciderModel` nor a gateway configured every `auto` room
	 * abstained on every message with no error and no log. A unit test of
	 * `decideGroupRoute` cannot see this: the defect lives one layer above it.
	 * This drives `decideGroupResponder` on a real host, which is where the
	 * argument is actually built.
	 */
	it("lets an auto room decide with its own model when no decider is configured", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "hagen", name: "Hagen" }, agentDir);
		writeBot({ id: "leo", name: "Leo" }, agentDir);
		writeGroup({ id: "auto-room", name: "Auto", memberIds: ["hagen", "leo"] }, agentDir);

		// A live room session is the model host: the decider reads its registry,
		// its credentials and its current model.
		await host.createSession({ groupId: "auto-room", modelPattern: "mock/mock-model" });

		const asked: Array<{ model: string; prompt: string }> = [];
		const spy = spyOn(ai, "completeSimple").mockImplementation((async (
			model: { provider: string; id: string },
			context: { messages: Array<{ content: string }> },
		) => {
			asked.push({ model: `${model.provider}/${model.id}`, prompt: context.messages[0]?.content ?? "" });
			return {
				role: "assistant",
				content: [{ type: "text", text: "leo" }],
				api: model.provider,
				provider: model.provider,
				model: model.id,
				usage: {},
				stopReason: "stop",
			};
		}) as never);

		try {
			const answer = await host.decideGroupResponder({
				group: { id: "auto-room", name: "Auto" } as never,
				members: [
					{ id: "hagen", name: "Hagen" },
					{ id: "leo", name: "Leo" },
				],
				text: "看一下配色",
			});
			// The room's own model answered, so routing is not a silent abstention.
			expect(asked).toHaveLength(1);
			expect(asked[0]!.model).toBe("mock/mock-model");
			expect(answer).toBe("leo");
		} finally {
			spy.mockRestore();
		}
	});
});

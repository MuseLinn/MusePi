import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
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
import { writeGroup } from "./store";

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
			const roomText = JSON.stringify(snap?.entries ?? []);
			// Both lines are in the room's projection: the person's message and the
			// member's answer, in the entry list a client reads.
			expect(snap?.entries?.length ?? 0).toBeGreaterThanOrEqual(2);
			expect(roomText).toContain("@Leo 看一下配色");
			expect(roomText).toContain("已回答");
		} finally {
			host.runRoomMemberTurn = original;
		}
	});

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
});

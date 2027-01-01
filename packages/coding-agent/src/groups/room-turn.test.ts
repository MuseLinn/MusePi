import { describe, expect, it } from "bun:test";
import { type RoomMessage, type RoomTurnDeps, runRoomTurn } from "./room-turn";
import type { RouteResult } from "./routing";

/** A room whose members answer from a script, recording every write. */
function room(options: {
	routes?: Record<string, RouteResult>;
	members?: string[];
	replies?: Record<string, string | null | { throws: string }>;
}) {
	const written: RoomMessage[] = [];
	const turns: string[] = [];
	const deps: RoomTurnDeps = {
		roomSession: async () => "room-session",
		route: async (_groupId, text) => options.routes?.[text] ?? { kind: "member", botId: "hagen", reason: "default" },
		memberIds: async () => options.members ?? ["hagen", "leo"],
		memberName: (_id, botId) => botId,
		runMemberTurn: async ({ botId }) => {
			turns.push(botId);
			const reply = options.replies?.[botId];
			if (reply && typeof reply === "object" && "throws" in reply) throw new Error(reply.throws);
			return reply === undefined ? `${botId} said something` : reply;
		},
		appendRoomMessage: async (_sessionId, message) => void written.push(message),
	};
	return { deps, written, turns };
}

describe("runRoomTurn", () => {
	it("writes the person's line first, then the answering member's", async () => {
		const { deps, written } = room({});
		await runRoomTurn(deps, { groupId: "design", text: "在吗" });
		// The person's line lands before any member reads the room, and the
		// member's reply is attributed to that bot rather than to the room.
		expect(written).toEqual([
			{ speaker: { kind: "person" }, text: "在吗" },
			{ speaker: { kind: "bot", botId: "hagen" }, text: "hagen said something" },
		]);
	});

	it("asks every member in the room's own order", async () => {
		const { deps, turns } = room({
			members: ["leo", "hagen"],
			routes: { 全员: { kind: "everyone", reason: "mentioned-all" } },
		});
		const result = await runRoomTurn(deps, { groupId: "design", text: "全员" });
		// Order is the room's, not a sort: it matches the face row on screen.
		expect(turns).toEqual(["leo", "hagen"]);
		expect(result.spoke.map(entry => entry.botId)).toEqual(["leo", "hagen"]);
	});

	it("keeps going when one member fails", async () => {
		const { deps, written } = room({
			routes: { 全员: { kind: "everyone", reason: "mentioned-all" } },
			replies: { leo: { throws: "provider down" } },
		});
		const result = await runRoomTurn(deps, { groupId: "design", text: "全员" });
		// One bot's outage must not cost the room the other's answer.
		expect(result.failed).toEqual([{ botId: "leo", reason: "provider down" }]);
		expect(result.spoke.map(entry => entry.botId)).toEqual(["hagen"]);
		expect(written.filter(message => message.speaker.kind === "bot")).toHaveLength(1);
	});

	it("reports a room nobody was asked to answer", async () => {
		// A `mentions` room stays silent until someone is named; that is not an
		// error, and the caller needs to know it so it can say so.
		const { deps, turns } = room({ routes: { 随意: { kind: "none", reason: "no-member" } } });
		const result = await runRoomTurn(deps, { groupId: "design", text: "随意" });
		expect(turns).toEqual([]);
		expect(result).toEqual({ spoke: [], failed: [], skipped: "no-member" });
	});

	it("attributes a member bot's post to that bot and never routes it back to the poster", async () => {
		const { deps, written, turns } = room({
			routes: { 报平安: { kind: "everyone", reason: "default" } },
		});
		const result = await runRoomTurn(deps, {
			groupId: "design",
			text: "报平安",
			postedBy: { kind: "bot", botId: "hagen" },
		});
		// The poster's line is the bot's own words in the one shared timeline —
		// attributing it to the person would put words in the wrong mouth — and
		// `everyone` still excludes the poster: answering yourself is a loop,
		// not a conversation.
		expect(written[0]).toEqual({ speaker: { kind: "bot", botId: "hagen" }, text: "报平安" });
		expect(turns).toEqual(["leo"]);
		expect(result.spoke.map(entry => entry.botId)).toEqual(["leo"]);
	});

	it("reports when the only routed answer was the posting bot itself", async () => {
		const { deps, turns } = room({});
		const result = await runRoomTurn(deps, {
			groupId: "design",
			text: "在吗",
			postedBy: { kind: "bot", botId: "hagen" },
		});
		// The room's default responder IS the poster: filtering it leaves nobody
		// to answer, and the caller must hear that instead of a silent success.
		expect(turns).toEqual([]);
		expect(result.spoke).toEqual([]);
		expect(result.skipped).toBe("the routed answer was the posting bot itself");
	});

	it("does not record a member whose turn produced no prose", async () => {
		const { deps, written } = room({ replies: { hagen: "  " } });
		const result = await runRoomTurn(deps, { groupId: "design", text: "在吗" });
		// A tool-only turn leaves no line: an empty bubble in the room would read
		// as the bot having nothing to say.
		expect(result.spoke).toEqual([]);
		expect(written).toHaveLength(1);
	});

	it("forwards images on the triggering message and member turns only", async () => {
		const received: Array<{ botId: string; text: string; images?: unknown[] }> = [];
		const { deps, written } = room({});
		const baseRunMemberTurn = deps.runMemberTurn;
		deps.runMemberTurn = async input => {
			received.push({ botId: input.botId, text: input.text, images: input.images });
			return baseRunMemberTurn(input);
		};
		const img = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
		await runRoomTurn(deps, { groupId: "design", text: "", images: [img] });
		expect(written).toEqual([
			{ speaker: { kind: "person" }, text: "", images: [img] },
			{ speaker: { kind: "bot", botId: "hagen" }, text: "hagen said something" },
		]);
		expect(received).toEqual([{ botId: "hagen", text: "", images: [img] }]);
	});
});

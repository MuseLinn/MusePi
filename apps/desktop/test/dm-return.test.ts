import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	dmReturnTarget,
	dmReturnTargetFromMemory,
	rememberLastNonDm,
	resetDmReturnMemory,
	trackLastNonDmSession,
} from "@musepi/client-core/src/lib/dm-return";

afterEach(() => resetDmReturnMemory());

describe("trackLastNonDmSession", () => {
	it("remembers a bot chat as the return target", () => {
		expect(trackLastNonDmSession(null, { sessionId: "bot-chat", roomId: null, room: null })).toBe("bot-chat");
	});

	it("never records the DM session itself while its room record is loading", () => {
		// Regression: switching to the DM session made `roomIsDirect` false for a
		// render, and the old effect overwrote the remembered bot chat with the
		// DM session id. The close capsule then saw prev === current and no-op'd.
		const target = trackLastNonDmSession("bot-chat", {
			sessionId: "dm-session",
			roomId: "dm-alice-bob",
			room: null,
		});
		expect(target).toBe("bot-chat");
	});

	it("does not record a resolved direct room either", () => {
		const target = trackLastNonDmSession("bot-chat", {
			sessionId: "dm-session",
			roomId: "dm-alice-bob",
			room: { id: "dm-alice-bob", dm: true },
		});
		expect(target).toBe("bot-chat");
	});

	it("ignores a stale room record from the previous session", () => {
		const target = trackLastNonDmSession("bot-chat", {
			sessionId: "dm-session",
			roomId: "dm-alice-bob",
			room: { id: "some-other-room", dm: false },
		});
		expect(target).toBe("bot-chat");
	});

	it("records a non-DM group room once its own record resolves", () => {
		const target = trackLastNonDmSession("bot-chat", {
			sessionId: "group-session",
			roomId: "design-room",
			room: { id: "design-room" },
		});
		expect(target).toBe("group-session");
	});

	it("keeps the previous target when the session clears", () => {
		expect(trackLastNonDmSession("bot-chat", { sessionId: null, roomId: null, room: null })).toBe("bot-chat");
	});
});

describe("dmReturnTarget", () => {
	it("returns to the remembered non-DM session", () => {
		expect(dmReturnTarget("bot-chat", "dm-session")).toBe("bot-chat");
	});

	it("is null when the target is missing or is the current DM session", () => {
		expect(dmReturnTarget(null, "dm-session")).toBeNull();
		expect(dmReturnTarget("dm-session", "dm-session")).toBeNull();
	});
});

describe("renderer-wide DM return memory", () => {
	it("remembers the bot chat across the DM session's own tracking updates", () => {
		expect(rememberLastNonDm({ sessionId: "bot-chat", roomId: null, room: null })).toBe("bot-chat");
		// A ChatView remount on the DM session starts a fresh component, but the
		// module-scope memory survives; the DM session never becomes the target.
		expect(rememberLastNonDm({ sessionId: "dm-session", roomId: "dm-a-b", room: null })).toBe("bot-chat");
		expect(rememberLastNonDm({ sessionId: "dm-session", roomId: "dm-a-b", room: { id: "dm-a-b", dm: true } })).toBe(
			"bot-chat",
		);
		expect(dmReturnTargetFromMemory("dm-session")).toBe("bot-chat");
	});

	it("resets to no target on a fresh renderer", () => {
		rememberLastNonDm({ sessionId: "bot-chat", roomId: null, room: null });
		resetDmReturnMemory();
		expect(dmReturnTargetFromMemory("dm-session")).toBeNull();
	});
});

describe("ChatView wiring", () => {
	const src = readFileSync(
		join(import.meta.dir, "../../../packages/client/ui-conversation/src/client/ChatView.tsx"),
		"utf8",
	);

	it("tracks through the renderer-wide memory and closes through the memory target", () => {
		expect(src).toContain("rememberLastNonDm({");
		expect(src).toContain("dmReturnTargetFromMemory(store?.sessionId ?? null)");
		// A component ref did not survive the per-session remount; the old
		// stale-room-order effect is gone too.
		expect(src).not.toContain("lastNonDmSessionRef");
		expect(src).not.toContain("if (current && !roomIsDirect) lastNonDmSessionRef.current = current;");
	});

	it("seeds the bot lane before a bot-chat switch; DM opens carry their room synchronously", () => {
		// Without the seed the first frame after the switch still reads the coder
		// fallback while session.list is in flight. DM paths no longer switch the
		// main session — they open BotDmOverlay over the current chat — so their
		// room id travels in overlay state on the same tick instead of a group
		// seed the return tracker would never read.
		expect(src).toContain('seedAgentRole(sessionId, { id: "bot", ownerId: botId })');
		expect(src).toContain("const dmRoomId = directRoomId(fromBotId, toBotId);");
		expect(src).toContain("roomId: dmRoomId");
		expect(src.match(/setDmOverlay\(\{/g)?.length).toBe(2);
	});
});

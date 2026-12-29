import { describe, expect, it } from "bun:test";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";

describe("GuiSessionStore.promoteSessionId", () => {
	it("promotes a provisional store in place while preserving mountKey, optimistic bubble, working flag, and listeners", () => {
		const store = new GuiSessionStore(
			"pending:temp-1",
			{
				entries: [],
				cursor: 0,
				state: {
					isStreaming: true,
					queuedMessageCount: 0,
					cwd: "C:/workspace",
					participants: [],
				},
			},
			"C:/workspace",
			{},
		);
		const initialMountKey = store.mountKey;
		store.optimisticEcho("你好，首条消息", undefined, undefined, null, "msg:c1:r1");

		let notifications = 0;
		const unsub = store.subscribe(() => {
			notifications += 1;
		});

		const promoted = store.promoteSessionId("real-session-42");
		expect(promoted).toBe(true);
		expect(store.sessionId).toBe("real-session-42");
		expect(store.mountKey).toBe(initialMountKey);
		expect(store.getSnapshot().sessionId).toBe("real-session-42");
		expect(store.getSnapshot().working).toBe(true);
		expect(notifications).toBe(1);

		// Calling optimisticEcho again with the same requestIdentity must be a no-op.
		const entriesBeforeDup = store.getSnapshot().entries.length;
		store.optimisticEcho("你好，首条消息", undefined, undefined, null, "msg:c1:r1");
		expect(store.getSnapshot().entries.length).toBe(entriesBeforeDup);
		expect(entriesBeforeDup).toBe(1);

		// Promoting to the same id is a no-op.
		expect(store.promoteSessionId("real-session-42")).toBe(false);
		expect(notifications).toBe(1);

		// Subsequent live events for the real session apply cleanly to the same store.
		store.apply({
			kind: "agent",
			seq: 1,
			sessionId: "real-session-42",
			payload: {
				type: "message_start",
				message: {
					role: "user",
					content: [{ type: "text", text: "你好，首条消息" }],
					timestamp: Date.now(),
					id: "msg:c1:r1",
				},
			},
		} as never);
		expect(store.getSnapshot().entries.length).toBe(1);

		unsub();
		store.dispose();
	});
});

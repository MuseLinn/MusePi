import { describe, expect, test } from "bun:test";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";

/**
 * Route-wiring regression for the four host-bound RPCs registered in
 * `LEGACY_ROUTES` after the P1 switch extraction: `helper.stop`,
 * `session.reactions` and `session.reactionToggle` must reach their host
 * methods with the validated arguments (`cua.holders` has its own RPC test).
 */
function makeRpc() {
	const calls: Array<{ method: string; params: unknown }> = [];
	const host = new Proxy(
		{
			allSessions: () => [],
			get: () => undefined,
			stopHelper: async (params: unknown) => {
				calls.push({ method: "stopHelper", params });
				return { ok: true, status: "stopped" };
			},
			reactionsForSession: (sessionId: string) => {
				calls.push({ method: "reactionsForSession", params: sessionId });
				return { e1: [{ emoji: "❤️", by: "user" }] };
			},
			toggleUserReaction: async (input: unknown) => {
				calls.push({ method: "toggleUserReaction", params: input });
				return { reactions: [{ emoji: "❤️", by: "user" }] };
			},
		} as Record<string, unknown>,
		{
			get(target, prop: string | symbol) {
				if (prop in target) return target[prop as string];
				return () => {};
			},
		},
	) as unknown as DaemonSessionHost;
	const server = new DaemonServer(host);
	const conn = { id: "test", send: () => {} } as DaemonConnection;
	const rpc = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
		server.handle(method, params, conn);
	return { rpc, calls };
}

describe("legacy host-bound RPC handlers", () => {
	test("helper.stop delegates to the host helper lifecycle", async () => {
		const { rpc, calls } = makeRpc();
		expect(await rpc("helper.stop", { helperId: "h1", sessionId: "s1" })).toEqual({
			ok: true,
			status: "stopped",
		});
		expect(calls).toEqual([{ method: "stopHelper", params: { helperId: "h1", sessionId: "s1" } }]);
	});

	test("session.reactions validates sessionId and reads the host reaction sidecar", async () => {
		const { rpc, calls } = makeRpc();
		await expect(rpc("session.reactions", {})).rejects.toThrow(/sessionId is required/);
		expect(await rpc("session.reactions", { sessionId: "s1" })).toEqual({
			reactions: { e1: [{ emoji: "❤️", by: "user" }] },
		});
		expect(calls).toEqual([{ method: "reactionsForSession", params: "s1" }]);
	});

	test("session.reactionToggle validates ids and forwards sessionId/entryId/emoji", async () => {
		const { rpc, calls } = makeRpc();
		await expect(rpc("session.reactionToggle", { sessionId: "s1" })).rejects.toThrow(/entryId are required/);
		expect(await rpc("session.reactionToggle", { sessionId: "s1", entryId: "e1", emoji: "❤️" })).toEqual({
			reactions: [{ emoji: "❤️", by: "user" }],
		});
		expect(calls).toEqual([
			{ method: "toggleUserReaction", params: { sessionId: "s1", entryId: "e1", emoji: "❤️" } },
		]);
	});
});

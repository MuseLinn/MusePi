import { describe, expect, test } from "bun:test";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { computerHolders } from "../../src/tools/computer/holder";

/**
 * `cua.holders` serves the identity bar's rows (#W326 consumer shape):
 * at most one holder row while a bot drives the desktop, empty when
 * free. Name/color enrichment comes from the bot record when it exists;
 * an unknown bot id falls back to the id itself and the cobalt default.
 */
function makeHarness() {
	const base = { allSessions: () => [], get: () => undefined };
	const host = new Proxy(base as Record<string, unknown>, {
		get(target, prop: string | symbol) {
			if (prop in target) return target[prop as string];
			return () => {};
		},
	}) as unknown as DaemonSessionHost;
	const server = new DaemonServer(host);
	const conn = { id: "test", send: () => {} } as DaemonConnection;
	const rpc = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
		server.handle(method, params, conn);
	return { rpc };
}

describe("cua.holders", () => {
	test("empty while nobody holds the desktop", async () => {
		const { rpc } = makeHarness();
		expect(await rpc("cua.holders", {})).toEqual({ holders: [] });
	});

	test("serves the current holder row with cobalt default color", async () => {
		const { rpc } = makeHarness();
		const lease = await computerHolders.acquire({ botId: "bot-x", level: "full" });
		try {
			computerHolders.touch(lease.token, "Terminal");
			const res = (await rpc("cua.holders", {})) as { holders: Array<Record<string, unknown>> };
			expect(res.holders).toHaveLength(1);
			expect(res.holders[0]).toMatchObject({
				botId: "bot-x",
				name: "bot-x",
				appName: "Terminal",
				level: "full",
				color: "#2563eb",
			});
			expect(typeof res.holders[0].sinceTs).toBe("number");
		} finally {
			lease.release();
		}
		expect(await rpc("cua.holders", {})).toEqual({ holders: [] });
	});
});

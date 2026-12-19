import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeBot } from "../../src/bots/store";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { computerHolders } from "../../src/tools/computer/holder";

/**
 * `cua.holders` serves the identity bar's rows (#W326/#W559): at most one
 * holder row while a bot drives the desktop, empty when free. Name/color and
 * face/activity enrichment come from the bot record when it exists (never the
 * activity text); an unknown bot id falls back to the id/cobalt and
 * `botKnown:false` so the indicator monogram fallback applies.
 */
function makeHarness(opts: { agentDir?: string; activity?: unknown } = {}) {
	const base = {
		allSessions: () => [],
		get: () => undefined,
		agentDir: () => opts.agentDir ?? "",
		botActivity: () => opts.activity ?? null,
	};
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
				botKnown: false,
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

	test("enriches a known bot with face fields and activity summary without leaking activity text", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-cua-holders-"));
		try {
			writeBot(
				{
					id: "bot-a",
					name: "鲸娘",
					avatar: "aora/pig",
					color: "#4c8dff",
					mascotFaceColor: "white",
					material: "fluffy",
					defaultMood: "waiting",
				},
				dir,
			);
			const activity = {
				text: "private transcript line that must not reach the shared capsule",
				working: true,
				phase: "tool",
				tool: "bash",
				updatedAt: 1_700_000_000_123,
				waitingFor: [],
			};
			const { rpc } = makeHarness({ agentDir: dir, activity });
			const lease = await computerHolders.acquire({ botId: "bot-a", level: "holding" });
			try {
				const res = (await rpc("cua.holders", {})) as { holders: Array<Record<string, unknown>> };
				expect(res.holders).toHaveLength(1);
				const row = res.holders[0]!;
				expect(row).toMatchObject({
					botId: "bot-a",
					name: "鲸娘",
					botKnown: true,
					avatar: "aora/pig",
					color: "#4c8dff",
					mascotFaceColor: "white",
					material: "fluffy",
					defaultMood: "waiting",
					activity: { working: true, phase: "tool", tool: "bash", updatedAt: 1_700_000_000_123 },
				});
				expect(JSON.stringify(row)).not.toContain("private transcript line");
				expect(row.appName).toBe("Desktop");
			} finally {
				lease.release();
			}
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

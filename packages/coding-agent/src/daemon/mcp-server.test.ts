import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBotMcpToken, revokeBotMcpToken, rotateBotMcpToken, writeBot } from "../bots/store";
import type { BotMcpServerHandle } from "./mcp-server";
import { startBotMcpServer } from "./mcp-server";

let agentDir: string;
let server: BotMcpServerHandle | null = null;
let chiefToken = "";
let writerToken = "";
const sent: Array<{ botId: string; mode: string; message: string; requestIdentity?: string }> = [];
const upserts: Array<Record<string, unknown>> = [];

function fakeHandles(botId: string) {
	const bots = [
		{ id: "chief", name: "Chief", main: true },
		{ id: "writer", name: "Writer" },
	];
	const team = {
		sender: () => botId,
		isMain: () => botId === "chief",
		mainBot: () => ({ id: "chief", name: "Chief" }),
		roster: () => ({
			bots,
			groups: [
				{
					id: "g1",
					name: "Team",
					memberIds: ["chief", "writer"],
					memberNames: ["Chief", "Writer"],
					adminIds: [],
					responderKind: "everyone",
				},
			],
		}),
		resolveBot: (target: string) => {
			const found = bots.find(bot => bot.id === target || bot.name === target);
			return found ? { botId: found.id, name: found.name } : { error: `no bot matches "${target}"` };
		},
		resolveGroup: (target: string) =>
			target === "g1" || target === "Team"
				? { groupId: "g1", name: "Team", memberIds: ["chief", "writer"] }
				: { error: `no group matches "${target}"` },
		getBot: (id: string) => ({ bot: { id, name: id }, persona: { identity: "", soul: "", user: "" } }),
		delegateBot: (input: { fromBotId: string; toBotId: string; task: string }) => ({
			workId: "W1",
			status: "running",
		}),
		readWork: () => undefined,
		listWorks: () => [],
		postToGroup: async (input: { fromBotId: string; text: string }) => ({
			spoke: [{ botId: "writer", name: "Writer", text: "hi" }],
			failed: [],
		}),
	};
	const message = {
		sender: () => botId,
		resolve: (target: string) => team.resolveBot(target),
		send: async (input: { botId: string; mode: string; message: string }) => {
			sent.push(input);
			return { delivered: true as const, reply: "answer", woke: input.mode !== "note" };
		},
	};
	const schedule = {
		upsert: async (input: Record<string, unknown>) => {
			upserts.push(input);
			return {
				...input,
				id: "cron-mcp-1",
				enabled: true,
				state: { createdAt: 1, nextRunAt: 999 },
			};
		},
		list: async () => [],
		toggle: async () => {
			throw new Error("unused");
		},
		runNow: async () => {
			throw new Error("unused");
		},
		defaultCwd: () => agentDir,
	};
	return { team: team as never, message: message as never, schedule: schedule as never };
}

async function rpc(
	token: string | null,
	method: string,
	params?: Record<string, unknown>,
	id: number | string = 1,
	extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: any; sessionId: string | null; protocolVersion: string | null }> {
	const res = await fetch(`${server!.url}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...extraHeaders,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
	});
	return {
		status: res.status,
		body: await res.json().catch(() => null),
		sessionId: res.headers.get("mcp-session-id"),
		protocolVersion: res.headers.get("mcp-protocol-version"),
	};
}

beforeEach(async () => {
	agentDir = mkdtempSync(join(tmpdir(), "musepi-mcp-"));
	writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
	writeBot({ id: "writer", name: "Writer" }, agentDir);
	chiefToken = rotateBotMcpToken("chief", agentDir);
	writerToken = rotateBotMcpToken("writer", agentDir);
	sent.length = 0;
	upserts.length = 0;
	server = await startBotMcpServer(
		{ agentDir: () => agentDir, handlesFor: fakeHandles },
		{ portFile: join(agentDir, "mcp.port") },
	);
	expect(server).not.toBeNull();
});

afterEach(async () => {
	await server?.close();
	server = null;
	rmSync(agentDir, { recursive: true, force: true });
});

describe("bot MCP server", () => {
	it("handshakes and lists the minimal tool set", async () => {
		const init = await rpc(chiefToken, "initialize", { protocolVersion: "2025-03-26" });
		expect(init.status).toBe(200);
		expect(init.sessionId).toBeTruthy();
		expect(init.body.result.protocolVersion).toBe("2025-03-26");
		expect(init.body.result.serverInfo.name).toBe("musepi");

		const initLatest = await rpc(chiefToken, "initialize", { protocolVersion: "2025-11-25" });
		expect(initLatest.status).toBe(200);
		expect(initLatest.body.result.protocolVersion).toBe("2025-11-25");

		const initUnknown = await rpc(chiefToken, "initialize", { protocolVersion: "2099-01-01" });
		expect(initUnknown.status).toBe(200);
		expect(initUnknown.body.result.protocolVersion).toBe("2025-11-25");

		const badHeader = await fetch(server!.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${chiefToken}`,
				"mcp-protocol-version": "2099-01-01",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping", params: {} }),
		});
		expect(badHeader.status).toBe(400);

		const listed = await rpc(chiefToken, "tools/list", {});
		const tools = listed.body.result.tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
		expect(tools.map(t => t.name)).toEqual([
			"list_bots",
			"message_bot",
			"delegate_bot",
			"check_work",
			"post_to_group",
			"schedule_task",
			"bot_get",
		]);
		expect(tools.find(t => t.name === "list_bots")?.annotations?.readOnlyHint).toBe(true);
		expect(tools.find(t => t.name === "message_bot")?.annotations?.readOnlyHint).toBe(false);
	});

	it("refuses missing and wrong bearer tokens with 401", async () => {
		expect((await rpc(null, "tools/list", {})).status).toBe(401);
		expect((await rpc("mp_wrong", "tools/list", {})).status).toBe(401);
		// Revocation takes effect on the next request.
		revokeBotMcpToken("writer", agentDir);
		expect(readBotMcpToken("writer", agentDir)).toBeNull();
		expect((await rpc(writerToken, "tools/list", {})).status).toBe(401);
		// Rotation replaces: old token dead, new token live.
		const rotated = rotateBotMcpToken("writer", agentDir);
		expect((await rpc(writerToken, "tools/list", {})).status).toBe(401);
		expect((await rpc(rotated, "tools/list", {})).status).toBe(200);
	});

	it("calls tools through the bot handles (list, message, delegate, post, schedule, bot_get)", async () => {
		const list = await rpc(chiefToken, "tools/call", { name: "list_bots", arguments: {} });
		expect(JSON.parse(list.body.result.content[0].text).bots).toHaveLength(2);

		const msg = await rpc(chiefToken, "tools/call", {
			name: "message_bot",
			arguments: { to: "writer", mode: "ask", message: "status?" },
		});
		expect(JSON.parse(msg.body.result.content[0].text)).toMatchObject({ ok: true, reply: "answer" });
		// The MCP boundary derives a per-call requestIdentity (W340 D2).
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ botId: "writer", mode: "ask", message: "status?" });
		expect(sent[0].requestIdentity).toMatch(/^mcp-/);

		const delegated = await rpc(writerToken, "tools/call", {
			name: "delegate_bot",
			arguments: { to: "chief", task: "write it" },
		});
		expect(JSON.parse(delegated.body.result.content[0].text).work).toMatchObject({ id: "W1" });

		const posted = await rpc(writerToken, "tools/call", {
			name: "post_to_group",
			arguments: { group: "g1", message: "hello" },
		});
		expect(JSON.parse(posted.body.result.content[0].text)).toMatchObject({ ok: true });

		const created = await rpc(chiefToken, "tools/call", {
			name: "schedule_task",
			arguments: {
				action: "create",
				name: "nightly",
				prompt: "Run checks",
				triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "22:00" } }],
			},
		});
		expect(created.body.result.isError).toBeUndefined();
		expect(upserts).toHaveLength(1);

		const toggle = await rpc(chiefToken, "tools/call", {
			name: "schedule_task",
			arguments: { action: "toggle", id: "cron-mcp-1" },
		});
		expect(toggle.body.result.isError).toBe(true);
	});

	it("bot_get gates non-main readers to themselves", async () => {
		const own = await rpc(writerToken, "tools/call", { name: "bot_get", arguments: { bot: "writer" } });
		expect(JSON.parse(own.body.result.content[0].text)).toMatchObject({ ok: true });
		const other = await rpc(writerToken, "tools/call", { name: "bot_get", arguments: { bot: "chief" } });
		expect(other.body.result.isError).toBe(true);
		const main = await rpc(chiefToken, "tools/call", { name: "bot_get", arguments: { bot: "writer" } });
		expect(JSON.parse(main.body.result.content[0].text)).toMatchObject({ ok: true });
	});

	it("supports 2026-07-28 server/discover, _meta validation, resultType and cache hints", async () => {
		const probeWithoutMeta = await rpc(chiefToken, "server/discover", {});
		expect(probeWithoutMeta.status).toBe(404);
		expect(probeWithoutMeta.body.error.code).toBe(-32601);

		const modernMeta = {
			"io.modelcontextprotocol/protocolVersion": "2026-07-28",
			"io.modelcontextprotocol/clientCapabilities": {},
			"io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
		};
		const discovered = await rpc(chiefToken, "server/discover", { _meta: modernMeta });
		expect(discovered.status).toBe(200);
		expect(discovered.protocolVersion).toBe("2026-07-28");
		expect(discovered.body.result).toMatchObject({
			resultType: "ok",
			capabilities: { tools: {} },
			serverInfo: { name: "musepi", version: "1" },
			cacheScope: "public",
			ttlMs: 60_000,
		});
		expect(discovered.body.result.supportedVersions).toContain("2026-07-28");
		expect(discovered.body.result.supportedVersions).toContain("2025-11-25");

		const missingMeta = await rpc(chiefToken, "tools/list", {}, 2, { "mcp-protocol-version": "2026-07-28" });
		expect(missingMeta.status).toBe(400);
		expect(missingMeta.body.error.code).toBe(-32602);

		const modernList = await rpc(chiefToken, "tools/list", { _meta: modernMeta }, 3, {
			"mcp-protocol-version": "2026-07-28",
		});
		expect(modernList.status).toBe(200);
		expect(modernList.protocolVersion).toBe("2026-07-28");
		expect(modernList.body.result).toMatchObject({
			resultType: "ok",
			ttlMs: 60_000,
			cacheScope: "private",
		});
		expect(modernList.body.result.tools).toHaveLength(7);
	});

	it("rejects browser Origin and spoofed Host headers and marks responses no-store", async () => {
		const withOrigin = await rpc(chiefToken, "ping", {}, 1, { origin: "https://evil.example" });
		expect(withOrigin.status).toBe(403);

		const badHost = await rpc(chiefToken, "ping", {}, 2, { host: `attacker.example:${server!.port}` });
		expect(badHost.status).toBe(403);

		const ok = await fetch(server!.url, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${chiefToken}` },
			body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping", params: {} }),
		});
		expect(ok.status).toBe(200);
		expect(ok.headers.get("cache-control")).toBe("no-store");

		const badArgs = await rpc(chiefToken, "tools/call", { name: "list_bots", arguments: ["bad"] });
		expect(badArgs.body.error.code).toBe(-32602);
		const nullArgs = await rpc(chiefToken, "tools/call", { name: "list_bots", arguments: null });
		expect(nullArgs.body.error.code).toBe(-32602);
	});

	it("unknown methods and tools are JSON-RPC errors, not crashes", async () => {
		const unknown = await rpc(chiefToken, "nope/method", {});
		expect(unknown.body.error.code).toBe(-32601);
		const tool = await rpc(chiefToken, "tools/call", { name: "delete_bot", arguments: {} });
		expect(tool.body.error.code).toBe(-32602);
	});
});

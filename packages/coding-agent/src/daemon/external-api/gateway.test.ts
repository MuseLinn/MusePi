import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBot } from "../../bots/store";
import { type ExternalApiGatewayController, startExternalApiServer } from "./gateway";
import { createExternalApiToken, readExternalApiAudit, updateExternalApiConfig, updateExternalApiToken } from "./store";

let agentDir: string;
let portFile: string;
let discoveryFile: string;
let gateway: ExternalApiGatewayController | null = null;
const sent: Array<{ botId: string; message: string; context?: string }> = [];
const posted: Array<{ groupId: string; text: string }> = [];

function makeHandles(senderBotId: string) {
	const team = {
		sender: () => senderBotId,
		isMain: () => senderBotId === "chief",
		mainBot: () => ({ id: "chief", name: "Chief" }),
		roster: () => ({
			bots: [],
			groups: [
				{
					id: "grp-pub",
					name: "Public Room",
					memberIds: ["chief", "writer"],
					memberNames: ["Chief", "Writer"],
					adminIds: ["chief"],
				},
				{
					id: "grp-priv",
					name: "Private Room",
					memberIds: ["chief", "vault"],
					memberNames: ["Chief", "Vault"],
					adminIds: ["chief"],
				},
			],
			sections: [],
		}),
		resolveBot: () => ({ error: "unused" }),
		resolveGroup: () => ({ error: "unused" }),
		getBot: (botId: string) => ({ bot: { id: botId, name: botId }, persona: { identity: "id", soul: "", user: "" } }),
		delegateBot: () => ({ workId: "w1-abcd", status: "running" }),
		listWorks: () => [],
		readWork: (id: string) => (id === "w1-abcd" ? { id, toBotId: "writer", status: "running" } : null),
		postToGroup: async (input: { groupId: string; text: string }) => {
			posted.push(input);
			return { spoke: [{ botId: "writer", text: `group echo: ${input.text}` }], failed: [] };
		},
	};
	const message = {
		sender: () => senderBotId,
		resolve: () => ({ error: "unused" }),
		send: async (input: { botId: string; message: string; context?: string }) => {
			sent.push(input);
			return { delivered: true as const, reply: `reply from ${input.botId}: ${input.message}`, woke: true };
		},
	};
	return { team: team as never, message: message as never };
}

beforeEach(async () => {
	agentDir = mkdtempSync(join(tmpdir(), "musepi-extapi-"));
	portFile = join(agentDir, "api.port");
	discoveryFile = join(agentDir, "api-endpoint.json");
	writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
	writeBot({ id: "writer", name: "Writer" }, agentDir);
	writeBot({ id: "vault", name: "Vault", private: true }, agentDir);
	sent.length = 0;
	posted.length = 0;
	gateway = await startExternalApiServer({
		agentDir: () => agentDir,
		handlesFor: makeHandles,
		portFile,
		discoveryFile,
	});
});

afterEach(async () => {
	await gateway?.close();
	gateway = null;
	rmSync(agentDir, { recursive: true, force: true });
});

describe("unified external API gateway (Rakazo + ds-bot)", () => {
	it("defaults to off, hot-reconfigures, and writes/removes token-free discovery file", async () => {
		expect(gateway!.status().enabled).toBe(false);
		expect(gateway!.status().running).toBe(false);
		expect(existsSync(discoveryFile)).toBe(false);

		const nextCfg = updateExternalApiConfig(agentDir, { enabled: true, port: 0 });
		const st = await gateway!.reconfigure(nextCfg);
		expect(st.running).toBe(true);
		expect(st.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(existsSync(discoveryFile)).toBe(true);
		const disc = JSON.parse(readFileSync(discoveryFile, "utf8")) as Record<string, unknown>;
		expect(disc.baseUrl).toBe(st.baseUrl);
		expect(disc.mcpUrl).toBe(st.mcpUrl);
		expect(disc).not.toHaveProperty("token");

		await gateway!.close();
		expect(existsSync(discoveryFile)).toBe(false);
		gateway = null;
	});

	it("enforces security gates, hashed storage, private-bot isolation, pause, and rate limits", async () => {
		expect(() => updateExternalApiConfig(agentDir, { host: "0.0.0.0" })).toThrow(/confirmLan/);
		expect(() =>
			createExternalApiToken(
				agentDir,
				{ name: "priv-no-confirm", scopes: ["read"], targetScope: "selected", privateBotIds: ["vault"] },
				[
					{ id: "chief", name: "Chief", main: true },
					{ id: "vault", name: "Vault", private: true },
				],
			),
		).toThrow(/confirm/);
		expect(() =>
			createExternalApiToken(
				agentDir,
				{ name: "high-risk-no-confirm", scopes: ["team:manage"], targetScope: "all_public" },
				[],
			),
		).toThrow(/confirm/);

		const created = createExternalApiToken(
			agentDir,
			{
				name: "CI",
				scopes: ["read", "message"],
				targetScope: "all_public",
				rateLimitPerMin: 3,
			},
			[
				{ id: "chief", name: "Chief", main: true },
				{ id: "writer", name: "Writer" },
				{ id: "vault", name: "Vault", private: true },
			],
		);
		// Plaintext must never be persisted on disk.
		const rawTokens = readFileSync(join(agentDir, "api-tokens.json"), "utf8");
		expect(rawTokens).not.toContain(created.token);

		const st = await gateway!.reconfigure(updateExternalApiConfig(agentDir, { enabled: true, port: 0 }));
		const base = st.baseUrl!;

		expect((await fetch(`${base}/v1/health`)).status).toBe(200);
		expect((await fetch(`${base}/v1/bots?token=${created.token}`)).status).toBe(401);
		expect(
			(
				await fetch(`${base}/v1/bots`, {
					headers: { authorization: `Bearer ${created.token}`, origin: "https://evil.example" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await fetch(`${base}/v1/bots`, {
					headers: { authorization: `Bearer ${created.token}`, host: `attacker.example:${st.boundPort}` },
				})
			).status,
		).toBe(403);

		const botsRes = await fetch(`${base}/v1/bots`, { headers: { authorization: `Bearer ${created.token}` } });
		expect(botsRes.status).toBe(200);
		const botIds = ((await botsRes.json()) as { bots: Array<{ id: string }> }).bots.map(b => b.id);
		expect(botIds).toEqual(["chief", "writer"]);

		const groupsRes = await fetch(`${base}/v1/groups`, { headers: { authorization: `Bearer ${created.token}` } });
		expect(groupsRes.status).toBe(200);
		expect(((await groupsRes.json()) as { groups: Array<{ id: string }> }).groups.map(g => g.id)).toEqual([
			"grp-pub",
		]);

		// Private bot denied directly even when targetScope is all_public.
		const privRun = await fetch(`${base}/v1/runs`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${created.token}` },
			body: JSON.stringify({ targetKind: "bot", target: "vault", text: "secret?" }),
		});
		expect(privRun.status).toBe(404);

		// Fourth call within 60s trips per-token rate limiter.
		const limited = await fetch(`${base}/v1/bots`, { headers: { authorization: `Bearer ${created.token}` } });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBeTruthy();

		// Pausing token immediately denies access.
		updateExternalApiToken(agentDir, created.meta.id, { paused: true });
		expect((await fetch(`${base}/v1/bots`, { headers: { authorization: `Bearer ${created.token}` } })).status).toBe(
			401,
		);

		// Audit log stores metadata only — never token plaintext or prompt text.
		const audit = readExternalApiAudit(agentDir, 50);
		expect(audit.total).toBeGreaterThan(0);
		const serializedAudit = JSON.stringify(audit);
		expect(serializedAudit).not.toContain(created.token);
		expect(serializedAudit).not.toContain("secret?");
	});

	it("serves REST runs with idempotency, OpenAPI, OpenAI compat, and scope-filtered dual-stack MCP", async () => {
		const tok = createExternalApiToken(
			agentDir,
			{ name: "Dev", scopes: ["read", "message"], targetScope: "all_public" },
			[
				{ id: "chief", name: "Chief", main: true },
				{ id: "writer", name: "Writer" },
			],
		);
		const readOnly = createExternalApiToken(
			agentDir,
			{ name: "Reader", scopes: ["read"], targetScope: "all_public" },
			[
				{ id: "chief", name: "Chief", main: true },
				{ id: "writer", name: "Writer" },
			],
		);
		const st = await gateway!.reconfigure(updateExternalApiConfig(agentDir, { enabled: true, port: 0 }));
		const base = st.baseUrl!;
		const auth = { "content-type": "application/json", authorization: `Bearer ${tok.token}` };

		// OpenAPI spec
		const openapi = (await (await fetch(`${base}/v1/openapi.json`)).json()) as {
			openapi: string;
			paths: Record<string, unknown>;
		};
		expect(openapi.openapi).toBe("3.1.0");
		expect(openapi.paths["/compat/openai/v1/chat/completions"]).toBeDefined();

		// REST run + Idempotency-Key replay + conflict
		const run1 = await fetch(`${base}/v1/runs`, {
			method: "POST",
			headers: { ...auth, "idempotency-key": "idem-1" },
			body: JSON.stringify({ targetKind: "bot", target: "writer", text: "draft intro", waitSeconds: 5 }),
		});
		expect(run1.status).toBe(200);
		const run1Body = (await run1.json()) as { id: string; output: string };
		expect(run1Body.output).toContain("reply from writer: draft intro");

		const replay = await fetch(`${base}/v1/runs`, {
			method: "POST",
			headers: { ...auth, "idempotency-key": "idem-1" },
			body: JSON.stringify({ targetKind: "bot", target: "writer", text: "draft intro", waitSeconds: 5 }),
		});
		expect(((await replay.json()) as { id: string }).id).toBe(run1Body.id);

		const conflict = await fetch(`${base}/v1/runs`, {
			method: "POST",
			headers: { ...auth, "idempotency-key": "idem-1" },
			body: JSON.stringify({ targetKind: "bot", target: "writer", text: "different payload" }),
		});
		expect(conflict.status).toBe(409);

		// OpenAI compat models + non-streaming completion + SSE streaming
		const models = (await (await fetch(`${base}/compat/openai/v1/models`, { headers: auth })).json()) as {
			data: Array<{ id: string }>;
		};
		expect(models.data.map(m => m.id)).toEqual(["musepi/chief", "musepi/writer"]);

		const chat = await fetch(`${base}/compat/openai/v1/chat/completions`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({ model: "musepi/chief", messages: [{ role: "user", content: "ping" }] }),
		});
		expect(chat.status).toBe(200);
		expect(chat.headers.get("x-musepi-run-id")).toBeTruthy();
		expect(
			((await chat.json()) as { choices: Array<{ message: { content: string } }> }).choices[0]?.message.content,
		).toContain("reply from chief: ping");

		const streamChat = await fetch(`${base}/compat/openai/v1/chat/completions`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({ model: "musepi/writer", stream: true, messages: [{ role: "user", content: "hi" }] }),
		});
		expect(streamChat.status).toBe(200);
		expect(await streamChat.text()).toContain("data: [DONE]");

		// Dual-stack MCP: server/discover 404 without _meta, 200 with _meta, tools filtered by scope
		const probe = await fetch(`${base}/mcp`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
		});
		expect(probe.status).toBe(404);

		const modernMeta = {
			"io.modelcontextprotocol/protocolVersion": "2026-07-28",
			"io.modelcontextprotocol/clientCapabilities": {},
			"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
		};
		const discovered = await fetch(`${base}/mcp`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: modernMeta } }),
		});
		expect(discovered.status).toBe(200);
		expect(((await discovered.json()) as { result: { resultType: string } }).result.resultType).toBe("ok");

		const readList = await fetch(`${base}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${readOnly.token}` },
			body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: modernMeta } }),
		});
		const readTools = ((await readList.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
			t => t.name,
		);
		expect(readTools).toEqual(["musepi_list_bots", "musepi_list_groups", "musepi_get_run", "musepi_check_work"]);

		const devList = await fetch(`${base}/mcp`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list", params: { _meta: modernMeta } }),
		});
		const devTools = ((await devList.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
			t => t.name,
		);
		expect(devTools).toContain("musepi_send_to_bot");
		expect(devTools).not.toContain("musepi_bot_get");
	});
});

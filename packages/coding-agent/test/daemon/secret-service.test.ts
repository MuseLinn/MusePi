import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mergeConnectorSecrets, readConnectorSecrets } from "../../src/connectors/secrets";
import { type ApprovalBridge, createApprovalBridge, secretRequestPayload } from "../../src/daemon/approval-bridge";
import { SecretService } from "../../src/daemon/services/secret-service";
import { redactMemorySecrets } from "../../src/memory-backend/redact";
import type { AgentSecretUIContext, SecretHttpConfig } from "../../src/secrets/agent-store";
import { AgentSecretStore } from "../../src/secrets/agent-store";
import { clearUnlockedMasterKeysForTests } from "../../src/secrets/encrypted-store";

const VALUE = "sk-super-secret-123";
const noop = (): void => {};

function setup(mcpServers?: Array<{ name: string; target: string }>): {
	dir: string;
	store: AgentSecretStore;
	bridge: ApprovalBridge;
	service: SecretService;
} {
	const dir = mkdtempSync(join(tmpdir(), "musepi-secret-service-"));
	const store = new AgentSecretStore(dir);
	const bridge = createApprovalBridge(noop, noop);
	const live = { approvals: bridge };
	const service = new SecretService({
		agentDir: () => dir,
		get: sessionId => (sessionId === "session-1" ? live : undefined),
		allSessions: () => [live][Symbol.iterator](),
		...(mcpServers ? { mcpServers: async () => mcpServers } : {}),
	});
	return { dir, store, bridge, service };
}

async function startRequest(
	bridge: ApprovalBridge,
	kind: "fill" | "allow" = "fill",
	workspace?: string,
	delivery: "env" | "file" | "http" = "env",
	http?: SecretHttpConfig,
): Promise<{ requestId: string; pending: Promise<{ action: string } | undefined> }> {
	const ui = bridge.uiContext as unknown as AgentSecretUIContext;
	const pending = ui.requestSecret!({
		name: "API_TOKEN",
		purpose: "curl the API",
		kind,
		delivery,
		...(http ? { http } : {}),
		...(workspace ? { workspace } : {}),
	});
	const requestId = [...bridge.pendingSecrets.keys()][0]!;
	return { requestId, pending };
}

describe("SecretService RPC", () => {
	it("status and list stay empty until a set", async () => {
		const { service } = setup();
		expect(await service.status()).toEqual({
			mode: "encrypted",
			count: 0,
			protectedBy: "key-file",
			locked: false,
			connectors: { protectedBy: "key-file", locked: false },
		});
		expect(await service.list()).toEqual({ entries: [], count: 0 });
	});

	it("set stores the value and returns metadata only", async () => {
		const { service, store } = setup();
		const result = await service.set({ name: "API_TOKEN", value: VALUE, purpose: "curl the API" });

		expect(result.entry).toMatchObject({ name: "API_TOKEN", purpose: "curl the API", scope: "all" });
		expect(JSON.stringify(result)).not.toContain(VALUE);
		expect(await store.getValue("API_TOKEN")).toBe(VALUE);

		const list = await service.list();
		expect(list.count).toBe(1);
		expect(JSON.stringify(list)).not.toContain(VALUE);
		expect(await service.status()).toEqual({
			mode: "encrypted",
			count: 1,
			protectedBy: "key-file",
			locked: false,
			connectors: { protectedBy: "key-file", locked: false },
		});
	});

	it("replays a pending secret card to a new subscriber", async () => {
		const { bridge } = setup();
		await startRequest(bridge);
		// The subscribe path serializes `pendingSecrets` with the same payload
		// helper; a reconnecting client must see the still-unanswered card.
		const replay = [...bridge.pendingSecrets.values()].map(secretRequestPayload);
		expect(replay).toEqual([
			{
				requestId: expect.any(String),
				name: "API_TOKEN",
				purpose: "curl the API",
				kind: "fill",
				delivery: "env",
			},
		]);
		expect(JSON.stringify(replay)).not.toContain(VALUE);
	});

	it("replays a pending secret card with helpUrl", async () => {
		const { bridge } = setup();
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const pending = ui.requestSecret!({
			name: "API_TOKEN",
			purpose: "curl the API",
			kind: "fill",
			helpUrl: "https://example.com/account/tokens",
		});
		const requestId = [...bridge.pendingSecrets.keys()][0]!;
		const replay = [...bridge.pendingSecrets.values()].map(secretRequestPayload);
		expect(replay).toEqual([
			{
				requestId: expect.any(String),
				name: "API_TOKEN",
				purpose: "curl the API",
				kind: "fill",
				delivery: "env",
				helpUrl: "https://example.com/account/tokens",
			},
		]);
		expect(JSON.stringify(replay)).not.toContain(VALUE);
		expect(bridge.resolveSecret(requestId, "cancel")).toBe(true);
		expect(await pending).toEqual({ action: "cancel" });
	});

	it("sets a login from settings with login metadata and keeps its password out of values", async () => {
		const { service, store } = setup();
		const totp = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
		const result = await service.set({
			name: "ACME_PORTAL",
			value: "hunter2-long",
			purpose: "team portal",
			kind: "login",
			login: {
				site: "Example.com",
				username: "me@example.com",
				exactHost: true,
				hosts: ["accounts.example.com"],
				totp,
			},
		});
		expect(result.entry).toMatchObject({
			name: "ACME_PORTAL",
			purpose: "team portal",
			scope: "all",
			kind: "login",
			login: {
				site: "example.com",
				hosts: ["accounts.example.com"],
				exactHost: true,
				username: "me@example.com",
				hasTotp: true,
			},
		});
		expect(JSON.stringify(result)).not.toContain("hunter2-long");
		expect(JSON.stringify(result)).not.toContain(totp);
		expect(await store.getValue("ACME_PORTAL")).toBeUndefined();
		expect(await store.loginCredentials("ACME_PORTAL")).toEqual({ password: "hunter2-long", totp });
		const list = await service.list();
		expect(list.entries[0]).toMatchObject({ kind: "login", login: { site: "example.com", hasTotp: true } });
		expect(JSON.stringify(list)).not.toContain("hunter2-long");
	});

	it("rejects a login without a site or username and a password under the value floor", async () => {
		const { service } = setup();
		await expect(
			service.set({ name: "ACME_PORTAL", value: VALUE, kind: "login", login: { site: "  ", username: "me" } }),
		).rejects.toThrow(/site must not be empty/u);
		await expect(
			service.set({
				name: "ACME_PORTAL",
				value: VALUE,
				kind: "login",
				login: { site: "example.com", username: " " },
			}),
		).rejects.toThrow(/username must not be empty/u);
		await expect(
			service.set({
				name: "ACME_PORTAL",
				value: "abc",
				kind: "login",
				login: { site: "example.com", username: "me" },
			}),
		).rejects.toThrow(/at least 4/u);
		expect(await service.list()).toEqual({ entries: [], count: 0 });
	});

	it("answer save persists before settling the tool promise", async () => {
		const { bridge, service, store } = setup();
		const { requestId, pending } = await startRequest(bridge);

		expect(await service.answer({ requestId, action: "save", value: VALUE })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "save" });
		expect(bridge.pendingSecrets.size).toBe(0);
		expect(await store.getValue("API_TOKEN")).toBe(VALUE);
		expect(JSON.stringify(await service.list())).not.toContain(VALUE);
	});

	it("answer cancel settles without persisting and lands in recent secrets", async () => {
		const { bridge, service, store } = setup();
		const { requestId, pending } = await startRequest(bridge);

		expect(await service.answer({ requestId, action: "cancel" })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "cancel" });
		expect(await store.list()).toEqual([]);
		expect(bridge.recentResolutions().secrets).toContain(requestId);
	});

	it("answer allow requires an existing value and keeps the request open on failure", async () => {
		const { bridge, service, store } = setup();
		const { requestId, pending } = await startRequest(bridge, "allow");

		await expect(service.answer({ requestId, action: "allow" })).rejects.toThrow(/No stored value/u);
		expect(bridge.pendingSecrets.has(requestId)).toBe(true);

		await store.set("API_TOKEN", VALUE, "curl the API");
		expect(await service.answer({ requestId, action: "allow" })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "allow" });
	});

	it("rejects a value below the floor without consuming the request", async () => {
		const { bridge, service } = setup();
		const { requestId, pending } = await startRequest(bridge);

		await expect(service.answer({ requestId, action: "save", value: "abc" })).rejects.toThrow(/at least 4/u);
		expect(bridge.pendingSecrets.has(requestId)).toBe(true);
		await service.answer({ requestId, action: "cancel" });
		expect(await pending).toEqual({ action: "cancel" });
	});

	it("a four-character value is accepted now that short values are word-bounded", async () => {
		const { bridge, service, store } = setup();
		const { requestId } = await startRequest(bridge);

		expect(await service.answer({ requestId, action: "save", value: "1234" })).toEqual({ ok: true });
		expect(await store.getValue("API_TOKEN")).toBe("1234");
	});

	it("workspace scope saves only that directory", async () => {
		const { bridge, service, store } = setup();
		const workspace = join(tmpdir(), "musepi-workspace-a");
		const { requestId } = await startRequest(bridge, "fill", workspace);

		expect(await service.answer({ requestId, action: "save", value: VALUE, scope: "workspace" })).toEqual({
			ok: true,
		});
		expect((await store.getEntry("API_TOKEN"))?.scope).toEqual([resolve(workspace)]);
	});

	it("allow extends an existing entry to the asking workspace", async () => {
		const { bridge, service, store } = setup();
		const first = join(tmpdir(), "musepi-workspace-a");
		const second = join(tmpdir(), "musepi-workspace-b");
		await store.set("API_TOKEN", VALUE, "curl the API", [first]);
		const { requestId, pending } = await startRequest(bridge, "allow", second);

		expect(await service.answer({ requestId, action: "allow" })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "allow" });
		expect((await store.getEntry("API_TOKEN"))?.scope).toEqual(
			expect.arrayContaining([resolve(first), resolve(second)]),
		);
	});

	it("allow without a workspace fails and keeps the request open", async () => {
		const { bridge, service, store } = setup();
		await store.set("API_TOKEN", VALUE, "curl the API", [join(tmpdir(), "musepi-workspace-a")]);
		const { requestId } = await startRequest(bridge, "allow");

		await expect(service.answer({ requestId, action: "allow" })).rejects.toThrow(/no workspace/u);
		expect(bridge.pendingSecrets.has(requestId)).toBe(true);
	});

	it("update widens a narrowed entry to every session", async () => {
		const { service, store } = setup();
		await store.set("API_TOKEN", VALUE, "curl the API", [join(tmpdir(), "musepi-workspace-a")]);

		const result = await service.update({ name: "API_TOKEN", scope: "all" });
		expect(result.entry.scope).toBe("all");
		expect((await store.getEntry("API_TOKEN"))?.scope).toBe("all");
	});

	it("answer save with file delivery writes the private file", async () => {
		const { bridge, service, store } = setup();
		const { requestId } = await startRequest(bridge, "fill", undefined, "file");

		expect(await service.answer({ requestId, action: "save", value: VALUE })).toEqual({ ok: true });
		expect((await store.getEntry("API_TOKEN"))?.delivery).toBe("file");
		expect(await Bun.file(store.filePath("API_TOKEN")).text()).toBe(VALUE);
	});

	it("set stores HTTP delivery metadata and rejects http config on non-http entries", async () => {
		const { service, store } = setup();
		const http = { scheme: "header", header: "X-API-Key", origins: ["https://api.example.com"] } as const;
		const result = await service.set({
			name: "HTTP_API",
			value: VALUE,
			purpose: "call API",
			delivery: "http",
			http: { ...http, origins: [...http.origins] },
		});
		expect(result.entry).toMatchObject({ delivery: "http", http });
		expect(JSON.stringify(result)).not.toContain(VALUE);
		expect(await store.getValue("HTTP_API")).toBe(VALUE);
		expect(await Bun.file(store.filePath("HTTP_API")).exists()).toBe(false);
		await expect(
			service.set({
				name: "BAD_ENV",
				value: VALUE,
				delivery: "env",
				http: { scheme: "bearer", origins: [http.origins[0]!] },
			}),
		).rejects.toThrow(/only valid for delivery "http"/u);
		await expect(service.set({ name: "BAD_HTTP", value: VALUE, delivery: "http" })).rejects.toThrow(
			/requires an http configuration/u,
		);
	});

	it("replays pending HTTP secret config and persists it when the card saves", async () => {
		const { bridge, service, store } = setup();
		const http: SecretHttpConfig = { scheme: "bearer", origins: ["https://api.example.com"] };
		const { requestId, pending } = await startRequest(bridge, "fill", undefined, "http", http);
		const replay = [...bridge.pendingSecrets.values()].map(secretRequestPayload);
		expect(replay).toEqual([
			expect.objectContaining({
				requestId,
				delivery: "http",
				http,
			}),
		]);
		expect(JSON.stringify(replay)).not.toContain(VALUE);
		expect(await service.answer({ requestId, action: "save", value: VALUE })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "save" });
		expect(await store.getEntry("API_TOKEN")).toMatchObject({ delivery: "http", http });
		expect(await Bun.file(store.filePath("API_TOKEN")).exists()).toBe(false);
	});

	it("times out a parked request as cancel", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-secret-timeout-"));
		const bridge = createApprovalBridge(noop, noop, noop, noop, { timeoutMs: 10 });
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const pending = ui.requestSecret!({ name: "API_TOKEN", purpose: "curl", kind: "fill" });
		const requestId = [...bridge.pendingSecrets.keys()][0]!;

		expect(await pending).toEqual({ action: "cancel" });
		expect(bridge.pendingSecrets.size).toBe(0);
		expect(bridge.recentResolutions().secrets).toContain(requestId);
		// Nothing was written by the timeout.
		expect(await new AgentSecretStore(dir).list()).toEqual([]);
	});

	it("delete is idempotent", async () => {
		const { service } = setup();
		await service.set({ name: "API_TOKEN", value: VALUE });
		expect(await service.delete({ name: "API_TOKEN" })).toEqual({ ok: true });
		expect(await service.delete({ name: "API_TOKEN" })).toEqual({ ok: true });
		expect(await service.list()).toEqual({ entries: [], count: 0 });
	});

	it("protects, locks and unlocks the store over RPC", async () => {
		const { service } = setup();
		await service.set({ name: "API_TOKEN", value: VALUE });

		expect(await service.encrypt({ passphrase: "correct horse battery" })).toMatchObject({
			protectedBy: "passphrase",
			locked: false,
		});

		clearUnlockedMasterKeysForTests();
		expect(await service.status()).toEqual({
			mode: "encrypted",
			count: 1,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
			connectors: { protectedBy: "passphrase", locked: true },
		});
		await expect(service.unlock({ passphrase: "not the passphrase" })).rejects.toThrow(/did not unlock/u);
		expect(await service.unlock({ passphrase: "correct horse battery" })).toMatchObject({ locked: false });
		// A session that started while locked had no boundary coverage; the
		// unlock registers every value it just made readable.
		expect(redactMemorySecrets(`token ${VALUE}`)).toContain("[REDACTED]");

		expect(await service.decrypt({ passphrase: "correct horse battery" })).toMatchObject({
			protectedBy: "key-file",
			locked: false,
		});
	});

	it("rephrases the passphrase and keeps the store protected", async () => {
		const { service } = setup();
		await service.set({ name: "API_TOKEN", value: VALUE });
		await service.encrypt({ passphrase: "correct horse battery" });

		await expect(service.rephrase({ current: "not the passphrase", next: "another passphrase" })).rejects.toThrow(
			/did not unlock/u,
		);
		expect(await service.rephrase({ current: "correct horse battery", next: "another passphrase" })).toMatchObject({
			protectedBy: "passphrase",
			locked: false,
		});

		clearUnlockedMasterKeysForTests();
		await expect(service.unlock({ passphrase: "correct horse battery" })).rejects.toThrow(/did not unlock/u);
		expect(await service.unlock({ passphrase: "another passphrase" })).toMatchObject({ locked: false });
	});

	it("locks connector tokens with the same passphrase as the vault", async () => {
		const { service, dir } = setup();
		await service.set({ name: "API_TOKEN", value: VALUE });
		await mergeConnectorSecrets("alpha", { API_KEY: "connector-secret" }, dir);

		// One passphrase protects both stores: the user sets it once.
		expect(await service.encrypt({ passphrase: "correct horse battery" })).toMatchObject({
			connectors: { protectedBy: "passphrase", locked: false },
		});
		clearUnlockedMasterKeysForTests();
		expect(await service.status()).toMatchObject({
			locked: true,
			connectors: { protectedBy: "passphrase", locked: true },
		});
		// The connector token is unreadable until the same passphrase unlocks it.
		expect(await readConnectorSecrets("alpha", dir)).toBeUndefined();

		await service.unlock({ passphrase: "correct horse battery" });
		expect(await readConnectorSecrets("alpha", dir)).toEqual({ API_KEY: "connector-secret" });

		await service.decrypt({ passphrase: "correct horse battery" });
		expect(await service.status()).toMatchObject({ connectors: { protectedBy: "key-file", locked: false } });
	});

	it("grants vault access per MCP server and endpoint", async () => {
		const target = "url:https://mcp.example/api";
		const { service } = setup([{ name: "demo", target }]);
		await service.set({ name: "MCP_TOKEN", value: VALUE });

		await expect(
			service.setMcpGrant({ server: "demo", target: "url:https://evil.example/api", keys: ["MCP_TOKEN"] }),
		).rejects.toThrow(/not configured/u);

		const granted = await service.setMcpGrant({ server: "demo", target, keys: ["MCP_TOKEN"] });
		expect(granted.servers).toEqual([{ server: "demo", target, keys: ["MCP_TOKEN"] }]);
		expect(await service.mcpGrants()).toEqual(granted);
		expect(JSON.stringify(granted)).not.toContain(VALUE);

		// Revoking the server empties the list.
		expect((await service.setMcpGrant({ server: "demo", target, keys: [] })).servers).toEqual([]);
	});

	it("unknown request ids and invalid names are refused", async () => {
		const { service } = setup();
		await expect(service.answer({ requestId: "missing", action: "cancel" })).rejects.toThrow(
			/Unknown secret request/u,
		);
		await expect(service.set({ name: "lower", value: VALUE })).rejects.toThrow(/Invalid secret name/u);
	});
});

describe("SecretService W501: bots, login extensions and update", () => {
	async function ask(
		bridge: ApprovalBridge,
		request: Record<string, unknown>,
	): Promise<{ requestId: string; pending: Promise<{ action: string; picked?: string } | undefined> }> {
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const pending = ui.requestSecret!(request as never) as Promise<{ action: string; picked?: string } | undefined>;
		const requestId = [...bridge.pendingSecrets.keys()][0]!;
		return { requestId, pending };
	}

	it("set stores bots for secrets and logins, and update changes bots alone or with scope", async () => {
		const { service, store } = setup();
		const secret = await service.set({ name: "API_TOKEN", value: VALUE, bots: ["bot-a", " bot-b ", "bot-a"] });
		expect(secret.entry.bots).toEqual(["bot-a", "bot-b"]);
		const login = await service.set({
			name: "ACME",
			value: "hunter2-long",
			kind: "login",
			bots: "all",
			login: { site: "example.com", username: "me@example.com" },
		});
		expect(login.entry.bots).toBe("all");
		expect(JSON.stringify(login)).not.toContain("hunter2-long");

		// update: bots only
		const narrowed = await service.update({ name: "API_TOKEN", bots: ["bot-a"] });
		expect(narrowed.entry.bots).toEqual(["bot-a"]);
		expect(narrowed.entry.scope).toBe("all");
		expect(await store.getValue("API_TOKEN")).toBe(VALUE);
		// update: scope + bots together
		await store.setScope("API_TOKEN", ["/elsewhere"]);
		const widened = await service.update({ name: "API_TOKEN", scope: "all", bots: "all" });
		expect(widened.entry).toMatchObject({ scope: "all", bots: "all" });
		// update: nothing to change is refused, and bad bots never widen
		await expect(service.update({ name: "API_TOKEN" })).rejects.toThrow(/needs scope, bots, login/u);
		await expect(service.update({ name: "API_TOKEN", bots: [] })).rejects.toThrow(/must not be empty/u);
		await expect(service.update({ name: "API_TOKEN", scope: "all", bots: [""] })).rejects.toThrow(
			/must not be empty/u,
		);
		await expect(service.set({ name: "OTHER", value: VALUE, bots: [] })).rejects.toThrow(/must not be empty/u);
		expect(await store.getEntry("OTHER")).toBeUndefined();
		expect((await store.getEntry("API_TOKEN"))?.bots).toBe("all");
	});

	it("update edits login metadata: keeps untouched extra values, adds new ones, drops removed ones", async () => {
		const { service, store } = setup();
		await service.set({
			name: "ACME",
			value: "hunter2-long",
			purpose: "portal",
			kind: "login",
			bots: ["bot-a"],
			login: {
				site: "example.com",
				username: "me@example.com",
				alsoOn: ["https://accounts.example.com"],
				extraFields: [
					{ label: "Account ID", value: "acct-42", hidden: false },
					{ label: "PIN", value: "4321" },
				],
			},
		});
		const updated = await service.update({
			name: "ACME",
			bots: "all",
			login: {
				site: "example.org",
				username: "ops@example.org",
				exactHost: true,
				alsoOn: ["https://login.example.org"],
				extraFields: [
					// Untouched stored label without a value keeps acct-42.
					{ label: "Account ID", hidden: true },
					{ label: "Region", value: "eu-west" },
				],
			},
		});
		expect(updated.entry).toMatchObject({
			bots: "all",
			login: {
				site: "example.org",
				username: "ops@example.org",
				exactHost: true,
				alsoOn: ["https://login.example.org"],
				extraFields: [
					{ label: "Account ID", hidden: true },
					{ label: "Region", hidden: true },
				],
			},
		});
		expect(JSON.stringify(updated)).not.toContain("acct-42");
		expect(JSON.stringify(updated)).not.toContain("eu-west");
		const fill = await store.loginFill("ACME");
		expect(fill?.password).toBe("hunter2-long");
		expect(fill?.extraFields).toEqual([
			{ label: "Account ID", value: "acct-42", hidden: true },
			{ label: "Region", value: "eu-west", hidden: true },
		]);
		expect(JSON.stringify(fill)).not.toContain("4321");
		// A new field without a value is refused and changes nothing.
		await expect(service.update({ name: "ACME", login: { extraFields: [{ label: "Brand New" }] } })).rejects.toThrow(
			/needs a value/u,
		);
		expect((await store.getEntry("ACME"))?.login?.extraFields?.length).toBe(2);
	});

	it("answer save in a bot session defaults a new entry to that bot; user sessions default to all", async () => {
		const { bridge, service, store } = setup();
		const botReq = await ask(bridge, {
			name: "BOT_TOKEN",
			purpose: "curl",
			kind: "fill",
			botId: "bot-a",
			botName: "鲸娘",
		});
		await service.answer({ requestId: botReq.requestId, action: "save", value: VALUE });
		expect(await botReq.pending).toEqual({ action: "save" });
		expect((await store.getEntry("BOT_TOKEN"))?.bots).toEqual(["bot-a"]);

		const userReq = await ask(bridge, { name: "USER_TOKEN", purpose: "curl", kind: "fill" });
		await service.answer({ requestId: userReq.requestId, action: "save", value: VALUE });
		expect((await store.getEntry("USER_TOKEN"))?.bots).toBe("all");

		// Explicit answer.bots wins over the default.
		const explicitReq = await ask(bridge, { name: "ALL_BOTS", purpose: "curl", kind: "fill", botId: "bot-a" });
		await service.answer({ requestId: explicitReq.requestId, action: "save", value: VALUE, bots: "all" });
		expect((await store.getEntry("ALL_BOTS"))?.bots).toBe("all");

		// Replacing an existing restricted entry without bots keeps its grantees
		// and adds the asking bot, so the value just supplied is usable here.
		await store.set("RESTRICTED", VALUE, "x", "all", "env", { bots: ["bot-b"] });
		const replaceReq = await ask(bridge, {
			name: "RESTRICTED",
			purpose: "x",
			kind: "fill",
			botId: "bot-a",
		});
		await service.answer({ requestId: replaceReq.requestId, action: "save", value: "replacement-123" });
		expect((await store.getEntry("RESTRICTED"))?.bots).toEqual(["bot-b", "bot-a"]);
		expect(await store.getValue("RESTRICTED")).toBe("replacement-123");
		// An explicit bots answer can widen it.
		const widenReq = await ask(bridge, { name: "RESTRICTED", purpose: "x", kind: "fill", botId: "bot-a" });
		await service.answer({
			requestId: widenReq.requestId,
			action: "save",
			value: "replacement-456",
			bots: ["bot-a", "bot-b"],
		});
		expect((await store.getEntry("RESTRICTED"))?.bots).toEqual(["bot-a", "bot-b"]);
	});

	it("answer save of a login keeps extra fields sealed and defaults its bot grant", async () => {
		const { bridge, service, store } = setup();
		const req = await ask(bridge, {
			name: "ACME",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
			extraFields: [{ label: "Account ID", hidden: true }],
		});
		await service.answer({
			requestId: req.requestId,
			action: "save",
			value: "hunter2-long",
			scope: "all",
			login: {
				site: "example.com",
				username: "me@example.com",
				alsoOn: ["https://accounts.example.com"],
				extraFields: [{ label: "Account ID", value: "acct-42" }],
			},
		});
		const entry = await store.getEntry("ACME");
		expect(entry).toMatchObject({
			kind: "login",
			bots: ["bot-a"],
			login: {
				site: "example.com",
				username: "me@example.com",
				alsoOn: ["https://accounts.example.com"],
				extraFields: [{ label: "Account ID", hidden: true }],
			},
		});
		expect(JSON.stringify(entry)).not.toContain("acct-42");
		expect(JSON.stringify(entry)).not.toContain("hunter2-long");
		const fill = await store.loginFill("ACME");
		expect(fill?.extraFields).toEqual([{ label: "Account ID", value: "acct-42", hidden: true }]);
		// The stored login answers request_login for this bot's host matching.
		expect((await store.loginsForHost("https://accounts.example.com/sign-in")).map(e => e.name)).toEqual(["ACME"]);
	});

	it("answer allow extends workspace scope and adds the asking bot to a restricted entry", async () => {
		const { bridge, service, store } = setup();
		await store.set("API_TOKEN", VALUE, "curl", ["/other/workspace"], "env", { bots: ["bot-b"] });
		const req = await ask(bridge, {
			name: "API_TOKEN",
			purpose: "curl",
			kind: "allow",
			workspace: "/work/here",
			botId: "bot-a",
		});
		await service.answer({ requestId: req.requestId, action: "allow" });
		const entry = await store.getEntry("API_TOKEN");
		expect(entry?.scope).toEqual([resolve("/other/workspace"), resolve("/work/here")]);
		expect(entry?.bots).toEqual(["bot-b", "bot-a"]);
		// Allowing again is idempotent: the bot is not duplicated.
		await store.setScope("API_TOKEN", ["/other/workspace"]);
		const again = await ask(bridge, {
			name: "API_TOKEN",
			purpose: "curl",
			kind: "allow",
			workspace: "/work/here",
			botId: "bot-a",
		});
		await service.answer({ requestId: again.requestId, action: "allow" });
		expect((await store.getEntry("API_TOKEN"))?.bots).toEqual(["bot-b", "bot-a"]);
	});

	it("replays pending cards with botId, botName, extraFields and alsoOn", async () => {
		const { bridge } = setup();
		await ask(bridge, {
			name: "ACME",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
			botName: "鲸娘",
			extraFields: [{ label: "Account ID", hidden: true }],
			alsoOn: ["https://accounts.example.com"],
		});
		const replay = [...bridge.pendingSecrets.values()].map(secretRequestPayload);
		expect(replay).toEqual([
			{
				requestId: expect.any(String),
				name: "ACME",
				purpose: "portal",
				kind: "login",
				delivery: "env",
				site: "example.com",
				botId: "bot-a",
				botName: "鲸娘",
				extraFields: [{ label: "Account ID", hidden: true }],
				alsoOn: ["https://accounts.example.com"],
			},
		]);
	});
});

describe("SecretService W519: save-path grant and login request fields", () => {
	async function ask(
		bridge: ApprovalBridge,
		request: Record<string, unknown>,
	): Promise<{ requestId: string; pending: Promise<{ action: string; picked?: string } | undefined> }> {
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const pending = ui.requestSecret!(request as never) as Promise<{ action: string; picked?: string } | undefined>;
		const requestId = [...bridge.pendingSecrets.keys()][0]!;
		return { requestId, pending };
	}

	it("replace from an allow card adds the asking bot and keeps the other grantees", async () => {
		const { bridge, service, store } = setup();
		await store.set("RESTRICTED", VALUE, "x", "all", "env", { bots: ["bot-b", "bot-c"] });
		const replaceReq = await ask(bridge, {
			name: "RESTRICTED",
			purpose: "x",
			kind: "allow",
			botId: "bot-a",
		});
		await service.answer({ requestId: replaceReq.requestId, action: "save", value: "replacement-123" });
		expect(await replaceReq.pending).toEqual({ action: "save" });
		expect((await store.getEntry("RESTRICTED"))?.bots).toEqual(["bot-b", "bot-c", "bot-a"]);
		expect(await store.getValue("RESTRICTED")).toBe("replacement-123");

		// Replacing again as the same (now granted) bot neither duplicates nor drops grantees.
		const againReq = await ask(bridge, { name: "RESTRICTED", purpose: "x", kind: "allow", botId: "bot-a" });
		await service.answer({ requestId: againReq.requestId, action: "save", value: "replacement-456" });
		expect((await store.getEntry("RESTRICTED"))?.bots).toEqual(["bot-b", "bot-c", "bot-a"]);
	});

	it("explicit bots wins, all stays all, and a user session keeps the stored grant", async () => {
		const { bridge, service, store } = setup();
		await store.set("EXPLICIT", VALUE, "x", "all", "env", { bots: ["bot-b"] });
		const explicit = await ask(bridge, { name: "EXPLICIT", purpose: "x", kind: "fill", botId: "bot-a" });
		await service.answer({
			requestId: explicit.requestId,
			action: "save",
			value: "replacement-123",
			bots: ["bot-c"],
		});
		expect((await store.getEntry("EXPLICIT"))?.bots).toEqual(["bot-c"]);

		await store.set("ALL", VALUE, "x", "all", "env", { bots: "all" });
		const all = await ask(bridge, { name: "ALL", purpose: "x", kind: "fill", botId: "bot-a" });
		await service.answer({ requestId: all.requestId, action: "save", value: "replacement-123" });
		expect((await store.getEntry("ALL"))?.bots).toBe("all");

		await store.set("USER_KEEPS", VALUE, "x", "all", "env", { bots: ["bot-b"] });
		const user = await ask(bridge, { name: "USER_KEEPS", purpose: "x", kind: "fill" });
		await service.answer({ requestId: user.requestId, action: "save", value: "replacement-123" });
		expect((await store.getEntry("USER_KEEPS"))?.bots).toEqual(["bot-b"]);
	});

	it("replacing a restricted login adds the asking bot too", async () => {
		const { bridge, service, store } = setup();
		await store.set("ACME", "old-password-123", "portal", "all", "env", {
			kind: "login",
			bots: ["bot-b"],
			login: { site: "example.com", username: "me@example.com" },
		});
		const req = await ask(bridge, {
			name: "ACME",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
		});
		await service.answer({
			requestId: req.requestId,
			action: "save",
			value: "new-password-456",
			login: { site: "example.com", username: "me@example.com" },
		});
		const entry = await store.getEntry("ACME");
		expect(entry?.bots).toEqual(["bot-b", "bot-a"]);
		expect((await store.loginFill("ACME"))?.password).toBe("new-password-456");

		// Explicit bots still wins for a login, and "all" stays "all".
		await store.set("SHARED_LOGIN", "old-password-123", "portal", "all", "env", {
			kind: "login",
			bots: ["bot-b"],
			login: { site: "shared.example.com", username: "me@example.com" },
		});
		const explicit = await ask(bridge, {
			name: "SHARED_LOGIN",
			purpose: "portal",
			kind: "login",
			site: "shared.example.com",
			botId: "bot-a",
		});
		await service.answer({
			requestId: explicit.requestId,
			action: "save",
			value: "new-password-456",
			bots: "all",
			login: { site: "shared.example.com", username: "me@example.com" },
		});
		expect((await store.getEntry("SHARED_LOGIN"))?.bots).toBe("all");
	});

	it("new login inherits pending alsoOn when the answer omits it; existing login keeps its own", async () => {
		const { bridge, service, store } = setup();
		const created = await ask(bridge, {
			name: "PORTAL",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
			alsoOn: ["https://accounts.example.com"],
		});
		await service.answer({
			requestId: created.requestId,
			action: "save",
			value: "hunter2-long",
			login: { site: "example.com", username: "me@example.com" },
		});
		expect((await store.getEntry("PORTAL"))?.login?.alsoOn).toEqual(["https://accounts.example.com"]);

		// Replacing an existing login without alsoOn in the answer keeps the stored
		// origins, even when the new request carried different ones.
		const existingReq = await ask(bridge, {
			name: "PORTAL",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
			alsoOn: ["https://other.example.org"],
		});
		await service.answer({
			requestId: existingReq.requestId,
			action: "save",
			value: "hunter3-long",
			login: { site: "example.com", username: "me@example.com" },
		});
		expect((await store.getEntry("PORTAL"))?.login?.alsoOn).toEqual(["https://accounts.example.com"]);

		// An explicit answer alsoOn replaces the stored origins.
		const explicitReq = await ask(bridge, {
			name: "PORTAL",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			botId: "bot-a",
			alsoOn: ["https://other.example.org"],
		});
		await service.answer({
			requestId: explicitReq.requestId,
			action: "save",
			value: "hunter4-long",
			login: { site: "example.com", username: "me@example.com", alsoOn: ["https://other.example.org"] },
		});
		expect((await store.getEntry("PORTAL"))?.login?.alsoOn).toEqual(["https://other.example.org"]);
	});

	it("login save refuses missing or empty values for labels the card collected", async () => {
		const { bridge, service, store } = setup();
		const req = await ask(bridge, {
			name: "ACME",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			extraFields: [
				{ label: "Account ID", hidden: true },
				{ label: "PIN", hidden: false },
			],
		});
		const { requestId, pending } = req;
		// Missing fields are refused and nothing is written.
		await expect(
			service.answer({
				requestId,
				action: "save",
				value: "hunter2-long",
				login: { site: "example.com", username: "me@example.com" },
			}),
		).rejects.toThrow("The login needs values for: Account ID, PIN");
		expect(await store.getEntry("ACME")).toBeUndefined();
		// One empty value also refuses with the missing labels.
		await expect(
			service.answer({
				requestId,
				action: "save",
				value: "hunter2-long",
				login: {
					site: "example.com",
					username: "me@example.com",
					extraFields: [
						{ label: "Account ID", value: "acct-42" },
						{ label: "PIN", value: "" },
					],
				},
			}),
		).rejects.toThrow("The login needs values for: PIN");
		// Whitespace-only counts as empty too.
		await expect(
			service.answer({
				requestId,
				action: "save",
				value: "hunter2-long",
				login: {
					site: "example.com",
					username: "me@example.com",
					extraFields: [
						{ label: "Account ID", value: "   " },
						{ label: "PIN", value: "4321" },
					],
				},
			}),
		).rejects.toThrow("The login needs values for: Account ID");
		// The same pending card still accepts a complete answer; labels match
		// case-insensitively and hidden inherits the pending choice when omitted.
		await service.answer({
			requestId,
			action: "save",
			value: "hunter2-long",
			login: {
				site: "example.com",
				username: "me@example.com",
				extraFields: [
					{ label: "account id", value: "acct-42" },
					{ label: "PIN", value: "4321" },
				],
			},
		});
		expect(await pending).toEqual({ action: "save" });
		const entry = await store.getEntry("ACME");
		expect(entry?.login?.extraFields).toEqual([
			{ label: "account id", hidden: true },
			{ label: "PIN", hidden: false },
		]);
		expect(JSON.stringify(entry)).not.toContain("acct-42");
		expect(JSON.stringify(entry)).not.toContain("4321");
		expect((await store.loginFill("ACME"))?.extraFields).toEqual([
			{ label: "account id", value: "acct-42", hidden: true },
			{ label: "PIN", value: "4321", hidden: false },
		]);
	});

	it("login save accepts extra fields beyond the requested labels and does not validate other kinds", async () => {
		const { bridge, service, store } = setup();
		const req = await ask(bridge, {
			name: "ACME",
			purpose: "portal",
			kind: "login",
			site: "example.com",
			extraFields: [{ label: "Account ID" }],
		});
		await service.answer({
			requestId: req.requestId,
			action: "save",
			value: "hunter2-long",
			login: {
				site: "example.com",
				username: "me@example.com",
				extraFields: [
					{ label: "Account ID", value: "acct-42" },
					{ label: "Region", value: "eu-west" },
				],
			},
		});
		expect((await store.getEntry("ACME"))?.login?.extraFields).toEqual([
			{ label: "Account ID", hidden: true },
			{ label: "Region", hidden: true },
		]);
		// A non-login fill save is unaffected by login extra-field validation.
		const fill = await ask(bridge, { name: "TOKEN", purpose: "curl", kind: "fill" });
		await service.answer({ requestId: fill.requestId, action: "save", value: VALUE });
		expect(await store.getValue("TOKEN")).toBe(VALUE);
	});
});

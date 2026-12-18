import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionUIContext } from "../src/extensibility/extensions/types";
import { agentSecretSnapshot } from "../src/secrets/agent-runtime";
import {
	type AgentSecretAnswer,
	type AgentSecretRequest,
	AgentSecretStore,
	type AgentSecretUIContext,
} from "../src/secrets/agent-store";
import { providerCardHint, SecretDirectory } from "../src/secrets/directory";
import { ProviderManager } from "../src/secrets/providers/store";
import {
	type CredentialProvider,
	PROVIDER_LABELS,
	type ProviderItemMeta,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "../src/secrets/providers/types";
import type { ToolSession } from "../src/tools";
import { ListSecretsTool } from "../src/tools/list-secrets";
import { RequestLoginTool } from "../src/tools/request-login";
import { RequestSecretTool } from "../src/tools/request-secret";
import { SecretRequestTool } from "../src/tools/secret-request";
import { ToolError } from "../src/tools/tool-errors";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-provider-tools-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class FakeProvider implements CredentialProvider {
	readonly kind: ProviderKind;
	readonly label: string;
	items: ProviderItemMeta[];
	readCalls = 0;
	loginCalls = 0;
	failRefresh: { state: "error" | "locked"; error: string } | undefined;
	#status: ProviderStatus;

	constructor(kind: ProviderKind, items: ProviderItemMeta[]) {
		this.kind = kind;
		this.label = PROVIDER_LABELS[kind];
		this.items = items;
		this.#status = { kind, label: this.label, state: "disconnected", connected: false };
	}

	status(): ProviderStatus {
		return { ...this.#status };
	}
	list(): readonly ProviderItemMeta[] {
		return this.items;
	}
	async connect(): Promise<ProviderStatus> {
		this.#status = { kind: this.kind, label: this.label, state: "ready", connected: true, accountHint: "acct" };
		return this.status();
	}
	async refresh(): Promise<ProviderStatus> {
		if (this.failRefresh) {
			this.#status = { ...this.#status, state: this.failRefresh.state, error: this.failRefresh.error };
			return this.status();
		}
		this.#status = {
			...this.#status,
			state: "ready",
			connected: true,
			lastSyncAt: 2_000,
			itemCount: this.items.length,
		};
		return this.status();
	}
	async read(name: string, field?: string): Promise<string> {
		this.readCalls++;
		return `provider-secret-VALUE:${name}:${field ?? "main"}`;
	}
	async readLogin(): Promise<ProviderLoginMaterial> {
		this.loginCalls++;
		return { username: "alice", password: "provider-password-VALUE", totp: "654321" };
	}
	async disconnect(): Promise<void> {
		this.#status = { kind: this.kind, label: this.label, state: "disconnected", connected: false };
	}
	dispose(): void {}
}

const SECRET_ITEM: ProviderItemMeta = {
	id: "item-secret-123456",
	name: "Deploy",
	title: "Deploy API",
	kind: "secret",
	fields: ["api-key"],
	vault: "Work",
	readable: true,
};
const LOGIN_ITEM: ProviderItemMeta = {
	id: "item-login-abcdef",
	name: "Portal",
	title: "Portal",
	kind: "login",
	fields: [],
	vault: "Work",
	readable: true,
	site: "example.com",
	hosts: ["portal.example.com"],
	exactHost: false,
	username: "alice",
	hasTotp: true,
};

async function setupProvider(options: { connect?: boolean; items?: ProviderItemMeta[] } = {}) {
	const agentDir = tempDir();
	const local = new AgentSecretStore(agentDir);
	const fake = new FakeProvider("onepassword", options.items ?? [SECRET_ITEM, LOGIN_ITEM]);
	const manager = new ProviderManager({
		agentDir,
		providers: { onepassword: fake },
		now: () => 2_000,
	});
	const directory = new SecretDirectory({ agentDir, local, providerManager: manager });
	if (options.connect !== false) {
		await manager.connect("onepassword", { kind: "onepassword", token: "ops_test_token" });
		await manager.refresh("onepassword", { force: true });
	}
	return { agentDir, local, fake, manager, directory };
}

function makeSession(
	agentDir: string,
	directory: SecretDirectory,
	uiContext?: ExtensionUIContext & AgentSecretUIContext,
	extra: { botId?: string } = {},
): ToolSession {
	return {
		cwd: agentDir,
		hasUI: uiContext !== undefined,
		uiContext,
		...(extra.botId ? { botId: extra.botId } : {}),
		secretDirectory: directory,
		getSessionId: () => "session-1",
		getSessionFile: () => null,
		settings: {
			getAgentDir: () => agentDir,
			get: () => undefined,
			getBashInterceptorRules: () => [],
		},
	} as unknown as ToolSession;
}

function secretUi(handler: (request: AgentSecretRequest) => Promise<AgentSecretAnswer | undefined>) {
	return { requestSecret: handler } as unknown as ExtensionUIContext & AgentSecretUIContext;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find(block => block.type === "text")?.text ?? "";
}

describe("list_secrets with external providers", () => {
	it("lists projected read-only entries with source and availability, filters by bot, and survives provider failure", async () => {
		const { agentDir, directory, local, fake, manager } = await setupProvider();
		await local.set("LOCAL_TOKEN", "local-token-123", "local secret", "all", "env");
		await manager.setGrant("onepassword", LOGIN_ITEM.id, ["bot-a"]);
		const tool = new ListSecretsTool(makeSession(agentDir, directory, undefined, { botId: "bot-b" }));
		const result = await tool.execute();
		expect(result.details?.entries.map(entry => entry.name)).toContain("LOCAL_TOKEN");
		expect(result.details?.entries.some(entry => entry.name === "OP_DEPLOY_API")).toBe(true);
		expect(result.details?.entries.some(entry => entry.name === "OP_PORTAL")).toBe(false);
		const providerEntry = result.details!.entries.find(entry => entry.name === "OP_DEPLOY_API")!;
		expect(providerEntry).toMatchObject({
			kind: "secret",
			scope: "all",
			readOnly: true,
			source: { provider: "onepassword", label: "1Password", vault: "Work" },
			available: true,
			usable: true,
		});
		expect(textOf(result)).toContain("read-only from 1Password");
		expect(JSON.stringify(result)).not.toContain("provider-secret-VALUE");

		// Provider failure keeps entries listed but marks them unavailable, no throw.
		fake.failRefresh = { state: "error", error: "1Password is limiting requests right now." };
		await directory.refreshProvider("onepassword");
		const failed = await tool.execute();
		const failedEntry = failed.details!.entries.find(entry => entry.name === "OP_DEPLOY_API")!;
		expect(failedEntry.available).toBe(false);
		expect(failedEntry.usable).toBe(false);
		expect(textOf(failed)).toContain("unavailable: provider not ready or vault locked");
	});

	it("keeps local entries listed but not usable for another bot, while provider entries stay hidden", async () => {
		const { agentDir, directory, local, manager } = await setupProvider();
		await local.set("LOCAL_TOKEN", "local-token-123", "local", "all", "env");
		await manager.setGrant("onepassword", SECRET_ITEM.id, ["bot-a"]);
		await manager.setGrant("onepassword", LOGIN_ITEM.id, ["bot-a"]);
		const result = await new ListSecretsTool(
			makeSession(agentDir, directory, undefined, { botId: "bot-b" }),
		).execute();
		const localEntry = result.details!.entries.find(entry => entry.name === "LOCAL_TOKEN")!;
		expect(localEntry).toMatchObject({ available: true, usable: true });
		await local.setBots("LOCAL_TOKEN", ["bot-a"]);
		const restricted = await new ListSecretsTool(
			makeSession(agentDir, directory, undefined, { botId: "bot-b" }),
		).execute();
		const restrictedLocal = restricted.details!.entries.find(entry => entry.name === "LOCAL_TOKEN")!;
		expect(restrictedLocal.usable).toBe(false);
		expect(restricted.details!.entries.some(entry => entry.name.startsWith("OP_"))).toBe(false);
	});
});

describe("request_secret with external providers", () => {
	it("answers an exact provider entry by env without reading a value, and materializes file delivery only on use", async () => {
		const { agentDir, directory, fake, local } = await setupProvider();
		const envTool = new RequestSecretTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async () => ({ action: "cancel" })),
			),
		);
		const envResult = await envTool.execute("call-env", { name: "OP_DEPLOY_API", purpose: "deploy" });
		expect(envResult.details).toMatchObject({
			name: "OP_DEPLOY_API",
			scope: "all",
			delivery: "env",
			status: "available",
			envName: "MUSEPI_SECRET_OP_DEPLOY_API",
		});
		expect(fake.readCalls).toBe(0);
		expect(textOf(envResult)).not.toContain("provider-secret-VALUE");

		const fileResult = await envTool.execute("call-file", {
			name: "OP_DEPLOY_API",
			purpose: "deploy",
			delivery: "file",
		});
		expect(fileResult.details).toMatchObject({
			name: "OP_DEPLOY_API",
			delivery: "file",
			status: "available",
			filePath: local.filePath("OP_DEPLOY_API"),
		});
		expect(fake.readCalls).toBe(1);
		expect(fs.readFileSync(local.filePath("OP_DEPLOY_API"), "utf8")).toBe("provider-secret-VALUE:Deploy:main");
		expect(JSON.stringify(fileResult)).not.toContain("provider-secret-VALUE");
	});

	it("rejects login/provider HTTP mismatches and provider unavailable states with fixed messages", async () => {
		const { agentDir, directory, fake } = await setupProvider();
		const tool = new RequestSecretTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async () => ({ action: "cancel" })),
			),
		);
		await expect(tool.execute("call-login", { name: "OP_PORTAL", purpose: "sign in" })).rejects.toThrow(
			/read-only external provider login/u,
		);
		await expect(
			tool.execute("call-http", {
				name: "OP_DEPLOY_API",
				purpose: "deploy",
				delivery: "http",
				http: { scheme: "bearer", origins: ["https://api.example.com"] },
			}),
		).rejects.toMatchObject({ message: expect.stringContaining("cannot be used for HTTP injection") });
		fake.failRefresh = { state: "locked", error: "1Password is locked. Reconnect it in Settings → Vault." };
		await directory.refreshProvider("onepassword");
		await expect(tool.execute("call-locked", { name: "OP_DEPLOY_API", purpose: "deploy" })).rejects.toBeInstanceOf(
			ToolError,
		);
		await expect(tool.execute("call-locked", { name: "OP_DEPLOY_API", purpose: "deploy" })).rejects.toThrow(
			/1Password is locked/u,
		);
		expect(fake.readCalls).toBe(0);
	});

	it("offers provider candidates with source labels and answers a picked entry without reading env values", async () => {
		const { agentDir, directory, fake } = await setupProvider();
		let seen: AgentSecretRequest | undefined;
		const tool = new RequestSecretTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async request => {
					seen = request;
					return { action: "allow", picked: "OP_DEPLOY_API" };
				}),
			),
		);
		const result = await tool.execute("call-pick", { name: "DEPLOY_TOKEN", purpose: "deploy" });
		expect(seen?.kind).toBe("fill");
		expect(seen?.alternatives).toContainEqual(
			expect.objectContaining({
				name: "OP_DEPLOY_API",
				readOnly: true,
				source: { provider: "onepassword", label: "1Password", vault: "Work" },
			}),
		);
		expect(result.details).toMatchObject({
			name: "OP_DEPLOY_API",
			status: "saved",
			delivery: "env",
			envName: "MUSEPI_SECRET_OP_DEPLOY_API",
		});
		expect(fake.readCalls).toBe(0);

		// The tool's allow-card path adds only this bot to the provider item grant.
		await directory.providers.setGrant("onepassword", SECRET_ITEM.id, ["bot-a"]);
		let allowRequest: AgentSecretRequest | undefined;
		const restrictedTool = new RequestSecretTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async request => {
					allowRequest = request;
					await directory.setProviderBots("OP_DEPLOY_API", ["bot-a", "bot-b"]);
					return { action: "allow" };
				}),
				{ botId: "bot-b" },
			),
		);
		const allowed = await restrictedTool.execute("call-allow", { name: "OP_DEPLOY_API", purpose: "deploy" });
		expect(allowRequest?.kind).toBe("allow");
		expect(allowRequest?.name).toBe("OP_DEPLOY_API");
		expect(allowed.details?.status).toBe("saved");
		expect(await directory.providers.getGrant("onepassword", SECRET_ITEM.id)).toEqual(["bot-a", "bot-b"]);
		expect(fake.readCalls).toBe(0);
	});

	it("shows a provider hint on a fill card when no provider is connected, and rejects secret_request HTTP use", async () => {
		const { agentDir, directory } = await setupProvider({ connect: false });
		let seen: AgentSecretRequest | undefined;
		const tool = new RequestSecretTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async request => {
					seen = request;
					return { action: "cancel" };
				}),
			),
		);
		const cancelled = await tool.execute("call-empty", { name: "MISSING_TOKEN", purpose: "call api" });
		expect(seen?.providerHint).toBe(providerCardHint([], false));
		expect(seen?.providerHint).toContain("No external credential provider is connected");
		expect(cancelled.details?.status).toBe("cancelled");

		const httpTool = new SecretRequestTool(makeSession(agentDir, directory));
		const connected = await setupProvider();
		const providerHttpTool = new SecretRequestTool(makeSession(connected.agentDir, connected.directory));
		await expect(
			providerHttpTool.execute("call-http-provider", {
				name: "OP_DEPLOY_API",
				url: "https://api.example.com/x",
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining("read-only external provider entry"),
		});
		void httpTool;
	});
});

describe("request_login and fill material with external providers", () => {
	it("matches provider logins by site/host without reading material, and allows restricted ones from the card", async () => {
		const { agentDir, directory, fake, manager } = await setupProvider();
		const tool = new RequestLoginTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async () => ({ action: "cancel" })),
			),
		);
		const available = await tool.execute("call-available", {
			name: "PORTAL",
			site: "example.com",
			purpose: "sign in",
		});
		expect(available.details).toMatchObject({ name: "OP_PORTAL", status: "available", fillWith: "browser" });
		expect(fake.loginCalls).toBe(0);

		await manager.setGrant("onepassword", LOGIN_ITEM.id, ["bot-a"]);
		let allowRequest: AgentSecretRequest | undefined;
		const restricted = new RequestLoginTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async request => {
					allowRequest = request;
					await directory.setProviderBots("OP_PORTAL", ["bot-a", "bot-b"]);
					return { action: "allow" };
				}),
				{ botId: "bot-b" },
			),
		);
		const allowed = await restricted.execute("call-allow", {
			name: "PORTAL",
			site: "example.com",
			purpose: "sign in",
		});
		expect(allowRequest?.kind).toBe("allow");
		expect(allowRequest?.name).toBe("OP_PORTAL");
		expect(allowed.details).toMatchObject({ name: "OP_PORTAL", status: "available" });
		expect(fake.loginCalls).toBe(0);
		expect(await manager.getGrant("onepassword", LOGIN_ITEM.id)).toEqual(["bot-a", "bot-b"]);
		// Material is read only when the fill happens.
		const fill = await directory.loginFill("OP_PORTAL", { botId: "bot-b" });
		expect(fill).toMatchObject({ username: "alice", password: "provider-password-VALUE", code: "654321" });
		expect(fake.loginCalls).toBe(1);
	});

	it("falls back to the login card with an empty-state provider hint when no provider login matches, and rejects unavailable provider logins clearly", async () => {
		const { agentDir, directory, fake } = await setupProvider();
		let seen: AgentSecretRequest | undefined;
		const tool = new RequestLoginTool(
			makeSession(
				agentDir,
				directory,
				secretUi(async request => {
					seen = request;
					return { action: "cancel" };
				}),
			),
		);
		const cancelled = await tool.execute("call-login", { name: "OTHER", site: "elsewhere.org", purpose: "sign in" });
		expect(seen?.kind).toBe("login");
		expect(seen?.alternatives ?? []).toEqual([]);
		expect(seen?.providerHint).toBe(providerCardHint(await directory.providerStatuses(), false));
		expect(seen?.providerHint).toContain("no matching entry");
		expect(cancelled.details?.status).toBe("cancelled");

		fake.failRefresh = { state: "locked", error: "1Password is locked. Reconnect it in Settings → Vault." };
		await directory.refreshProvider("onepassword");
		await expect(
			tool.execute("call-locked", { name: "ACME", site: "example.com", purpose: "sign in" }),
		).rejects.toThrow(/1Password is locked/u);
	});
});

describe("bash snapshot with external providers", () => {
	it("resolves only referenced provider names, once per call, with redaction and bot filtering", async () => {
		const { agentDir, directory, fake, manager } = await setupProvider();
		const unreferenced = await agentSecretSnapshot(agentDir, agentDir, {
			command: "echo hello",
			referencedOnly: false,
			secretDirectory: directory,
		});
		expect(unreferenced.env).toEqual({});
		expect(fake.readCalls).toBe(0);

		const referenced = await agentSecretSnapshot(agentDir, agentDir, {
			command: 'curl -H "Authorization: Bearer $MUSEPI_SECRET_OP_DEPLOY_API" && echo $MUSEPI_SECRET_OP_DEPLOY_API',
			referencedOnly: false,
			secretDirectory: directory,
		});
		expect(referenced.env.MUSEPI_SECRET_OP_DEPLOY_API).toBe("provider-secret-VALUE:Deploy:main");
		expect(fake.readCalls).toBe(1);
		expect(referenced.redact("token=provider-secret-VALUE:Deploy:main")).toBe("token=[secret:OP_DEPLOY_API]");

		await manager.setGrant("onepassword", SECRET_ITEM.id, ["bot-a"]);
		const otherBot = await agentSecretSnapshot(agentDir, agentDir, {
			command: "echo $MUSEPI_SECRET_OP_DEPLOY_API",
			botId: "bot-b",
			secretDirectory: directory,
		});
		expect(otherBot.env).toEqual({});
		expect(fake.readCalls).toBe(1);

		fake.failRefresh = { state: "locked", error: "1Password is locked. Reconnect it in Settings → Vault." };
		await directory.refreshProvider("onepassword");
		await expect(
			agentSecretSnapshot(agentDir, agentDir, {
				command: "echo $MUSEPI_SECRET_OP_DEPLOY_API",
				botId: "bot-a",
				secretDirectory: directory,
			}),
		).rejects.toMatchObject({
			failure: "unavailable",
			message: "1Password is locked. Reconnect it in Settings → Vault.",
		});
		expect(fake.readCalls).toBe(1);
	});
});

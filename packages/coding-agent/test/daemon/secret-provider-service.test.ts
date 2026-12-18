import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type ApprovalBridge, createApprovalBridge } from "../../src/daemon/approval-bridge";
import { SecretService } from "../../src/daemon/services/secret-service";
import type { AgentSecretRequest, AgentSecretUIContext } from "../../src/secrets/agent-store";
import { getAgentSecretStore } from "../../src/secrets/agent-store";
import { SecretDirectory } from "../../src/secrets/directory";
import { clearUnlockedMasterKeysForTests, MASTER_KEY_PASSPHRASE_ENV } from "../../src/secrets/encrypted-store";
import { ProviderManager } from "../../src/secrets/providers/store";
import {
	type CredentialProvider,
	PROVIDER_LABELS,
	ProviderError,
	type ProviderItemMeta,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "../../src/secrets/providers/types";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-provider-service-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	clearUnlockedMasterKeysForTests();
	delete process.env[MASTER_KEY_PASSPHRASE_ENV];
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class FakeProvider implements CredentialProvider {
	readonly kind: ProviderKind;
	readonly label: string;
	items: ProviderItemMeta[];
	connectError: ProviderError | undefined;
	failRefresh: { state: "error" | "locked"; error: string } | undefined;
	readCalls = 0;
	loginCalls = 0;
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
		if (this.connectError) {
			this.#status = {
				kind: this.kind,
				label: this.label,
				state: "error",
				connected: false,
				error: this.connectError.message,
			};
			throw this.connectError;
		}
		this.#status = {
			kind: this.kind,
			label: this.label,
			state: "ready",
			connected: true,
			accountHint: "acct@example.com",
		};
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
			accountHint: "acct@example.com",
			lastSyncAt: 5_000,
			itemCount: this.items.length,
		};
		return this.status();
	}
	async read(name: string): Promise<string> {
		this.readCalls++;
		return `provider-secret-VALUE:${name}`;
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
	fields: [],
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

function setup(options: { connect?: boolean } = {}) {
	const agentDir = tempDir();
	const local = getAgentSecretStore(agentDir);
	const fake = new FakeProvider("onepassword", [SECRET_ITEM, LOGIN_ITEM]);
	const manager = new ProviderManager({
		agentDir,
		providers: { onepassword: fake },
		now: () => 5_000,
	});
	const directory = new SecretDirectory({ agentDir, local, providerManager: manager });
	const bridge: ApprovalBridge = createApprovalBridge(
		() => {},
		() => {},
	);
	const live = { approvals: bridge };
	const service = new SecretService({
		agentDir: () => agentDir,
		get: sessionId => (sessionId === "session-1" ? live : undefined),
		allSessions: () => [live][Symbol.iterator](),
		secretDirectory: () => directory,
	});
	return { agentDir, local, fake, manager, directory, bridge, service };
}

async function startSecretRequest(
	bridge: ApprovalBridge,
	request: Partial<AgentSecretRequest>,
): Promise<{ requestId: string; pending: Promise<{ action: string; picked?: string } | undefined> }> {
	const ui = bridge.uiContext as unknown as AgentSecretUIContext;
	const pending = ui.requestSecret!({
		name: "X",
		purpose: "test",
		kind: "allow",
		delivery: "env",
		...request,
	});
	const requestId = [...bridge.pendingSecrets.keys()][0]!;
	return { requestId, pending };
}

describe("SecretService external provider routes", () => {
	it("connects, lists statuses without echoing credentials, and merges provider entries into secret.list", async () => {
		const { agentDir, fake, manager, service, local } = setup();
		await local.set("LOCAL_TOKEN", "local-value-123", "local", "all", "env");
		const before = await service.providers();
		expect(before.providers.find(status => status.kind === "onepassword")).toMatchObject({
			state: "disconnected",
			connected: false,
			label: "1Password",
		});
		const token = "ops_super_secret_provider_token";
		const result = await service.connectProvider({ kind: "onepassword", token });
		expect(result.provider).toMatchObject({
			kind: "onepassword",
			state: "ready",
			connected: true,
			itemCount: 2,
			accountHint: "acct@example.com",
		});
		expect(JSON.stringify(result)).not.toContain(token);
		expect(JSON.stringify(await service.providers())).not.toContain(token);
		expect(await manager.store.readCredentials("onepassword")).toEqual({ kind: "onepassword", token });
		const envelopeText = fs.readFileSync(manager.store.encrypted.file, "utf8");
		expect(envelopeText).not.toContain(token);
		expect(fake.readCalls).toBe(0);

		const listed = await service.list();
		expect(listed.count).toBe(3);
		expect(listed.entries.map(entry => entry.name)).toEqual(["LOCAL_TOKEN", "OP_DEPLOY_API", "OP_PORTAL"].sort());
		const providerEntry = listed.entries.find(entry => entry.name === "OP_DEPLOY_API")!;
		expect(providerEntry).toMatchObject({
			kind: "secret",
			scope: "all",
			source: { provider: "onepassword", label: "1Password", vault: "Work" },
			readOnly: true,
			readable: true,
			bots: "all",
		});
		const loginEntry = listed.entries.find(entry => entry.name === "OP_PORTAL")!;
		expect(loginEntry).toMatchObject({
			kind: "login",
			readOnly: true,
			source: { provider: "onepassword", label: "1Password", vault: "Work" },
			login: { site: "example.com", username: "alice", hasTotp: true },
		});
		expect(JSON.stringify(listed)).not.toContain("provider-secret-VALUE");
		expect(JSON.stringify(listed)).not.toContain("provider-password-VALUE");
	});

	it("rejects a failed connect with a fixed error and writes nothing to disk", async () => {
		const { fake, manager, service } = setup();
		fake.connectError = new ProviderError("refused", "1Password did not accept the service account token.");
		await expect(service.connectProvider({ kind: "onepassword", token: "ops_bad_token_value" })).rejects.toThrow(
			"1Password did not accept the service account token.",
		);
		expect(await manager.store.readCredentials("onepassword")).toBeUndefined();
		expect(await manager.store.getConnection("onepassword")).toBeUndefined();
		expect(fs.existsSync(manager.store.metaFile)).toBe(false);
		const statuses = await service.providers();
		expect(statuses.providers.find(status => status.kind === "onepassword")).toMatchObject({
			state: "error",
			connected: false,
			error: "1Password did not accept the service account token.",
		});
	});

	it("disconnects by removing credentials, grants, state directory, and provider rows", async () => {
		const { agentDir, local, manager, service } = setup();
		await local.set("LOCAL_TOKEN", "local-value-123", "local", "all", "env");
		await service.connectProvider({ kind: "onepassword", token: "ops_token_value" });
		const botsResult = await service.setProviderBots({ name: "OP_PORTAL", bots: ["bot-a"] });
		expect(botsResult.entry).toMatchObject({
			name: "OP_PORTAL",
			readOnly: true,
			bots: ["bot-a"],
		});
		const stateDir = await manager.store.ensureStateDir("onepassword");
		fs.writeFileSync(path.join(stateDir, "state.json"), "provider-state");
		const status = await service.disconnectProvider({ kind: "onepassword" });
		expect(status.provider).toMatchObject({ kind: "onepassword", state: "disconnected", connected: false });
		expect(await manager.store.readCredentials("onepassword")).toBeUndefined();
		expect(await manager.store.getConnection("onepassword")).toBeUndefined();
		expect(await manager.store.listGrants("onepassword")).toEqual({});
		expect(fs.existsSync(stateDir)).toBe(false);
		const listed = await service.list();
		expect(listed.entries.map(entry => entry.name)).toEqual(["LOCAL_TOKEN"]);
		expect(agentDir).toBeTruthy();
	});

	it("allows a provider entry for an asking bot without widening to all or copying it locally", async () => {
		const { local, manager, directory, bridge, service } = setup();
		await manager.connect("onepassword", { kind: "onepassword", token: "ops_token_value" });
		await manager.refresh("onepassword", { force: true });
		await manager.setGrant("onepassword", SECRET_ITEM.id, ["bot-a"]);
		const { requestId, pending } = await startSecretRequest(bridge, {
			name: "OP_DEPLOY_API",
			delivery: "env",
			workspace: local.agentDir,
			botId: "bot-b",
			botName: "Bot B",
		});
		expect(await service.answer({ requestId, action: "allow" })).toEqual({ ok: true });
		expect(await pending).toEqual({ action: "allow" });
		expect(await manager.getGrant("onepassword", SECRET_ITEM.id)).toEqual(["bot-a", "bot-b"]);
		expect(await local.getEntry("OP_DEPLOY_API")).toBeUndefined();

		// A picked provider login on a login request adds only that bot too.
		await manager.setGrant("onepassword", LOGIN_ITEM.id, ["bot-a"]);
		const login = await startSecretRequest(bridge, {
			name: "PORTAL",
			kind: "allow",
			site: "example.com",
			workspace: local.agentDir,
			botId: "bot-b",
		});
		expect(await service.answer({ requestId: login.requestId, action: "allow", picked: "OP_PORTAL" })).toEqual({
			ok: true,
		});
		expect(await login.pending).toEqual({ action: "allow", picked: "OP_PORTAL" });
		expect(await manager.getGrant("onepassword", LOGIN_ITEM.id)).toEqual(["bot-a", "bot-b"]);

		// An already-all provider entry stays all (no accidental narrowing/widening).
		await manager.setGrant("onepassword", SECRET_ITEM.id, "all");
		const all = await startSecretRequest(bridge, {
			name: "OP_DEPLOY_API",
			workspace: local.agentDir,
			botId: "bot-c",
		});
		await service.answer({ requestId: all.requestId, action: "allow" });
		expect(await manager.getGrant("onepassword", SECRET_ITEM.id)).toBe("all");
		void directory;
	});

	it("rejects provider allow when the provider is unavailable and leaves the pending request open", async () => {
		const { local, manager, fake, bridge, service } = setup();
		await manager.connect("onepassword", { kind: "onepassword", token: "ops_token_value" });
		await manager.refresh("onepassword", { force: true });
		fake.failRefresh = { state: "locked", error: "1Password is locked. Reconnect it in Settings → Vault." };
		const refreshed = await service.refreshProvider({ kind: "onepassword" });
		expect(refreshed.provider).toMatchObject({ state: "locked", connected: true });
		const { requestId } = await startSecretRequest(bridge, {
			name: "OP_DEPLOY_API",
			workspace: local.agentDir,
			botId: "bot-b",
		});
		await expect(service.answer({ requestId, action: "allow" })).rejects.toThrow(/1Password is locked/u);
		expect(bridge.pendingSecrets.has(requestId)).toBe(true);
	});

	it("refuses provider RPCs while the vault is passphrase-locked, without breaking providers/list", async () => {
		const { agentDir, local, service } = setup();
		await local.set("LOCAL_TOKEN", "local-value-123", "local", "all", "env");
		await local.encrypt("correct horse battery");
		clearUnlockedMasterKeysForTests();
		expect((await local.status()).locked).toBe(true);
		const statuses = await service.providers();
		expect(Array.isArray(statuses.providers)).toBe(true);
		expect((await service.list()).entries.map(entry => entry.name)).toContain("LOCAL_TOKEN");
		const lockedMessage = /vault is locked/u;
		await expect(service.connectProvider({ kind: "onepassword", token: "ops_token_value" })).rejects.toThrow(
			lockedMessage,
		);
		await expect(service.refreshProvider({ kind: "onepassword" })).rejects.toThrow(lockedMessage);
		await expect(service.disconnectProvider({ kind: "onepassword" })).rejects.toThrow(lockedMessage);
		await expect(service.setProviderBots({ name: "OP_PORTAL", bots: ["bot-a"] })).rejects.toThrow(lockedMessage);
		void agentDir;
	});
});

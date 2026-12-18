import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MAX_PROVIDER_ITEMS, ProviderManager, ProviderStore } from "./store";
import {
	type CredentialProvider,
	PROVIDER_LABELS,
	ProviderError,
	type ProviderItemMeta,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "./types";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-store-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class FakeProvider implements CredentialProvider {
	readonly kind: ProviderKind;
	readonly label: string;
	items: ProviderItemMeta[] = [];
	connectCalls: unknown[] = [];
	disconnectCalls = 0;
	refreshCalls = 0;
	readCalls = 0;
	connectError: Error | undefined;
	refreshError: Error | undefined;
	refreshGate: (() => Promise<void>) | undefined;
	connectGate: (() => Promise<void>) | undefined;
	#status: ProviderStatus;
	#readValue: string;

	constructor(kind: ProviderKind, options: { items?: ProviderItemMeta[]; readValue?: string } = {}) {
		this.kind = kind;
		this.label = PROVIDER_LABELS[kind];
		this.items = options.items ?? [];
		this.#readValue = options.readValue ?? "value-marker-NEVER-ON-DISK";
		this.#status = { kind, label: this.label, state: "disconnected", connected: false };
	}

	status(): ProviderStatus {
		return { ...this.#status };
	}
	list(): readonly ProviderItemMeta[] {
		return this.items;
	}
	setStatus(status: ProviderStatus): void {
		this.#status = status;
	}
	async connect(credentials: unknown): Promise<ProviderStatus> {
		this.connectCalls.push(credentials);
		if (this.connectGate) await this.connectGate();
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
			accountHint: "acct-hint",
		};
		return this.status();
	}
	async refresh(): Promise<ProviderStatus> {
		this.refreshCalls++;
		if (this.refreshGate) await this.refreshGate();
		if (this.refreshError) {
			this.#status = {
				kind: this.kind,
				label: this.label,
				state: "error",
				connected: this.#status.connected,
				error: this.refreshError.message,
			};
			throw this.refreshError;
		}
		this.#status = { ...this.#status, state: "ready", connected: true, lastSyncAt: 99 };
		return this.status();
	}
	async read(name: string, field?: string): Promise<string> {
		this.readCalls++;
		return `${this.#readValue}:${name}:${field ?? "main"}`;
	}
	async readLogin(_name: string): Promise<ProviderLoginMaterial> {
		return { username: "u", password: "p" };
	}
	async disconnect(): Promise<void> {
		this.disconnectCalls++;
		this.#status = { kind: this.kind, label: this.label, state: "disconnected", connected: false };
	}
	dispose(): void {}
}

function item(index: number): ProviderItemMeta {
	return {
		id: `item-${String(index).padStart(4, "0")}`,
		name: `Item ${index}`,
		title: `Item ${index}`,
		kind: "secret",
		fields: [],
		readable: true,
	};
}

const OP_CREDS = { kind: "onepassword" as const, token: "ops_secret_token_value" };
const BW_CREDS = {
	kind: "bitwarden" as const,
	server: "https://vault.bitwarden.com",
	email: "user@example.com",
	clientId: "user-client-id",
	clientSecret: "client-secret-VALUE",
	masterPassword: "master-password-VALUE",
};

describe("ProviderStore", () => {
	it("stores connection credentials only in the shared-key encrypted envelope, with plaintext metadata and grants", async () => {
		const agentDir = tempDir();
		const store = new ProviderStore(agentDir, { now: () => 500 });
		expect(store.encrypted.sharedKeyAgentDir).toBe(path.resolve(agentDir));
		expect(store.encrypted.masterKeyFile).toBe(path.join(path.resolve(agentDir), "agent-secrets", ".master.key"));
		await store.saveCredentials(BW_CREDS);
		const envelopePath = path.join(agentDir, "agent-secrets", "providers.json");
		const envelopeText = fs.readFileSync(envelopePath, "utf8");
		expect(envelopeText).not.toContain("client-secret-VALUE");
		expect(envelopeText).not.toContain("master-password-VALUE");
		expect(envelopeText).not.toContain("user-client-id");
		expect(fs.existsSync(path.join(agentDir, ".master.key"))).toBe(true);
		expect(fs.existsSync(path.join(agentDir, "agent-secrets", ".master.key"))).toBe(false);
		expect(await store.readCredentials("bitwarden")).toEqual(BW_CREDS);
		expect(await store.readCredentials("onepassword")).toBeUndefined();

		expect(await store.getConnection("bitwarden")).toBeUndefined();
		const connection = await store.saveConnection("bitwarden", {
			accountHint: "user@example.com · vault.bitwarden.com",
		});
		expect(connection).toMatchObject({ kind: "bitwarden", connectedAt: 500 });
		const metaText = fs.readFileSync(store.metaFile, "utf8");
		expect(metaText).not.toContain("client-secret-VALUE");
		expect(metaText).not.toContain("master-password-VALUE");
		expect((await store.listConnections()).map(one => one.kind)).toEqual(["bitwarden"]);

		expect(await store.getGrant("bitwarden", "item-1")).toBe("all");
		await store.setGrant("bitwarden", "item-1", ["bot-a", "bot-a", " bot-b "]);
		expect(await store.getGrant("bitwarden", "item-1")).toEqual(["bot-a", "bot-b"]);
		expect(await store.listGrants("bitwarden")).toEqual({ "item-1": ["bot-a", "bot-b"] });
		await expect(store.setGrant("bitwarden", "item-1", [])).rejects.toThrow(/empty/u);
		expect(await store.getGrant("bitwarden", "item-1")).toEqual(["bot-a", "bot-b"]);
		await store.clearGrants("bitwarden");
		expect(await store.getGrant("bitwarden", "item-1")).toBe("all");

		const stateDir = await store.ensureStateDir("bitwarden");
		expect(stateDir).toBe(path.join(path.resolve(agentDir), "agent-secrets", "providers", "bitwarden"));
		expect(fs.existsSync(stateDir)).toBe(true);
		await store.removeStateDir("bitwarden");
		expect(fs.existsSync(stateDir)).toBe(false);

		await store.saveCredentials(OP_CREDS);
		expect(await store.readCredentials("onepassword")).toEqual(OP_CREDS);
		await expect(store.saveCredentials({ kind: "onepassword", token: "  " })).rejects.toThrow(/token/u);
		await store.deleteCredentials("bitwarden");
		expect(await store.readCredentials("bitwarden")).toBeUndefined();
		await store.deleteConnection("bitwarden");
		expect(await store.getConnection("bitwarden")).toBeUndefined();
	});
});

describe("ProviderManager lifecycle and cache", () => {
	it("validates credentials before persisting, exposes connecting state, and restores from disk", async () => {
		const agentDir = tempDir();
		const fake = new FakeProvider("onepassword");
		fake.connectError = new ProviderError("refused", "1Password did not accept the token.", "onepassword");
		const manager = new ProviderManager({ agentDir, providers: { onepassword: fake } });
		await expect(manager.connect("onepassword", OP_CREDS)).rejects.toMatchObject({ failure: "refused" });
		expect(await manager.store.readCredentials("onepassword")).toBeUndefined();
		expect(await manager.store.getConnection("onepassword")).toBeUndefined();
		expect(fs.existsSync(manager.store.metaFile)).toBe(false);
		expect(manager.status("onepassword")).toMatchObject({
			state: "error",
			connected: false,
			error: "1Password did not accept the token.",
		});

		fake.connectError = undefined;
		let releaseConnect!: () => void;
		fake.connectGate = () =>
			new Promise<void>(resolve => {
				releaseConnect = resolve;
			});
		const pending = manager.connect("onepassword", OP_CREDS);
		expect(manager.status("onepassword").state).toBe("connecting");
		releaseConnect();
		const connected = await pending;
		expect(connected).toMatchObject({ state: "ready", connected: true, accountHint: "acct-hint" });
		expect(await manager.store.readCredentials("onepassword")).toEqual(OP_CREDS);
		expect((await manager.store.getConnection("onepassword"))?.accountHint).toBe("acct-hint");

		const restoredFake = new FakeProvider("onepassword");
		const restored = new ProviderManager({ agentDir, providers: { onepassword: restoredFake } });
		const statuses = await restored.restore();
		expect(restoredFake.connectCalls).toEqual([OP_CREDS]);
		expect(statuses.find(status => status.kind === "onepassword")).toMatchObject({ state: "ready", connected: true });
	});

	it("coalesces concurrent refreshes, honors the TTL, caps 500 items, and keeps a snapshot on failure", async () => {
		const nowRef = { value: 1_000 };
		const fake = new FakeProvider("onepassword", { items: Array.from({ length: 600 }, (_, index) => item(index)) });
		let releaseRefresh!: () => void;
		fake.refreshGate = () =>
			new Promise<void>(resolve => {
				releaseRefresh = resolve;
			});
		const manager = new ProviderManager({
			agentDir: tempDir(),
			providers: { onepassword: fake },
			now: () => nowRef.value,
			refreshTtlMs: 600_000,
		});
		const first = manager.refresh("onepassword", { force: true });
		const second = manager.refresh("onepassword", { force: true });
		expect(fake.refreshCalls).toBe(1);
		releaseRefresh();
		await Promise.all([first, second]);
		expect(manager.list("onepassword")).toHaveLength(MAX_PROVIDER_ITEMS);
		expect(manager.list("onepassword")[0]?.id).toBe("item-0000");
		expect(manager.status("onepassword")).toMatchObject({ state: "ready", itemCount: 500, lastSyncAt: 1_000 });

		fake.refreshGate = undefined;
		nowRef.value += 1_000;
		await manager.refresh("onepassword");
		expect(fake.refreshCalls).toBe(1);
		nowRef.value += 600_000;
		await manager.refresh("onepassword");
		expect(fake.refreshCalls).toBe(2);
		await manager.refresh("onepassword", { force: true });
		expect(fake.refreshCalls).toBe(3);

		fake.refreshError = new ProviderError("rate-limited", "Bitwarden is limiting requests right now.", "onepassword");
		const failed = await manager.refresh("onepassword", { force: true });
		expect(failed).toMatchObject({ state: "error", error: "Bitwarden is limiting requests right now." });
		expect(manager.list("onepassword")).toHaveLength(MAX_PROVIDER_ITEMS);
	});

	it("disconnects by clearing credentials, meta, grants, state directory, and snapshots", async () => {
		const agentDir = tempDir();
		const fake = new FakeProvider("bitwarden");
		const manager = new ProviderManager({ agentDir, providers: { bitwarden: fake } });
		await manager.connect("bitwarden", BW_CREDS);
		await manager.refresh("bitwarden", { force: true });
		await manager.store.setGrant("bitwarden", "item-1", ["bot-a"]);
		const stateDir = await manager.store.ensureStateDir("bitwarden");
		fs.writeFileSync(path.join(stateDir, "vault.json"), "bw-local-state");
		expect(manager.status("bitwarden").state).toBe("ready");

		const status = await manager.disconnect("bitwarden");
		expect(status).toMatchObject({ state: "disconnected", connected: false });
		expect(fake.disconnectCalls).toBe(1);
		expect(await manager.store.readCredentials("bitwarden")).toBeUndefined();
		expect(await manager.store.getConnection("bitwarden")).toBeUndefined();
		expect(await manager.store.listGrants("bitwarden")).toEqual({});
		expect(fs.existsSync(stateDir)).toBe(false);
		expect(manager.list("bitwarden")).toHaveLength(0);
	});

	it("never caches or writes values during reads", async () => {
		const agentDir = tempDir();
		const fake = new FakeProvider("onepassword", { readValue: "value-marker-NEVER-ON-DISK" });
		const manager = new ProviderManager({ agentDir, providers: { onepassword: fake } });
		await manager.connect("onepassword", OP_CREDS);
		const envelopeBefore = fs.readFileSync(manager.store.encrypted.file, "utf8");
		const first = await manager.read("onepassword", "Some Item", "field");
		const second = await manager.read("onepassword", "Some Item", "field");
		expect(first).toBe("value-marker-NEVER-ON-DISK:Some Item:field");
		expect(second).toBe(first);
		expect(fake.readCalls).toBe(2);
		expect(fs.readFileSync(manager.store.encrypted.file, "utf8")).toBe(envelopeBefore);
		const files: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const target = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(target);
				else files.push(target);
			}
		};
		walk(agentDir);
		for (const file of files) {
			expect(fs.readFileSync(file).includes(Buffer.from("value-marker-NEVER-ON-DISK"))).toBe(false);
		}
	});
});

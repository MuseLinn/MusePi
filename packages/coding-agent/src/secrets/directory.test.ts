import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AgentSecretStore } from "./agent-store";
import { providerCardHint, SecretDirectory } from "./directory";
import { ProviderManager } from "./providers/store";
import {
	type CredentialProvider,
	PROVIDER_LABELS,
	ProviderError,
	type ProviderItemMeta,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "./providers/types";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-secret-directory-"));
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
	connectCalls = 0;
	refreshCalls = 0;
	readCalls = 0;
	loginCalls = 0;
	disconnectCalls = 0;
	failRefresh: { state: "error" | "locked"; error: string } | undefined;
	readValue: string;
	#status: ProviderStatus;

	constructor(kind: ProviderKind, items: ProviderItemMeta[], readValue = "provider-secret-VALUE") {
		this.kind = kind;
		this.label = PROVIDER_LABELS[kind];
		this.items = items;
		this.readValue = readValue;
		this.#status = { kind, label: this.label, state: "disconnected", connected: false };
	}

	status(): ProviderStatus {
		return { ...this.#status };
	}
	list(): readonly ProviderItemMeta[] {
		return this.items;
	}
	async connect(): Promise<ProviderStatus> {
		this.connectCalls++;
		this.#status = { kind: this.kind, label: this.label, state: "ready", connected: true, accountHint: "acct" };
		return this.status();
	}
	async refresh(): Promise<ProviderStatus> {
		this.refreshCalls++;
		if (this.failRefresh) {
			this.#status = {
				...this.#status,
				state: this.failRefresh.state,
				error: this.failRefresh.error,
			};
			return this.status();
		}
		this.#status = {
			...this.#status,
			state: "ready",
			connected: true,
			lastSyncAt: 1_000,
			itemCount: this.items.length,
		};
		return this.status();
	}
	async read(name: string, field?: string): Promise<string> {
		this.readCalls++;
		return `${this.readValue}:${name}:${field ?? "main"}`;
	}
	async readLogin(): Promise<ProviderLoginMaterial> {
		this.loginCalls++;
		return { username: "alice", password: "provider-password-VALUE", totp: "654321" };
	}
	async disconnect(): Promise<void> {
		this.disconnectCalls++;
		this.#status = { kind: this.kind, label: this.label, state: "disconnected", connected: false };
	}
	dispose(): void {}
}

const LOGIN: ProviderItemMeta = {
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
const SECRET: ProviderItemMeta = {
	id: "item-secret-123456",
	name: "Deploy",
	title: "Deploy API",
	kind: "secret",
	fields: ["api-key", "api key"],
	vault: "Work",
	readable: true,
};

async function setup(items: ProviderItemMeta[] = [SECRET, LOGIN], options: { readValue?: string } = {}) {
	const agentDir = tempDir();
	const local = new AgentSecretStore(agentDir);
	const fake = new FakeProvider("onepassword", items, options.readValue);
	const manager = new ProviderManager({
		agentDir,
		providers: { onepassword: fake },
		now: () => 1_000,
	});
	const directory = new SecretDirectory({ agentDir, local, providerManager: manager });
	await manager.connect("onepassword", { kind: "onepassword", token: "ops_test_token" });
	await manager.refresh("onepassword", { force: true });
	return { agentDir, local, fake, manager, directory };
}

describe("SecretDirectory merged view", () => {
	it("lists local and provider entries, keeps local names, applies bot grants, and caps snapshots at 500", async () => {
		const many = Array.from({ length: 600 }, (_, index) => ({
			id: `item-${String(index).padStart(4, "0")}`,
			name: `Item ${index}`,
			title: `Item ${index}`,
			kind: "secret" as const,
			fields: [],
			readable: true,
		}));
		const { directory, local, manager, fake } = await setup(many);
		await local.set("OP_ITEM_0", "local-value-123", "local", "all", "env");
		await local.set("LOCAL_TOKEN", "local-token-123", "local", "all", "env");
		await manager.setGrant("onepassword", many[1]!.id, ["bot-a"]);
		const entries = await directory.listAvailable(local.agentDir, "bot-b");
		const localEntries = entries.filter(entry => !entry.provider);
		expect(localEntries.map(entry => entry.entry.name)).toEqual(["LOCAL_TOKEN", "OP_ITEM_0"]);
		const providerEntries = entries.filter(entry => entry.provider);
		expect(providerEntries).toHaveLength(499);
		expect(providerEntries.some(entry => entry.entry.name === "OP_ITEM_1")).toBe(false); // grant filters bot-b
		const collided = providerEntries.find(entry => entry.entry.name === "OP_ITEM_0_ITEM00")!;
		expect(collided).toBeDefined();
		expect(collided.entry.source).toEqual({ provider: "onepassword", label: "1Password" });
		expect(collided.entry.readOnly).toBe(true);
		expect(collided.entry.readable).toBe(true);
		expect(collided.usable).toBe(true);
		const botA = (await directory.listAvailable(local.agentDir, "bot-a")).filter(entry => entry.provider);
		expect(botA).toHaveLength(500);
		expect(botA.some(entry => entry.entry.name === "OP_ITEM_1")).toBe(true);
		// allEntries has no bot filter and includes the restricted provider item.
		expect(await directory.allEntries()).toHaveLength(502);
		expect((await directory.providerEntry("OP_ITEM_0_ITEM00"))?.available).toBe(true);
		void fake;
	});

	it("uses local entries first, resolves provider value/login on use, and never caches or persists them", async () => {
		const { directory, local, fake, manager } = await setup([SECRET, LOGIN], {
			readValue: "provider-secret-VALUE",
		});
		await local.set("OP_DEPLOY_API", "local-value-123", "local wins", "all", "env");
		await directory.ensureProviders();
		expect(await directory.getEntry("OP_DEPLOY_API")).toMatchObject({
			name: "OP_DEPLOY_API",
			purpose: "local wins",
		});
		const providerSecretName = "OP_DEPLOY_API_ITEMSE";
		expect(await directory.isProviderEntry(providerSecretName)).toBe(true);
		expect(await directory.getEntry(providerSecretName)).toMatchObject({
			source: { provider: "onepassword", label: "1Password", vault: "Work" },
			readOnly: true,
			readable: true,
			purpose: "Deploy API",
		});

		expect(fake.readCalls).toBe(0);
		const before = fs.readFileSync(manager.store.encrypted.file, "utf8");
		expect(await directory.readProviderValue(providerSecretName)).toBe("provider-secret-VALUE:Deploy:main");
		expect(await directory.readProviderValue(providerSecretName)).toBe("provider-secret-VALUE:Deploy:main");
		expect(fake.readCalls).toBe(2);
		expect(fs.readFileSync(manager.store.encrypted.file, "utf8")).toBe(before);
		const files: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const target = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(target);
				else files.push(target);
			}
		};
		walk(local.agentDir);
		for (const file of files) {
			expect(fs.readFileSync(file).includes(Buffer.from("provider-secret-VALUE"))).toBe(false);
		}

		const fileMaterial = await directory.materializeProviderFile(providerSecretName);
		expect(fileMaterial.filePath).toBe(local.filePath("OP_DEPLOY_API_ITEMSE"));
		expect(fs.readFileSync(fileMaterial.filePath, "utf8")).toBe("provider-secret-VALUE:Deploy:main");
		if (process.platform !== "win32") {
			expect(fs.statSync(fileMaterial.filePath).mode & 0o777).toBe(0o600);
		}
		expect(fs.readFileSync(manager.store.encrypted.file, "utf8")).toBe(before);
	});

	it("filters provider login candidates by site/host, fetches fill material on demand, and enforces bots", async () => {
		const { directory, manager, fake } = await setup();
		expect((await directory.providerLoginCandidatesForHost("example.com")).map(entry => entry.name)).toEqual([
			"OP_PORTAL",
		]);
		expect(
			(await directory.providerLoginCandidatesForHost("https://portal.example.com/login")).map(e => e.name),
		).toEqual(["OP_PORTAL"]);
		expect(await directory.providerLoginCandidatesForHost("elsewhere.org")).toEqual([]);
		expect(fake.loginCalls).toBe(0);
		const fill = await directory.loginFill("OP_PORTAL");
		expect(fill).toMatchObject({
			username: "alice",
			password: "provider-password-VALUE",
			code: "654321",
			extraFields: [],
			site: "example.com",
			hosts: ["portal.example.com"],
			exactHost: false,
		});
		await directory.loginFill("OP_PORTAL");
		expect(fake.loginCalls).toBe(2);
		await manager.setGrant("onepassword", LOGIN.id, ["bot-a"]);
		await expect(directory.loginFill("OP_PORTAL", { botId: "bot-b" })).rejects.toBeInstanceOf(ProviderError);
		expect(await directory.loginFill("OP_PORTAL", { botId: "bot-a" })).toBeDefined();
		expect(fake.loginCalls).toBe(3);
	});

	it("marks provider entries unavailable when the provider is locked/error and keeps reads blocked", async () => {
		const { directory, fake, manager } = await setup();
		fake.failRefresh = { state: "locked", error: "1Password is locked. Reconnect it in Settings → Vault." };
		const status = await directory.refreshProvider("onepassword");
		expect(status.state).toBe("locked");
		const listed = await directory.listAvailable();
		const providerEntry = listed.find(entry => entry.entry.name === "OP_DEPLOY_API")!;
		expect(providerEntry.available).toBe(false);
		expect(providerEntry.entry.readable).toBe(false);
		expect(directory.providerProblem("onepassword")).toContain("locked");
		await expect(directory.readProviderValue("OP_DEPLOY_API")).rejects.toMatchObject({
			failure: "unavailable",
			message: "1Password is locked. Reconnect it in Settings → Vault.",
		});
		fake.failRefresh = undefined;
		expect((await directory.refreshProvider("onepassword")).state).toBe("ready");
		const refreshed = await directory.listAvailable();
		expect(refreshed.find(entry => entry.entry.name === "OP_DEPLOY_API")!.available).toBe(true);
		void manager;
	});

	it("updates provider bots with the W501 contract and produces provider card hints", async () => {
		const { directory, manager } = await setup();
		const updated = await directory.setProviderBots("OP_PORTAL", ["bot-a", "bot-b"]);
		expect(updated).toMatchObject({ bots: ["bot-a", "bot-b"], readOnly: true, source: { provider: "onepassword" } });
		expect(await manager.getGrant("onepassword", LOGIN.id)).toEqual(["bot-a", "bot-b"]);
		await expect(directory.setProviderBots("OP_PORTAL", [])).rejects.toThrow(/Invalid secret bots|non-empty/u);
		await expect(directory.setProviderBots("NOPE", ["bot-a"])).rejects.toThrow(/No provider entry/u);

		expect(providerCardHint([], false)).toContain("No external credential provider is connected");
		expect(
			providerCardHint([{ kind: "onepassword", label: "1Password", state: "ready", connected: true }], false),
		).toContain("no matching entry");
		expect(
			providerCardHint([{ kind: "onepassword", label: "1Password", state: "ready", connected: true }], true),
		).toBeUndefined();
		expect(
			providerCardHint(
				[
					{
						kind: "bitwarden",
						label: "Bitwarden",
						state: "locked",
						connected: true,
						error: "Bitwarden is locked.",
					},
				],
				false,
			),
		).toBe("Bitwarden is locked.");
	});
});

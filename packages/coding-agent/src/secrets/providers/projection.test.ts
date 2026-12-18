import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { secretBotIncludes } from "../agent-store";
import { ProviderDirectory } from "./directory";
import { MAX_PROJECTED_NAME_LENGTH, PROVIDER_PREFIX, projectProviderItems, providerNameSlug } from "./projection";
import { ProviderManager } from "./store";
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
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-proj-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class FakeProvider implements CredentialProvider {
	readonly kind: ProviderKind;
	readonly label: string;
	#items: ProviderItemMeta[];
	#status: ProviderStatus;
	readCalls = 0;
	loginCalls = 0;
	connectCalls: unknown[] = [];
	#readValue: string;

	constructor(kind: ProviderKind, items: ProviderItemMeta[], readValue = "provider-value") {
		this.kind = kind;
		this.label = PROVIDER_LABELS[kind];
		this.#items = items;
		this.#readValue = readValue;
		this.#status = { kind, label: this.label, state: "disconnected", connected: false };
	}

	setItems(items: ProviderItemMeta[]): void {
		this.#items = items;
	}
	setStatus(status: ProviderStatus): void {
		this.#status = status;
	}
	status(): ProviderStatus {
		return { ...this.#status };
	}
	list(): readonly ProviderItemMeta[] {
		return this.#items;
	}
	async connect(credentials: unknown): Promise<ProviderStatus> {
		this.connectCalls.push(credentials);
		this.#status = { kind: this.kind, label: this.label, state: "ready", connected: true };
		return this.status();
	}
	async refresh(): Promise<ProviderStatus> {
		this.#status = { ...this.#status, state: "ready", connected: true, lastSyncAt: 1 };
		return this.status();
	}
	async read(name: string, field?: string): Promise<string> {
		this.readCalls++;
		return `${this.#readValue}:${name}:${field ?? "main"}`;
	}
	async readLogin(_name: string): Promise<ProviderLoginMaterial> {
		this.loginCalls++;
		return { username: "alice", password: "pw", totp: "123456" };
	}
	async disconnect(): Promise<void> {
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

describe("provider projection naming", () => {
	it("slugs titles, handles non-ASCII fallbacks, and keeps names regex-safe and <= 63 chars", () => {
		expect(providerNameSlug("Deploy API / prod", "ITEM")).toBe("DEPLOY_API_PROD");
		expect(providerNameSlug("部署密钥", "ITEM")).toBe("ITEM");
		expect(providerNameSlug("---", "FALLBACK")).toBe("FALLBACK");
		const longTitle = "A".repeat(80);
		const projected = projectProviderItems("onepassword", "1Password", [
			{ id: "x", name: "x", title: longTitle, kind: "secret", fields: [], readable: true },
		]);
		expect(projected[0]!.name.length).toBeLessThanOrEqual(MAX_PROJECTED_NAME_LENGTH);
		expect(projected[0]!.name).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/u);
	});

	it("disambiguates duplicate titles, fields, and reserved local names with stable item-id suffixes", () => {
		const items: ProviderItemMeta[] = [
			{ ...SECRET, id: "aa1111zzzz", name: "Deploy A" },
			{ ...SECRET, id: "bb2222yyyy", name: "Deploy B" },
		];
		const forward = projectProviderItems("bitwarden", "Bitwarden", items);
		const reversed = projectProviderItems("bitwarden", "Bitwarden", [...items].reverse());
		expect(forward.map(entry => entry.name)).toEqual(reversed.map(entry => entry.name));
		expect(forward.map(entry => entry.name).sort()).toEqual(
			[
				"BW_DEPLOY_API",
				"BW_DEPLOY_API_API_KEY",
				"BW_DEPLOY_API_API_KEY_AA1111",
				"BW_DEPLOY_API_API_KEY_BB2222",
				"BW_DEPLOY_API_API_KEY_BB22222",
				"BW_DEPLOY_API_BB2222",
			].sort(),
		);

		const reserved = new Set(["OP_PORTAL"]);
		const withReserved = projectProviderItems("onepassword", "1Password", [LOGIN], {
			reservedLocalNames: reserved,
		});
		expect(withReserved).toHaveLength(1);
		expect(withReserved[0]!.name).toBe("OP_PORTAL_ITEMLO");
		expect(withReserved[0]!.name).not.toBe("OP_PORTAL");
		expect(withReserved[0]).toMatchObject({
			provider: "onepassword",
			providerItemId: LOGIN.id,
			providerItemName: LOGIN.name,
			kind: "login",
			readOnly: true,
			source: { provider: "onepassword", label: "1Password", vault: "Work" },
			login: {
				site: "example.com",
				hosts: ["portal.example.com"],
				exactHost: false,
				username: "alice",
				hasTotp: true,
			},
		});
	});

	it("projects secret custom fields as separate field entries with distinct names", () => {
		const projected = projectProviderItems("bitwarden-secrets", "Bitwarden Secrets Manager", [SECRET]);
		expect(projected.map(entry => entry.name)).toEqual([
			"BWS_DEPLOY_API",
			"BWS_DEPLOY_API_API_KEY",
			"BWS_DEPLOY_API_API_KEY_ITEMSE",
		]);
		const fieldEntries = projected.filter(entry => entry.field !== undefined);
		expect(fieldEntries.map(entry => entry.field)).toEqual(["api key", "api-key"]);
		expect(projected.every(entry => entry.kind === "secret" && entry.readOnly && entry.readable)).toBe(true);
		expect(PROVIDER_PREFIX.bitwarden).toBe("BW");
	});
});

describe("provider directory grants and on-demand reads", () => {
	async function setup(reserved: string[] = []) {
		const op = new FakeProvider("onepassword", [LOGIN, SECRET]);
		const bw = new FakeProvider("bitwarden", [
			{
				id: "bw-item-abcdef",
				name: "Solo",
				title: "Solo",
				kind: "secret",
				fields: [],
				vault: "Personal",
				readable: true,
			},
		]);
		const manager = new ProviderManager({
			agentDir: tempDir(),
			providers: { onepassword: op, bitwarden: bw },
			now: () => 1_000,
		});
		await manager.refresh("onepassword", { force: true });
		await manager.refresh("bitwarden", { force: true });
		const directory = new ProviderDirectory({
			manager,
			reservedLocalNames: () => new Set(reserved),
		});
		return { op, bw, manager, directory };
	}

	it("merges providers, applies bot grants, respects local names, and filters by bot", async () => {
		const { manager, directory } = await setup(["OP_PORTAL"]);
		const all = await directory.entries();
		expect(all.map(entry => entry.name)).toEqual(
			[
				"BW_SOLO",
				"OP_DEPLOY_API",
				"OP_DEPLOY_API_API_KEY",
				"OP_DEPLOY_API_API_KEY_ITEMSE",
				"OP_PORTAL_ITEMLO",
			].sort(),
		);
		expect(all.every(entry => entry.available && entry.bots === "all")).toBe(true);
		expect(all.every(entry => secretBotIncludes(entry.bots, "any-bot"))).toBe(true);

		const portal = all.find(entry => entry.kind === "login")!;
		expect(portal.name).toBe("OP_PORTAL_ITEMLO");
		await directory.setBots(portal.name, ["bot-a"]);
		expect(secretBotIncludes(await manager.getGrant("onepassword", LOGIN.id), "bot-a")).toBe(true);
		expect(secretBotIncludes(await manager.getGrant("onepassword", LOGIN.id), "bot-b")).toBe(false);

		expect((await directory.entries({ botId: "bot-a" })).some(entry => entry.name === portal.name)).toBe(true);
		expect((await directory.entries({ botId: "bot-b" })).some(entry => entry.name === portal.name)).toBe(false);
		expect((await directory.entries()).some(entry => entry.name === portal.name)).toBe(true);
		const afterGrant = await directory.entries();
		expect(directory.filterByBots(afterGrant, "bot-b").some(entry => entry.name === portal.name)).toBe(false);
		expect(directory.filterByBots(afterGrant, "bot-a").some(entry => entry.name === portal.name)).toBe(true);
		await expect(directory.read(portal.name, { botId: "bot-b" })).rejects.toMatchObject({ failure: "refused" });
		expect(await directory.getBots(portal.name)).toEqual(["bot-a"]);
		await expect(directory.setBots(portal.name, [])).rejects.toThrow();
	});

	it("reads values and login material on demand without caching", async () => {
		const { op, directory } = await setup();
		const all = await directory.entries();
		const secret = all.find(entry => entry.name === "OP_DEPLOY_API_API_KEY_ITEMSE")!;
		expect(secret.field).toBe("api-key");
		const first = await directory.read("OP_DEPLOY_API_API_KEY_ITEMSE");
		const second = await directory.read("OP_DEPLOY_API_API_KEY_ITEMSE");
		expect(first).toBe("provider-value:Deploy:api-key");
		expect(second).toBe(first);
		expect(op.readCalls).toBe(2);

		const login = all.find(entry => entry.kind === "login")!;
		expect(await directory.readLogin(login.name)).toEqual({ username: "alice", password: "pw", totp: "123456" });
		expect(await directory.readLogin(login.name)).toEqual({ username: "alice", password: "pw", totp: "123456" });
		expect(op.loginCalls).toBe(2);

		await expect(directory.read(login.name)).rejects.toMatchObject({ failure: "not-found" });
		await expect(directory.readLogin("OP_DEPLOY_API")).rejects.toMatchObject({ failure: "not-found" });
		await expect(directory.read("DOES_NOT_EXIST")).rejects.toBeInstanceOf(ProviderError);
		await expect(directory.read("DOES_NOT_EXIST")).rejects.toMatchObject({ failure: "not-found" });
	});
});

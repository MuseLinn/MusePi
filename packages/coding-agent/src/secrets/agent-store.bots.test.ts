import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
	AgentSecretStore,
	MAX_LOGIN_ALSO_ON,
	MAX_LOGIN_EXTRA_FIELDS,
	parseStoredSecretBots,
	secretBotIncludes,
	validateSecretBots,
} from "./agent-store";

async function tempStore(): Promise<AgentSecretStore> {
	const dir = await fs.mkdtemp(path.join(tmpdir(), "musepi-bots-"));
	return new AgentSecretStore(dir);
}

const LOGIN = { site: "example.com", username: "me@example.com" };

describe("per-bot grants (store)", () => {
	it("defaults new entries to all bots and reads old metadata without bots as all", async () => {
		const store = await tempStore();
		const entry = await store.set("API_TOKEN", "value-1234");
		expect(entry.bots).toBe("all");
		expect(await store.getValue("API_TOKEN")).toBe("value-1234");

		// Legacy metadata: no bots field at all.
		const metaFile = path.join(store.dir, "metadata.json");
		const meta = JSON.parse(await fs.readFile(metaFile, "utf8"));
		delete meta.entries.API_TOKEN.bots;
		await fs.writeFile(metaFile, JSON.stringify(meta));
		expect((await store.getEntry("API_TOKEN"))?.bots).toBe("all");
	});

	it("validates bots: all, or a non-empty deduplicated list of ids up to 100", () => {
		expect(validateSecretBots("all")).toBe("all");
		expect(validateSecretBots([" bot-a ", "bot-b", "bot-a"])).toEqual(["bot-a", "bot-b"]);
		expect(() => validateSecretBots([])).toThrow(/must not be empty/u);
		expect(() => validateSecretBots([""])).toThrow(/must not be empty/u);
		expect(() => validateSecretBots(["   "])).toThrow(/must not be empty/u);
		expect(() => validateSecretBots([1])).toThrow(/string/u);
		expect(() => validateSecretBots("some")).toThrow(/all/u);
		expect(() => validateSecretBots(Array.from({ length: 101 }, (_, i) => `b${i}`))).toThrow(/at most 100/u);
		// Stored data never widens: missing is all, malformed narrows to nobody.
		expect(parseStoredSecretBots(undefined)).toBe("all");
		expect(parseStoredSecretBots("all")).toBe("all");
		expect(parseStoredSecretBots(["a", "a", ""])).toEqual(["a"]);
		expect(parseStoredSecretBots({ nope: true })).toEqual([]);
	});

	it("secretBotIncludes allows all, user sessions without a bot, and only listed bots", () => {
		expect(secretBotIncludes("all", "bot-a")).toBe(true);
		expect(secretBotIncludes(["bot-b"], undefined)).toBe(true);
		expect(secretBotIncludes(["bot-b"], "")).toBe(true);
		expect(secretBotIncludes(["bot-b"], "bot-a")).toBe(false);
		expect(secretBotIncludes(["bot-b"], "bot-b")).toBe(true);
		expect(secretBotIncludes([], "bot-a")).toBe(false);
	});

	it("keeps an existing entry's bots when set omits them, and setBots changes only the grant", async () => {
		const store = await tempStore();
		await store.set("API_TOKEN", "first-1234", "curl", "all", "env", { bots: ["bot-a"] });
		const replaced = await store.set("API_TOKEN", "second-1234");
		expect(replaced.bots).toEqual(["bot-a"]);
		expect(await store.getValue("API_TOKEN")).toBe("second-1234");

		const widened = await store.setBots("API_TOKEN", "all");
		expect(widened.bots).toBe("all");
		expect(await store.getValue("API_TOKEN")).toBe("second-1234");

		const narrowed = await store.setBots("API_TOKEN", ["bot-b"]);
		expect(narrowed.bots).toEqual(["bot-b"]);
		expect(await store.list()).toMatchObject([{ name: "API_TOKEN", bots: ["bot-b"] }]);
		await expect(store.setBots("MISSING", "all")).rejects.toThrow(/not stored/u);
	});
});

describe("login extra fields and alsoOn (store)", () => {
	it("seals extra-field values in the envelope and exposes only labels and masking", async () => {
		const store = await tempStore();
		const entry = await store.set("ACME", "hunter2-long", "portal", "all", "env", {
			kind: "login",
			login: {
				...LOGIN,
				extraFields: [
					{ label: "Account ID", value: "acct-42", hidden: false },
					{ label: "PIN", value: "4321" },
				],
			},
		});
		expect(entry.login?.extraFields).toEqual([
			{ label: "Account ID", hidden: false },
			{ label: "PIN", hidden: true },
		]);
		// No value reaches the view, the list or the metadata sidecar.
		const serialized = JSON.stringify({ entry, list: await store.list() });
		expect(serialized).not.toContain("acct-42");
		expect(serialized).not.toContain("4321");
		const metaText = await fs.readFile(path.join(store.dir, "metadata.json"), "utf8");
		expect(metaText).not.toContain("acct-42");
		expect(metaText).not.toContain("4321");
		const fill = await store.loginFill("ACME");
		expect(fill).toMatchObject({
			username: "me@example.com",
			password: "hunter2-long",
			extraFields: [
				{ label: "Account ID", value: "acct-42", hidden: false },
				{ label: "PIN", value: "4321", hidden: true },
			],
		});
		expect(await store.loginCredentials("ACME")).toEqual({ password: "hunter2-long" });
		// A login never becomes a bash value.
		expect(await store.values()).toEqual([]);
	});

	it("keeps stored extra fields when set omits them, and replaces (deleting old ciphertext) when given", async () => {
		const store = await tempStore();
		await store.set("ACME", "hunter2-long", "portal", "all", "env", {
			kind: "login",
			login: {
				...LOGIN,
				extraFields: [
					{ label: "Account ID", value: "acct-42" },
					{ label: "PIN", value: "4321" },
				],
			},
		});
		// Replacing the password without extraFields keeps the stored fields and values.
		const kept = await store.set("ACME", "newpass-long", "portal", "all", "env", { kind: "login", login: LOGIN });
		expect(kept.login?.extraFields).toEqual([
			{ label: "Account ID", hidden: true },
			{ label: "PIN", hidden: true },
		]);
		expect((await store.loginFill("ACME"))?.extraFields).toEqual([
			{ label: "Account ID", value: "acct-42", hidden: true },
			{ label: "PIN", value: "4321", hidden: true },
		]);
		// Replacing the list drops the removed field's value from the envelope.
		const replaced = await store.set("ACME", "newpass-long", "portal", "all", "env", {
			kind: "login",
			login: { ...LOGIN, extraFields: [{ label: "Region", value: "eu-west" }] },
		});
		expect(replaced.login?.extraFields).toEqual([{ label: "Region", hidden: true }]);
		expect((await store.loginFill("ACME"))?.extraFields).toEqual([
			{ label: "Region", value: "eu-west", hidden: true },
		]);
		expect(await store.loginCredentials("ACME")).toEqual({ password: "newpass-long" });
	});

	it("validates extra fields: label rules, duplicates, value required on set, caps and reserved labels", async () => {
		const store = await tempStore();
		const attempt = (extraFields: Array<{ label: string; value?: string; hidden?: boolean }>) =>
			store.set("ACME", "hunter2-long", "portal", "all", "env", {
				kind: "login",
				login: { ...LOGIN, extraFields },
			});
		await expect(attempt([{ label: "   ", value: "x" }])).rejects.toThrow(/must not be empty/u);
		await expect(attempt([{ label: "x".repeat(41), value: "v" }])).rejects.toThrow(/at most 40/u);
		await expect(
			attempt([
				{ label: "Account ID", value: "a" },
				{ label: "account id", value: "b" },
			]),
		).rejects.toThrow(/Duplicate/u);
		await expect(attempt([{ label: "Account ID" }])).rejects.toThrow(/needs a value/u);
		await expect(attempt([{ label: "Account ID", value: "" }])).rejects.toThrow(/non-empty value/u);
		await expect(attempt([{ label: "password", value: "x" }])).rejects.toThrow(/reserved/u);
		await expect(attempt([{ label: "One-Time Code", value: "x" }])).rejects.toThrow(/reserved/u);
		await expect(attempt([{ label: "username", value: "x" }])).rejects.toThrow(/reserved/u);
		await expect(
			attempt(Array.from({ length: MAX_LOGIN_EXTRA_FIELDS + 1 }, (_, i) => ({ label: `Field ${i}`, value: "v" }))),
		).rejects.toThrow(/at most 6 extra fields/u);
		// TOTP makes the total 3 built-ins + 6 extras = 9 > 8: rejected.
		await expect(
			store.set("ACME", "hunter2-long", "portal", "all", "env", {
				kind: "login",
				login: {
					...LOGIN,
					totp: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
					extraFields: Array.from({ length: MAX_LOGIN_EXTRA_FIELDS }, (_, i) => ({
						label: `Field ${i}`,
						value: "v",
					})),
				},
			}),
		).rejects.toThrow(/at most 8 fields in total/u);
		// Five extras with TOTP fits exactly eight.
		await expect(
			store.set("ACME", "hunter2-long", "portal", "all", "env", {
				kind: "login",
				login: {
					...LOGIN,
					totp: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
					extraFields: Array.from({ length: 5 }, (_, i) => ({ label: `Field ${i}`, value: "v" })),
				},
			}),
		).resolves.toMatchObject({ kind: "login" });
	});

	it("normalises alsoOn to exact https origins, excluding the main site and rejecting bad input", async () => {
		const store = await tempStore();
		const entry = await store.set("ACME", "hunter2-long", "portal", "all", "env", {
			kind: "login",
			login: {
				...LOGIN,
				alsoOn: [
					"https://accounts.example.com/login?next=x",
					"https://accounts.example.com",
					"https://example.com",
					"https://sso.example.com:8443",
				],
			},
		});
		expect(entry.login?.alsoOn).toEqual(["https://accounts.example.com", "https://sso.example.com:8443"]);
		const attempt = (alsoOn: string[]) =>
			store.set("ACME", "hunter2-long", "portal", "all", "env", { kind: "login", login: { ...LOGIN, alsoOn } });
		await expect(attempt(["http://accounts.example.com"])).rejects.toThrow(/https/u);
		await expect(attempt(["not a url"])).rejects.toThrow(/valid URL/u);
		await expect(attempt(["https://user:pw@accounts.example.com"])).rejects.toThrow(/credentials/u);
		await expect(
			attempt(Array.from({ length: MAX_LOGIN_ALSO_ON + 1 }, (_, i) => `https://s${i}.example.org`)),
		).rejects.toThrow(/at most 10/u);
		// Omitted alsoOn keeps the stored list.
		const kept = await store.set("ACME", "hunter2-long", "portal", "all", "env", { kind: "login", login: LOGIN });
		expect(kept.login?.alsoOn).toEqual(["https://accounts.example.com", "https://sso.example.com:8443"]);
	});

	it("matches alsoOn only on the exact origin, never a subdomain or another scheme/port", async () => {
		const store = await tempStore();
		await store.set("ACME", "hunter2-long", "portal", "all", "env", {
			kind: "login",
			login: {
				site: "example.com",
				exactHost: true,
				hosts: ["example.com"],
				username: "me@example.com",
				alsoOn: ["https://accounts.example.com", "https://sso.example.org:8443"],
			},
		});
		const names = async (host: string) => (await store.loginsForHost(host)).map(entry => entry.name);
		expect(await names("https://accounts.example.com/login")).toEqual(["ACME"]);
		expect(await names("accounts.example.com")).toEqual(["ACME"]);
		expect(await names("https://sso.example.org:8443/sign-in")).toEqual(["ACME"]);
		// Subdomain, scheme and port must all match exactly.
		expect(await names("https://www.accounts.example.com/login")).toEqual([]);
		expect(await names("http://accounts.example.com/login")).toEqual([]);
		expect(await names("https://sso.example.org/sign-in")).toEqual([]);
		expect(await names("sso.example.org")).toEqual([]);
		// The main site still matches by host and subdomain when not exact-host.
		expect(await names("https://example.com/sign-in")).toEqual(["ACME"]);
		expect(await names("https://sub.example.com/sign-in")).toEqual([]);
	});
});

describe("login metadata updates (store)", () => {
	async function savedLogin(store: AgentSecretStore): Promise<void> {
		await store.set("ACME", "hunter2-long", "portal", "all", "env", {
			kind: "login",
			login: {
				...LOGIN,
				exactHost: false,
				alsoOn: ["https://accounts.example.com"],
				extraFields: [
					{ label: "Account ID", value: "acct-42", hidden: false },
					{ label: "PIN", value: "4321" },
				],
				totp: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
			},
		});
	}

	it("edits site/username/exactHost/alsoOn and keeps the password and TOTP", async () => {
		const store = await tempStore();
		await savedLogin(store);
		const updated = await store.updateLogin("ACME", {
			site: "Example.org",
			username: "ops@example.org",
			exactHost: true,
			alsoOn: ["https://login.example.org"],
		});
		expect(updated.login).toMatchObject({
			site: "example.org",
			username: "ops@example.org",
			exactHost: true,
			hasTotp: true,
			alsoOn: ["https://login.example.org"],
			extraFields: [
				{ label: "Account ID", hidden: false },
				{ label: "PIN", hidden: true },
			],
		});
		const fill = await store.loginFill("ACME", 59_000);
		expect(fill).toMatchObject({
			password: "hunter2-long",
			code: "287082",
			extraFields: [
				{ label: "Account ID", value: "acct-42", hidden: false },
				{ label: "PIN", value: "4321", hidden: true },
			],
		});
	});

	it("keeps blank-value stored extra fields, adds new ones with a value, and deletes removed ones", async () => {
		const store = await tempStore();
		await savedLogin(store);
		const updated = await store.updateLogin("ACME", {
			extraFields: [
				// Untouched stored label: no value -> keeps acct-42, masking changes.
				{ label: "account id", hidden: true },
				// New label must carry a value.
				{ label: "Region", value: "eu-west" },
			],
		});
		expect(updated.login?.extraFields).toEqual([
			{ label: "account id", hidden: true },
			{ label: "Region", hidden: true },
		]);
		expect((await store.loginFill("ACME"))?.extraFields).toEqual([
			{ label: "account id", value: "acct-42", hidden: true },
			{ label: "Region", value: "eu-west", hidden: true },
		]);
		// PIN was removed from the list: its value must be gone from the envelope too.
		const fill = await store.loginFill("ACME");
		expect(JSON.stringify(fill)).not.toContain("4321");
		expect(fill?.password).toBe("hunter2-long");
	});

	it("rejects a new field without a value, duplicate labels, bad alsoOn, and non-login entries", async () => {
		const store = await tempStore();
		await savedLogin(store);
		await expect(store.updateLogin("ACME", { extraFields: [{ label: "Region" }] })).rejects.toThrow(
			/New login extra field "Region" needs a value/u,
		);
		await expect(
			store.updateLogin("ACME", {
				extraFields: [{ label: "PIN" }, { label: "pin" }],
			}),
		).rejects.toThrow(/Duplicate/u);
		await expect(store.updateLogin("ACME", { alsoOn: ["http://accounts.example.com"] })).rejects.toThrow(/https/u);
		await expect(store.updateLogin("ACME", { site: "  " })).rejects.toThrow(/site must not be empty/u);
		await expect(store.updateLogin("ACME", { username: " " })).rejects.toThrow(/username must not be empty/u);

		await store.set("PLAIN", "value-1234");
		await expect(store.updateLogin("PLAIN", { site: "example.com" })).rejects.toThrow(/not a saved login/u);
		await expect(store.updateLogin("MISSING", { site: "example.com" })).rejects.toThrow(/not stored/u);
	});

	it("can clear the TOTP setup key", async () => {
		const store = await tempStore();
		await savedLogin(store);
		const updated = await store.updateLogin("ACME", { clearTotp: true });
		expect(updated.login?.hasTotp).toBe(false);
		const fill = await store.loginFill("ACME", 59_000);
		expect(fill?.code).toBeUndefined();
		expect(await store.loginCredentials("ACME")).toEqual({ password: "hunter2-long" });
	});
});

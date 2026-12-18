import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseTotpKey, totpCode } from "../totp";
import {
	createOnepasswordProvider,
	ONEPASSWORD_FAILURE_MESSAGES,
	ONEPASSWORD_MAX_OUTPUT_BYTES,
	ONEPASSWORD_TIMEOUT_MS,
} from "./onepassword";
import type { ProcessRunner, ProcessRunOptions, ProcessRunResult } from "./process-runner";
import { ProviderError } from "./types";

const tempDirs: string[] = [];

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-op-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

class FakeRunner implements ProcessRunner {
	readonly calls: ProcessRunOptions[] = [];

	constructor(private readonly handler: (options: ProcessRunOptions) => ProcessRunResult) {}

	async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
		this.calls.push({ ...options, args: [...(options.args ?? [])], env: { ...options.env } });
		return this.handler(options);
	}
}

function ok(stdout: string): ProcessRunResult {
	return { code: 0, stdout, stderr: "", timedOut: false, aborted: false, overflowed: false };
}

function fail(overrides: Partial<ProcessRunResult> = {}): ProcessRunResult {
	return { code: 1, stdout: "", stderr: "", timedOut: false, aborted: false, overflowed: false, ...overrides };
}

const NOW = 1_700_000_000_000;
const LOGIN_NAME = "GitHub Work";
const NOTE_NAME = "Stripe Key";
const API_NAME = "Deploy API";
const TOTP_URI = "otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub";

const VAULTS = JSON.stringify([{ id: "vault-1", name: "Private" }]);
const ITEMS = JSON.stringify([
	{
		id: "item-note",
		title: NOTE_NAME,
		vault: { id: "vault-1", name: "Private" },
		category: "SECURE_NOTE",
	},
	{
		id: "item-login",
		title: LOGIN_NAME,
		vault: { id: "vault-1", name: "Private" },
		category: "LOGIN",
		urls: [{ href: "https://github.com/login", primary: true }],
		additional_information: "octo",
	},
	{
		id: "item-api",
		title: API_NAME,
		vault: { id: "vault-1", name: "Private" },
		category: "API_CREDENTIAL",
	},
]);
const LOGIN_ITEM = JSON.stringify({
	fields: [
		{ id: "username", label: "username", purpose: "USERNAME", type: "Text", value: "octo" },
		{ id: "password", label: "password", purpose: "PASSWORD", type: "Concealed", value: "ghp_password" },
		{ id: "totp", label: "one-time password", type: "OTP", value: TOTP_URI },
	],
});

function makeProvider(runner: ProcessRunner, now = NOW) {
	return createOnepasswordProvider({
		runner,
		now: () => now,
		stateDir: tempDir(),
		hostEnv: { PATH: "/bin", MUSEPI_AGENT_SECRET_KEY: "must-not-leak", OPENAI_API_KEY: "sk-parent" },
	});
}

function successHandler(options: ProcessRunOptions): ProcessRunResult {
	const args = options.args ?? [];
	if (args[0] === "vault" && args[1] === "list") return ok(VAULTS);
	if (args[0] === "item" && args[1] === "list") return ok(ITEMS);
	if (args[0] === "item" && args[1] === "get" && args[2] === "item-login") return ok(LOGIN_ITEM);
	if (args[0] === "--cache=false" && args[1] === "read") {
		const ref = args[3] ?? "";
		if (ref === "op://vault-1/item-note/notesPlain") return ok("sk_live_note_secret");
		if (ref === "op://vault-1/item-api/credential") return ok("api_credential_secret");
		return fail({ stderr: "item or field not found" });
	}
	return fail({ stderr: "unexpected command" });
}

describe("1Password op CLI adapter", () => {
	it("connects, refreshes metadata, reads values by name, and fills logins without argv secrets", async () => {
		const runner = new FakeRunner(successHandler);
		const provider = makeProvider(runner);
		const token = "ops_valid_service_account_token";
		const status = await provider.connect({ kind: "onepassword", token });
		expect(status).toMatchObject({ state: "ready", connected: true, label: "1Password" });
		expect(status.vaults?.map(vault => vault.label)).toEqual(["Private"]);
		const vaultCall = runner.calls[0]!;
		expect(vaultCall.args).toEqual(["vault", "list", "--format=json"]);
		expect(vaultCall.timeoutMs).toBe(ONEPASSWORD_TIMEOUT_MS);
		expect(vaultCall.maxOutputBytes).toBe(ONEPASSWORD_MAX_OUTPUT_BYTES);
		expect(vaultCall.env.OP_SERVICE_ACCOUNT_TOKEN).toBe(token);
		expect(vaultCall.env).not.toHaveProperty("MUSEPI_AGENT_SECRET_KEY");
		expect(vaultCall.env).not.toHaveProperty("OPENAI_API_KEY");
		expect(JSON.stringify(runner.calls.map(call => call.args))).not.toContain(token);

		const refreshed = await provider.refresh();
		expect(refreshed).toMatchObject({ state: "ready", connected: true, lastSyncAt: NOW, itemCount: 3 });
		const metas = provider.list();
		expect(metas.map(meta => meta.title).sort()).toEqual([API_NAME, LOGIN_NAME, NOTE_NAME].sort());
		const login = metas.find(meta => meta.kind === "login")!;
		expect(login).toMatchObject({
			title: LOGIN_NAME,
			site: "github.com",
			hosts: ["github.com"],
			exactHost: false,
			username: "octo",
			hasTotp: false,
			readable: true,
		});
		const note = metas.find(meta => meta.title === NOTE_NAME)!;
		expect(note).toMatchObject({ kind: "secret", vault: "Private", fields: [], readable: true });

		expect(await provider.read(note.name)).toBe("sk_live_note_secret");
		const api = metas.find(meta => meta.title === API_NAME)!;
		expect(await provider.read(api.name)).toBe("api_credential_secret");
		const readCallsBefore = runner.calls.filter(call => call.args?.[1] === "read").length;
		expect(await provider.read(note.name)).toBe("sk_live_note_secret");
		expect(runner.calls.filter(call => call.args?.[1] === "read").length).toBe(readCallsBefore + 1);

		const material = await provider.readLogin(login.name);
		expect(material.username).toBe("octo");
		expect(material.password).toBe("ghp_password");
		expect(material.totp).toBe(totpCode(parseTotpKey(TOTP_URI), NOW));
		const revealCall = runner.calls.find(call => call.args?.[0] === "item" && call.args?.[1] === "get")!;
		expect(revealCall.args).toEqual(["item", "get", "item-login", "--format=json", "--reveal"]);
		expect(JSON.stringify(runner.calls.map(call => call.args))).not.toContain("ghp_password");
		expect(JSON.stringify(runner.calls.map(call => call.args))).not.toContain(token);
		expect(JSON.stringify(provider.list())).not.toContain("sk_live_note_secret");
	});

	it("maps failures to fixed messages without echoing provider stderr", async () => {
		let mode: "refused" | "timeout" | "missing" | "ok" = "refused";
		const runner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (mode === "refused") return fail({ stderr: "SECRET-STDERR-LEAK-123 invalid token" });
			if (mode === "timeout") return fail({ timedOut: true, stderr: "SECRET-STDERR-LEAK-123" });
			if (mode === "missing") return fail({ errorCode: "ENOENT" });
			if (args[0] === "vault" && args[1] === "list") return ok(VAULTS);
			if (args[0] === "item" && args[1] === "list") return ok(ITEMS);
			return ok("value");
		});
		const provider = makeProvider(runner);
		await expect(provider.connect({ kind: "onepassword", token: "not-a-token" })).rejects.toMatchObject({
			failure: "malformed",
		});
		expect(runner.calls).toHaveLength(0);

		await expect(provider.connect({ kind: "onepassword", token: "ops_bad_token_value" })).rejects.toMatchObject({
			failure: "refused",
			message: ONEPASSWORD_FAILURE_MESSAGES.refused,
		});
		expect(provider.status()).toMatchObject({
			state: "error",
			connected: false,
			error: ONEPASSWORD_FAILURE_MESSAGES.refused,
		});
		expect(provider.status().error).not.toContain("SECRET-STDERR-LEAK");

		mode = "ok";
		await provider.connect({ kind: "onepassword", token: "ops_good_token_value" });
		await provider.refresh();
		const note = provider.list().find(meta => meta.title === NOTE_NAME)!;

		mode = "timeout";
		await expect(provider.read(note.name)).rejects.toMatchObject({
			failure: "timeout",
			message: ONEPASSWORD_FAILURE_MESSAGES.timeout,
		});
		expect(provider.status().state).toBe("error");
		mode = "missing";
		await expect(provider.read(note.name)).rejects.toMatchObject({
			failure: "unavailable",
			message: ONEPASSWORD_FAILURE_MESSAGES.unavailable,
		});

		mode = "refused";
		const failed = await provider.refresh();
		expect(failed.state).toBe("error");
		expect(failed.error).toBe(ONEPASSWORD_FAILURE_MESSAGES.refused);
		expect(failed.error).not.toContain("SECRET-STDERR-LEAK");
		expect(provider.list().map(meta => meta.title)).toContain(NOTE_NAME);
	});

	it("rejects a service account with no vaults and clears state on disconnect", async () => {
		let vaults = "[]";
		const runner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (args[0] === "vault" && args[1] === "list") return ok(vaults);
			if (args[0] === "item" && args[1] === "list") return ok(ITEMS);
			return ok("");
		});
		const provider = makeProvider(runner);
		await expect(provider.connect({ kind: "onepassword", token: "ops_token_value" })).rejects.toMatchObject({
			failure: "refused",
		});
		expect(provider.status()).toMatchObject({ state: "error", connected: false });

		vaults = VAULTS;
		await provider.connect({ kind: "onepassword", token: "ops_token_value" });
		await provider.refresh();
		expect(provider.list().length).toBe(3);
		await provider.disconnect();
		expect(provider.status()).toMatchObject({ state: "disconnected", connected: false });
		expect(provider.list()).toHaveLength(0);
		await expect(provider.read(NOTE_NAME)).rejects.toBeInstanceOf(ProviderError);
	});
});

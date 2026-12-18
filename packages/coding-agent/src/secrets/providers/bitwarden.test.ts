import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseTotpKey, totpCode } from "../totp";
import {
	BITWARDEN_FAILURE_MESSAGES,
	BITWARDEN_MAX_OUTPUT_BYTES,
	BITWARDEN_TIMEOUT_MS,
	createBitwardenProvider,
	normalizeBitwardenServer,
} from "./bitwarden";
import type { ProcessRunner, ProcessRunOptions, ProcessRunResult } from "./process-runner";
import { ProviderError } from "./types";

const tempDirs: string[] = [];

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-bw-"));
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

const LOGIN_ITEM = {
	id: "bw-login",
	type: 1,
	name: "Portal",
	login: {
		username: "alice",
		password: "pw-portal-SECRET",
		totp: "JBSWY3DPEHPK3PXP",
		uris: [{ uri: "https://portal.example.com/login" }],
	},
};
const NOTE_ITEM = {
	id: "bw-note",
	type: 2,
	name: "Deploy Note",
	notes: "note-value-SECRET",
	fields: [
		{ name: "api-key", value: "field-value-SECRET", type: 0 },
		{ name: "empty", value: "", type: 0 },
	],
};
const LIST = JSON.stringify([LOGIN_ITEM, NOTE_ITEM]);

function makeProvider(runner: ProcessRunner, stateDir = tempDir(), nowRef: { value: number } = { value: 1_000 }) {
	return createBitwardenProvider({
		runner,
		now: () => nowRef.value,
		stateDir,
		hostEnv: {
			PATH: "/bin",
			SystemRoot: "C:\\Windows",
			MUSEPI_AGENT_SECRET_KEY: "parent-master-key",
			OPENAI_API_KEY: "sk-parent-secret",
			NODE_EXTRA_CA_CERTS: "/ca.pem",
		},
	});
}

const CREDS = {
	kind: "bitwarden" as const,
	server: "bitwarden.com",
	email: "user@example.com",
	clientId: "user.client-id",
	clientSecret: "api-client-SECRET",
	masterPassword: "master-password-SECRET",
};

function successHandler(options: ProcessRunOptions): ProcessRunResult {
	const args = options.args ?? [];
	if (args[0] === "config" && args[1] === "server") return ok("");
	if (args[0] === "login" && args[1] === "--apikey") return ok("You are logged in!");
	if (args[0] === "unlock") return ok("SESSION-KEY-1\n");
	if (args[0] === "sync") return ok("Syncing complete.");
	if (args[0] === "list" && args[1] === "items") return ok(LIST);
	if (args[0] === "get" && args[1] === "item" && args[2] === "bw-login") return ok(JSON.stringify(LOGIN_ITEM));
	if (args[0] === "get" && args[1] === "item" && args[2] === "bw-note") return ok(JSON.stringify(NOTE_ITEM));
	if (args[0] === "logout") return ok("");
	return fail({ stderr: "unexpected command" });
}

describe("Bitwarden bw CLI adapter", () => {
	it("connects with isolated state, refreshes metadata only, and reads values on use", async () => {
		const stateDir = tempDir();
		const nowRef = { value: 1_000 };
		const runner = new FakeRunner(successHandler);
		const provider = makeProvider(runner, stateDir, nowRef);
		const status = await provider.connect(CREDS);
		expect(status).toMatchObject({
			state: "ready",
			connected: true,
			accountHint: "user@example.com · vault.bitwarden.com",
		});
		expect(fs.existsSync(stateDir)).toBe(true);
		expect(runner.calls.map(call => call.args)).toEqual([
			["config", "server", "https://vault.bitwarden.com"],
			["login", "--apikey"],
			["unlock", "--passwordenv", "BW_PASSWORD", "--raw"],
		]);
		const [configCall, loginCall, unlockCall] = runner.calls;
		expect(configCall!.env).not.toHaveProperty("MUSEPI_AGENT_SECRET_KEY");
		expect(configCall!.env).not.toHaveProperty("OPENAI_API_KEY");
		expect(configCall!.env.NODE_EXTRA_CA_CERTS).toBe("/ca.pem");
		expect(configCall!.env.BITWARDENCLI_APPDATA_DIR).toBe(path.resolve(stateDir));
		expect(configCall!.env.BW_NOINTERACTION).toBe("true");
		expect(loginCall!.env).toMatchObject({ BW_CLIENTID: CREDS.clientId, BW_CLIENTSECRET: CREDS.clientSecret });
		expect(loginCall!.env.BW_PASSWORD).toBeUndefined();
		expect(unlockCall!.env.BW_PASSWORD).toBe(CREDS.masterPassword);
		expect(unlockCall!.env).not.toHaveProperty("BW_CLIENTID");
		for (const call of runner.calls) {
			expect(call.timeoutMs).toBe(BITWARDEN_TIMEOUT_MS);
			expect(call.maxOutputBytes).toBe(BITWARDEN_MAX_OUTPUT_BYTES);
			const argv = [call.file, ...(call.args ?? [])].join(" ");
			expect(argv).not.toContain(CREDS.clientSecret);
			expect(argv).not.toContain(CREDS.masterPassword);
			expect(argv).not.toContain("SESSION-KEY-1");
		}

		const refreshed = await provider.refresh();
		expect(refreshed).toMatchObject({ state: "ready", connected: true, lastSyncAt: 1_000, itemCount: 2 });
		const metas = provider.list();
		expect(metas.map(meta => meta.title).sort()).toEqual(["Deploy Note", "Portal"]);
		const loginMeta = metas.find(meta => meta.title === "Portal")!;
		expect(loginMeta).toMatchObject({
			kind: "login",
			site: "example.com",
			hosts: ["portal.example.com"],
			exactHost: false,
			username: "alice",
			hasTotp: true,
			readable: true,
		});
		const noteMeta = metas.find(meta => meta.title === "Deploy Note")!;
		expect(noteMeta).toMatchObject({ kind: "secret", fields: ["api-key"], readable: true });
		const snapshotText = JSON.stringify(provider.list());
		expect(snapshotText).not.toContain("pw-portal-SECRET");
		expect(snapshotText).not.toContain("note-value-SECRET");
		expect(snapshotText).not.toContain("field-value-SECRET");
		const syncCallsAfterRefresh = runner.calls.filter(call => call.args?.[0] === "sync").length;
		expect(syncCallsAfterRefresh).toBe(1);
		const listCall = runner.calls.find(call => call.args?.[0] === "list")!;
		expect(listCall.env.BW_SESSION).toBe("SESSION-KEY-1");

		expect(await provider.read(noteMeta.name)).toBe("note-value-SECRET");
		expect(await provider.read(noteMeta.name, "api-key")).toBe("field-value-SECRET");
		const afterReads = runner.calls.filter(call => call.args?.[0] === "get" && call.args?.[2] === "bw-note");
		expect(afterReads).toHaveLength(2);
		expect(afterReads[0]!.env.BW_SESSION).toBe("SESSION-KEY-1");
		// Within the one-minute read sync throttle no extra `bw sync` runs.
		expect(runner.calls.filter(call => call.args?.[0] === "sync").length).toBe(1);

		nowRef.value += 61_000;
		expect(await provider.read(noteMeta.name)).toBe("note-value-SECRET");
		expect(runner.calls.filter(call => call.args?.[0] === "sync").length).toBe(2);

		const material = await provider.readLogin(loginMeta.name);
		expect(material.username).toBe("alice");
		expect(material.password).toBe("pw-portal-SECRET");
		expect(material.totp).toBe(totpCode(parseTotpKey("JBSWY3DPEHPK3PXP"), nowRef.value));

		const logoutProvider = provider;
		await logoutProvider.disconnect();
		expect(runner.calls.at(-1)?.args).toEqual(["logout"]);
		expect(fs.existsSync(stateDir)).toBe(false);
		expect(provider.status()).toMatchObject({ state: "disconnected", connected: false });
		expect(provider.list()).toHaveLength(0);
		await expect(provider.read(noteMeta.name)).rejects.toMatchObject({ failure: "refused" });
	});

	it("throttles list sync to 10 minutes and read sync to 1 minute", async () => {
		const nowRef = { value: 0 };
		const runner = new FakeRunner(successHandler);
		const provider = makeProvider(runner, tempDir(), nowRef);
		await provider.connect(CREDS);
		await provider.refresh();
		expect(runner.calls.filter(call => call.args?.[0] === "sync")).toHaveLength(1);
		nowRef.value = 5 * 60_000;
		await provider.refresh();
		expect(runner.calls.filter(call => call.args?.[0] === "sync")).toHaveLength(1);
		nowRef.value = 11 * 60_000;
		await provider.refresh();
		expect(runner.calls.filter(call => call.args?.[0] === "sync")).toHaveLength(2);
	});

	it("unlocks and retries once when the session is locked", async () => {
		let unlockCount = 0;
		let getCount = 0;
		const runner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (args[0] === "unlock") {
				unlockCount++;
				return ok(`SESSION-KEY-${unlockCount}`);
			}
			if (args[0] === "sync" || args[0] === "config" || args[0] === "logout") return ok("");
			if (args[0] === "login") return ok("ok");
			if (args[0] === "list") return ok(LIST);
			if (args[0] === "get") {
				getCount++;
				if (getCount === 1) return fail({ stderr: "Vault is locked." });
				return ok(JSON.stringify(NOTE_ITEM));
			}
			return fail();
		});
		const provider = makeProvider(runner);
		await provider.connect(CREDS);
		await provider.refresh();
		const note = provider.list().find(meta => meta.title === "Deploy Note")!;
		expect(await provider.read(note.name)).toBe("note-value-SECRET");
		expect(unlockCount).toBe(2);
		expect(getCount).toBe(2);
		const gets = runner.calls.filter(call => call.args?.[0] === "get");
		expect(gets[0]!.env.BW_SESSION).toBe("SESSION-KEY-1");
		expect(gets[1]!.env.BW_SESSION).toBe("SESSION-KEY-2");

		// A second consecutive lock fails after the one unlock retry.
		let lockAgain = true;
		const lockedRunner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (args[0] === "unlock") return ok("SESSION-KEY-X");
			if (args[0] === "sync" || args[0] === "config" || args[0] === "login") return ok("");
			if (args[0] === "list") return ok(LIST);
			if (args[0] === "get" && lockAgain) {
				lockAgain = false;
				return fail({ stderr: "Vault is locked." });
			}
			if (args[0] === "get") return fail({ stderr: "Vault is locked." });
			return fail();
		});
		const lockedProvider = makeProvider(lockedRunner);
		await lockedProvider.connect(CREDS);
		await lockedProvider.refresh();
		const lockedNote = lockedProvider.list().find(meta => meta.title === "Deploy Note")!;
		await expect(lockedProvider.read(lockedNote.name)).rejects.toMatchObject({ failure: "locked" });
		expect(lockedProvider.status().state).toBe("locked");
	});

	it("maps failures to fixed messages, rejects bad servers, and cleans state on failed connect", async () => {
		expect(normalizeBitwardenServer("bitwarden.eu")).toBe("https://vault.bitwarden.eu");
		expect(() => normalizeBitwardenServer("http://vault.example.com")).toThrow(/Bitwarden setup/u);
		expect(() => normalizeBitwardenServer("https://user:pass@vault.example.com")).toThrow(/Bitwarden setup/u);

		const stateDir = tempDir();
		const runner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (args[0] === "config" || args[0] === "login") return ok("");
			return fail({ stderr: "Invalid master password LEAK-SECRET-STDERR" });
		});
		const provider = makeProvider(runner, stateDir);
		await expect(provider.connect({ ...CREDS, server: "https://vault.example.com" })).rejects.toMatchObject({
			failure: "refused",
			message: BITWARDEN_FAILURE_MESSAGES.refused,
		});
		expect(provider.status()).toMatchObject({ state: "error", connected: false });
		expect(provider.status().error).not.toContain("LEAK-SECRET-STDERR");
		expect(fs.existsSync(stateDir)).toBe(false);

		const timeoutRunner = new FakeRunner(options => {
			const args = options.args ?? [];
			if (args[0] === "config" || args[0] === "login") return ok("");
			return fail({ timedOut: true, stderr: "LEAK-SECRET-STDERR" });
		});
		const timeoutProvider = makeProvider(timeoutRunner, tempDir());
		await expect(timeoutProvider.connect(CREDS)).rejects.toMatchObject({
			failure: "timeout",
			message: BITWARDEN_FAILURE_MESSAGES.timeout,
		});

		const missingRunner = new FakeRunner(() => fail({ errorCode: "ENOENT" }));
		const missingProvider = makeProvider(missingRunner, tempDir());
		await expect(missingProvider.connect(CREDS)).rejects.toMatchObject({
			failure: "unavailable",
			message: BITWARDEN_FAILURE_MESSAGES.unavailable,
		});

		const badServerRunner = new FakeRunner(() => ok(""));
		const badProvider = makeProvider(badServerRunner, tempDir());
		await expect(badProvider.connect({ ...CREDS, server: "http://insecure" })).rejects.toBeInstanceOf(ProviderError);
		expect(badServerRunner.calls).toHaveLength(0);

		const noConnectRunner = new FakeRunner(() => ok(""));
		const unconnected = makeProvider(noConnectRunner, tempDir());
		await expect(unconnected.read("x")).rejects.toMatchObject({ failure: "refused" });
	});
});

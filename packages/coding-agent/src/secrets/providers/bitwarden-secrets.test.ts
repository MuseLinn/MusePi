import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BITWARDEN_SECRETS_FAILURE_MESSAGES, createBitwardenSecretsProvider } from "./bitwarden-secrets";
import {
	accessTokenKey,
	BwsApiError,
	decryptEncString,
	parseAccessToken,
	SecretsManagerClient,
	secretsServer,
} from "./bitwarden-secrets-api";
import type { ProviderFetch, ProviderFetchResponse } from "./types";

const tempDirs: string[] = [];
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-bws-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const SECRET_ID = "22222222-2222-4222-8222-222222222222";
const SEED = Buffer.from("0123456789abcdef");
const TOKEN = `0.${ORG_ID}.client-secret-value:${SEED.toString("base64")}`;
const JWT = "eyJhbGciOiJub25lIn0.eyJvcmdhbml6YXRpb24iOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEifQ.sig";
const ENCRYPTED_PAYLOAD =
	"2.AAECAwQFBgcICQoLDA0ODw==|K4M+ndH3jTekNYYe6HqOmHhKyQ2KijuUi3tKh8IDSD7t3Ldq0PATPpI+y1ExkFL6uVNdbuXp+qiyZR3bDkWsTJu9yZ+u7RC79X/hJ5hXh94P06DGADC1RwqruBaSIg25ee719grklCfbMyj5pOYAQQ==|kDmxVDVGIKiLXKArYWmJ1cZZ9Wuouc4B7m9JK/ISAPs=";
const NAME_ENC = "2.AAECAwQFBgcICQoLDA0ODw==|nVVO98j3Wa4I2WrLF+gR/w==|GrPmUYS4oA7OSybCP2nRCbgI3duGU/o7GDuiLt0oSB0=";
const VALUE_ENC =
	"2.AAECAwQFBgcICQoLDA0ODw==|l/lGmoPu0/PWeWWRnfhqYmHT/Q/+a4VaPhVK15CrL+U=|ppMc1EOZdC3pSVZsqqhUn5Mvv3q2QbYX4gtDK3kyQyg=";
const NOTE_ENC = "2.AAECAwQFBgcICQoLDA0ODw==|3zbRoNfdxdcjxiptPXvByg==|Jh+xsfRqaoUqOuqKpfv1orBMpnJq4ReRrSDBFR3lNfg=";
const TOKEN_ENC_HEX = "b558470dfd3bda5318ae50044f316f46857da5cfb0e4ddf37a114a04daafeda0";
const TOKEN_MAC_HEX = "92cc4f2725f59ccd9afb8695eccb7518467ce2dbb1636404160592a9951a843c";

function response(status: number, body: unknown): ProviderFetchResponse {
	return { status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
}

interface FetchCall {
	readonly url: string;
	readonly method: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: string;
}

function fakeFetch(
	handler: (
		call: FetchCall,
		init: Parameters<ProviderFetch>[1],
	) => ProviderFetchResponse | Promise<ProviderFetchResponse>,
): { fetch: ProviderFetch; calls: FetchCall[] } {
	const calls: FetchCall[] = [];
	return {
		calls,
		fetch: async (url, init) => {
			calls.push({
				url,
				method: init.method,
				headers: init.headers,
				...(init.body === undefined ? {} : { body: init.body }),
			});
			return await handler(calls.at(-1)!, init);
		},
	};
}

const TOKEN_BODY = { access_token: JWT, expires_in: 3600, encrypted_payload: ENCRYPTED_PAYLOAD };
const LIST_BODY = { secrets: [{ id: SECRET_ID, key: NAME_ENC }] };
const GET_BODY = { data: [{ id: SECRET_ID, key: NAME_ENC, value: VALUE_ENC, note: NOTE_ENC }] };

describe("Bitwarden Secrets Manager API client", () => {
	it("derives the fixed HKDF token key and parses access tokens strictly", () => {
		const key = accessTokenKey(SEED);
		expect(key.enc.toString("hex")).toBe(TOKEN_ENC_HEX);
		expect(key.mac.toString("hex")).toBe(TOKEN_MAC_HEX);
		const token = parseAccessToken(TOKEN)!;
		expect(token.id).toBe(ORG_ID);
		expect(token.clientSecret).toBe("client-secret-value");
		expect(token.key.enc.toString("hex")).toBe(TOKEN_ENC_HEX);
		expect(parseAccessToken(TOKEN.replace(/^0\./u, "1."))).toBeNull();
		expect(parseAccessToken(`${TOKEN}:extra`)).toBeNull();
		expect(parseAccessToken("bws_not_a_token")).toBeNull();
	});

	it("resolves only HTTPS servers and decrypts type-2 EncStrings with MAC verification", () => {
		expect(secretsServer()).toEqual({
			identity: "https://identity.bitwarden.com",
			api: "https://api.bitwarden.com",
		});
		expect(secretsServer("bitwarden.eu")).toEqual({
			identity: "https://identity.bitwarden.eu",
			api: "https://api.bitwarden.eu",
		});
		expect(secretsServer("https://vault.example.com")).toEqual({
			identity: "https://vault.example.com/identity",
			api: "https://vault.example.com/api",
		});
		expect(() => secretsServer("http://vault.example.com")).toThrow(/malformed/u);
		expect(() => secretsServer("https://user:pass@vault.example.com")).toThrow(/malformed/u);

		const key = accessTokenKey(SEED);
		const orgKey = { enc: Buffer.alloc(32, 0x11), mac: Buffer.alloc(32, 0x22) };
		expect(key.enc.length).toBe(32);
		expect(decryptEncString(NAME_ENC, orgKey).toString("utf8")).toBe("API_TOKEN");
		expect(decryptEncString(TOKEN_BODY.encrypted_payload, key).toString("utf8")).toContain("encryptionKey");
		const tampered = NAME_ENC.slice(0, -2) + (NAME_ENC.endsWith("A=") ? "B=" : "A=");
		expect(() => decryptEncString(tampered, orgKey)).toThrow(/unreadable/u);
		try {
			decryptEncString(tampered, orgKey);
			throw new Error("expected failure");
		} catch (error) {
			expect(error).toBeInstanceOf(BwsApiError);
			expect((error as BwsApiError).failure).toBe("unreadable");
		}
		expect(() => decryptEncString("2.not-base64", orgKey)).toThrow(/unreadable/u);
	});

	it("lists names without values, reads by id on demand, and retries once on 401", async () => {
		let listAttempts = 0;
		let tokenCalls = 0;
		const fakes = fakeFetch(call => {
			if (call.url === "https://identity.bitwarden.com/connect/token") {
				tokenCalls++;
				expect(call.method).toBe("POST");
				expect(call.headers["content-type"]).toContain("application/x-www-form-urlencoded");
				expect(call.body).toContain(`client_id=${ORG_ID}`);
				return response(200, TOKEN_BODY);
			}
			if (call.url === `https://api.bitwarden.com/organizations/${ORG_ID}/secrets`) {
				listAttempts++;
				if (listAttempts === 1) return response(401, { error: "expired" });
				expect(call.headers.authorization).toBe(`Bearer ${JWT}`);
				return response(200, LIST_BODY);
			}
			if (call.url === "https://api.bitwarden.com/secrets/get-by-ids") {
				expect(call.method).toBe("POST");
				expect(JSON.parse(call.body ?? "")).toEqual({ ids: [SECRET_ID] });
				expect(call.headers.authorization).toBe(`Bearer ${JWT}`);
				return response(200, GET_BODY);
			}
			throw new Error(`unexpected URL ${call.url}`);
		});
		const client = new SecretsManagerClient({ token: parseAccessToken(TOKEN)!, fetch: fakes.fetch, now: () => 0 });
		const listed = await client.list();
		expect(listed).toEqual([{ id: SECRET_ID, name: "API_TOKEN" }]);
		expect(tokenCalls).toBe(2);
		expect(listAttempts).toBe(2);
		// Listing must not ask for values.
		expect(fakes.calls.some(call => call.url.endsWith("/secrets/get-by-ids"))).toBe(false);

		const values = await client.get([SECRET_ID]);
		expect(values).toEqual([
			{
				id: SECRET_ID,
				name: "API_TOKEN",
				value: "super-secret-value",
				note: "deploy note",
			},
		]);
		expect(fakes.calls.filter(call => call.url.endsWith("/secrets/get-by-ids"))).toHaveLength(1);
	});

	it("fails on a tampered name MAC, a second 401, and a timeout without leaking body text", async () => {
		const tamperedEnc = NAME_ENC.slice(0, -2) + (NAME_ENC.endsWith("A=") ? "B=" : "A=");
		const tamperedFakes = fakeFetch(call =>
			call.url.endsWith("/connect/token")
				? response(200, TOKEN_BODY)
				: response(200, { secrets: [{ id: SECRET_ID, key: tamperedEnc }] }),
		);
		const tamperedClient = new SecretsManagerClient({
			token: parseAccessToken(TOKEN)!,
			fetch: tamperedFakes.fetch,
			now: () => 0,
		});
		await expect(tamperedClient.list()).rejects.toMatchObject({ failure: "unreadable" });

		let apiCalls = 0;
		const unauthorizedFakes = fakeFetch(call => {
			if (call.url.endsWith("/connect/token")) return response(200, TOKEN_BODY);
			apiCalls++;
			return response(401, { secret: "LEAK-TOKEN-BODY" });
		});
		const unauthorizedClient = new SecretsManagerClient({
			token: parseAccessToken(TOKEN)!,
			fetch: unauthorizedFakes.fetch,
			now: () => 0,
		});
		await expect(unauthorizedClient.list()).rejects.toMatchObject({ failure: "refused" });
		expect(apiCalls).toBe(2);

		const timeoutFakes = fakeFetch(
			(_call, init) =>
				new Promise<ProviderFetchResponse>((resolve, reject) => {
					const timer = setTimeout(() => resolve(response(200, LIST_BODY)), 300);
					init.signal.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new Error("aborted by timeout"));
					});
				}),
		);
		const timeoutClient = new SecretsManagerClient({
			token: parseAccessToken(TOKEN)!,
			fetch: timeoutFakes.fetch,
			now: () => 0,
			timeoutMs: 20,
		});
		await expect(timeoutClient.list()).rejects.toMatchObject({ failure: "timeout" });
	});
});

describe("Bitwarden Secrets Manager adapter", () => {
	function providerWithFetch(fetcher: ProviderFetch, now = () => 0) {
		return createBitwardenSecretsProvider({ fetch: fetcher, now, stateDir: tempDir() });
	}

	it("connects, lists names only, reads values on demand, and refreshes from the cached session", async () => {
		let listCalls = 0;
		let getCalls = 0;
		const fakes = fakeFetch(call => {
			if (call.url.endsWith("/connect/token")) return response(200, TOKEN_BODY);
			if (call.url.endsWith(`/organizations/${ORG_ID}/secrets`)) {
				listCalls++;
				return response(200, LIST_BODY);
			}
			if (call.url.endsWith("/secrets/get-by-ids")) {
				getCalls++;
				return response(200, GET_BODY);
			}
			throw new Error(`unexpected ${call.url}`);
		});
		const provider = providerWithFetch(fakes.fetch);
		const status = await provider.connect({ kind: "bitwarden-secrets", accessToken: TOKEN });
		expect(status).toMatchObject({
			state: "ready",
			connected: true,
			accountHint: "api.bitwarden.com",
			itemCount: 1,
		});
		expect(provider.list()).toEqual([
			{ id: SECRET_ID, name: "API_TOKEN", title: "API_TOKEN", kind: "secret", fields: [], readable: true },
		]);
		expect(getCalls).toBe(0);
		expect(JSON.stringify(provider.list())).not.toContain("super-secret-value");
		expect(listCalls).toBe(1);

		const refreshed = await provider.refresh();
		expect(refreshed.state).toBe("ready");
		expect(listCalls).toBe(2);
		expect(fakes.calls.filter(call => call.url.endsWith("/connect/token"))).toHaveLength(1);

		expect(await provider.read("API_TOKEN")).toBe("super-secret-value");
		expect(await provider.read("API_TOKEN")).toBe("super-secret-value");
		expect(getCalls).toBe(2);
		expect(JSON.stringify(provider.status())).not.toContain("super-secret-value");
		await expect(provider.readLogin("API_TOKEN")).rejects.toMatchObject({ failure: "not-found" });

		// A failed refresh keeps the previous metadata snapshot and marks the error.
		let failingListCalls = 0;
		const failingFakes = fakeFetch(call => {
			if (call.url.endsWith("/connect/token")) return response(200, TOKEN_BODY);
			if (call.url.endsWith(`/organizations/${ORG_ID}/secrets`)) {
				failingListCalls++;
				return failingListCalls > 1 ? response(429, { error: "slow down" }) : response(200, LIST_BODY);
			}
			return response(200, GET_BODY);
		});
		const failingProvider = providerWithFetch(failingFakes.fetch);
		await failingProvider.connect({ kind: "bitwarden-secrets", accessToken: TOKEN });
		const failedRefresh = await failingProvider.refresh();
		expect(failedRefresh).toMatchObject({
			state: "error",
			connected: true,
			error: BITWARDEN_SECRETS_FAILURE_MESSAGES["rate-limited"],
		});
		expect(failingProvider.list().map(meta => meta.name)).toEqual(["API_TOKEN"]);
	});

	it("rejects malformed/refused tokens and maps timeouts with fixed messages", async () => {
		const neverCalled = fakeFetch(() => response(500, "must not be called"));
		const provider = providerWithFetch(neverCalled.fetch);
		await expect(provider.connect({ kind: "bitwarden-secrets", accessToken: "bws_nope" })).rejects.toMatchObject({
			failure: "malformed",
			message: BITWARDEN_SECRETS_FAILURE_MESSAGES.malformed,
		});
		expect(neverCalled.calls).toHaveLength(0);

		const refused = fakeFetch(() => response(401, { error: "LEAK-BWS-BODY" }));
		const refusedProvider = providerWithFetch(refused.fetch);
		await expect(refusedProvider.connect({ kind: "bitwarden-secrets", accessToken: TOKEN })).rejects.toMatchObject({
			failure: "refused",
			message: BITWARDEN_SECRETS_FAILURE_MESSAGES.refused,
		});
		expect(refusedProvider.status()).toMatchObject({ state: "error", connected: false });
		expect(refusedProvider.status().error).not.toContain("LEAK-BWS-BODY");

		const timeoutFetch = fakeFetch(
			(_call, init) =>
				new Promise<ProviderFetchResponse>((resolve, reject) => {
					const timer = setTimeout(() => resolve(response(200, TOKEN_BODY)), 300);
					init.signal.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new Error("timeout"));
					});
				}),
		);
		const timeoutProvider = createBitwardenSecretsProvider({
			fetch: timeoutFetch.fetch,
			now: () => 0,
			stateDir: tempDir(),
			timeoutMs: 20,
		});
		await expect(timeoutProvider.connect({ kind: "bitwarden-secrets", accessToken: TOKEN })).rejects.toMatchObject({
			failure: "timeout",
			message: BITWARDEN_SECRETS_FAILURE_MESSAGES.timeout,
		});

		const disconnected = providerWithFetch(neverCalled.fetch);
		await expect(disconnected.read("API_TOKEN")).rejects.toMatchObject({ failure: "refused" });
		await disconnected.disconnect();
		expect(disconnected.status()).toMatchObject({ state: "disconnected", connected: false });
	});
});

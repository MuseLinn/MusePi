/**
 * Minimal Bitwarden Secrets Manager HTTP client (no Bitwarden SDK/CLI).
 *
 * Protocol: a version-0 access token carries an organization id, client secret
 * and 16-byte seed. HKDF-SHA256 derives the token encryption/MAC key; the
 * identity token endpoint returns an encrypted organization key; API secrets
 * are type-2 AES-256-CBC EncStrings with an HMAC-SHA256 tag. The bearer token
 * and organization key stay in memory. List decrypts names only; values are
 * requested by id on demand.
 */

import { createDecipheriv, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { ProviderFetch, ProviderFetchResponse } from "./types";

export type BwsFailure =
	| "refused"
	| "rate-limited"
	| "cant-connect"
	| "unreadable"
	| "malformed"
	| "timeout"
	| "cancelled";

export class BwsApiError extends Error {
	readonly failure: BwsFailure;

	constructor(failure: BwsFailure) {
		super(`Bitwarden Secrets Manager: ${failure}`);
		this.name = "BwsApiError";
		this.failure = failure;
	}
}

export interface BwsSecretsKey {
	readonly enc: Buffer;
	readonly mac: Buffer;
}

export interface BwsAccessToken {
	readonly id: string;
	readonly clientSecret: string;
	readonly key: BwsSecretsKey;
}

export interface BwsServer {
	readonly identity: string;
	readonly api: string;
}

export interface BwsSecretName {
	readonly id: string;
	readonly name: string;
}

export interface BwsSecretValue extends BwsSecretName {
	readonly value: string;
	readonly note: string;
}

export const BWS_TIMEOUT_MS = 20_000;
const BATCH = 100;
const EARLY_RENEW_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/u;

function base64Buffer(value: unknown): Buffer | undefined {
	if (typeof value !== "string" || !BASE64_RE.test(value)) return undefined;
	return Buffer.from(value, "base64");
}

/** HKDF-SHA256(salt "bitwarden-accesstoken", info "sm-access-token") → 32-byte enc + 32-byte mac. */
export function accessTokenKey(seed: Buffer): BwsSecretsKey {
	const derived = Buffer.from(
		hkdfSync("sha256", seed, Buffer.from("bitwarden-accesstoken"), Buffer.from("sm-access-token"), 64),
	);
	return { enc: derived.subarray(0, 32), mac: derived.subarray(32) };
}

/** Parse a version-0 machine-account access token; null for any other shape. */
export function parseAccessToken(raw: unknown): BwsAccessToken | null {
	if (typeof raw !== "string" || raw.length > 2048) return null;
	const [head, seedText, extra] = raw.trim().split(":");
	if (head === undefined || seedText === undefined || extra !== undefined) return null;
	const parts = head.split(".");
	if (parts.length !== 3) return null;
	const [version, id, clientSecret] = parts;
	if (version !== "0" || !id || !UUID_RE.test(id) || !clientSecret || /\s/u.test(clientSecret)) return null;
	const seed = base64Buffer(seedText);
	if (seed?.length !== 16) return null;
	return { id: id.toLowerCase(), clientSecret, key: accessTokenKey(seed) };
}

/** Resolve cloud or self-hosted identity/API URLs; only HTTPS without credentials is accepted. */
export function secretsServer(serverUrl?: string): BwsServer {
	const raw =
		typeof serverUrl === "string" && serverUrl.trim() !== "" ? serverUrl.trim() : "https://vault.bitwarden.com";
	const cloud: Readonly<Record<string, BwsServer>> = {
		"bitwarden.com": { identity: "https://identity.bitwarden.com", api: "https://api.bitwarden.com" },
		"vault.bitwarden.com": { identity: "https://identity.bitwarden.com", api: "https://api.bitwarden.com" },
		"https://bitwarden.com": { identity: "https://identity.bitwarden.com", api: "https://api.bitwarden.com" },
		"https://vault.bitwarden.com": { identity: "https://identity.bitwarden.com", api: "https://api.bitwarden.com" },
		"bitwarden.eu": { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" },
		"vault.bitwarden.eu": { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" },
		"https://bitwarden.eu": { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" },
		"https://vault.bitwarden.eu": { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" },
	};
	const normalized = raw.toLowerCase().replace(/\/+$/u, "");
	const known = cloud[normalized];
	if (known) return known;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new BwsApiError("malformed");
	}
	if (
		url.protocol !== "https:" ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== ""
	) {
		throw new BwsApiError("malformed");
	}
	const base = url.href.replace(/\/+$/u, "");
	return { identity: `${base}/identity`, api: `${base}/api` };
}

/** Decrypt and MAC-check a type-2 EncString (`2.<iv>|<data>|<mac>`). */
export function decryptEncString(encString: unknown, key: BwsSecretsKey): Buffer {
	const parts = typeof encString === "string" && encString.startsWith("2.") ? encString.slice(2).split("|") : [];
	if (parts.length !== 3) throw new BwsApiError("unreadable");
	const iv = base64Buffer(parts[0]);
	const data = base64Buffer(parts[1]);
	const mac = base64Buffer(parts[2]);
	if (iv?.length !== 16 || !data || data.length === 0 || data.length % 16 !== 0 || mac?.length !== 32) {
		throw new BwsApiError("unreadable");
	}
	const expected = createHmac("sha256", key.mac).update(iv).update(data).digest();
	if (expected.length !== mac.length || !timingSafeEqual(expected, mac)) {
		throw new BwsApiError("unreadable");
	}
	try {
		const decipher = createDecipheriv("aes-256-cbc", key.enc, iv);
		return Buffer.concat([decipher.update(data), decipher.final()]);
	} catch {
		throw new BwsApiError("unreadable");
	}
}

function decryptText(encString: unknown, key: BwsSecretsKey): string {
	return decryptEncString(encString, key).toString("utf8");
}

function organizationOf(jwt: string): string | null {
	try {
		const payload = jwt.split(".")[1];
		if (payload === undefined) return null;
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { organization?: unknown };
		return typeof claims.organization === "string" && UUID_RE.test(claims.organization) ? claims.organization : null;
	} catch {
		return null;
	}
}

export function defaultBwsFetch(url: string, init: Parameters<ProviderFetch>[1]): Promise<ProviderFetchResponse> {
	return globalThis.fetch(url, {
		method: init.method,
		headers: { ...init.headers },
		...(init.body === undefined ? {} : { body: init.body }),
		signal: init.signal,
		redirect: init.redirect,
	});
}

interface Session {
	readonly bearer: string;
	readonly endsAt: number;
	readonly organizationId: string;
	readonly key: BwsSecretsKey;
}

export interface BwsClientOptions {
	readonly serverUrl?: string;
	readonly token: BwsAccessToken;
	readonly fetch?: ProviderFetch;
	readonly now?: () => number;
	readonly timeoutMs?: number;
}

export class SecretsManagerClient {
	readonly #server: BwsServer;
	readonly #token: BwsAccessToken;
	readonly #fetch: ProviderFetch;
	readonly #now: () => number;
	readonly #timeoutMs: number;
	#session: Session | null = null;
	#signingIn: Promise<Session> | null = null;

	constructor(options: BwsClientOptions) {
		this.#server = secretsServer(options.serverUrl);
		this.#token = options.token;
		this.#fetch = options.fetch ?? defaultBwsFetch;
		this.#now = options.now ?? Date.now;
		this.#timeoutMs = options.timeoutMs ?? BWS_TIMEOUT_MS;
	}

	clearSession(): void {
		this.#session = null;
	}

	/** Every secret the machine account reads: ids and decrypted names only. */
	async list(signal?: AbortSignal): Promise<BwsSecretName[]> {
		const { answer, key } = await this.#call(
			"GET",
			session => `/organizations/${session.organizationId}/secrets`,
			undefined,
			signal,
		);
		const parsed = this.#parse(answer) as { secrets?: unknown } | null;
		const secrets = parsed?.secrets;
		if (!Array.isArray(secrets)) throw new BwsApiError("unreadable");
		const out: BwsSecretName[] = [];
		for (const secret of secrets) {
			if (typeof secret !== "object" || secret === null) continue;
			const id = (secret as { id?: unknown }).id;
			const keyText = (secret as { key?: unknown }).key;
			if (typeof id !== "string" || !UUID_RE.test(id)) continue;
			out.push({ id, name: decryptText(keyText, key) });
		}
		return out;
	}

	/** Read the requested secrets by id; values are decrypted only for this call. */
	async get(ids: readonly string[], signal?: AbortSignal): Promise<BwsSecretValue[]> {
		const found: BwsSecretValue[] = [];
		for (let start = 0; start < ids.length; start += BATCH) {
			found.push(...(await this.#getBatch(ids.slice(start, start + BATCH), signal)));
		}
		return found;
	}

	async #getBatch(ids: readonly string[], signal?: AbortSignal): Promise<BwsSecretValue[]> {
		if (ids.length === 0) return [];
		const { answer, key } = await this.#call("POST", () => "/secrets/get-by-ids", { ids }, signal);
		if (answer.status === 404) {
			if (ids.length < 2) return [];
			const half = Math.ceil(ids.length / 2);
			return [
				...(await this.#getBatch(ids.slice(0, half), signal)),
				...(await this.#getBatch(ids.slice(half), signal)),
			];
		}
		const parsed = this.#parse(answer) as { data?: unknown } | null;
		const data = parsed?.data;
		if (!Array.isArray(data)) throw new BwsApiError("unreadable");
		const out: BwsSecretValue[] = [];
		for (const secret of data) {
			if (typeof secret !== "object" || secret === null) continue;
			const record = secret as { id?: unknown; key?: unknown; value?: unknown; note?: unknown };
			if (typeof record.id !== "string") continue;
			out.push({
				id: record.id,
				name: decryptText(record.key, key),
				value: decryptText(record.value, key),
				note: record.note === undefined || record.note === null ? "" : decryptText(record.note, key),
			});
		}
		return out;
	}

	async #call(
		method: "GET" | "POST",
		path: (session: Session) => string,
		body: unknown,
		signal?: AbortSignal,
	): Promise<{ answer: { status: number; text: string }; key: BwsSecretsKey }> {
		for (let attempt = 0; ; attempt++) {
			const session = await this.#signIn(signal);
			const answer = await this.#send(
				`${this.#server.api}${path(session)}`,
				method,
				{
					authorization: `Bearer ${session.bearer}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				body === undefined ? undefined : JSON.stringify(body),
				signal,
			);
			if (answer.status !== 401 || attempt > 0) return { answer, key: session.key };
			if (this.#session === session) this.#session = null;
		}
	}

	#signIn(signal?: AbortSignal): Promise<Session> {
		if (this.#session && this.#now() < this.#session.endsAt) return Promise.resolve(this.#session);
		if (this.#signingIn) return this.#signingIn;
		const running = this.#signInNow(signal).finally(() => {
			if (this.#signingIn === running) this.#signingIn = null;
		});
		this.#signingIn = running;
		return running;
	}

	async #signInNow(signal?: AbortSignal): Promise<Session> {
		const form = new URLSearchParams({
			scope: "api.secrets",
			client_id: this.#token.id,
			client_secret: this.#token.clientSecret,
			grant_type: "client_credentials",
		});
		const answer = await this.#send(
			`${this.#server.identity}/connect/token`,
			"POST",
			{ "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
			form.toString(),
			signal,
		);
		if (answer.status === 400 || answer.status === 401) throw new BwsApiError("refused");
		const reply = this.#parse(answer) as {
			access_token?: unknown;
			expires_in?: unknown;
			encrypted_payload?: unknown;
		} | null;
		const accessToken = reply?.access_token;
		const organizationId = typeof accessToken === "string" ? organizationOf(accessToken) : null;
		if (
			!organizationId ||
			typeof accessToken !== "string" ||
			typeof reply?.expires_in !== "number" ||
			reply.expires_in <= 0
		) {
			throw new BwsApiError("unreadable");
		}
		let payload: { encryptionKey?: unknown };
		try {
			payload = JSON.parse(decryptText(reply.encrypted_payload, this.#token.key)) as { encryptionKey?: unknown };
		} catch {
			throw new BwsApiError("refused");
		}
		const encKey = base64Buffer(payload.encryptionKey);
		if (encKey?.length !== 64) throw new BwsApiError("unreadable");
		const session: Session = {
			bearer: accessToken,
			endsAt: this.#now() + reply.expires_in * 1000 - EARLY_RENEW_MS,
			organizationId,
			key: { enc: encKey.subarray(0, 32), mac: encKey.subarray(32) },
		};
		this.#session = session;
		return session;
	}

	async #send(
		url: string,
		method: string,
		headers: Readonly<Record<string, string>>,
		body: string | undefined,
		externalSignal?: AbortSignal,
	): Promise<{ status: number; text: string }> {
		if (externalSignal?.aborted) throw new BwsApiError("cancelled");
		const controller = new AbortController();
		let timedOut = false;
		let cancelled = false;
		const timer = setTimeout(
			() => {
				timedOut = true;
				controller.abort();
			},
			Math.max(1, this.#timeoutMs),
		);
		timer.unref?.();
		const onAbort = (): void => {
			cancelled = true;
			controller.abort();
		};
		externalSignal?.addEventListener("abort", onAbort, { once: true });
		try {
			const answer = await this.#fetch(url, {
				method,
				headers: { accept: "application/json", ...headers },
				...(body === undefined ? {} : { body }),
				signal: controller.signal,
				redirect: "error",
			});
			return { status: answer.status, text: await answer.text() };
		} catch {
			if (timedOut) throw new BwsApiError("timeout");
			if (cancelled) throw new BwsApiError("cancelled");
			if (externalSignal?.aborted) throw new BwsApiError("cancelled");
			throw new BwsApiError("cant-connect");
		} finally {
			clearTimeout(timer);
			externalSignal?.removeEventListener("abort", onAbort);
		}
	}

	#parse(answer: { status: number; text: string }): unknown {
		if (answer.status === 429) throw new BwsApiError("rate-limited");
		if (answer.status === 401 || answer.status === 403) throw new BwsApiError("refused");
		if (answer.status >= 500) throw new BwsApiError("cant-connect");
		if (answer.status < 200 || answer.status >= 300) throw new BwsApiError("unreadable");
		try {
			return JSON.parse(answer.text) as unknown;
		} catch {
			throw new BwsApiError("unreadable");
		}
	}
}

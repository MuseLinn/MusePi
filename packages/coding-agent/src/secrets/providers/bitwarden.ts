/**
 * Bitwarden Password Manager adapter using the `bw` CLI.
 *
 * Credentials (API key + master password) only travel in the child
 * environment; the unlock session key lives in memory. `bw list items` returns
 * decrypted values, which are dropped immediately after metadata extraction;
 * a value is read again with `bw get item <id>` only when it is used. `bw`'s
 * own app-data directory is isolated under this provider's state directory.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parseTotpKey, totpCode } from "../totp";
import { providerLoginLocationFromUrls } from "./login-meta";
import { buildProcessEnv, nodeProcessRunner, type ProcessRunner, type ProcessRunResult } from "./process-runner";
import {
	type BitwardenCredentials,
	type CredentialProvider,
	PROVIDER_LABELS,
	type ProviderDeps,
	ProviderError,
	type ProviderItemMeta,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "./types";

export const BITWARDEN_REFRESH_TTL_MS = 10 * 60_000;
export const BITWARDEN_TIMEOUT_MS = 60_000;
export const BITWARDEN_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
export const BITWARDEN_LIST_SYNC_INTERVAL_MS = 10 * 60_000;
export const BITWARDEN_READ_SYNC_INTERVAL_MS = 60_000;

export const BITWARDEN_FAILURE_MESSAGES = {
	refused: "Bitwarden did not accept the account credentials. Check the API key, master password and server.",
	locked: "Bitwarden is locked. Unlock the vault or reconnect the account in Settings → Vault.",
	"rate-limited": "Bitwarden is limiting requests right now. Try again in a few minutes.",
	"cant-connect": "Could not reach Bitwarden. Check the server address and the internet connection.",
	unavailable: "Bitwarden CLI (bw) was not found. Install the Bitwarden CLI and connect again.",
	unreadable: "Bitwarden could not be read. Try again, or reconnect the account.",
	malformed: "That is not a complete Bitwarden setup. Check the server URL, API key and master password.",
	"not-found": "Bitwarden does not have that item or field anymore. Refresh the provider and try again.",
	timeout: "Bitwarden did not answer in time. Try again.",
	cancelled: "The Bitwarden request was cancelled.",
} as const;

const NOT_CONNECTED_MESSAGE = "Bitwarden is not connected. Connect it in Settings → Vault first.";
const NOT_A_SECRET_MESSAGE = "That Bitwarden item is not a readable secret.";
const NOT_A_LOGIN_MESSAGE = "That Bitwarden item is not a login with a password.";
const ALREADY_LOGGED_IN = /already logged in/i;

export function normalizeBitwardenServer(raw: string): string {
	if (typeof raw !== "string") {
		throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
	}
	const trimmed = raw.trim();
	if (trimmed === "") {
		throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
	}
	const cloud: Readonly<Record<string, string>> = {
		"bitwarden.com": "https://vault.bitwarden.com",
		"vault.bitwarden.com": "https://vault.bitwarden.com",
		"bitwarden.eu": "https://vault.bitwarden.eu",
		"vault.bitwarden.eu": "https://vault.bitwarden.eu",
	};
	const lowered = trimmed.toLowerCase().replace(/\/+$/u, "");
	if (cloud[lowered] !== undefined) return cloud[lowered]!;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
	}
	if (
		url.protocol !== "https:" ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== ""
	) {
		throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
	}
	return url.href.replace(/\/+$/u, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

function detailOf(result: ProcessRunResult): string {
	return `${result.stderr}\n${result.stdout}`.toLowerCase();
}

function isLockedResult(result: ProcessRunResult): boolean {
	if (result.errorCode || result.timedOut || result.aborted || result.overflowed || result.code === 0) return false;
	const detail = detailOf(result);
	return /vault is locked|vault.*locked|session (?:key )?(?:is )?(?:invalid|expired)|invalid session|session key is invalid|not logged in/i.test(
		detail,
	);
}

function failureOf(
	result: ProcessRunResult,
	action: "config" | "login" | "unlock" | "sync" | "list" | "read" | "login-read" | "logout",
): ProviderError {
	if (result.errorCode === "ENOENT") {
		return new ProviderError("unavailable", BITWARDEN_FAILURE_MESSAGES.unavailable, "bitwarden");
	}
	if (result.timedOut) {
		return new ProviderError("timeout", BITWARDEN_FAILURE_MESSAGES.timeout, "bitwarden");
	}
	if (result.aborted) {
		return new ProviderError("cancelled", BITWARDEN_FAILURE_MESSAGES.cancelled, "bitwarden");
	}
	if (result.overflowed) {
		return new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
	}
	const detail = detailOf(result);
	if (/rate.?limit|too many requests|\b429\b/u.test(detail)) {
		return new ProviderError("rate-limited", BITWARDEN_FAILURE_MESSAGES["rate-limited"], "bitwarden");
	}
	if (
		/invalid master password|incorrect password|invalid password|username or password is incorrect|invalid client|api key.*invalid|invalid api key|unauthori[sz]ed|forbidden|\b401\b|\b403\b/u.test(
			detail,
		)
	) {
		return new ProviderError("refused", BITWARDEN_FAILURE_MESSAGES.refused, "bitwarden");
	}
	if (isLockedResult(result)) {
		return new ProviderError("locked", BITWARDEN_FAILURE_MESSAGES.locked, "bitwarden");
	}
	if (/enotfound|econn(refused|reset)|network|could not reach|timed out|timeout|dns|socket hang up/u.test(detail)) {
		return new ProviderError("cant-connect", BITWARDEN_FAILURE_MESSAGES["cant-connect"], "bitwarden");
	}
	if (
		(action === "read" || action === "login-read") &&
		/not found|does not exist|no item|unknown item/u.test(detail)
	) {
		return new ProviderError("not-found", BITWARDEN_FAILURE_MESSAGES["not-found"], "bitwarden");
	}
	if (/not found|command not found|no such file/u.test(detail)) {
		return new ProviderError("unavailable", BITWARDEN_FAILURE_MESSAGES.unavailable, "bitwarden");
	}
	return new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
}

function codeFromTotp(raw: string, now: () => number): string | undefined {
	const trimmed = raw.trim();
	if (trimmed === "") return undefined;
	try {
		return totpCode(parseTotpKey(trimmed), now());
	} catch {
		return /^\d{6,8}$/u.test(trimmed) ? trimmed : undefined;
	}
}

interface BitwardenRecord {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly kind: "secret" | "login";
}

export class BitwardenProvider implements CredentialProvider {
	readonly kind = "bitwarden" as const;
	readonly #deps: ProviderDeps;
	readonly #runner: ProcessRunner;
	readonly #now: () => number;
	readonly #timeoutMs: number;
	readonly #appDataDir: string;
	#credentials: BitwardenCredentials | undefined;
	#sessionKey: string | undefined;
	#status: ProviderStatus = {
		kind: "bitwarden",
		label: PROVIDER_LABELS.bitwarden,
		state: "disconnected",
		connected: false,
	};
	#byName = new Map<string, BitwardenRecord>();
	#lastSyncAt: number | undefined;

	constructor(deps: ProviderDeps) {
		this.#deps = deps;
		this.#runner = deps.runner ?? nodeProcessRunner;
		this.#now = deps.now ?? Date.now;
		this.#timeoutMs = deps.timeoutMs ?? BITWARDEN_TIMEOUT_MS;
		this.#appDataDir = path.resolve(deps.stateDir);
	}

	status(): ProviderStatus {
		return { ...this.#status };
	}

	list(): readonly ProviderItemMeta[] {
		return this.#metas.map(meta => ({
			...meta,
			fields: [...meta.fields],
			...(meta.hosts ? { hosts: [...meta.hosts] } : {}),
		}));
	}

	#metas: ProviderItemMeta[] = [];

	#envWith(extra: Readonly<Record<string, string | undefined>>): Record<string, string> {
		return buildProcessEnv(this.#deps.hostEnv ?? process.env, {
			HOME: this.#appDataDir,
			BITWARDENCLI_APPDATA_DIR: this.#appDataDir,
			BW_NOINTERACTION: "true",
			...extra,
		});
	}

	async #run(
		args: readonly string[],
		extraEnv: Readonly<Record<string, string | undefined>>,
		signal: AbortSignal | undefined,
		action: "config" | "login" | "unlock" | "sync" | "list" | "read" | "login-read" | "logout",
	): Promise<ProcessRunResult> {
		return await this.#runner.run({
			file: this.#deps.bin ?? "bw",
			args,
			env: this.#envWith(extraEnv),
			timeoutMs: this.#timeoutMs,
			maxOutputBytes: BITWARDEN_MAX_OUTPUT_BYTES,
			...(signal ? { signal } : {}),
		});
	}

	async #runChecked(
		args: readonly string[],
		extraEnv: Readonly<Record<string, string | undefined>>,
		signal: AbortSignal | undefined,
		action: "config" | "login" | "unlock" | "sync" | "list" | "read" | "login-read" | "logout",
	): Promise<ProcessRunResult> {
		const result = await this.#run(args, extraEnv, signal, action);
		if (result.errorCode || result.timedOut || result.aborted || result.overflowed || result.code !== 0) {
			throw failureOf(result, action);
		}
		return result;
	}

	#cleanStateDir(): void {
		try {
			fs.rmSync(this.#appDataDir, { recursive: true, force: true });
		} catch {
			// best effort
		}
		try {
			fs.mkdirSync(this.#appDataDir, { recursive: true, mode: 0o700 });
		} catch {
			// CLI reports if its data directory is unusable
		}
	}

	#recordFailure(error: ProviderError): void {
		if (!this.#credentials) return;
		this.#status = {
			...this.#status,
			state: error.failure === "locked" ? "locked" : "error",
			error: error.message,
		};
	}

	async #unlock(signal: AbortSignal | undefined): Promise<string> {
		const credentials = this.#credentials;
		if (!credentials) {
			throw new ProviderError("refused", NOT_CONNECTED_MESSAGE, "bitwarden");
		}
		const result = await this.#runChecked(
			["unlock", "--passwordenv", "BW_PASSWORD", "--raw"],
			{ BW_PASSWORD: credentials.masterPassword },
			signal,
			"unlock",
		);
		const sessionKey = result.stdout.trim();
		if (sessionKey === "") {
			throw new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
		}
		this.#sessionKey = sessionKey;
		return sessionKey;
	}

	/** Run one authenticated command; a locked/expired session unlocks and retries once. */
	async #withSession(
		args: readonly string[],
		signal: AbortSignal | undefined,
		action: "sync" | "list" | "read" | "login-read",
	): Promise<ProcessRunResult> {
		if (!this.#credentials) {
			throw new ProviderError("refused", NOT_CONNECTED_MESSAGE, "bitwarden");
		}
		if (this.#sessionKey === undefined) await this.#unlock(signal);
		for (let attempt = 0; attempt < 2; attempt++) {
			const session = this.#sessionKey;
			if (session === undefined) await this.#unlock(signal);
			const activeSession = this.#sessionKey;
			const result = await this.#run(args, { BW_SESSION: activeSession }, signal, action);
			const failed =
				result.errorCode !== undefined ||
				result.timedOut ||
				result.aborted ||
				result.overflowed ||
				result.code !== 0;
			if (!failed) return result;
			if (attempt === 0 && isLockedResult(result)) {
				this.#sessionKey = undefined;
				try {
					await this.#unlock(signal);
				} catch (error) {
					const providerError =
						error instanceof ProviderError
							? error
							: new ProviderError("locked", BITWARDEN_FAILURE_MESSAGES.locked, "bitwarden");
					this.#sessionKey = undefined;
					this.#recordFailure(providerError);
					throw providerError;
				}
				continue;
			}
			throw failureOf(result, action);
		}
		throw new ProviderError("locked", BITWARDEN_FAILURE_MESSAGES.locked, "bitwarden");
	}

	async connect(credentials: BitwardenCredentials, signal?: AbortSignal): Promise<ProviderStatus> {
		if (credentials?.kind !== "bitwarden" || typeof credentials.server !== "string") {
			throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
		}
		const clientId = typeof credentials.clientId === "string" ? credentials.clientId.trim() : "";
		const clientSecret = typeof credentials.clientSecret === "string" ? credentials.clientSecret.trim() : "";
		const masterPassword = typeof credentials.masterPassword === "string" ? credentials.masterPassword : "";
		if (clientId === "" || clientSecret === "" || masterPassword === "") {
			throw new ProviderError("malformed", BITWARDEN_FAILURE_MESSAGES.malformed, "bitwarden");
		}
		const server = normalizeBitwardenServer(credentials.server);
		const normalized: BitwardenCredentials = {
			kind: "bitwarden",
			server,
			...(typeof credentials.email === "string" && credentials.email.trim() !== ""
				? { email: credentials.email.trim() }
				: {}),
			clientId,
			clientSecret,
			masterPassword,
		};
		this.#status = {
			kind: "bitwarden",
			label: PROVIDER_LABELS.bitwarden,
			state: "connecting",
			connected: false,
		};
		this.#credentials = undefined;
		this.#sessionKey = undefined;
		this.#metas = [];
		this.#byName.clear();
		this.#lastSyncAt = undefined;
		this.#cleanStateDir();
		try {
			await this.#runChecked(["config", "server", server], {}, signal, "config");
			const loginResult = await this.#run(
				["login", "--apikey"],
				{
					BW_CLIENTID: clientId,
					BW_CLIENTSECRET: clientSecret,
					...(normalized.email ? { BW_EMAIL: normalized.email } : {}),
				},
				signal,
				"login",
			);
			const loginFailed =
				loginResult.errorCode !== undefined ||
				loginResult.timedOut ||
				loginResult.aborted ||
				loginResult.overflowed ||
				loginResult.code !== 0;
			if (loginFailed && !ALREADY_LOGGED_IN.test(`${loginResult.stdout}\n${loginResult.stderr}`)) {
				throw failureOf(loginResult, "login");
			}
			this.#credentials = normalized;
			await this.#unlock(signal);
			const host = (() => {
				try {
					return new URL(server).host;
				} catch {
					return server;
				}
			})();
			this.#status = {
				kind: "bitwarden",
				label: PROVIDER_LABELS.bitwarden,
				state: "ready",
				connected: true,
				accountHint: normalized.email ? `${normalized.email} · ${host}` : host,
			};
			return this.status();
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
			this.#credentials = undefined;
			this.#sessionKey = undefined;
			this.#metas = [];
			this.#byName.clear();
			this.#cleanStateDir();
			try {
				fs.rmSync(this.#appDataDir, { recursive: true, force: true });
			} catch {
				// ignore
			}
			this.#status = {
				kind: "bitwarden",
				label: PROVIDER_LABELS.bitwarden,
				state: providerError.failure === "locked" ? "locked" : "error",
				connected: false,
				error: providerError.message,
			};
			throw providerError;
		}
	}

	async #syncIfDue(minIntervalMs: number, signal: AbortSignal | undefined): Promise<void> {
		const now = this.#now();
		if (this.#lastSyncAt !== undefined && now - this.#lastSyncAt < minIntervalMs) return;
		await this.#withSession(["sync"], signal, "sync");
		// A failed sync does not lose the previous metadata snapshot.
		this.#lastSyncAt = now;
	}

	async refresh(signal?: AbortSignal): Promise<ProviderStatus> {
		if (!this.#credentials) return this.status();
		try {
			await this.#syncIfDue(BITWARDEN_LIST_SYNC_INTERVAL_MS, signal);
			const result = await this.#withSession(["list", "items"], signal, "list");
			const parsed = parseJson(result.stdout);
			if (!Array.isArray(parsed)) {
				throw new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
			}
			const rawItems: Array<{
				id: string;
				title: string;
				kind: "secret" | "login";
				fields: string[];
				login?: { site?: string; hosts?: string[]; username?: string; hasTotp?: boolean };
			}> = [];
			for (const item of parsed) {
				if (!isRecord(item)) continue;
				if (item.deletedDate !== undefined && item.deletedDate !== null && item.deletedDate !== false) continue;
				const id = asString(item.id);
				if (!id) continue;
				const title = (asString(item.title) ?? asString(item.name) ?? id).trim() || id;
				const type = typeof item.type === "number" ? item.type : undefined;
				const login = isRecord(item.login) ? item.login : undefined;
				if (login !== undefined && (type === undefined || type === 1)) {
					const uris = Array.isArray(login.uris)
						? login.uris.flatMap(entry => {
								if (typeof entry === "string") return [entry];
								if (isRecord(entry)) {
									const uri = asString(entry.uri) ?? asString(entry.url);
									return uri ? [uri] : [];
								}
								return [];
							})
						: [];
					const location = providerLoginLocationFromUrls(uris);
					rawItems.push({
						id,
						title,
						kind: "login",
						fields: [],
						login: {
							...(location ? { site: location.site, hosts: [...location.hosts] } : {}),
							username: (asString(login.username) ?? "").trim(),
							hasTotp: typeof login.totp === "string" && login.totp.trim() !== "",
						},
					});
					continue;
				}
				if (type === 2 || isRecord(item.secureNote)) {
					const fields: string[] = [];
					if (Array.isArray(item.fields)) {
						for (const field of item.fields) {
							if (!isRecord(field)) continue;
							const fieldName = (asString(field.name) ?? "").trim();
							const fieldValue = asString(field.value) ?? "";
							if (fieldName !== "" && fieldValue !== "" && !fields.includes(fieldName)) fields.push(fieldName);
						}
					}
					fields.sort((left, right) => left.localeCompare(right));
					rawItems.push({ id, title, kind: "secret", fields });
				}
			}
			rawItems.sort((left, right) => left.id.localeCompare(right.id));
			const usedNames = new Set<string>();
			const metas: ProviderItemMeta[] = [];
			for (const item of rawItems) {
				let name = item.title;
				if (usedNames.has(name)) {
					name = `${item.title} #${item.id.slice(0, 6)}`;
					let suffix = 2;
					while (usedNames.has(name)) name = `${item.title} #${item.id.slice(0, 6)}-${suffix++}`;
				}
				usedNames.add(name);
				const meta: ProviderItemMeta =
					item.kind === "login"
						? {
								id: item.id,
								name,
								title: item.title,
								kind: "login",
								fields: [],
								readable: true,
								...(item.login?.site ? { site: item.login.site } : {}),
								...(item.login?.hosts ? { hosts: item.login.hosts } : {}),
								exactHost: false,
								username: item.login?.username ?? "",
								hasTotp: item.login?.hasTotp === true,
							}
						: {
								id: item.id,
								name,
								title: item.title,
								kind: "secret",
								fields: item.fields,
								readable: true,
							};
				metas.push(meta);
			}
			this.#metas = metas;
			this.#byName = new Map(
				metas.map(meta => [meta.name, { id: meta.id, name: meta.name, title: meta.title, kind: meta.kind }]),
			);
			this.#status = {
				kind: "bitwarden",
				label: PROVIDER_LABELS.bitwarden,
				state: "ready",
				connected: true,
				...(this.#status.accountHint ? { accountHint: this.#status.accountHint } : {}),
				lastSyncAt: this.#now(),
				itemCount: metas.length,
			};
			return this.status();
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
			this.#recordFailure(providerError);
			return this.status();
		}
	}

	async #getItem(
		id: string,
		signal: AbortSignal | undefined,
		action: "read" | "login-read",
	): Promise<Record<string, unknown>> {
		await this.#syncIfDue(BITWARDEN_READ_SYNC_INTERVAL_MS, signal);
		const result = await this.#withSession(["get", "item", id], signal, action);
		const parsed = parseJson(result.stdout);
		if (!isRecord(parsed)) {
			throw new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
		}
		return parsed;
	}

	async read(name: string, field?: string, signal?: AbortSignal): Promise<string> {
		if (!this.#credentials) {
			throw new ProviderError("refused", NOT_CONNECTED_MESSAGE, "bitwarden");
		}
		const record = this.#byName.get(name);
		if (!record) {
			throw new ProviderError("not-found", BITWARDEN_FAILURE_MESSAGES["not-found"], "bitwarden");
		}
		if (record.kind !== "secret") {
			throw new ProviderError("not-found", NOT_A_SECRET_MESSAGE, "bitwarden");
		}
		try {
			const item = await this.#getItem(record.id, signal, "read");
			const fieldName = field?.trim() ?? "";
			let value: string | undefined;
			if (fieldName === "") {
				value = asString(item.notes);
			} else if (Array.isArray(item.fields)) {
				for (const rawField of item.fields) {
					if (!isRecord(rawField)) continue;
					const label = (asString(rawField.name) ?? "").trim();
					if (label === fieldName) {
						value = asString(rawField.value);
						break;
					}
				}
			}
			if (value === undefined || value === "") {
				throw new ProviderError("not-found", BITWARDEN_FAILURE_MESSAGES["not-found"], "bitwarden");
			}
			if (this.#status.connected) {
				this.#status = {
					...this.#status,
					state: "ready",
					...(this.#status.error ? { error: undefined } : {}),
				};
			}
			return value;
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
			if (providerError.failure !== "not-found" && providerError.failure !== "cancelled") {
				this.#recordFailure(providerError);
			}
			throw providerError;
		}
	}

	async readLogin(name: string, signal?: AbortSignal): Promise<ProviderLoginMaterial> {
		if (!this.#credentials) {
			throw new ProviderError("refused", NOT_CONNECTED_MESSAGE, "bitwarden");
		}
		const record = this.#byName.get(name);
		if (record?.kind !== "login") {
			throw new ProviderError("not-found", NOT_A_LOGIN_MESSAGE, "bitwarden");
		}
		try {
			const item = await this.#getItem(record.id, signal, "login-read");
			const login = isRecord(item.login) ? item.login : undefined;
			if (!login) throw new ProviderError("unreadable", NOT_A_LOGIN_MESSAGE, "bitwarden");
			const username = (asString(login.username) ?? "").trim();
			const password = asString(login.password) ?? "";
			if (password === "") throw new ProviderError("unreadable", NOT_A_LOGIN_MESSAGE, "bitwarden");
			const totpRaw = asString(login.totp) ?? "";
			const code = codeFromTotp(totpRaw, this.#now);
			if (this.#status.connected) {
				this.#status = {
					...this.#status,
					state: "ready",
					...(this.#status.error ? { error: undefined } : {}),
				};
			}
			return { username, password, ...(code !== undefined ? { totp: code } : {}) };
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", BITWARDEN_FAILURE_MESSAGES.unreadable, "bitwarden");
			if (providerError.failure !== "not-found" && providerError.failure !== "cancelled") {
				this.#recordFailure(providerError);
			}
			throw providerError;
		}
	}

	async disconnect(): Promise<void> {
		const hadCredentials = this.#credentials !== undefined;
		try {
			if (hadCredentials) {
				await this.#runner.run({
					file: this.#deps.bin ?? "bw",
					args: ["logout"],
					env: this.#envWith(this.#sessionKey ? { BW_SESSION: this.#sessionKey } : {}),
					timeoutMs: this.#timeoutMs,
					maxOutputBytes: BITWARDEN_MAX_OUTPUT_BYTES,
				});
			}
		} catch {
			// Best effort: local state is still cleared below.
		}
		this.#credentials = undefined;
		this.#sessionKey = undefined;
		this.#metas = [];
		this.#byName.clear();
		this.#lastSyncAt = undefined;
		try {
			fs.rmSync(this.#appDataDir, { recursive: true, force: true });
		} catch {
			// ignore
		}
		this.#status = {
			kind: "bitwarden",
			label: PROVIDER_LABELS.bitwarden,
			state: "disconnected",
			connected: false,
		};
	}

	dispose(): void {
		this.#credentials = undefined;
		this.#sessionKey = undefined;
		this.#metas = [];
		this.#byName.clear();
		this.#lastSyncAt = undefined;
		this.#status = {
			kind: "bitwarden",
			label: PROVIDER_LABELS.bitwarden,
			state: "disconnected",
			connected: false,
		};
	}
}

export function createBitwardenProvider(deps: ProviderDeps): BitwardenProvider {
	return new BitwardenProvider(deps);
}

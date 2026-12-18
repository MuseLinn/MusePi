/**
 * 1Password adapter using the `op` CLI with a service account token.
 *
 * The token only travels in the child environment (`OP_SERVICE_ACCOUNT_TOKEN`),
 * never in argv, logs, or errors. Listing reads metadata only; values are read
 * on demand with `op --cache=false read --no-newline op://…`. Values are never
 * cached or written to disk.
 */

import * as fs from "node:fs";
import { parseTotpKey, totpCode } from "../totp";
import { providerLoginLocationFromUrls } from "./login-meta";
import { buildProcessEnv, nodeProcessRunner, type ProcessRunner, type ProcessRunResult } from "./process-runner";
import {
	type CredentialProvider,
	type OnepasswordCredentials,
	PROVIDER_LABELS,
	type ProviderDeps,
	ProviderError,
	type ProviderItemMeta,
	type ProviderLoginMaterial,
	type ProviderStatus,
	type ProviderVaultMeta,
} from "./types";

export const ONEPASSWORD_REFRESH_TTL_MS = 10 * 60_000;
export const ONEPASSWORD_TIMEOUT_MS = 45_000;
export const ONEPASSWORD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export const ONEPASSWORD_FAILURE_MESSAGES = {
	refused:
		"1Password did not accept the service account token. Create a new service account token in 1Password and connect again.",
	unavailable: "1Password CLI (op) was not found. Install the 1Password CLI and connect again.",
	timeout: "1Password did not answer in time. Try again.",
	"rate-limited": "1Password is limiting requests right now. Try again in a few minutes.",
	"cant-connect": "Could not reach 1Password. Check the internet connection and try again.",
	unreadable: "1Password could not be read. Try again, or connect again with a new service account token.",
	malformed:
		"That is not a whole 1Password service account token. Copy the whole token (it starts with ops_) from 1Password.",
	"not-found": "1Password does not have that item or field anymore. Refresh the provider and try again.",
	cancelled: "The 1Password request was cancelled.",
	locked: "1Password requires attention in 1Password. Try again.",
} as const;

const OP_NO_VAULTS_MESSAGE =
	"1Password accepted this token, but it cannot read any vault. Give the service account access to a vault and connect again.";
const OP_NO_LOGIN_MESSAGE = "That 1Password item is not a login with a password.";
const OP_NO_STORED_MESSAGE = "1Password is not connected. Connect it in Settings → Vault first.";

/** Field label `op read` uses for the main value of each item category. */
const MAIN_FIELD_BY_CATEGORY: Readonly<Record<string, string>> = {
	API_CREDENTIAL: "credential",
	API_CREDENTIALS: "credential",
	PASSWORD: "password",
	DATABASE: "password",
	SERVER: "password",
	WIRELESS_ROUTER: "password",
	SECURE_NOTE: "notesPlain",
	SSH_KEY: "private key",
	SOFTWARE_LICENSE: "license key",
};

interface OnePasswordRecord {
	meta: ProviderItemMeta;
	vaultId: string;
	itemId: string;
	category: string;
	mainField: string;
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

function opUrls(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const urls: string[] = [];
	for (const entry of value) {
		if (typeof entry === "string") {
			urls.push(entry);
		} else if (isRecord(entry)) {
			const href = asString(entry.href) ?? asString(entry.url);
			if (href !== undefined) urls.push(href);
		}
	}
	return urls;
}

function failureOf(result: ProcessRunResult, action: "list" | "read" | "login"): ProviderError {
	if (result.errorCode === "ENOENT") {
		return new ProviderError("unavailable", ONEPASSWORD_FAILURE_MESSAGES.unavailable, "onepassword");
	}
	if (result.timedOut) {
		return new ProviderError("timeout", ONEPASSWORD_FAILURE_MESSAGES.timeout, "onepassword");
	}
	if (result.aborted) {
		return new ProviderError("cancelled", ONEPASSWORD_FAILURE_MESSAGES.cancelled, "onepassword");
	}
	if (result.overflowed) {
		return new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
	}
	const detail = `${result.stderr}\n${result.stdout}`.toLowerCase();
	if (/rate.?limit|too many requests|\b429\b/u.test(detail)) {
		return new ProviderError("rate-limited", ONEPASSWORD_FAILURE_MESSAGES["rate-limited"], "onepassword");
	}
	if (/unauthori[sz]ed|forbidden|invalid.*token|service account token|\b401\b|\b403\b|not signed in/u.test(detail)) {
		return new ProviderError("refused", ONEPASSWORD_FAILURE_MESSAGES.refused, "onepassword");
	}
	if (/enotfound|econn(refused|reset)|network|timed out|timeout|dns|socket hang up/u.test(detail)) {
		return new ProviderError("cant-connect", ONEPASSWORD_FAILURE_MESSAGES["cant-connect"], "onepassword");
	}
	if (action === "read" && /not found|does not exist|no item|no field|isn't an item|unknown item/u.test(detail)) {
		return new ProviderError("not-found", ONEPASSWORD_FAILURE_MESSAGES["not-found"], "onepassword");
	}
	if (/not found|command not found|no such file/u.test(detail)) {
		return new ProviderError("unavailable", ONEPASSWORD_FAILURE_MESSAGES.unavailable, "onepassword");
	}
	return new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
}

function codeFromOtp(raw: string, now: () => number): string | undefined {
	const trimmed = raw.trim();
	if (trimmed === "") return undefined;
	try {
		return totpCode(parseTotpKey(trimmed), now());
	} catch {
		return /^\d{6,8}$/u.test(trimmed) ? trimmed : undefined;
	}
}

export class OnePasswordProvider implements CredentialProvider {
	readonly kind = "onepassword" as const;
	readonly #deps: ProviderDeps;
	readonly #runner: ProcessRunner;
	readonly #now: () => number;
	readonly #timeoutMs: number;
	#credentials: OnepasswordCredentials | undefined;
	#status: ProviderStatus = {
		kind: "onepassword",
		label: PROVIDER_LABELS.onepassword,
		state: "disconnected",
		connected: false,
	};
	#records: OnePasswordRecord[] = [];
	#byName = new Map<string, OnePasswordRecord>();
	#vaults: ProviderVaultMeta[] = [];

	constructor(deps: ProviderDeps) {
		this.#deps = deps;
		this.#runner = deps.runner ?? nodeProcessRunner;
		this.#now = deps.now ?? Date.now;
		this.#timeoutMs = deps.timeoutMs ?? ONEPASSWORD_TIMEOUT_MS;
	}

	status(): ProviderStatus {
		return { ...this.#status, ...(this.#status.vaults ? { vaults: this.#status.vaults.map(v => ({ ...v })) } : {}) };
	}

	list(): readonly ProviderItemMeta[] {
		return this.#records.map(record => record.meta);
	}

	#env(token: string): Record<string, string> {
		return buildProcessEnv(this.#deps.hostEnv ?? process.env, {
			OP_SERVICE_ACCOUNT_TOKEN: token,
			HOME: this.#deps.stateDir,
		});
	}

	#ensureStateDir(): void {
		try {
			fs.mkdirSync(this.#deps.stateDir, { recursive: true, mode: 0o700 });
		} catch {
			// The CLI may still work without a writable cache dir; let it report.
		}
	}

	async #run(
		args: readonly string[],
		token: string,
		signal: AbortSignal | undefined,
		action: "list" | "read" | "login",
	): Promise<ProcessRunResult> {
		this.#ensureStateDir();
		const result = await this.#runner.run({
			file: this.#deps.bin ?? "op",
			args,
			env: this.#env(token),
			timeoutMs: this.#timeoutMs,
			maxOutputBytes: ONEPASSWORD_MAX_OUTPUT_BYTES,
			...(signal ? { signal } : {}),
		});
		if (result.errorCode || result.timedOut || result.aborted || result.overflowed || result.code !== 0) {
			throw failureOf(result, action);
		}
		return result;
	}

	#fail(error: ProviderError): void {
		this.#status = {
			...this.#status,
			state: error.failure === "cancelled" ? this.#status.state : "error",
			error: error.message,
		};
	}

	async connect(credentials: OnepasswordCredentials, signal?: AbortSignal): Promise<ProviderStatus> {
		if (credentials?.kind !== "onepassword" || typeof credentials.token !== "string") {
			throw new ProviderError("malformed", ONEPASSWORD_FAILURE_MESSAGES.malformed, "onepassword");
		}
		const token = credentials.token.trim();
		if (!token.startsWith("ops_") || token.length < 10) {
			throw new ProviderError("malformed", ONEPASSWORD_FAILURE_MESSAGES.malformed, "onepassword");
		}
		this.#status = {
			kind: "onepassword",
			label: PROVIDER_LABELS.onepassword,
			state: "connecting",
			connected: this.#status.connected,
			...(this.#status.error ? { error: this.#status.error } : {}),
		};
		try {
			const result = await this.#run(["vault", "list", "--format=json"], token, signal, "list");
			const parsed = parseJson(result.stdout);
			if (!Array.isArray(parsed)) {
				throw new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			}
			const vaults: ProviderVaultMeta[] = [];
			for (const item of parsed) {
				if (!isRecord(item)) continue;
				const id = asString(item.id);
				const name = asString(item.name) ?? asString(item.title) ?? id;
				if (id && name) vaults.push({ id, label: name });
			}
			if (vaults.length === 0) {
				throw new ProviderError("refused", OP_NO_VAULTS_MESSAGE, "onepassword");
			}
			this.#credentials = { kind: "onepassword", token };
			this.#vaults = vaults;
			this.#records = [];
			this.#byName.clear();
			this.#status = {
				kind: "onepassword",
				label: PROVIDER_LABELS.onepassword,
				state: "ready",
				connected: true,
				vaults: vaults.map(v => ({ ...v })),
			};
			return this.status();
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			this.#credentials = undefined;
			this.#records = [];
			this.#byName.clear();
			this.#status = {
				kind: "onepassword",
				label: PROVIDER_LABELS.onepassword,
				state: "error",
				connected: false,
				error: providerError.message,
			};
			throw providerError;
		}
	}

	async refresh(signal?: AbortSignal): Promise<ProviderStatus> {
		const token = this.#credentials?.token;
		if (!token) return this.status();
		try {
			const result = await this.#run(["item", "list", "--format=json"], token, signal, "list");
			const parsed = parseJson(result.stdout);
			if (!Array.isArray(parsed)) {
				throw new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			}
			const vaultLabels = new Map(this.#vaults.map(vault => [vault.id, vault.label]));
			const rawItems: Array<{
				id: string;
				title: string;
				vaultId: string;
				vaultLabel: string;
				category: string;
				urls: string[];
				username: string;
			}> = [];
			for (const item of parsed) {
				if (!isRecord(item)) continue;
				const id = asString(item.id);
				if (!id) continue;
				const title = (asString(item.title) ?? asString(item.name) ?? id).trim() || id;
				const vault = isRecord(item.vault) ? item.vault : undefined;
				const vaultId = (vault ? asString(vault.id) : undefined) ?? "";
				const vaultLabel =
					(vault ? (asString(vault.name) ?? asString(vault.title)) : undefined) ??
					vaultLabels.get(vaultId) ??
					(vaultId || "1Password");
				const category = (asString(item.category) ?? "").toUpperCase();
				rawItems.push({
					id,
					title,
					vaultId,
					vaultLabel,
					category,
					urls: opUrls(item.urls),
					username: (asString(item.additional_information) ?? "").trim(),
				});
			}
			rawItems.sort((left, right) => left.id.localeCompare(right.id));
			const usedNames = new Set<string>();
			const records: OnePasswordRecord[] = [];
			for (const item of rawItems) {
				let name = item.title;
				if (usedNames.has(name)) {
					name = `${item.title} #${item.id.slice(0, 6)}`;
					let suffix = 2;
					while (usedNames.has(name)) name = `${item.title} #${item.id.slice(0, 6)}-${suffix++}`;
				}
				usedNames.add(name);
				const isLogin = item.category === "LOGIN";
				const location = isLogin ? providerLoginLocationFromUrls(item.urls) : undefined;
				const mainField = isLogin ? "password" : (MAIN_FIELD_BY_CATEGORY[item.category] ?? "password");
				const meta: ProviderItemMeta = {
					id: item.id,
					name,
					title: item.title,
					kind: isLogin ? "login" : "secret",
					fields: [],
					vault: item.vaultLabel,
					readable: true,
					...(isLogin
						? {
								...(location ? { site: location.site, hosts: [...location.hosts] } : {}),
								exactHost: false,
								username: item.username,
								hasTotp: false,
							}
						: {}),
				};
				records.push({
					meta,
					vaultId: item.vaultId,
					itemId: item.id,
					category: item.category,
					mainField,
				});
			}
			this.#records = records;
			this.#byName = new Map(records.map(record => [record.meta.name, record]));
			const counts = new Map<string, number>();
			for (const record of records) {
				const label = record.meta.vault ?? "";
				if (label !== "") counts.set(label, (counts.get(label) ?? 0) + 1);
			}
			const now = this.#now();
			this.#status = {
				kind: "onepassword",
				label: PROVIDER_LABELS.onepassword,
				state: "ready",
				connected: true,
				lastSyncAt: now,
				itemCount: records.length,
				vaults: this.#vaults.map(vault => ({
					...vault,
					...(counts.has(vault.label) ? { count: counts.get(vault.label) ?? 0 } : {}),
				})),
			};
			return this.status();
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			this.#fail(providerError);
			return this.status();
		}
	}

	async read(name: string, field?: string, signal?: AbortSignal): Promise<string> {
		const token = this.#credentials?.token;
		if (!token) {
			throw new ProviderError("refused", OP_NO_STORED_MESSAGE, "onepassword");
		}
		const record = this.#byName.get(name);
		if (!record) {
			throw new ProviderError("not-found", ONEPASSWORD_FAILURE_MESSAGES["not-found"], "onepassword");
		}
		const fieldName = field !== undefined && field !== "" ? field : record.mainField;
		if (fieldName === "" || /[/?#\r\n\0]/u.test(fieldName)) {
			throw new ProviderError("malformed", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
		}
		const ref = `op://${record.vaultId}/${record.itemId}/${fieldName}`;
		try {
			const result = await this.#run(["--cache=false", "read", "--no-newline", ref], token, signal, "read");
			if (result.stdout === "") {
				throw new ProviderError("not-found", ONEPASSWORD_FAILURE_MESSAGES["not-found"], "onepassword");
			}
			if (this.#status.connected) {
				this.#status = { ...this.#status, state: "ready", ...(this.#status.error ? { error: undefined } : {}) };
			}
			return result.stdout;
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			if (providerError.failure !== "not-found" && providerError.failure !== "cancelled") this.#fail(providerError);
			throw providerError;
		}
	}

	async readLogin(name: string, signal?: AbortSignal): Promise<ProviderLoginMaterial> {
		const token = this.#credentials?.token;
		if (!token) {
			throw new ProviderError("refused", OP_NO_STORED_MESSAGE, "onepassword");
		}
		const record = this.#byName.get(name);
		if (record?.meta.kind !== "login") {
			throw new ProviderError("not-found", OP_NO_LOGIN_MESSAGE, "onepassword");
		}
		try {
			const result = await this.#run(
				["item", "get", record.itemId, "--format=json", "--reveal"],
				token,
				signal,
				"login",
			);
			const parsed = parseJson(result.stdout);
			if (!isRecord(parsed) || !Array.isArray(parsed.fields)) {
				throw new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			}
			let username = record.meta.username ?? "";
			let password = "";
			let otpRaw = "";
			let hasOtpField = false;
			for (const rawField of parsed.fields) {
				if (!isRecord(rawField)) continue;
				const value = asString(rawField.value) ?? "";
				const purpose = (asString(rawField.purpose) ?? "").toUpperCase();
				const id = (asString(rawField.id) ?? "").toLowerCase();
				const type = (asString(rawField.type) ?? "").toUpperCase();
				const label = (asString(rawField.label) ?? "").toLowerCase();
				if (purpose === "USERNAME" || id === "username" || label === "username") {
					if (value !== "") username = value;
				} else if (purpose === "PASSWORD" || id === "password" || (type === "CONCEALED" && /pass/u.test(label))) {
					if (value !== "") password = value;
				} else if (type === "OTP" || type === "TOTP" || purpose === "TOTP" || /one.?time|totp/u.test(label)) {
					hasOtpField = true;
					if (value !== "") otpRaw = value;
				}
			}
			if (password === "") {
				throw new ProviderError("unreadable", OP_NO_LOGIN_MESSAGE, "onepassword");
			}
			let code = codeFromOtp(otpRaw, this.#now);
			if (code === undefined && hasOtpField) {
				try {
					const otpResult = await this.#run(["item", "get", record.itemId, "--otp"], token, signal, "login");
					const otpText = otpResult.stdout.trim();
					if (otpText !== "")
						code = codeFromOtp(otpText, this.#now) ?? (/^\d{6,8}$/u.test(otpText) ? otpText : undefined);
				} catch {
					// No current code is still a usable password login.
				}
			}
			if (this.#status.connected) {
				this.#status = { ...this.#status, state: "ready", ...(this.#status.error ? { error: undefined } : {}) };
			}
			return { username, password, ...(code !== undefined ? { totp: code } : {}) };
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", ONEPASSWORD_FAILURE_MESSAGES.unreadable, "onepassword");
			if (providerError.failure !== "not-found" && providerError.failure !== "cancelled") this.#fail(providerError);
			throw providerError;
		}
	}

	async disconnect(): Promise<void> {
		this.#credentials = undefined;
		this.#records = [];
		this.#byName.clear();
		this.#vaults = [];
		this.#status = {
			kind: "onepassword",
			label: PROVIDER_LABELS.onepassword,
			state: "disconnected",
			connected: false,
		};
	}

	dispose(): void {
		this.#credentials = undefined;
		this.#records = [];
		this.#byName.clear();
		this.#vaults = [];
		this.#status = {
			kind: "onepassword",
			label: PROVIDER_LABELS.onepassword,
			state: "disconnected",
			connected: false,
		};
	}
}

export function createOnepasswordProvider(deps: ProviderDeps): OnePasswordProvider {
	return new OnePasswordProvider(deps);
}

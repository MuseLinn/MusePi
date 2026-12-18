/**
 * Shared contract for external credential providers (W507 phase A).
 *
 * Providers are read-only sources: a provider lists metadata and reads one
 * value (or one login material) on demand. Values are never cached or written
 * to disk by this module. The daemon integrates the contracts in W507-2.
 */

import type { ProcessRunner } from "./process-runner";

export const PROVIDER_KINDS = ["onepassword", "bitwarden", "bitwarden-secrets"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const PROVIDER_LABELS: Readonly<Record<ProviderKind, string>> = {
	onepassword: "1Password",
	bitwarden: "Bitwarden",
	"bitwarden-secrets": "Bitwarden Secrets Manager",
};

/** Fixed failure classes: user-facing errors never carry provider stderr. */
export type ProviderFailure =
	| "refused"
	| "locked"
	| "rate-limited"
	| "cant-connect"
	| "unavailable"
	| "not-found"
	| "unreadable"
	| "timeout"
	| "cancelled"
	| "malformed";

export class ProviderError extends Error {
	readonly failure: ProviderFailure;
	readonly provider?: ProviderKind;

	constructor(failure: ProviderFailure, message: string, provider?: ProviderKind) {
		super(message);
		this.name = "ProviderError";
		this.failure = failure;
		this.provider = provider;
	}
}

/** Local equivalent of W501's wire `SecretBots`; W507-2 replaces this import. */
export type SecretBots = "all" | string[];
const MAX_SECRET_BOTS = 100;

/** Validate a caller-supplied bot grant (strict; throws on bad shape). */
export function validateSecretBots(value: unknown): SecretBots {
	if (value === "all") return "all";
	if (!Array.isArray(value)) throw new Error('bots must be "all" or a non-empty list of bot ids');
	const ids: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") throw new Error("every bot id must be a string");
		const id = item.trim();
		if (id === "") throw new Error("bot ids must not be empty");
		if (id.length > 200) throw new Error("bot id is too long");
		if (!ids.includes(id)) ids.push(id);
		if (ids.length > MAX_SECRET_BOTS) throw new Error(`at most ${MAX_SECRET_BOTS} bot ids are allowed`);
	}
	if (ids.length === 0) throw new Error("bots must not be an empty list");
	return ids;
}

/** Read a stored grant tolerantly: missing is `"all"`, malformed narrows to nobody. */
export function parseStoredSecretBots(value: unknown): SecretBots {
	if (value === undefined || value === null) return "all";
	if (value === "all") return "all";
	if (!Array.isArray(value)) return [];
	const ids: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const id = item.trim();
		if (id !== "" && !ids.includes(id)) ids.push(id);
	}
	return ids.slice(0, MAX_SECRET_BOTS);
}

/** W501 contract: `"all"` covers every session; a non-bot session is always covered. */
export function secretBotIncludes(bots: SecretBots, botId?: string): boolean {
	if (bots === "all") return true;
	if (botId === undefined || botId === "") return true;
	return bots.includes(botId);
}

export type ProviderState = "disconnected" | "connecting" | "ready" | "locked" | "error";

export interface ProviderVaultMeta {
	readonly id: string;
	readonly label: string;
	readonly count?: number;
}

export interface ProviderStatus {
	readonly kind: ProviderKind;
	readonly label: string;
	readonly state: ProviderState;
	readonly connected: boolean;
	readonly error?: string;
	readonly accountHint?: string;
	readonly lastSyncAt?: number;
	readonly itemCount?: number;
	readonly vaults?: readonly ProviderVaultMeta[];
}

export interface ProviderItemMeta {
	/** Stable provider item id (grant key). */
	readonly id: string;
	/** Unique name inside this provider connection, used by on-demand reads. */
	readonly name: string;
	readonly title: string;
	readonly kind: "secret" | "login";
	/** Extra custom field labels; the main value is field `undefined`. */
	readonly fields: readonly string[];
	/** Vault label when the provider groups items into vaults. */
	readonly vault?: string;
	/** False when the last refresh could not read this item. */
	readonly readable: boolean;
	readonly site?: string;
	readonly hosts?: readonly string[];
	readonly exactHost?: boolean;
	readonly username?: string;
	readonly hasTotp?: boolean;
}

/** Login material for fill_login; `totp` is a current one-time code, never a key. */
export interface ProviderLoginMaterial {
	readonly username: string;
	readonly password: string;
	readonly totp?: string;
}

export interface OnepasswordCredentials {
	readonly kind: "onepassword";
	readonly token: string;
}

export interface BitwardenCredentials {
	readonly kind: "bitwarden";
	readonly server: string;
	readonly email?: string;
	readonly clientId: string;
	readonly clientSecret: string;
	readonly masterPassword: string;
}

export interface BitwardenSecretsCredentials {
	readonly kind: "bitwarden-secrets";
	readonly server?: string;
	readonly accessToken: string;
}

export type ProviderCredentials = OnepasswordCredentials | BitwardenCredentials | BitwardenSecretsCredentials;

export interface ProviderFetchInit {
	readonly method: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: string;
	readonly signal: AbortSignal;
	readonly redirect: "error";
}

export interface ProviderFetchResponse {
	readonly status: number;
	text(): Promise<string>;
}

export type ProviderFetch = (url: string, init: ProviderFetchInit) => Promise<ProviderFetchResponse>;

/** Dependencies injected into adapter factories (tests replace runner/fetch/now). */
export interface ProviderDeps {
	readonly runner?: ProcessRunner;
	readonly fetch?: ProviderFetch;
	readonly now?: () => number;
	/** Per-provider state directory (e.g. Bitwarden CLI's isolated app data). */
	readonly stateDir: string;
	/** Executable override; defaults to `op` / `bw`. */
	readonly bin?: string;
	readonly hostEnv?: NodeJS.ProcessEnv;
	/** Test override; defaults are adapter constants (op 45s, bw 60s, BWS 20s). */
	readonly timeoutMs?: number;
}

/**
 * Stable minimal interface every provider adapter implements.
 *
 * `status()` and `list()` are synchronous reads of in-memory state. Everything
 * that can touch the network, a child process, or disk is asynchronous and
 * accepts an AbortSignal; adapters also enforce their own timeout.
 */
export interface CredentialProvider {
	readonly kind: ProviderKind;
	status(): ProviderStatus;
	list(): readonly ProviderItemMeta[];
	refresh(signal?: AbortSignal): Promise<ProviderStatus>;
	read(name: string, field?: string, signal?: AbortSignal): Promise<string>;
	readLogin(name: string, signal?: AbortSignal): Promise<ProviderLoginMaterial>;
	connect(credentials: ProviderCredentials, signal?: AbortSignal): Promise<ProviderStatus>;
	disconnect(): Promise<void>;
	dispose(): void;
}

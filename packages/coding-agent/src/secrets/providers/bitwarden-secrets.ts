/**
 * Bitwarden Secrets Manager adapter: a machine-account access token and the
 * in-house HTTP client (`bitwarden-secrets-api.ts`). Only secret names are
 * cached; a value is fetched by id when used and is never stored or cached.
 */

import {
	BWS_TIMEOUT_MS,
	BwsApiError,
	type BwsFailure,
	type BwsSecretName,
	type BwsServer,
	defaultBwsFetch,
	parseAccessToken,
	SecretsManagerClient,
	secretsServer,
} from "./bitwarden-secrets-api";
import {
	type BitwardenSecretsCredentials,
	type CredentialProvider,
	PROVIDER_LABELS,
	type ProviderDeps,
	ProviderError,
	type ProviderItemMeta,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "./types";

export const BITWARDEN_SECRETS_REFRESH_TTL_MS = 10 * 60_000;
export const BITWARDEN_SECRETS_TIMEOUT_MS = BWS_TIMEOUT_MS;

export const BITWARDEN_SECRETS_FAILURE_MESSAGES = {
	refused:
		"Bitwarden did not accept the access token. Make a new machine-account access token in Secrets Manager and connect again.",
	"rate-limited": "Bitwarden is limiting requests right now. Try again in a few minutes.",
	"cant-connect": "Could not reach Bitwarden Secrets Manager. Check the server address and the internet connection.",
	unreadable: "Bitwarden Secrets Manager could not be read. Try again, or reconnect with a new access token.",
	malformed:
		"That is not a whole Bitwarden Secrets Manager access token. Copy the whole access token from Secrets Manager and try again.",
	timeout: "Bitwarden Secrets Manager did not answer in time. Try again.",
	cancelled: "The Bitwarden Secrets Manager request was cancelled.",
	"not-found": "Bitwarden Secrets Manager does not have that secret anymore. Refresh the provider and try again.",
	locked: "Bitwarden Secrets Manager requires attention. Try again.",
} as const;

const NOT_CONNECTED_MESSAGE = "Bitwarden Secrets Manager is not connected. Connect it in Settings → Vault first.";
const NO_FIELD_MESSAGE = "Bitwarden Secrets Manager secrets have one value and no fields.";
const NO_LOGIN_MESSAGE = "Bitwarden Secrets Manager only provides secrets, not website logins.";

function providerErrorFor(error: unknown): ProviderError {
	if (error instanceof ProviderError) return error;
	if (error instanceof BwsApiError) {
		const failure: BwsFailure = error.failure;
		return new ProviderError(failure, BITWARDEN_SECRETS_FAILURE_MESSAGES[failure], "bitwarden-secrets");
	}
	return new ProviderError("unreadable", BITWARDEN_SECRETS_FAILURE_MESSAGES.unreadable, "bitwarden-secrets");
}

interface BwsRecord {
	readonly id: string;
	readonly name: string;
	readonly title: string;
}

export class BitwardenSecretsProvider implements CredentialProvider {
	readonly kind = "bitwarden-secrets" as const;
	readonly #fetch: ProviderDeps["fetch"];
	readonly #now: () => number;
	readonly #timeoutMs: number;
	#client: SecretsManagerClient | undefined;
	#server: BwsServer | undefined;
	#status: ProviderStatus = {
		kind: "bitwarden-secrets",
		label: PROVIDER_LABELS["bitwarden-secrets"],
		state: "disconnected",
		connected: false,
	};
	#metas: ProviderItemMeta[] = [];
	#byName = new Map<string, BwsRecord>();

	constructor(deps: ProviderDeps) {
		this.#fetch = deps.fetch ?? defaultBwsFetch;
		this.#now = deps.now ?? Date.now;
		this.#timeoutMs = deps.timeoutMs ?? BITWARDEN_SECRETS_TIMEOUT_MS;
	}

	status(): ProviderStatus {
		return { ...this.#status };
	}

	list(): readonly ProviderItemMeta[] {
		return this.#metas.map(meta => ({ ...meta, fields: [...meta.fields] }));
	}

	#buildCatalog(secrets: readonly BwsSecretName[]): void {
		const sorted = [...secrets].sort((left, right) => left.id.localeCompare(right.id));
		const usedNames = new Set<string>();
		const metas: ProviderItemMeta[] = [];
		for (const secret of sorted) {
			const title = secret.name.trim() || secret.id;
			let name = title;
			if (usedNames.has(name)) {
				name = `${title} #${secret.id.slice(0, 6)}`;
				let suffix = 2;
				while (usedNames.has(name)) name = `${title} #${secret.id.slice(0, 6)}-${suffix++}`;
			}
			usedNames.add(name);
			metas.push({ id: secret.id, name, title, kind: "secret", fields: [], readable: true });
		}
		this.#metas = metas;
		this.#byName = new Map(metas.map(meta => [meta.name, { id: meta.id, name: meta.name, title: meta.title }]));
	}

	#accountHint(server: BwsServer): string {
		try {
			return new URL(server.api).host;
		} catch {
			return "Bitwarden Secrets Manager";
		}
	}

	async connect(credentials: BitwardenSecretsCredentials, signal?: AbortSignal): Promise<ProviderStatus> {
		if (credentials?.kind !== "bitwarden-secrets" || typeof credentials.accessToken !== "string") {
			throw new ProviderError("malformed", BITWARDEN_SECRETS_FAILURE_MESSAGES.malformed, "bitwarden-secrets");
		}
		const token = parseAccessToken(credentials.accessToken);
		if (!token) {
			throw new ProviderError("malformed", BITWARDEN_SECRETS_FAILURE_MESSAGES.malformed, "bitwarden-secrets");
		}
		let server: BwsServer;
		try {
			server = secretsServer(credentials.server);
		} catch {
			throw new ProviderError("malformed", BITWARDEN_SECRETS_FAILURE_MESSAGES.malformed, "bitwarden-secrets");
		}
		this.#status = {
			kind: "bitwarden-secrets",
			label: PROVIDER_LABELS["bitwarden-secrets"],
			state: "connecting",
			connected: false,
		};
		const client = new SecretsManagerClient({
			serverUrl: credentials.server,
			token,
			fetch: this.#fetch,
			now: this.#now,
			timeoutMs: this.#timeoutMs,
		});
		try {
			const secrets = await client.list(signal);
			this.#client = client;
			this.#server = server;
			this.#buildCatalog(secrets);
			const now = this.#now();
			this.#status = {
				kind: "bitwarden-secrets",
				label: PROVIDER_LABELS["bitwarden-secrets"],
				state: "ready",
				connected: true,
				accountHint: this.#accountHint(server),
				lastSyncAt: now,
				itemCount: this.#metas.length,
			};
			return this.status();
		} catch (error) {
			const providerError = providerErrorFor(error);
			this.#client = undefined;
			this.#server = undefined;
			this.#metas = [];
			this.#byName.clear();
			this.#status = {
				kind: "bitwarden-secrets",
				label: PROVIDER_LABELS["bitwarden-secrets"],
				state: "error",
				connected: false,
				error: providerError.message,
			};
			throw providerError;
		}
	}

	async refresh(signal?: AbortSignal): Promise<ProviderStatus> {
		const client = this.#client;
		const server = this.#server;
		if (!client || !server) return this.status();
		try {
			const secrets = await client.list(signal);
			this.#buildCatalog(secrets);
			this.#status = {
				kind: "bitwarden-secrets",
				label: PROVIDER_LABELS["bitwarden-secrets"],
				state: "ready",
				connected: true,
				accountHint: this.#accountHint(server),
				lastSyncAt: this.#now(),
				itemCount: this.#metas.length,
			};
			return this.status();
		} catch (error) {
			const providerError = providerErrorFor(error);
			if (providerError.failure !== "cancelled") {
				this.#status = { ...this.#status, state: "error", error: providerError.message };
			}
			return this.status();
		}
	}

	async read(name: string, field?: string, signal?: AbortSignal): Promise<string> {
		const client = this.#client;
		if (!client) {
			throw new ProviderError("refused", NOT_CONNECTED_MESSAGE, "bitwarden-secrets");
		}
		const record = this.#byName.get(name);
		if (!record) {
			throw new ProviderError("not-found", BITWARDEN_SECRETS_FAILURE_MESSAGES["not-found"], "bitwarden-secrets");
		}
		if (field !== undefined && field !== "") {
			throw new ProviderError("not-found", NO_FIELD_MESSAGE, "bitwarden-secrets");
		}
		try {
			const found = await client.get([record.id], signal);
			const value = found.find(secret => secret.id === record.id)?.value;
			if (value === undefined || value === "") {
				throw new ProviderError("not-found", BITWARDEN_SECRETS_FAILURE_MESSAGES["not-found"], "bitwarden-secrets");
			}
			if (this.#status.connected) {
				this.#status = { ...this.#status, state: "ready", ...(this.#status.error ? { error: undefined } : {}) };
			}
			return value;
		} catch (error) {
			const providerError = providerErrorFor(error);
			if (providerError.failure !== "not-found" && providerError.failure !== "cancelled") {
				this.#status = { ...this.#status, state: "error", error: providerError.message };
			}
			throw providerError;
		}
	}

	async readLogin(_name: string, _signal?: AbortSignal): Promise<ProviderLoginMaterial> {
		throw new ProviderError("not-found", NO_LOGIN_MESSAGE, "bitwarden-secrets");
	}

	async disconnect(): Promise<void> {
		this.#client?.clearSession();
		this.#client = undefined;
		this.#server = undefined;
		this.#metas = [];
		this.#byName.clear();
		this.#status = {
			kind: "bitwarden-secrets",
			label: PROVIDER_LABELS["bitwarden-secrets"],
			state: "disconnected",
			connected: false,
		};
	}

	dispose(): void {
		this.#client?.clearSession();
		this.#client = undefined;
		this.#server = undefined;
		this.#metas = [];
		this.#byName.clear();
		this.#status = {
			kind: "bitwarden-secrets",
			label: PROVIDER_LABELS["bitwarden-secrets"],
			state: "disconnected",
			connected: false,
		};
	}
}

export function createBitwardenSecretsProvider(deps: ProviderDeps): BitwardenSecretsProvider {
	return new BitwardenSecretsProvider(deps);
}

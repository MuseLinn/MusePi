/**
 * Provider connection store and runtime manager.
 *
 * Connection credentials live in an AES-256-GCM envelope store sharing the
 * vault's master key (`agent-secrets/providers.json`); only non-secret
 * connection metadata and per-item bot grants live in plaintext sidecars.
 * Provider catalogs are cached in memory only (10-minute TTL, 500 items per
 * provider); values are never cached or written here.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomically } from "../../utils/atomic-file";
import { parseStoredSecretBots, validateSecretBots } from "../agent-store";
import { deleteSecret, type EncryptedStore, encryptedStore, mergeSecret, readSecret } from "../encrypted-store";
import { createBitwardenProvider } from "./bitwarden";
import { createBitwardenSecretsProvider } from "./bitwarden-secrets";
import { createOnepasswordProvider } from "./onepassword";
import {
	type BitwardenCredentials,
	type BitwardenSecretsCredentials,
	type CredentialProvider,
	type OnepasswordCredentials,
	PROVIDER_KINDS,
	PROVIDER_LABELS,
	type ProviderCredentials,
	type ProviderDeps,
	ProviderError,
	type ProviderItemMeta,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
	type SecretBots,
} from "./types";

export const AGENT_PROVIDER_DIR = "providers";
export const PROVIDER_META_FILE = "providers.meta.json";
export const PROVIDER_GRANTS_FILE = "provider-grants.json";
export const PROVIDER_SNAPSHOT_TTL_MS = 10 * 60_000;
export const MAX_PROVIDER_ITEMS = 500;
export const PROVIDER_CREDENTIALS_FILE = "providers.json";
const META_VERSION = 1;
const GRANTS_VERSION = 1;

export function isProviderKind(value: unknown): value is ProviderKind {
	return typeof value === "string" && (PROVIDER_KINDS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export interface ProviderConnectionMeta {
	readonly kind: ProviderKind;
	readonly connectedAt: number;
	readonly accountHint?: string;
}

interface ProviderMetaFile {
	readonly version: 1;
	readonly connections: Partial<Record<ProviderKind, ProviderConnectionMeta>>;
}

interface ProviderGrantsFile {
	readonly version: 1;
	readonly grants: Partial<Record<ProviderKind, Record<string, SecretBots>>>;
}

function emptyMeta(): ProviderMetaFile {
	return { version: META_VERSION, connections: {} };
}

function emptyGrants(): ProviderGrantsFile {
	return { version: GRANTS_VERSION, grants: {} };
}

function cloneItem(item: ProviderItemMeta): ProviderItemMeta {
	return {
		...item,
		fields: [...item.fields],
		...(item.hosts ? { hosts: [...item.hosts] } : {}),
	};
}

/** Validate and flatten credentials into the encrypted envelope fields. */
export function credentialsToEnvelope(credentials: ProviderCredentials): Record<string, string> {
	if (credentials.kind === "onepassword") {
		const token = nonEmpty(credentials.token);
		if (!token) throw new Error("1Password token must not be empty");
		return { token: token.trim() };
	}
	if (credentials.kind === "bitwarden") {
		const server = nonEmpty(credentials.server);
		const clientId = nonEmpty(credentials.clientId);
		const clientSecret = nonEmpty(credentials.clientSecret);
		const masterPassword =
			typeof credentials.masterPassword === "string" && credentials.masterPassword !== ""
				? credentials.masterPassword
				: undefined;
		if (!server || !clientId || !clientSecret || !masterPassword) {
			throw new Error("Bitwarden server, API key and master password are all required");
		}
		return {
			server: server.trim(),
			clientId: clientId.trim(),
			clientSecret: clientSecret.trim(),
			masterPassword,
			...(nonEmpty(credentials.email) ? { email: credentials.email!.trim() } : {}),
		};
	}
	if (credentials.kind === "bitwarden-secrets") {
		const accessToken = nonEmpty(credentials.accessToken);
		if (!accessToken) throw new Error("Bitwarden Secrets Manager access token must not be empty");
		return {
			accessToken: accessToken.trim(),
			...(nonEmpty(credentials.server) ? { server: credentials.server!.trim() } : {}),
		};
	}
	throw new Error("Unknown provider kind");
}

/** Rebuild credentials from one decrypted envelope; undefined when incomplete. */
export function envelopeToCredentials(
	kind: ProviderKind,
	values: Readonly<Record<string, string>> | undefined,
): ProviderCredentials | undefined {
	if (!values) return undefined;
	if (kind === "onepassword") {
		const token = nonEmpty(values.token);
		return token ? { kind: "onepassword", token } : undefined;
	}
	if (kind === "bitwarden") {
		const server = nonEmpty(values.server);
		const clientId = nonEmpty(values.clientId);
		const clientSecret = nonEmpty(values.clientSecret);
		const masterPassword = nonEmpty(values.masterPassword);
		if (!server || !clientId || !clientSecret || !masterPassword) return undefined;
		return {
			kind: "bitwarden",
			server,
			...(nonEmpty(values.email) ? { email: values.email! } : {}),
			clientId,
			clientSecret,
			masterPassword,
		};
	}
	const accessToken = nonEmpty(values.accessToken);
	return accessToken
		? { kind: "bitwarden-secrets", accessToken, ...(nonEmpty(values.server) ? { server: values.server! } : {}) }
		: undefined;
}

class FileWriteLocks {
	readonly #locks = new Map<string, Promise<unknown>>();

	async run<T>(file: string, action: () => Promise<T>): Promise<T> {
		const previous = this.#locks.get(file) ?? Promise.resolve();
		const result = previous.then(action, action);
		this.#locks.set(
			file,
			result.then(
				() => undefined,
				() => undefined,
			),
		);
		try {
			return await result;
		} finally {
			if (this.#locks.get(file) === result) this.#locks.delete(file);
		}
	}
}

export interface ProviderStoreOptions {
	readonly now?: () => number;
}

/** Durable connection metadata/credential storage and bot grants. */
export class ProviderStore {
	readonly agentDir: string;
	readonly secretsDir: string;
	readonly encrypted: EncryptedStore;
	readonly metaFile: string;
	readonly grantsFile: string;
	readonly stateRoot: string;
	readonly #now: () => number;
	readonly #locks = new FileWriteLocks();

	constructor(agentDir: string, options: ProviderStoreOptions = {}) {
		this.agentDir = path.resolve(agentDir);
		this.secretsDir = path.join(this.agentDir, "agent-secrets");
		this.encrypted = encryptedStore(this.secretsDir, {
			file: PROVIDER_CREDENTIALS_FILE,
			masterKeyFile: ".master.key",
			masterKeyEnv: "MUSEPI_AGENT_SECRET_KEY",
			sharedKeyAgentDir: this.agentDir,
		});
		this.metaFile = path.join(this.secretsDir, PROVIDER_META_FILE);
		this.grantsFile = path.join(this.secretsDir, PROVIDER_GRANTS_FILE);
		this.stateRoot = path.join(this.secretsDir, AGENT_PROVIDER_DIR);
		this.#now = options.now ?? Date.now;
	}

	async #ensureSecretsDir(): Promise<void> {
		await fs.promises.mkdir(this.secretsDir, { recursive: true, mode: 0o700 });
	}

	async #readMeta(): Promise<ProviderMetaFile> {
		let text: string;
		try {
			text = await fs.promises.readFile(this.metaFile, "utf8");
		} catch {
			return emptyMeta();
		}
		try {
			const raw: unknown = JSON.parse(text);
			if (!isRecord(raw) || raw.version !== META_VERSION || !isRecord(raw.connections)) return emptyMeta();
			const connections: Partial<Record<ProviderKind, ProviderConnectionMeta>> = {};
			for (const kind of PROVIDER_KINDS) {
				const entry = raw.connections[kind];
				if (!isRecord(entry) || typeof entry.connectedAt !== "number" || !Number.isFinite(entry.connectedAt))
					continue;
				connections[kind] = {
					kind,
					connectedAt: entry.connectedAt,
					...(typeof entry.accountHint === "string" ? { accountHint: entry.accountHint } : {}),
				};
			}
			return { version: META_VERSION, connections };
		} catch {
			return emptyMeta();
		}
	}

	async #writeMeta(meta: ProviderMetaFile): Promise<void> {
		await this.#ensureSecretsDir();
		await writeFileAtomically(this.metaFile, `${JSON.stringify(meta, null, 2)}\n`, 0o600);
	}

	async #readGrants(): Promise<ProviderGrantsFile> {
		let text: string;
		try {
			text = await fs.promises.readFile(this.grantsFile, "utf8");
		} catch {
			return emptyGrants();
		}
		try {
			const raw: unknown = JSON.parse(text);
			if (!isRecord(raw) || raw.version !== GRANTS_VERSION || !isRecord(raw.grants)) return emptyGrants();
			const grants: Partial<Record<ProviderKind, Record<string, SecretBots>>> = {};
			for (const kind of PROVIDER_KINDS) {
				const byItem = raw.grants[kind];
				if (!isRecord(byItem)) continue;
				const entries: Record<string, SecretBots> = {};
				for (const [itemId, bots] of Object.entries(byItem)) {
					if (itemId === "") continue;
					entries[itemId] = parseStoredSecretBots(bots);
				}
				grants[kind] = entries;
			}
			return { version: GRANTS_VERSION, grants };
		} catch {
			return emptyGrants();
		}
	}

	async #writeGrants(grants: ProviderGrantsFile): Promise<void> {
		await this.#ensureSecretsDir();
		await writeFileAtomically(this.grantsFile, `${JSON.stringify(grants, null, 2)}\n`, 0o600);
	}

	async readCredentials(kind: ProviderKind): Promise<ProviderCredentials | undefined> {
		if (!isProviderKind(kind)) return undefined;
		try {
			return envelopeToCredentials(kind, await readSecret(this.encrypted, kind));
		} catch {
			return undefined;
		}
	}

	async saveCredentials(credentials: ProviderCredentials): Promise<void> {
		if (!isProviderKind(credentials.kind)) throw new Error("Unknown provider kind");
		const values = credentialsToEnvelope(credentials);
		await this.#ensureSecretsDir();
		await mergeSecret(this.encrypted, credentials.kind, values);
	}

	async deleteCredentials(kind: ProviderKind): Promise<void> {
		if (!isProviderKind(kind)) return;
		await deleteSecret(this.encrypted, kind);
	}

	async getConnection(kind: ProviderKind): Promise<ProviderConnectionMeta | undefined> {
		const meta = await this.#readMeta();
		return meta.connections[kind];
	}

	async saveConnection(kind: ProviderKind, options: { accountHint?: string } = {}): Promise<ProviderConnectionMeta> {
		if (!isProviderKind(kind)) throw new Error("Unknown provider kind");
		return await this.#locks.run(this.metaFile, async () => {
			const meta = await this.#readMeta();
			const connection: ProviderConnectionMeta = {
				kind,
				connectedAt: this.#now(),
				...(options.accountHint ? { accountHint: options.accountHint } : {}),
			};
			meta.connections[kind] = connection;
			await this.#writeMeta(meta);
			return connection;
		});
	}

	async deleteConnection(kind: ProviderKind): Promise<void> {
		if (!isProviderKind(kind)) return;
		await this.#locks.run(this.metaFile, async () => {
			const meta = await this.#readMeta();
			if (!(kind in meta.connections)) return;
			delete meta.connections[kind];
			await this.#writeMeta(meta);
		});
	}

	async listConnections(): Promise<ReadonlyArray<ProviderConnectionMeta>> {
		const meta = await this.#readMeta();
		return PROVIDER_KINDS.flatMap(kind => {
			const connection = meta.connections[kind];
			return connection ? [connection] : [];
		});
	}

	async getGrant(kind: ProviderKind, itemId: string): Promise<SecretBots> {
		if (!isProviderKind(kind) || itemId === "") return "all";
		const grants = await this.#readGrants();
		return grants.grants[kind]?.[itemId] ?? "all";
	}

	async setGrant(kind: ProviderKind, itemId: string, bots: SecretBots): Promise<void> {
		if (!isProviderKind(kind)) throw new Error("Unknown provider kind");
		if (itemId === "") throw new Error("Provider item id must not be empty");
		const normalized = validateSecretBots(bots);
		await this.#locks.run(this.grantsFile, async () => {
			const grants = await this.#readGrants();
			const byItem = grants.grants[kind] ?? {};
			byItem[itemId] = normalized;
			grants.grants[kind] = byItem;
			await this.#writeGrants(grants);
		});
	}

	async clearGrants(kind: ProviderKind): Promise<void> {
		if (!isProviderKind(kind)) return;
		await this.#locks.run(this.grantsFile, async () => {
			const grants = await this.#readGrants();
			if (!(kind in grants.grants)) return;
			delete grants.grants[kind];
			await this.#writeGrants(grants);
		});
	}

	async listGrants(kind: ProviderKind): Promise<Readonly<Record<string, SecretBots>>> {
		const grants = await this.#readGrants();
		return { ...(grants.grants[kind] ?? {}) };
	}

	stateDir(kind: ProviderKind): string {
		return path.join(this.stateRoot, kind);
	}

	async ensureStateDir(kind: ProviderKind): Promise<string> {
		const dir = this.stateDir(kind);
		await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
		try {
			await fs.promises.chmod(dir, 0o700);
		} catch {
			// Windows has no POSIX mode; ignore.
		}
		return dir;
	}

	async removeStateDir(kind: ProviderKind): Promise<void> {
		await fs.promises.rm(this.stateDir(kind), { recursive: true, force: true });
	}
}

export interface ProviderManagerOptions {
	readonly agentDir: string;
	readonly store?: ProviderStore;
	/** Inject adapters (tests) or leave undefined for the built-in factories. */
	readonly providers?: Partial<Record<ProviderKind, CredentialProvider>>;
	readonly now?: () => number;
	readonly hostEnv?: NodeJS.ProcessEnv;
	readonly refreshTtlMs?: number;
}

interface Snapshot {
	readonly fetchedAt: number;
	readonly items: readonly ProviderItemMeta[];
}

/**
 * Connection state machine plus in-memory catalog cache.
 *
 * - `status()`/`list()` are synchronous reads of the cache.
 * - `refresh()` coalesces concurrent calls, honors the 10-minute TTL unless
 *   `force` is set, and caps a provider's snapshot at {MAX_PROVIDER_ITEMS}.
 * - A failed refresh keeps the previous snapshot but marks the provider error.
 */
export class ProviderManager {
	readonly store: ProviderStore;
	readonly #now: () => number;
	readonly #hostEnv: NodeJS.ProcessEnv;
	readonly #refreshTtlMs: number;
	readonly #providers = new Map<ProviderKind, CredentialProvider>();
	readonly #snapshots = new Map<ProviderKind, Snapshot>();
	readonly #refreshing = new Map<ProviderKind, Promise<ProviderStatus>>();
	readonly #connecting = new Set<ProviderKind>();
	readonly #connectErrors = new Map<ProviderKind, string>();
	#restorePromise: Promise<void> | null = null;

	constructor(options: ProviderManagerOptions) {
		this.#now = options.now ?? Date.now;
		this.#hostEnv = options.hostEnv ?? process.env;
		this.#refreshTtlMs = options.refreshTtlMs ?? PROVIDER_SNAPSHOT_TTL_MS;
		this.store = options.store ?? new ProviderStore(options.agentDir, { now: this.#now });
		for (const kind of PROVIDER_KINDS) {
			const injected = options.providers?.[kind];
			if (injected) this.#providers.set(kind, injected);
		}
	}

	#provider(kind: ProviderKind): CredentialProvider {
		let provider = this.#providers.get(kind);
		if (provider) return provider;
		const deps: ProviderDeps = {
			stateDir: this.store.stateDir(kind),
			now: this.#now,
			hostEnv: this.#hostEnv,
		};
		provider =
			kind === "onepassword"
				? createOnepasswordProvider(deps)
				: kind === "bitwarden"
					? createBitwardenProvider(deps)
					: createBitwardenSecretsProvider(deps);
		this.#providers.set(kind, provider);
		return provider;
	}

	status(kind: ProviderKind): ProviderStatus {
		const label = PROVIDER_LABELS[kind];
		if (this.#connecting.has(kind)) {
			return { kind, label, state: "connecting", connected: false };
		}
		const adapterStatus = this.#provider(kind).status();
		const snapshot = this.#snapshots.get(kind);
		const managerError = this.#connectErrors.get(kind);
		if (managerError !== undefined) {
			return { kind, label, state: "error", connected: adapterStatus.connected, error: managerError };
		}
		return {
			...adapterStatus,
			label: adapterStatus.label || label,
			...(snapshot ? { lastSyncAt: snapshot.fetchedAt, itemCount: snapshot.items.length } : {}),
		};
	}

	statuses(): ProviderStatus[] {
		return PROVIDER_KINDS.map(kind => this.status(kind));
	}

	list(kind: ProviderKind): readonly ProviderItemMeta[] {
		return (this.#snapshots.get(kind)?.items ?? []).map(cloneItem);
	}

	async restore(signal?: AbortSignal): Promise<ProviderStatus[]> {
		for (const kind of PROVIDER_KINDS) {
			const credentials = await this.store.readCredentials(kind);
			if (!credentials) continue;
			const provider = this.#provider(kind);
			try {
				const status = await provider.connect(credentials, signal);
				if (status.accountHint) await this.store.saveConnection(kind, { accountHint: status.accountHint });
				this.#connectErrors.delete(kind);
			} catch (error) {
				const message =
					error instanceof ProviderError
						? error.message
						: `The ${PROVIDER_LABELS[kind]} connection could not be restored.`;
				this.#connectErrors.set(kind, message);
			}
		}
		return this.statuses();
	}

	/**
	 * Restore stored provider connections once per manager and refresh the
	 * metadata of every provider that came up ready. Concurrent callers share
	 * one promise; a failed provider stays in the error state for an explicit
	 * refresh/retry instead of being retried on every RPC.
	 */
	ensureRestored(signal?: AbortSignal): Promise<void> {
		if (this.#restorePromise) return this.#restorePromise;
		this.#restorePromise = (async () => {
			const statuses = await this.restore(signal);
			for (const status of statuses) {
				if (status.state !== "ready") continue;
				await this.refresh(status.kind, {
					force: true,
					...(signal ? { signal } : {}),
				}).catch(() => undefined);
			}
		})();
		return this.#restorePromise;
	}

	async connect(kind: ProviderKind, credentials: ProviderCredentials, signal?: AbortSignal): Promise<ProviderStatus> {
		if (credentials.kind !== kind) {
			throw new ProviderError("malformed", `Credentials do not match provider ${kind}.`, kind);
		}
		const provider = this.#provider(kind);
		this.#connecting.add(kind);
		this.#connectErrors.delete(kind);
		try {
			const status = await provider.connect(credentials, signal);
			await this.store.saveCredentials(credentials);
			await this.store.saveConnection(kind, { ...(status.accountHint ? { accountHint: status.accountHint } : {}) });
			this.#snapshots.delete(kind);
		} catch (error) {
			const providerError =
				error instanceof ProviderError
					? error
					: new ProviderError("unreadable", `The ${PROVIDER_LABELS[kind]} connection could not be started.`, kind);
			this.#connectErrors.set(kind, providerError.message);
			throw providerError;
		} finally {
			this.#connecting.delete(kind);
		}
		return this.status(kind);
	}

	refresh(kind: ProviderKind, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<ProviderStatus> {
		const existing = this.#refreshing.get(kind);
		if (existing) return existing;
		const snapshot = this.#snapshots.get(kind);
		if (!options.force && snapshot && this.#now() - snapshot.fetchedAt < this.#refreshTtlMs) {
			return Promise.resolve(this.status(kind));
		}
		const provider = this.#provider(kind);
		let run!: Promise<ProviderStatus>;
		run = (async (): Promise<ProviderStatus> => {
			try {
				const adapterStatus = await provider.refresh(options.signal);
				if (adapterStatus.state === "ready") {
					const items = provider.list().slice(0, MAX_PROVIDER_ITEMS).map(cloneItem);
					this.#snapshots.set(kind, { fetchedAt: this.#now(), items });
					this.#connectErrors.delete(kind);
				}
				return this.status(kind);
			} catch (error) {
				const message =
					error instanceof ProviderError
						? error.message
						: `The ${PROVIDER_LABELS[kind]} catalog could not be refreshed.`;
				this.#connectErrors.set(kind, message);
				return this.status(kind);
			} finally {
				if (this.#refreshing.get(kind) === run) this.#refreshing.delete(kind);
			}
		})();
		this.#refreshing.set(kind, run);
		return run;
	}

	read(kind: ProviderKind, name: string, field?: string, signal?: AbortSignal): Promise<string> {
		return this.#provider(kind).read(name, field, signal);
	}

	readLogin(kind: ProviderKind, name: string, signal?: AbortSignal): Promise<ProviderLoginMaterial> {
		return this.#provider(kind).readLogin(name, signal);
	}

	getGrant(kind: ProviderKind, itemId: string): Promise<SecretBots> {
		return this.store.getGrant(kind, itemId);
	}

	setGrant(kind: ProviderKind, itemId: string, bots: SecretBots): Promise<void> {
		return this.store.setGrant(kind, itemId, bots);
	}

	async disconnect(kind: ProviderKind): Promise<ProviderStatus> {
		const provider = this.#provider(kind);
		try {
			await provider.disconnect();
		} catch {
			// Local credentials and caches are cleared regardless.
		}
		await this.store.deleteCredentials(kind);
		await this.store.deleteConnection(kind);
		await this.store.clearGrants(kind);
		await this.store.removeStateDir(kind);
		this.#snapshots.delete(kind);
		this.#connectErrors.delete(kind);
		this.#connecting.delete(kind);
		return this.status(kind);
	}

	dispose(): void {
		for (const provider of this.#providers.values()) provider.dispose();
		this.#providers.clear();
		this.#snapshots.clear();
		this.#refreshing.clear();
		this.#connecting.clear();
		this.#connectErrors.clear();
	}
}

export type {
	BitwardenCredentials,
	BitwardenSecretsCredentials,
	OnepasswordCredentials,
	ProviderCredentials,
	ProviderKind,
};

/**
 * Cross-device encrypted sync engine (`SyncEngine`).
 *
 * Enforces end-to-end encrypted sync guarantees:
 *   - Separate sync passphrase (never equal to GitHub PAT) seals `MUSESYNC-1`.
 *   - Per-part inclusion switches (`providers`, `apiKeys`, `oauth`, `settings`).
 *   - `KeepOwn` device-local settings and `localOnlyProviders` stay on each device.
 *   - `providerSettingsHere` optionally limits provider sync to list/URLs/keys.
 *   - Magpie #5642 join guard: remote `unset` parts never wipe a joining device.
 *   - `preview()` computes a dry-run `SyncPlan` + deterministic `token` with zero writes.
 *   - `apply({ expectedToken })` verifies token freshness, saves a sealed local Undo
 *     snapshot before replacing any local part, and retries optimistic-lock conflicts
 *     up to 3 times.
 *   - `undo({ force })` restores displaced local parts without pushing back to remote.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AuthCredential, StoredAuthCredential } from "@musepi/pi-ai";
import {
	ALL_SYNC_PARTS,
	DEFAULT_SYNC_CONFIG,
	emptySyncState,
	hashSyncPart,
	isEligibleOAuthProvider,
	mergeKeepingOwnSettings,
	partEnabled,
	splitModelsConfigForSync,
	stripKeepOwnSettings,
	type SyncApiKeyEntry,
	type SyncBundle,
	type SyncBundlePart,
	type SyncConfig,
	type SyncOAuthEntry,
	type SyncPartKey,
	type SyncProviderDef,
	type SyncState,
	syncStateKeyOf,
} from "./bundle";
import {
	assertValidSyncPassphrase,
	DEFAULT_SCRYPT_COST,
	type ScryptCost,
	sealSyncPayload,
	stableHashJson,
	unsealSyncPayload,
} from "./crypto";
import {
	createRemoteSyncBackend,
	type RemoteSyncBackend,
	type RemoteSyncProbeResult,
	SyncConflictError,
	type SyncFetch,
} from "./remote-backend";
import { SYNC_PASSPHRASE_REF, SYNC_REMOTE_TOKEN_REF, SyncSecretStore } from "./secret-store";

export class SyncPlanChangedError extends Error {
	constructor() {
		super("Sync plan changed because local or remote data updated since preview. Run Preview again.");
		this.name = "SyncPlanChangedError";
	}
}

export class SyncChangedSinceUndoError extends Error {
	readonly changedParts: SyncPartKey[];
	constructor(changedParts: SyncPartKey[]) {
		super(`Local data changed since the last sync (${changedParts.join(", ")}). Pass force=true to undo anyway.`);
		this.name = "SyncChangedSinceUndoError";
		this.changedParts = changedParts;
	}
}

export type SyncPartAction = "in" | "up" | "same" | "off";

export interface SyncPartPlan {
	part: SyncPartKey;
	action: SyncPartAction;
	replaces: boolean;
	added: number;
	updated: number;
	removed: number;
	detail?: string;
}

export interface SyncPlan {
	token: string;
	remoteTarget: string;
	remoteExists: boolean;
	remoteVersion: string | null;
	parts: Record<SyncPartKey, SyncPartPlan>;
	willApplyLocal: boolean;
	willWriteRemote: boolean;
	warnings: string[];
}

export interface SyncStatus {
	configured: boolean;
	backend: SyncConfig["backend"];
	target: string;
	branch: string | null;
	prefix: string | null;
	username: string | null;
	hasToken: boolean;
	hasPassphrase: boolean;
	secretBackend: string;
	includeProviders: boolean;
	includeApiKeys: boolean;
	includeOAuth: boolean;
	includeSettings: boolean;
	providerSettingsHere: boolean;
	localOnlyProviders: string[];
	followServer: boolean;
	lastSyncedAt: string | null;
	lastAppliedAt: string | null;
	lastError: string | null;
	remoteVersion: string | null;
	hasUndo: boolean;
}

/** Injectable persistence seam for daemon runtime wiring and isolated unit tests. */
export interface SyncDataPort {
	readModelsConfig(): Record<string, unknown>;
	writeModelsConfig(providers: Record<string, unknown>): Promise<void>;
	listStoredCredentials(): StoredAuthCredential[];
	replaceProviderCredentials(provider: string, credentials: AuthCredential[]): Promise<void>;
	readSettings(): Record<string, unknown>;
	writeSettings(next: Record<string, unknown>): Promise<void>;
	onApplied?(changedParts: SyncPartKey[]): Promise<void>;
}

export interface SyncEngineOptions {
	agentDir: string;
	appVersion: string;
	dataPort: SyncDataPort;
	secretStore?: SyncSecretStore;
	fetchImpl?: SyncFetch;
	backendFactory?: (config: SyncConfig, token: string) => RemoteSyncBackend;
	scryptCost?: ScryptCost;
	now?: () => Date;
}

const MAX_CONFLICT_RETRIES = 3;
const CONFIG_FILE_NAME = "config.json";
const STATE_FILE_NAME = "state.json";
const DEVICE_ID_FILE_NAME = "device-id";
const UNDO_FILE_NAME = "undo-latest.musesync";

function writeFileAtomic(filePath: string, content: string | Uint8Array, mode = 0o600): void {
	const dir = path.dirname(filePath);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
	fs.writeFileSync(tmp, content, { mode });
	fs.renameSync(tmp, filePath);
	try {
		fs.chmodSync(filePath, mode);
	} catch {
		// Windows ignores POSIX modes.
	}
}

function readJsonOrNull<T>(filePath: string): T | null {
	if (!fs.existsSync(filePath)) return null;
	return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPartUnset(part: SyncPartKey, data: unknown): boolean {
	if (part === "providers") return !isObjectRecord(data) || Object.keys(data).length === 0;
	if (part === "apiKeys" || part === "oauth") return !Array.isArray(data) || data.length === 0;
	if (part === "settings") return !isObjectRecord(data) || Object.keys(stripKeepOwnSettings(data)).length === 0;
	return true;
}

function countDiffItems(
	part: SyncPartKey,
	current: unknown,
	target: unknown,
): { added: number; updated: number; removed: number } {
	if (part === "providers" || part === "settings") {
		const cur = isObjectRecord(current) ? current : {};
		const tgt = isObjectRecord(target) ? target : {};
		let added = 0;
		let updated = 0;
		let removed = 0;
		for (const key of Object.keys(tgt)) {
			if (!(key in cur)) added++;
			else if (stableHashJson(cur[key]) !== stableHashJson(tgt[key])) updated++;
		}
		for (const key of Object.keys(cur)) {
			if (!(key in tgt)) removed++;
		}
		return { added, updated, removed };
	}
	const curArr = Array.isArray(current) ? (current as Array<{ id?: string }>) : [];
	const tgtArr = Array.isArray(target) ? (target as Array<{ id?: string }>) : [];
	const curMap = new Map(curArr.map(item => [String(item.id ?? ""), item]));
	const tgtMap = new Map(tgtArr.map(item => [String(item.id ?? ""), item]));
	let added = 0;
	let updated = 0;
	let removed = 0;
	for (const [id, item] of tgtMap) {
		if (!curMap.has(id)) added++;
		else if (stableHashJson(curMap.get(id)) !== stableHashJson(item)) updated++;
	}
	for (const id of curMap.keys()) {
		if (!tgtMap.has(id)) removed++;
	}
	return { added, updated, removed };
}

function credentialStableId(provider: string, cred: AuthCredential, index: number): string {
	if (cred.type === "oauth") {
		const rec = cred as Record<string, unknown>;
		const identity = [
			typeof rec.email === "string" ? rec.email.toLowerCase() : "",
			typeof rec.accountId === "string" ? rec.accountId : "",
			typeof rec.orgId === "string" ? rec.orgId : "",
			typeof rec.projectId === "string" ? rec.projectId : "",
		]
			.filter(Boolean)
			.join("|");
		return identity ? `oauth:${provider}:${identity}` : `oauth:${provider}:#${index}`;
	}
	const keyHash = stableHashJson(cred.key).slice(0, 12);
	return `api_key:${provider}:${keyHash}`;
}

function oauthTimestamp(cred: AuthCredential): number {
	if (cred.type !== "oauth") return 0;
	const rec = cred as Record<string, unknown>;
	if (typeof rec.authorizedAt === "number" && Number.isFinite(rec.authorizedAt)) return rec.authorizedAt;
	if (typeof rec.expires === "number" && Number.isFinite(rec.expires)) return rec.expires;
	return 0;
}

/**
 * Default filesystem + live-registry data port reading `models.yml`,
 * `AuthStorage`, and `config.yml` / live `Settings`.
 */
export function createFilesystemSyncDataPort(deps: {
	modelsConfigPath: string;
	settingsConfigPath: string;
	getLiveSettings?: () => {
		getRawSettings(): Record<string, unknown>;
		set(key: string, value: unknown): void;
		flush(): Promise<void>;
	} | null;
	getAuthStorage?: () => {
		listStoredCredentials(provider?: string): StoredAuthCredential[];
		set(provider: string, credentials: AuthCredential[]): Promise<void>;
		remove(provider: string): Promise<void>;
	} | null;
	onApplied?: (changedParts: SyncPartKey[]) => Promise<void>;
}): SyncDataPort {
	return {
		readModelsConfig(): Record<string, unknown> {
			if (!fs.existsSync(deps.modelsConfigPath)) return {};
			const parsed = Bun.YAML.parse(fs.readFileSync(deps.modelsConfigPath, "utf8")) as {
				providers?: unknown;
			} | null;
			return isObjectRecord(parsed?.providers) ? parsed.providers : {};
		},
		async writeModelsConfig(providers: Record<string, unknown>): Promise<void> {
			fs.mkdirSync(path.dirname(deps.modelsConfigPath), { recursive: true });
			writeFileAtomic(deps.modelsConfigPath, `${Bun.YAML.stringify({ providers }, null, 2)}\n`, 0o600);
		},
		listStoredCredentials(): StoredAuthCredential[] {
			return deps.getAuthStorage?.()?.listStoredCredentials() ?? [];
		},
		async replaceProviderCredentials(provider: string, credentials: AuthCredential[]): Promise<void> {
			const storage = deps.getAuthStorage?.();
			if (!storage) return;
			if (credentials.length === 0) await storage.remove(provider);
			else await storage.set(provider, credentials);
		},
		readSettings(): Record<string, unknown> {
			const live = deps.getLiveSettings?.();
			if (live) return { ...live.getRawSettings() };
			if (!fs.existsSync(deps.settingsConfigPath)) return {};
			const parsed = Bun.YAML.parse(fs.readFileSync(deps.settingsConfigPath, "utf8")) as unknown;
			return isObjectRecord(parsed) ? parsed : {};
		},
		async writeSettings(next: Record<string, unknown>): Promise<void> {
			const live = deps.getLiveSettings?.();
			if (live) {
				for (const [key, value] of Object.entries(next)) {
					live.set(key, value);
				}
				await live.flush();
				return;
			}
			fs.mkdirSync(path.dirname(deps.settingsConfigPath), { recursive: true });
			writeFileAtomic(deps.settingsConfigPath, `${Bun.YAML.stringify(next, null, 2)}\n`, 0o600);
		},
		onApplied: deps.onApplied,
	};
}

interface ComputedMerge {
	plan: SyncPlan;
	localBundle: SyncBundle;
	remoteBundle: SyncBundle | null;
	remoteVersion: string | null;
	mergedRemote: SyncBundle;
	localHashes: Partial<Record<SyncPartKey, string>>;
	remoteHashes: Partial<Record<SyncPartKey, string>>;
	incomingParts: SyncPartKey[];
}

export class SyncEngine {
	readonly #agentDir: string;
	readonly #appVersion: string;
	readonly #dataPort: SyncDataPort;
	readonly #secrets: SyncSecretStore;
	readonly #fetchImpl: SyncFetch | undefined;
	readonly #backendFactory: (config: SyncConfig, token: string) => RemoteSyncBackend;
	readonly #scryptCost: ScryptCost;
	readonly #now: () => Date;

	constructor(options: SyncEngineOptions) {
		this.#agentDir = path.resolve(options.agentDir);
		this.#appVersion = options.appVersion;
		this.#dataPort = options.dataPort;
		this.#secrets = options.secretStore ?? new SyncSecretStore(this.#agentDir);
		this.#fetchImpl = options.fetchImpl;
		this.#backendFactory =
			options.backendFactory ??
			((config, token) =>
				createRemoteSyncBackend({
					backend: config.backend,
					target: config.target,
					branch: config.branch,
					prefix: config.prefix,
					username: config.username,
					token,
					fetchImpl: this.#fetchImpl,
				}));
		this.#scryptCost = options.scryptCost ?? DEFAULT_SCRYPT_COST;
		this.#now = options.now ?? (() => new Date());
	}

	#syncDir(): string {
		return path.join(this.#agentDir, ".sync");
	}

	#configPath(): string {
		return path.join(this.#syncDir(), CONFIG_FILE_NAME);
	}

	#statePath(): string {
		return path.join(this.#syncDir(), STATE_FILE_NAME);
	}

	#undoPath(): string {
		return path.join(this.#syncDir(), UNDO_FILE_NAME);
	}

	#deviceId(): string {
		const idPath = path.join(this.#syncDir(), DEVICE_ID_FILE_NAME);
		try {
			const existing = fs.readFileSync(idPath, "utf8").trim();
			if (existing) return existing;
		} catch {
			// create below
		}
		const created = randomUUID();
		writeFileAtomic(idPath, created, 0o600);
		return created;
	}

	loadConfig(): SyncConfig {
		const raw = readJsonOrNull<Partial<SyncConfig>>(this.#configPath());
		if (!raw || !isObjectRecord(raw)) return { ...DEFAULT_SYNC_CONFIG, localOnlyProviders: [] };
		const backend = raw.backend === "webdav" || raw.backend === "gdrive" ? raw.backend : "github";
		return {
			backend,
			target: typeof raw.target === "string" ? raw.target.trim() : "",
			...(typeof raw.branch === "string" && raw.branch.trim() ? { branch: raw.branch.trim() } : {}),
			...(typeof raw.prefix === "string" && raw.prefix.trim() ? { prefix: raw.prefix.trim() } : {}),
			...(typeof raw.username === "string" && raw.username.trim() ? { username: raw.username.trim() } : {}),
			includeProviders: raw.includeProviders !== false,
			includeApiKeys: raw.includeApiKeys !== false,
			includeOAuth: raw.includeOAuth === true,
			includeSettings: raw.includeSettings !== false,
			providerSettingsHere: raw.providerSettingsHere === true,
			localOnlyProviders: Array.isArray(raw.localOnlyProviders)
				? raw.localOnlyProviders.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
				: [],
			followServer: raw.followServer === true,
		};
	}

	saveConfig(
		patch: Partial<SyncConfig> & { token?: string; passphrase?: string; rememberPassphrase?: boolean },
	): SyncConfig {
		const prev = this.loadConfig();
		const next: SyncConfig = {
			backend: patch.backend ?? prev.backend,
			target: patch.target !== undefined ? patch.target.trim() : prev.target,
			...(patch.branch !== undefined
				? patch.branch.trim()
					? { branch: patch.branch.trim() }
					: {}
				: prev.branch
					? { branch: prev.branch }
					: {}),
			...(patch.prefix !== undefined
				? patch.prefix.trim()
					? { prefix: patch.prefix.trim() }
					: {}
				: prev.prefix
					? { prefix: prev.prefix }
					: {}),
			...(patch.username !== undefined
				? patch.username.trim()
					? { username: patch.username.trim() }
					: {}
				: prev.username
					? { username: prev.username }
					: {}),
			includeProviders: patch.includeProviders ?? prev.includeProviders,
			includeApiKeys: patch.includeApiKeys ?? prev.includeApiKeys,
			includeOAuth: patch.includeOAuth ?? prev.includeOAuth,
			includeSettings: patch.includeSettings ?? prev.includeSettings,
			providerSettingsHere: patch.providerSettingsHere ?? prev.providerSettingsHere,
			localOnlyProviders: patch.localOnlyProviders
				? [...new Set(patch.localOnlyProviders.map(s => s.trim()).filter(Boolean))]
				: prev.localOnlyProviders,
			followServer: patch.followServer ?? prev.followServer,
		};

		const existingToken = this.#secrets.get(SYNC_REMOTE_TOKEN_REF) ?? "";
		const effectiveToken = patch.token !== undefined && patch.token.trim() ? patch.token.trim() : existingToken;
		const existingPass = this.#secrets.get(SYNC_PASSPHRASE_REF) ?? "";
		const effectivePass = patch.passphrase !== undefined && patch.passphrase !== "" ? patch.passphrase : existingPass;

		if (effectivePass && effectiveToken && effectivePass === effectiveToken) {
			throw new Error("The sync encryption passphrase must be different from your GitHub/WebDAV access token.");
		}
		if (patch.passphrase !== undefined && patch.passphrase !== "") {
			assertValidSyncPassphrase(patch.passphrase);
			if (patch.rememberPassphrase !== false) {
				this.#secrets.set(SYNC_PASSPHRASE_REF, patch.passphrase);
			}
		} else if (patch.rememberPassphrase === false) {
			this.#secrets.delete(SYNC_PASSPHRASE_REF);
		}
		if (patch.token !== undefined && patch.token.trim()) {
			this.#secrets.set(SYNC_REMOTE_TOKEN_REF, patch.token.trim());
		}

		// Changing repository/branch/backend invalidates the remote version & 3-way baseline.
		const prevKey = syncStateKeyOf(prev);
		const nextKey = syncStateKeyOf(next);
		if (prevKey !== nextKey) {
			this.#saveState(emptySyncState(nextKey));
		}

		writeFileAtomic(this.#configPath(), JSON.stringify(next, null, 2), 0o600);
		return next;
	}

	#loadState(config: SyncConfig): SyncState {
		const key = syncStateKeyOf(config);
		const raw = readJsonOrNull<SyncState>(this.#statePath());
		if (!raw || raw.stateKey !== key) return emptySyncState(key);
		return {
			...emptySyncState(key),
			...raw,
			hasUndo: fs.existsSync(this.#undoPath()) && Boolean(raw.hasUndo),
		};
	}

	#saveState(state: SyncState): void {
		writeFileAtomic(this.#statePath(), JSON.stringify(state, null, 2), 0o600);
	}

	status(): SyncStatus {
		const config = this.loadConfig();
		const state = this.#loadState(config);
		const hasToken = Boolean(this.#secrets.get(SYNC_REMOTE_TOKEN_REF));
		const hasPassphrase = Boolean(this.#secrets.get(SYNC_PASSPHRASE_REF));
		return {
			configured: Boolean(config.target) && hasToken,
			backend: config.backend,
			target: config.target,
			branch: config.branch ?? null,
			prefix: config.prefix ?? null,
			username: config.username ?? null,
			hasToken,
			hasPassphrase,
			secretBackend: this.#secrets.activeBackend,
			includeProviders: config.includeProviders,
			includeApiKeys: config.includeApiKeys,
			includeOAuth: config.includeOAuth,
			includeSettings: config.includeSettings,
			providerSettingsHere: config.providerSettingsHere,
			localOnlyProviders: [...config.localOnlyProviders],
			followServer: config.followServer,
			lastSyncedAt: state.lastSyncedAt,
			lastAppliedAt: state.lastAppliedAt,
			lastError: state.lastError,
			remoteVersion: state.remoteVersion,
			hasUndo: state.hasUndo,
		};
	}

	disconnect(): SyncStatus {
		const prev = this.loadConfig();
		writeFileAtomic(
			this.#configPath(),
			JSON.stringify(
				{ ...DEFAULT_SYNC_CONFIG, backend: prev.backend, localOnlyProviders: prev.localOnlyProviders },
				null,
				2,
			),
			0o600,
		);
		this.#saveState(emptySyncState(""));
		return this.status();
	}

	clearSecrets(): SyncStatus {
		this.#secrets.clearAll();
		return this.status();
	}

	#resolveCredentials(overrideToken?: string, overridePassphrase?: string): { token: string; passphrase: string } {
		const token = overrideToken?.trim() || this.#secrets.get(SYNC_REMOTE_TOKEN_REF) || "";
		const passphrase = overridePassphrase || this.#secrets.get(SYNC_PASSPHRASE_REF) || "";
		if (!token) throw new Error("Remote access token is required.");
		assertValidSyncPassphrase(passphrase);
		if (passphrase === token) {
			throw new Error("The sync encryption passphrase must be different from your remote access token.");
		}
		return { token, passphrase };
	}

	async testRemote(override?: {
		backend?: SyncConfig["backend"];
		target?: string;
		branch?: string;
		prefix?: string;
		username?: string;
		token?: string;
	}): Promise<RemoteSyncProbeResult> {
		const current = this.loadConfig();
		const cfg: SyncConfig = {
			...current,
			backend: override?.backend ?? current.backend,
			target: override?.target?.trim() || current.target,
			branch: override?.branch !== undefined ? override.branch.trim() || undefined : current.branch,
			prefix: override?.prefix !== undefined ? override.prefix.trim() || undefined : current.prefix,
			username: override?.username !== undefined ? override.username.trim() || undefined : current.username,
		};
		const token = override?.token?.trim() || this.#secrets.get(SYNC_REMOTE_TOKEN_REF) || "";
		const backend = this.#backendFactory(cfg, token);
		return backend.probe();
	}

	#collectLocalBundle(config: SyncConfig): SyncBundle {
		const nowIso = this.#now().toISOString();
		const localOnly = new Set(config.localOnlyProviders);
		const modelsRaw = this.#dataPort.readModelsConfig();
		const { providers, modelApiKeys } = splitModelsConfigForSync(modelsRaw, localOnly);

		const storedRows = this.#dataPort.listStoredCredentials();
		const apiKeys: SyncApiKeyEntry[] = [...modelApiKeys];
		const oauth: SyncOAuthEntry[] = [];
		let idx = 0;
		for (const row of storedRows) {
			if (localOnly.has(row.provider)) continue;
			if (row.credential.type === "api_key") {
				apiKeys.push({
					id: credentialStableId(row.provider, row.credential, idx++),
					source: "auth_storage",
					provider: row.provider,
					key: row.credential.key,
					...(row.credential.note ? { note: row.credential.note } : {}),
				});
			} else if (row.credential.type === "oauth" && isEligibleOAuthProvider(row.provider)) {
				oauth.push({
					id: credentialStableId(row.provider, row.credential, idx++),
					provider: row.provider,
					credential: row.credential,
					updatedAt: oauthTimestamp(row.credential),
				});
			}
		}
		apiKeys.sort((a, b) => a.id.localeCompare(b.id));
		oauth.sort((a, b) => a.id.localeCompare(b.id));

		const portableSettings = stripKeepOwnSettings(this.#dataPort.readSettings());

		return {
			format: "musepi.sync-bundle",
			version: 1,
			updatedAt: nowIso,
			deviceId: this.#deviceId(),
			appVersion: this.#appVersion,
			parts: {
				providers: { updatedAt: nowIso, unset: isPartUnset("providers", providers), data: providers },
				apiKeys: { updatedAt: nowIso, unset: isPartUnset("apiKeys", apiKeys), data: apiKeys },
				oauth: { updatedAt: nowIso, unset: isPartUnset("oauth", oauth), data: oauth },
				settings: { updatedAt: nowIso, unset: isPartUnset("settings", portableSettings), data: portableSettings },
			},
		};
	}

	async #computeMerge(
		config: SyncConfig,
		state: SyncState,
		passphrase: string,
		backend: RemoteSyncBackend,
	): Promise<ComputedMerge> {
		const localBundle = this.#collectLocalBundle(config);
		const remoteObj = await backend.read();
		let remoteBundle: SyncBundle | null = null;
		if (remoteObj) {
			const unsealed = await unsealSyncPayload<SyncBundle>(remoteObj.bytes, passphrase, this.#scryptCost);
			if (
				!unsealed ||
				unsealed.format !== "musepi.sync-bundle" ||
				unsealed.version !== 1 ||
				!isObjectRecord(unsealed.parts)
			) {
				throw new Error("Remote sync bundle has an unsupported format or version.");
			}
			remoteBundle = unsealed;
		}

		const hashOpts = { providerSettingsHere: config.providerSettingsHere };
		const partsPlan = {} as Record<SyncPartKey, SyncPartPlan>;
		const mergedParts: SyncBundle["parts"] = {};
		const localHashes: Partial<Record<SyncPartKey, string>> = {};
		const remoteHashes: Partial<Record<SyncPartKey, string>> = {};
		const incomingParts: SyncPartKey[] = [];
		const warnings: string[] = [];

		if (config.includeOAuth) {
			warnings.push(
				"OAuth credential sync is enabled: sharing refresh tokens across devices can invalidate one device when another rotates the token.",
			);
		}
		if (config.followServer && !remoteBundle) {
			throw new Error("Follow-server mode requires an existing remote sync bundle.");
		}

		for (const part of ALL_SYNC_PARTS) {
			const localPart = localBundle.parts[part];
			const remotePart = remoteBundle?.parts[part];
			const lHash = hashSyncPart(part, localPart?.data ?? null, hashOpts);
			const rHash = remotePart ? hashSyncPart(part, remotePart.data, hashOpts) : "";
			localHashes[part] = lHash;
			if (remotePart) remoteHashes[part] = rHash;

			if (!partEnabled(config, part)) {
				partsPlan[part] = { part, action: "off", replaces: false, added: 0, updated: 0, removed: 0 };
				if (remotePart) (mergedParts as Record<string, unknown>)[part] = remotePart;
				continue;
			}

			const localUnset = localPart?.unset !== false;
			const remoteUnset = !remotePart || remotePart.unset;
			const isJoin = state.remoteVersion === null || state.offParts.includes(part);
			let action: SyncPartAction = "same";
			let replaces = false;

			if (!remotePart || remoteUnset) {
				if (!localUnset && !config.followServer) action = "up";
			} else if (lHash === rHash) {
				action = "same";
			} else if (isJoin) {
				action = "in";
				replaces = !localUnset;
			} else {
				const localChanged = lHash !== state.localHashes[part];
				const remoteChanged = rHash !== state.remoteHashes[part];
				if (localChanged && !remoteChanged) {
					action = config.followServer ? "same" : "up";
				} else if (!localChanged && remoteChanged) {
					action = "in";
				} else if (localChanged && remoteChanged) {
					if (config.followServer) {
						action = "in";
						replaces = true;
					} else {
						const lTime = Date.parse(localPart?.updatedAt ?? "") || 0;
						const rTime = Date.parse(remotePart.updatedAt) || 0;
						if (rTime >= lTime) {
							action = "in";
							replaces = true;
						} else {
							action = "up";
							replaces = true;
						}
					}
				}
			}

			const diff =
				action === "in"
					? countDiffItems(part, localPart?.data, remotePart?.data)
					: action === "up"
						? countDiffItems(part, remotePart?.data, localPart?.data)
						: { added: 0, updated: 0, removed: 0 };
			partsPlan[part] = { part, action, replaces, ...diff };

			if (action === "in" && remotePart) {
				incomingParts.push(part);
				(mergedParts as Record<string, unknown>)[part] = remotePart;
			} else if (action === "up" && localPart) {
				(mergedParts as Record<string, unknown>)[part] = this.#mergeRemotePreservingExcluded(
					part,
					localPart,
					remotePart,
					config,
				);
			} else if (remotePart) {
				(mergedParts as Record<string, unknown>)[part] = remotePart;
			} else if (localPart) {
				(mergedParts as Record<string, unknown>)[part] = localPart;
			}
		}

		const willApplyLocal = incomingParts.length > 0;
		const willWriteRemote = !config.followServer && ALL_SYNC_PARTS.some(part => partsPlan[part].action === "up");
		const token = stableHashJson({
			remoteVersion: remoteObj?.version ?? null,
			partsPlan,
			localHashes,
			remoteHashes,
		});

		const mergedRemote: SyncBundle = {
			format: "musepi.sync-bundle",
			version: 1,
			updatedAt: this.#now().toISOString(),
			deviceId: this.#deviceId(),
			appVersion: this.#appVersion,
			parts: mergedParts,
		};

		return {
			plan: {
				token,
				remoteTarget: backend.targetLabel,
				remoteExists: remoteObj !== null,
				remoteVersion: remoteObj?.version ?? null,
				parts: partsPlan,
				willApplyLocal,
				willWriteRemote,
				warnings,
			},
			localBundle,
			remoteBundle,
			remoteVersion: remoteObj?.version ?? null,
			mergedRemote,
			localHashes,
			remoteHashes,
			incomingParts,
		};
	}

	/** Keep remote `provider.settings` intact when `providerSettingsHere` is active. */
	#mergeRemotePreservingExcluded(
		part: SyncPartKey,
		localPart: SyncBundlePart<unknown>,
		remotePart: SyncBundlePart<unknown> | undefined,
		config: SyncConfig,
	): SyncBundlePart<unknown> {
		if (part !== "providers" || !config.providerSettingsHere || !remotePart) {
			return localPart;
		}
		const localMap = isObjectRecord(localPart.data) ? (localPart.data as Record<string, SyncProviderDef>) : {};
		const remoteMap = isObjectRecord(remotePart.data) ? (remotePart.data as Record<string, SyncProviderDef>) : {};
		const merged: Record<string, SyncProviderDef> = {};
		for (const [name, localDef] of Object.entries(localMap)) {
			const remoteDef = remoteMap[name];
			if (remoteDef) {
				merged[name] = {
					...localDef,
					...(remoteDef.models ? { models: remoteDef.models } : {}),
					...(remoteDef.settings ? { settings: remoteDef.settings } : {}),
				};
			} else {
				merged[name] = localDef;
			}
		}
		return {
			updatedAt: localPart.updatedAt,
			unset: Object.keys(merged).length === 0,
			data: merged,
		};
	}

	async #applyIncomingParts(bundle: SyncBundle, parts: readonly SyncPartKey[], config: SyncConfig): Promise<void> {
		const localOnly = new Set(config.localOnlyProviders);
		const partSet = new Set(parts);

		// Build updated models.yml if either providers or models_yml API keys arrived.
		if (partSet.has("providers") || partSet.has("apiKeys")) {
			const currentModels = this.#dataPort.readModelsConfig();
			const nextModels: Record<string, unknown> = {};
			// Always preserve local-only providers verbatim.
			for (const [name, entry] of Object.entries(currentModels)) {
				if (localOnly.has(name)) nextModels[name] = entry;
			}

			const existingNonLocal: Record<string, Record<string, unknown>> = {};
			for (const [name, entry] of Object.entries(currentModels)) {
				if (!localOnly.has(name) && isObjectRecord(entry)) existingNonLocal[name] = entry;
			}

			if (partSet.has("providers") && bundle.parts.providers) {
				for (const [name, def] of Object.entries(bundle.parts.providers.data)) {
					if (localOnly.has(name)) continue;
					const existing = existingNonLocal[name] ?? {};
					const entry: Record<string, unknown> = {};
					if (def.label) entry.label = def.label;
					if (def.baseUrl) entry.baseUrl = def.baseUrl;
					if (def.api) entry.api = def.api;
					if (config.providerSettingsHere && existing.models) {
						entry.models = existing.models;
					} else if (def.models) {
						entry.models = def.models;
					}
					if (config.providerSettingsHere) {
						for (const [field, val] of Object.entries(existing)) {
							if (
								field === "label" ||
								field === "baseUrl" ||
								field === "api" ||
								field === "apiKey" ||
								field === "models"
							) {
								continue;
							}
							entry[field] = val;
						}
					} else if (def.settings) {
						Object.assign(entry, def.settings);
					}
					if (typeof existing.apiKey === "string" && existing.apiKey.trim()) {
						entry.apiKey = existing.apiKey;
					}
					nextModels[name] = entry;
				}
			} else {
				for (const [name, entry] of Object.entries(existingNonLocal)) {
					nextModels[name] = { ...entry };
				}
			}

			if (partSet.has("apiKeys") && bundle.parts.apiKeys) {
				// Update models.yml apiKey fields for non-local providers.
				for (const [name, raw] of Object.entries(nextModels)) {
					if (localOnly.has(name) || !isObjectRecord(raw)) continue;
					delete raw.apiKey;
				}
				const authByProvider = new Map<string, AuthCredential[]>();
				for (const row of bundle.parts.apiKeys.data) {
					if (localOnly.has(row.provider)) continue;
					if (row.source === "models_yml") {
						const entry = nextModels[row.provider];
						if (isObjectRecord(entry)) entry.apiKey = row.key;
					} else {
						const list = authByProvider.get(row.provider) ?? [];
						list.push({ type: "api_key", key: row.key, ...(row.note ? { note: row.note } : {}) });
						authByProvider.set(row.provider, list);
					}
				}
				// Merge with existing OAuth rows on each provider so applying API keys never drops OAuth logins.
				const existingRows = this.#dataPort.listStoredCredentials();
				const touchedProviders = new Set<string>([
					...authByProvider.keys(),
					...existingRows
						.filter(r => r.credential.type === "api_key" && !localOnly.has(r.provider))
						.map(r => r.provider),
				]);
				for (const provider of touchedProviders) {
					const keepOAuth = existingRows
						.filter(r => r.provider === provider && r.credential.type === "oauth")
						.map(r => r.credential);
					const nextKeys = authByProvider.get(provider) ?? [];
					await this.#dataPort.replaceProviderCredentials(provider, [...nextKeys, ...keepOAuth]);
				}
			}

			await this.#dataPort.writeModelsConfig(nextModels);
		}

		if (partSet.has("oauth") && bundle.parts.oauth) {
			const existingRows = this.#dataPort.listStoredCredentials();
			const incomingByProvider = new Map<string, SyncOAuthEntry[]>();
			for (const entry of bundle.parts.oauth.data) {
				if (localOnly.has(entry.provider) || !isEligibleOAuthProvider(entry.provider)) continue;
				const list = incomingByProvider.get(entry.provider) ?? [];
				list.push(entry);
				incomingByProvider.set(entry.provider, list);
			}
			const providersToUpdate = new Set<string>([...incomingByProvider.keys()]);
			for (const row of existingRows) {
				if (
					row.credential.type === "oauth" &&
					isEligibleOAuthProvider(row.provider) &&
					!localOnly.has(row.provider)
				) {
					providersToUpdate.add(row.provider);
				}
			}
			for (const provider of providersToUpdate) {
				const keepApiKeys = existingRows
					.filter(r => r.provider === provider && r.credential.type === "api_key")
					.map(r => r.credential);
				const currentOAuth = existingRows
					.filter(r => r.provider === provider && r.credential.type === "oauth")
					.map((r, i) => ({
						id: credentialStableId(provider, r.credential, i),
						credential: r.credential,
						ts: oauthTimestamp(r.credential),
					}));
				const mergedById = new Map(currentOAuth.map(item => [item.id, item]));
				for (const inc of incomingByProvider.get(provider) ?? []) {
					const prev = mergedById.get(inc.id);
					// Newer renewal always wins (Magpie sign-in carry contract).
					if (!prev || inc.updatedAt >= prev.ts) {
						mergedById.set(inc.id, { id: inc.id, credential: inc.credential, ts: inc.updatedAt });
					}
				}
				await this.#dataPort.replaceProviderCredentials(provider, [
					...keepApiKeys,
					...[...mergedById.values()].map(item => item.credential),
				]);
			}
		}

		if (partSet.has("settings") && bundle.parts.settings) {
			const localSettings = this.#dataPort.readSettings();
			const merged = mergeKeepingOwnSettings(localSettings, bundle.parts.settings.data);
			await this.#dataPort.writeSettings(merged);
		}

		if (this.#dataPort.onApplied) {
			await this.#dataPort.onApplied([...parts]);
		}
	}

	async preview(override?: { token?: string; passphrase?: string }): Promise<SyncPlan> {
		const config = this.loadConfig();
		if (!config.target) throw new Error("Configure a remote sync repository before previewing.");
		const { token, passphrase } = this.#resolveCredentials(override?.token, override?.passphrase);
		const backend = this.#backendFactory(config, token);
		const state = this.#loadState(config);
		const merge = await this.#computeMerge(config, state, passphrase, backend);
		return merge.plan;
	}

	async apply(options?: { expectedToken?: string; token?: string; passphrase?: string }): Promise<{
		plan: SyncPlan;
		status: SyncStatus;
		appliedParts: SyncPartKey[];
		pushed: boolean;
	}> {
		const config = this.loadConfig();
		if (!config.target) throw new Error("Configure a remote sync repository before syncing.");
		const { token, passphrase } = this.#resolveCredentials(options?.token, options?.passphrase);
		const backend = this.#backendFactory(config, token);
		let state = this.#loadState(config);

		try {
			for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
				const merge = await this.#computeMerge(config, state, passphrase, backend);
				if (attempt === 0 && options?.expectedToken && merge.plan.token !== options.expectedToken) {
					throw new SyncPlanChangedError();
				}

				// Push first so a remote conflict never leaves local stores mutated
				// from a merge that did not land. Undo is sealed only after the
				// remote write succeeds (or when this attempt is apply-only).
				let nextRemoteVersion = merge.remoteVersion;
				let pushed = false;
				if (merge.plan.willWriteRemote) {
					const sealed = await sealSyncPayload(merge.mergedRemote, passphrase, this.#scryptCost);
					try {
						const written = await backend.write(sealed, merge.remoteVersion);
						nextRemoteVersion = written.version;
						pushed = true;
					} catch (err) {
						if (err instanceof SyncConflictError && attempt < MAX_CONFLICT_RETRIES) {
							continue;
						}
						throw err;
					}
				}

				if (merge.plan.willApplyLocal) {
					const sealedUndo = await sealSyncPayload(merge.localBundle, passphrase, this.#scryptCost);
					writeFileAtomic(this.#undoPath(), sealedUndo, 0o600);
					await this.#applyIncomingParts(merge.mergedRemote, merge.incomingParts, config);
				}

				const postLocal = this.#collectLocalBundle(config);
				const hashOpts = { providerSettingsHere: config.providerSettingsHere };
				const nextLocalHashes: Partial<Record<SyncPartKey, string>> = {};
				const nextRemoteHashes: Partial<Record<SyncPartKey, string>> = {};
				const offParts: SyncPartKey[] = [];
				for (const part of ALL_SYNC_PARTS) {
					if (!partEnabled(config, part)) {
						offParts.push(part);
						continue;
					}
					nextLocalHashes[part] = hashSyncPart(part, postLocal.parts[part]?.data ?? null, hashOpts);
					const remotePart = merge.mergedRemote.parts[part];
					if (remotePart) nextRemoteHashes[part] = hashSyncPart(part, remotePart.data, hashOpts);
				}

				const nowIso = this.#now().toISOString();
				state = {
					stateKey: syncStateKeyOf(config),
					remoteVersion: nextRemoteVersion,
					lastSyncedAt: nowIso,
					lastAppliedAt: merge.plan.willApplyLocal ? nowIso : state.lastAppliedAt,
					lastError: null,
					localHashes: nextLocalHashes,
					remoteHashes: nextRemoteHashes,
					offParts,
					hasUndo: merge.plan.willApplyLocal ? true : state.hasUndo,
					appliedHashes: merge.plan.willApplyLocal ? { ...nextLocalHashes } : state.appliedHashes,
				};
				this.#saveState(state);
				return {
					plan: merge.plan,
					status: this.status(),
					appliedParts: merge.incomingParts,
					pushed,
				};
			}
			throw new SyncConflictError("Sync retried after repeated remote conflicts. Please try again.");
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			state.lastError = msg;
			this.#saveState(state);
			throw err;
		}
	}

	async undo(options?: {
		force?: boolean;
		passphrase?: string;
	}): Promise<{ status: SyncStatus; restoredParts: SyncPartKey[] }> {
		const config = this.loadConfig();
		const state = this.#loadState(config);
		if (!state.hasUndo || !fs.existsSync(this.#undoPath())) {
			throw new Error("No previous sync snapshot is available to undo.");
		}
		const passphrase = options?.passphrase || this.#secrets.get(SYNC_PASSPHRASE_REF) || "";
		assertValidSyncPassphrase(passphrase);

		const undoBytes = new Uint8Array(fs.readFileSync(this.#undoPath()));
		const undoBundle = await unsealSyncPayload<SyncBundle>(undoBytes, passphrase, this.#scryptCost);
		const restoredParts = ALL_SYNC_PARTS.filter(part => part in undoBundle.parts && partEnabled(config, part));

		const hashOpts = { providerSettingsHere: config.providerSettingsHere };
		if (!options?.force) {
			const current = this.#collectLocalBundle(config);
			const changed: SyncPartKey[] = [];
			for (const part of restoredParts) {
				const expected = state.appliedHashes[part];
				if (!expected) continue;
				const nowHash = hashSyncPart(part, current.parts[part]?.data ?? null, hashOpts);
				if (nowHash !== expected) changed.push(part);
			}
			if (changed.length > 0) {
				throw new SyncChangedSinceUndoError(changed);
			}
		}

		// Save what was here before undo into the undo file? Remove undo marker so undo is single-step.
		await this.#applyIncomingParts(undoBundle, restoredParts, config);
		const postUndo = this.#collectLocalBundle(config);
		const nextLocalHashes: Partial<Record<SyncPartKey, string>> = { ...state.localHashes };
		for (const part of restoredParts) {
			nextLocalHashes[part] = hashSyncPart(part, postUndo.parts[part]?.data ?? null, hashOpts);
		}
		// Keep `localHashes` pinned to the restored state so the next sync stays quiet until edited.
		fs.rmSync(this.#undoPath(), { force: true });
		this.#saveState({
			...state,
			localHashes: nextLocalHashes,
			hasUndo: false,
			appliedHashes: {},
			lastError: null,
		});
		return { status: this.status(), restoredParts };
	}
}

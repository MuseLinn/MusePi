/**
 * Sync bundle schema, part inclusion switches, and device-local `KeepOwn` rules.
 *
 * Separates syncable payload into four independent parts:
 *   - `providers`: custom provider definitions from `models.yml` (keys stripped
 *     unless `syncApiKeys` is on).
 *   - `apiKeys`: provider API keys from `auth_credentials` and `models.yml`.
 *   - `oauth`: optional OAuth subscription credentials (OFF by default; excludes
 *     MCP OAuth and known single-use rotating refresh providers).
 *   - `settings`: portable user settings & `modelRoles`, excluding host-local
 *     fields (`KeepOwn`).
 */
import type { AuthCredential } from "@musepi/pi-ai";
import { stableHashJson } from "./crypto";
import type { RemoteBackendKind } from "./remote-backend";

export type SyncPartKey = "providers" | "apiKeys" | "oauth" | "settings";

export const ALL_SYNC_PARTS: readonly SyncPartKey[] = ["providers", "apiKeys", "oauth", "settings"];

/** Persisted non-secret sync configuration (`<agentDir>/.sync/config.json`). */
export interface SyncConfig {
	backend: RemoteBackendKind;
	/** e.g. `github://owner/repo[/prefix]` or WebDAV base URL. */
	target: string;
	branch?: string;
	prefix?: string;
	username?: string;
	/** Part inclusion switches (OAuth defaults OFF matching Magpie). */
	includeProviders: boolean;
	includeApiKeys: boolean;
	includeOAuth: boolean;
	includeSettings: boolean;
	/** Sync only provider list/URLs/keys; keep local model picks & options. */
	providerSettingsHere: boolean;
	/** Providers strictly kept on this device (e.g. local 127.0.0.1 Ollama). */
	localOnlyProviders: string[];
	/** Pull-only follower mode (never writes back to remote). */
	followServer: boolean;
}

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
	backend: "github",
	target: "",
	includeProviders: true,
	includeApiKeys: true,
	includeOAuth: false,
	includeSettings: true,
	providerSettingsHere: false,
	localOnlyProviders: [],
	followServer: false,
};

export function partEnabled(config: SyncConfig, part: SyncPartKey): boolean {
	switch (part) {
		case "providers":
			return config.includeProviders;
		case "apiKeys":
			return config.includeApiKeys;
		case "oauth":
			return config.includeOAuth;
		case "settings":
			return config.includeSettings;
	}
}

/** OAuth providers known to spend refresh tokens once (never safe to share across devices). */
export const ROTATING_OAUTH_PROVIDERS = new Set<string>(["minimax-code", "qoder"]);

export function isEligibleOAuthProvider(provider: string): boolean {
	if (!provider) return false;
	if (provider.startsWith("mcp_oauth:") || provider.startsWith("mcp_oauth_")) return false;
	return !ROTATING_OAUTH_PROVIDERS.has(provider.toLowerCase());
}

/**
 * Top-level `settings.json` / `config.yml` keys that belong exclusively to one
 * computer/device (`KeepOwn` — never synced, never overwritten by restore/undo).
 */
export const KEEP_OWN_SETTING_KEYS = new Set<string>([
	"sync",
	"localRuntime",
	"localRuntimePort",
	"daemon",
	"port",
	"wsPort",
	"webPort",
	"webLan",
	"lan",
	"allowIps",
	"proxy",
	"httpProxy",
	"httpsProxy",
	"window",
	"windowBounds",
	"windowState",
	"alwaysOnTop",
	"launchAtLogin",
	"tray",
	"dock",
	"keepAwake",
	"fonts",
	"fontScale",
	"fontFamily",
	"monoFontFamily",
	"terminal",
	"shell",
	"sessionTerminal",
	"localAgents",
	"wsl",
	"dataDir",
	"workspaceDir",
	"skillsDirs",
	"themeWallpaperPath",
]);

/** Portable provider entry (metadata only; `apiKey` travels under `apiKeys`). */
export interface SyncProviderDef {
	name: string;
	label?: string;
	baseUrl?: string;
	api?: string;
	models?: Record<string, unknown>[];
	/** Optional provider-level extra settings skipped when `providerSettingsHere` is true. */
	settings?: Record<string, unknown>;
}

/** Portable API-key credential payload (stored strictly inside encrypted MUSESYNC-1). */
export interface SyncApiKeyEntry {
	id: string;
	source: "auth_storage" | "models_yml";
	provider: string;
	key: string;
	note?: string;
}

/** Portable OAuth credential payload (stored strictly inside encrypted MUSESYNC-1). */
export interface SyncOAuthEntry {
	id: string;
	provider: string;
	credential: AuthCredential;
	updatedAt: number;
}

export interface SyncBundlePart<T> {
	updatedAt: string;
	/** True when this device had nothing configured in this part (Magpie #5642 join guard). */
	unset: boolean;
	data: T;
}

export interface SyncBundle {
	format: "musepi.sync-bundle";
	version: 1;
	updatedAt: string;
	deviceId: string;
	appVersion: string;
	parts: {
		providers?: SyncBundlePart<Record<string, SyncProviderDef>>;
		apiKeys?: SyncBundlePart<SyncApiKeyEntry[]>;
		oauth?: SyncBundlePart<SyncOAuthEntry[]>;
		settings?: SyncBundlePart<Record<string, unknown>>;
	};
}

/** Persisted per-device sync bookkeeping (`<agentDir>/.sync/state.json`). */
export interface SyncState {
	/** Config key (`backend|target|branch|prefix`) that `localHashes` / `remoteVersion` belong to. */
	stateKey: string;
	remoteVersion: string | null;
	lastSyncedAt: string | null;
	lastAppliedAt: string | null;
	lastError: string | null;
	localHashes: Partial<Record<SyncPartKey, string>>;
	remoteHashes: Partial<Record<SyncPartKey, string>>;
	/** Parts left disabled during the previous sync (turning one back on triggers a safe rejoin). */
	offParts: SyncPartKey[];
	/** Whether an undo snapshot exists for the last sync that applied incoming parts. */
	hasUndo: boolean;
	/** Hash snapshot of local parts immediately after the last incoming sync (detects edits before Undo). */
	appliedHashes: Partial<Record<SyncPartKey, string>>;
}

export function emptySyncState(stateKey = ""): SyncState {
	return {
		stateKey,
		remoteVersion: null,
		lastSyncedAt: null,
		lastAppliedAt: null,
		lastError: null,
		localHashes: {},
		remoteHashes: {},
		offParts: [],
		hasUndo: false,
		appliedHashes: {},
	};
}

export function syncStateKeyOf(config: SyncConfig): string {
	return [
		config.backend,
		config.target.trim().toLowerCase(),
		config.branch?.trim() ?? "",
		config.prefix?.trim().replace(/^\/+|\/+$/g, "") ?? "",
	].join("|");
}

/** Remove `KeepOwn` device-local keys before hashing or pushing settings. */
export function stripKeepOwnSettings(raw: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (KEEP_OWN_SETTING_KEYS.has(key)) continue;
		out[key] = value;
	}
	return out;
}

/** Merge incoming portable settings while preserving every local `KeepOwn` key. */
export function mergeKeepingOwnSettings(
	local: Record<string, unknown>,
	incomingPortable: Record<string, unknown>,
): Record<string, unknown> {
	const next: Record<string, unknown> = { ...stripKeepOwnSettings(incomingPortable) };
	for (const [key, value] of Object.entries(local)) {
		if (KEEP_OWN_SETTING_KEYS.has(key)) {
			next[key] = value;
		}
	}
	return next;
}

const PROVIDER_KEY_KEEP_FIELDS = new Set(["label", "baseUrl", "api"]);

/** Extract portable provider entries without leaking API keys into the `providers` part. */
export function splitModelsConfigForSync(
	providersMap: Record<string, unknown>,
	localOnlyProviders: ReadonlySet<string>,
): { providers: Record<string, SyncProviderDef>; modelApiKeys: SyncApiKeyEntry[] } {
	const providers: Record<string, SyncProviderDef> = {};
	const modelApiKeys: SyncApiKeyEntry[] = [];
	for (const [name, rawEntry] of Object.entries(providersMap)) {
		if (localOnlyProviders.has(name)) continue;
		if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
		const entry = rawEntry as Record<string, unknown>;
		const def: SyncProviderDef = { name };
		if (typeof entry.label === "string" && entry.label.trim()) def.label = entry.label.trim();
		if (typeof entry.baseUrl === "string" && entry.baseUrl.trim()) def.baseUrl = entry.baseUrl.trim();
		if (typeof entry.api === "string" && entry.api.trim()) def.api = entry.api.trim();
		if (Array.isArray(entry.models)) {
			def.models = entry.models.filter(
				(m): m is Record<string, unknown> => m !== null && typeof m === "object" && !Array.isArray(m),
			);
		}
		const settings: Record<string, unknown> = {};
		for (const [field, val] of Object.entries(entry)) {
			if (field === "apiKey" || field === "models" || PROVIDER_KEY_KEEP_FIELDS.has(field)) continue;
			settings[field] = val;
		}
		if (Object.keys(settings).length > 0) def.settings = settings;
		providers[name] = def;
		if (typeof entry.apiKey === "string" && entry.apiKey.trim()) {
			modelApiKeys.push({
				id: `models_yml:${name}`,
				source: "models_yml",
				provider: name,
				key: entry.apiKey.trim(),
			});
		}
	}
	return { providers, modelApiKeys };
}

/** Deterministic SHA-256 hash of a part (optionally blanking provider settings when `providerSettingsHere`). */
export function hashSyncPart(part: SyncPartKey, data: unknown, options?: { providerSettingsHere?: boolean }): string {
	if (
		part === "providers" &&
		options?.providerSettingsHere &&
		data &&
		typeof data === "object" &&
		!Array.isArray(data)
	) {
		const stripped: Record<string, unknown> = {};
		for (const [name, raw] of Object.entries(data as Record<string, SyncProviderDef>)) {
			stripped[name] = {
				name: raw.name,
				...(raw.label ? { label: raw.label } : {}),
				...(raw.baseUrl ? { baseUrl: raw.baseUrl } : {}),
				...(raw.api ? { api: raw.api } : {}),
			};
		}
		return stableHashJson(stripped);
	}
	if (part === "settings" && data && typeof data === "object" && !Array.isArray(data)) {
		return stableHashJson(stripKeepOwnSettings(data as Record<string, unknown>));
	}
	return stableHashJson(data);
}

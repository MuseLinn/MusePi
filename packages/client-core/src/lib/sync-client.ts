/**
 * Shared client-side contract for cross-device encrypted sync (`sync.*` daemon RPCs).
 *
 * Consumed by both Mobile/Android (`MobileModelsUsagePanel` / `MobileSyncSection`)
 * and Desktop (`apps/desktop/src/plugins/ui-settings-models/sync-settings.tsx`).
 * Secrets (PAT, WebDAV password, sync passphrase, API keys, OAuth tokens) are
 * write-only inputs and are NEVER returned by `sync.status` or persisted in UI storage.
 */

export type SyncBackendKind = "github" | "webdav" | "gdrive";
export type SyncPartKey = "providers" | "apiKeys" | "oauth" | "settings";
export type SyncPartAction = "in" | "up" | "same" | "off";

export interface SyncStatusResponse {
	configured: boolean;
	backend: SyncBackendKind;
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

export interface SyncConfigureInput {
	backend?: SyncBackendKind;
	target?: string;
	branch?: string;
	prefix?: string;
	username?: string;
	includeProviders?: boolean;
	includeApiKeys?: boolean;
	includeOAuth?: boolean;
	includeSettings?: boolean;
	providerSettingsHere?: boolean;
	localOnlyProviders?: string[];
	followServer?: boolean;
	/** Write-only remote PAT / WebDAV password (omit or empty to keep stored secret). */
	token?: string;
	/** Write-only independent sync passphrase (omit or empty to keep stored passphrase). */
	passphrase?: string;
	rememberPassphrase?: boolean;
}

export interface SyncRemoteProbeResponse {
	ok: boolean;
	exists: boolean;
	version?: string | null;
	privateRepo?: boolean;
	detail?: string;
	message?: string;
}

export interface SyncPartPlanRow {
	part: SyncPartKey;
	action: SyncPartAction;
	replaces: boolean;
	added: number;
	updated: number;
	removed: number;
	detail?: string;
}

export interface SyncPlanResponse {
	token: string;
	remoteTarget: string;
	remoteExists: boolean;
	remoteVersion: string | null;
	parts: Record<SyncPartKey, SyncPartPlanRow>;
	willApplyLocal: boolean;
	willWriteRemote: boolean;
	warnings: string[];
}

export interface SyncApplyResponse {
	appliedParts?: SyncPartKey[];
	pushed?: boolean;
	remoteVersion?: string | null;
	plan?: SyncPlanResponse;
}

export interface SyncUndoResponse {
	restoredParts?: SyncPartKey[];
	status?: SyncStatusResponse;
}

/** Parse comma/whitespace-separated provider IDs for `localOnlyProviders`. */
export function parseLocalOnlyProviders(raw: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of raw.split(/[\s,;]+/)) {
		const id = part.trim();
		if (id !== "" && !seen.has(id)) {
			seen.add(id);
			out.push(id);
		}
	}
	return out;
}

/** Redact accidental secret-shaped substrings before surfacing error messages in UI. */
export function redactSyncError(raw: string): string {
	return raw
		.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
		.replace(/\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+/g, "$1_[REDACTED]")
		.replace(/\bsk-[A-Za-z0-9_\-]{6,}/g, "sk-[REDACTED]")
		.replace(/(passphrase|token|apiKey)=([^&\s]+)/gi, "$1=[REDACTED]");
}

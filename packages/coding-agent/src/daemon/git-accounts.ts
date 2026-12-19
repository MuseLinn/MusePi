/**
 * Git host accounts — the daemon's one store for source-control credentials.
 *
 * `git-accounts.json` (mode 0600) holds only non-secret metadata keyed by host:
 * account ids, identity fields, the active pointer, masked token tails and
 * `repoBindings`. Raw tokens live in the OS-backed secure storage (`git-token-vault.ts`,
 * keyed by each account's stable `credentialRef`):
 *   - Windows DPAPI ciphertext under `<agentDir>/git-tokens.dpapi/`
 *   - macOS Keychain generic passwords
 *   - Linux Secret Service entries via `secret-tool`
 * Tokens are never serialized into this JSON file, logs or diagnostics. Reads
 * hydrate them only where a credential is actually needed (`activeTokenForHost`,
 * `repoBindingAccount`); list views use the stored masked tail.
 *
 * Legacy migrations (idempotent, atomic):
 *   - `git-accounts.json` written by older builds with inline `token` fields:
 *     each token is copied to secure storage first, then the metadata file is
 *     rewritten atomically without tokens; the old file stays untouched if
 *     secure storage is unavailable.
 *   - `github-token.json` (single token/login/email/updatedAt): token moves to
 *     secure storage; metadata is written; only then is the legacy file removed.
 *
 * If secure storage is unavailable or an entry is corrupted, credentials fail
 * closed (no token is returned, no plaintext fallback is written) and the
 * issue is exposed through `getGitTokenStorageIssue` so RPCs can surface a
 * clear user-visible diagnostic.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { normalizeGithubScopeList, parseGithubScopesHeader } from "../utils/github-scopes";
import {
	currentGitTokenVaultBackend,
	GitTokenVaultError,
	type GitTokenVaultErrorCode,
	getGitTokenVault,
	gitTokenVaultErrorText,
} from "./git-token-vault";

/** Source-control hosts this build can authenticate. More hosts extend
 *  this union as their RPC surface lands — the store is host-agnostic. */
export type GitAccountKind = "github";

export interface GitAccountRecord {
	/** Stable id: `${host}/${login ?? "pat"}`. Ids never carry the token. */
	id: string;
	/** Lowercase bare host (github.com, gitlab.example.com). */
	host: string;
	kind: GitAccountKind;
	/** REST API origin for the host; null = the host's default. */
	apiBase: string | null;
	/** Raw credential, hydrated from secure storage on demand. Never serialized. */
	token: string;
	login?: string;
	/** Numeric GitHub user id — lets the UI generate `<id>+<login>@users.noreply.github.com`. */
	userId?: number;
	email?: string;
	/** OAuth scopes reported by the host for this credential; absent when unknown. */
	scopes?: string[];
	updatedAt: string;
	/** Last identity/credential validation failure (e.g. 401). Cleared on a new token or success. */
	invalidReason?: string;
	invalidAt?: string;
	/** Stable opaque ref for this account's secure-store entry (not a secret). */
	credentialRef?: string;
	/** Masked token suffix persisted for list views (`…abcd`). */
	tokenTail?: string;
}

/** What list endpoints return: everything except the raw token. */
export interface GitAccountPublic {
	id: string;
	host: string;
	kind: GitAccountKind;
	apiBase: string | null;
	login?: string;
	userId?: number;
	email?: string;
	/** OAuth scopes reported by the host for this credential; absent when unknown. */
	scopes?: string[];
	updatedAt: string;
	/** true when this account is the host's active credential. */
	active: boolean;
	/** Token suffix for display (`…abcd`), 4 chars max. */
	tokenTail: string;
	/** Set when the stored credential was rejected by the host and needs reconnecting. */
	invalidReason?: string;
}

/** Persisted repo → account binding. Only the account id is stored — the
 *  token stays on the account record and is never copied into a binding. */
export interface GitRepoBindingRecord {
	host: string;
	accountId: string;
	createdAt: string;
}

/** What the binding list endpoint returns: the key plus resolved account
 *  metadata (never a token). */
export interface GitRepoBindingView {
	/** `remote:<host>/<owner>/<repo>` (lowercase) or `path:<repo root>`. */
	key: string;
	kind: "remote" | "path";
	host: string;
	accountId: string;
	accountLogin?: string;
	/** true when the bound account is also the host's active account. */
	accountActive: boolean;
	createdAt: string;
}

export interface GitRepoBindingInput {
	key: string;
	host: string;
	accountId: string;
}

/** User-visible secure-storage diagnostic (never contains a token). */
export interface GitTokenStorageIssue {
	code: GitTokenVaultErrorCode | "store_corrupt";
	backend: string;
	message: string;
}

interface StoredGitAccountRecord {
	id: string;
	host: string;
	kind: GitAccountKind;
	apiBase: string | null;
	credentialRef: string;
	tokenTail?: string;
	login?: string;
	userId?: number;
	email?: string;
	scopes?: string[];
	updatedAt: string;
	invalidReason?: string;
	invalidAt?: string;
}

interface GitAccountsFile {
	version: 1;
	/** Account id carrying RPCs for each host. */
	activeByHost: Record<string, string>;
	accounts: StoredGitAccountRecord[];
	/** Per-repo identity overrides; unbound repos fall back to activeByHost. */
	repoBindings: Record<string, GitRepoBindingRecord>;
}

type RawAccountInput = Partial<StoredGitAccountRecord> & {
	id?: unknown;
	host?: unknown;
	kind?: unknown;
	apiBase?: unknown;
	credentialRef?: unknown;
	tokenTail?: unknown;
	token?: unknown;
	login?: unknown;
	userId?: unknown;
	email?: unknown;
	scopes?: unknown;
	updatedAt?: unknown;
	invalidReason?: unknown;
	invalidAt?: unknown;
};

interface WorkingAccount extends StoredGitAccountRecord {
	token?: string;
	login?: string;
	userId?: number;
	email?: string;
	updatedAt: string;
	invalidReason?: string;
	invalidAt?: string;
	kind: GitAccountKind;
	apiBase: string | null;
}

interface NormalizeResult {
	store: GitAccountsFile;
	pendingTokens: Map<string, string>;
	droppedRefs: string[];
	changed: boolean;
}

const DEFAULT_API_BASE: Record<GitAccountKind, string | null> = {
	github: "https://api.github.com",
};

const storageIssues = new Map<string, GitTokenStorageIssue>();
const blockedMigrations = new Set<string>();

function resolveAgentDir(agentDir?: string): string {
	return path.resolve(agentDir ?? getAgentDir());
}

export function getGitTokenStorageIssue(agentDir?: string): GitTokenStorageIssue | null {
	return storageIssues.get(resolveAgentDir(agentDir)) ?? null;
}

export function getGitTokenStorageBackend(): string {
	return currentGitTokenVaultBackend();
}

function recordVaultIssue(
	agentDir: string,
	error: unknown,
	fallbackCode: GitTokenVaultErrorCode,
): GitTokenStorageIssue {
	const issue: GitTokenStorageIssue =
		error instanceof GitTokenVaultError
			? { code: error.code, backend: error.backend, message: error.message }
			: {
					code: fallbackCode,
					backend: currentGitTokenVaultBackend(),
					message: `GitHub token secure storage (${currentGitTokenVaultBackend()}) failed (${fallbackCode}); no plaintext token was saved.`,
				};
	storageIssues.set(resolveAgentDir(agentDir), issue);
	return issue;
}

function recordStoreIssue(agentDir: string | undefined, message: string): void {
	storageIssues.set(resolveAgentDir(agentDir), {
		code: "store_corrupt",
		backend: currentGitTokenVaultBackend(),
		message,
	});
}

function clearIssue(agentDir?: string): void {
	const dir = resolveAgentDir(agentDir);
	storageIssues.delete(dir);
	blockedMigrations.delete(dir);
}

function issueVaultCode(issue: GitTokenStorageIssue): GitTokenVaultErrorCode {
	return issue.code === "unavailable" ||
		issue.code === "corrupted" ||
		issue.code === "write_failed" ||
		issue.code === "delete_failed"
		? issue.code
		: "unavailable";
}

function migrationBlockedError(agentDir?: string): GitTokenVaultError {
	const dir = resolveAgentDir(agentDir);
	const issue = storageIssues.get(dir);
	return new GitTokenVaultError(
		issue ? issueVaultCode(issue) : "unavailable",
		issue?.backend ?? currentGitTokenVaultBackend(),
		"plaintext token migration is pending; restore the OS credential store and retry",
	);
}

function accountsPath(agentDir?: string): string {
	return path.join(agentDir ?? getAgentDir(), "git-accounts.json");
}

function legacyTokenPath(agentDir?: string): string {
	return path.join(agentDir ?? getAgentDir(), "github-token.json");
}

/** Strip scheme/port/trailing slash; lowercase. A PAT form may hand us a
 *  full origin — the store only ever wants the bare host. */
export function normalizeGitHost(host: string): string {
	let h = host.trim().toLowerCase();
	h = h.replace(/^https?:\/\//, "").replace(/\/+$/, "");
	const slash = h.indexOf("/");
	if (slash >= 0) h = h.slice(0, slash);
	return h;
}

function maskTail(token: string): string {
	return `…${token.slice(-4)}`;
}

function emptyFile(): GitAccountsFile {
	return { version: 1, activeByHost: {}, accounts: [], repoBindings: {} };
}

function newestAccountForHost(
	accounts: readonly StoredGitAccountRecord[],
	host: string,
): StoredGitAccountRecord | undefined {
	return accounts.filter(a => a.host === host).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

function isRawAccount(value: unknown): value is RawAccountInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const a = value as RawAccountInput;
	if (typeof a.id !== "string" || typeof a.host !== "string") return false;
	return typeof a.token === "string" || (typeof a.credentialRef === "string" && a.credentialRef.trim().length > 0);
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeStore(store: GitAccountsFile): NormalizeResult {
	let changed = false;
	const oldToNew = new Map<string, string>();
	const byId = new Map<string, WorkingAccount>();
	const droppedRefs = new Set<string>();
	for (const rawSource of store.accounts as unknown as RawAccountInput[]) {
		const source = rawSource as RawAccountInput & { id: string; host: string };
		const originalId = source.id;
		const sourceScopes = normalizeGithubScopeList(source.scopes);
		if (source.scopes !== undefined && JSON.stringify(source.scopes) !== JSON.stringify(sourceScopes ?? null)) {
			changed = true;
		}
		const account: WorkingAccount = {
			id: originalId,
			host: source.host,
			kind: source.kind === "github" || source.kind === undefined ? "github" : "github",
			apiBase: source.apiBase ?? null,
			credentialRef: typeof source.credentialRef === "string" ? source.credentialRef.trim() : "",
			...(typeof source.tokenTail === "string" ? { tokenTail: source.tokenTail } : {}),
			...(typeof source.login === "string" ? { login: source.login } : {}),
			...(asNumber(source.userId) !== undefined ? { userId: asNumber(source.userId) } : {}),
			...(typeof source.email === "string" ? { email: source.email } : {}),
			...(sourceScopes ? { scopes: sourceScopes } : {}),
			updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : new Date(0).toISOString(),
			...(typeof source.invalidReason === "string" ? { invalidReason: source.invalidReason } : {}),
			...(typeof source.invalidAt === "string" ? { invalidAt: source.invalidAt } : {}),
			...(typeof source.token === "string" ? { token: source.token } : {}),
		};
		if (typeof source.token === "string") changed = true;
		const login = account.login?.trim() || undefined;
		const targetId = login ? `${account.host}/${login}` : account.id;
		if (targetId !== account.id) {
			account.id = targetId;
			changed = true;
		}
		if (typeof source.login === "string" && source.login !== (login ?? "")) {
			if (login) account.login = login;
			else delete account.login;
			changed = true;
		}
		if (!account.credentialRef) {
			account.credentialRef = targetId;
			changed = true;
		}
		if (typeof source.token === "string" && source.token.length > 0 && !account.tokenTail) {
			account.tokenTail = maskTail(source.token);
			changed = true;
		}
		oldToNew.set(originalId, account.id);
		const existing = byId.get(account.id);
		if (!existing) {
			byId.set(account.id, account);
			continue;
		}
		const existingCanonical = existing.id === originalId;
		const candidateCanonical = account.id === originalId;
		const preferCandidate =
			existingCanonical !== candidateCanonical
				? candidateCanonical
				: account.updatedAt.localeCompare(existing.updatedAt) > 0;
		if (preferCandidate) {
			if (existing.email && !account.email) account.email = existing.email;
			if (existing.credentialRef) droppedRefs.add(existing.credentialRef);
			byId.set(account.id, account);
		} else {
			if (account.email && !existing.email) existing.email = account.email;
			if (account.credentialRef) droppedRefs.add(account.credentialRef);
		}
		changed = true;
	}
	const accounts = [...byId.values()];
	if (accounts.length !== store.accounts.length) changed = true;
	if (accounts.length !== byId.size) changed = true;
	const activeByHost: Record<string, string> = { ...store.activeByHost };
	const seenHosts = new Set([...accounts.map(a => a.host), ...Object.keys(activeByHost)]);
	for (const host of seenHosts) {
		const current = activeByHost[host];
		const mapped = current ? (oldToNew.get(current) ?? current) : undefined;
		let next = mapped;
		if (!next || !byId.has(next)) {
			next = newestAccountForHost(accounts, host)?.id;
		}
		if (next) {
			if (activeByHost[host] !== next) activeByHost[host] = next;
		} else if (host in activeByHost) {
			delete activeByHost[host];
		}
		if (current !== activeByHost[host]) changed = true;
	}
	const repoBindings: Record<string, GitRepoBindingRecord> = {};
	for (const [rawKey, rawBinding] of Object.entries(store.repoBindings ?? {})) {
		if (!rawBinding || typeof rawBinding !== "object") {
			changed = true;
			continue;
		}
		const key = typeof rawKey === "string" ? rawKey : "";
		if (!key.startsWith("remote:") && !key.startsWith("path:")) {
			changed = true;
			continue;
		}
		const accountIdRaw = typeof rawBinding.accountId === "string" ? rawBinding.accountId : "";
		const accountId = oldToNew.get(accountIdRaw) ?? accountIdRaw;
		const account = byId.get(accountId);
		const host = typeof rawBinding.host === "string" ? rawBinding.host : "";
		if (!account || account.host !== host) {
			changed = true;
			continue;
		}
		const createdAt =
			typeof rawBinding.createdAt === "string" && rawBinding.createdAt !== ""
				? rawBinding.createdAt
				: new Date().toISOString();
		const next: GitRepoBindingRecord = { host, accountId, createdAt };
		const prev = store.repoBindings?.[rawKey];
		if (!prev || prev.host !== next.host || prev.accountId !== next.accountId || prev.createdAt !== next.createdAt) {
			changed = true;
		}
		repoBindings[key] = next;
	}
	if (Object.keys(store.repoBindings ?? {}).length !== Object.keys(repoBindings).length) changed = true;

	const storedAccounts: StoredGitAccountRecord[] = [];
	const pendingTokens = new Map<string, string>();
	for (const account of accounts) {
		const token = account.token;
		if (typeof token === "string" && token.length > 0) pendingTokens.set(account.credentialRef, token);
		const stored: StoredGitAccountRecord = {
			id: account.id,
			host: account.host,
			kind: account.kind,
			apiBase: account.apiBase,
			credentialRef: account.credentialRef,
			...(account.tokenTail !== undefined ? { tokenTail: account.tokenTail } : {}),
			...(account.login !== undefined ? { login: account.login } : {}),
			...(account.userId !== undefined ? { userId: account.userId } : {}),
			...(account.email !== undefined ? { email: account.email } : {}),
			...(account.scopes ? { scopes: account.scopes } : {}),
			updatedAt: account.updatedAt,
			...(account.invalidReason !== undefined ? { invalidReason: account.invalidReason } : {}),
			...(account.invalidAt !== undefined ? { invalidAt: account.invalidAt } : {}),
		};
		storedAccounts.push(stored);
	}
	const survivingRefs = new Set(storedAccounts.map(a => a.credentialRef));
	return {
		store: { version: 1, activeByHost, accounts: storedAccounts, repoBindings },
		pendingTokens,
		droppedRefs: [...droppedRefs].filter(ref => !survivingRefs.has(ref)),
		changed,
	};
}

function writeStore(store: GitAccountsFile, agentDir?: string): void {
	const dir = resolveAgentDir(agentDir);
	if (blockedMigrations.has(dir)) throw migrationBlockedError(agentDir);
	const file = accountsPath(agentDir);
	const tmp = `${file}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (err) {
		try {
			fs.unlinkSync(tmp);
		} catch {
			// best effort
		}
		throw err;
	}
}

function commitMigration(
	normalized: NormalizeResult,
	agentDir?: string,
	opts: { legacy?: boolean; forceWrite?: boolean } = {},
): GitAccountsFile {
	const dir = resolveAgentDir(agentDir);
	const store = normalized.store;
	if (normalized.pendingTokens.size > 0) {
		try {
			const vault = getGitTokenVault();
			for (const [ref, token] of normalized.pendingTokens) {
				vault.set(dir, ref, token);
			}
			// Tokens are now in the secure store, so the metadata rewrite is
			// allowed even when an earlier attempt had blocked migration.
			blockedMigrations.delete(dir);
		} catch (err) {
			recordVaultIssue(dir, err, "unavailable");
			blockedMigrations.add(dir);
			return store;
		}
	}
	for (const ref of normalized.droppedRefs) {
		try {
			getGitTokenVault().delete(dir, ref);
		} catch (err) {
			recordVaultIssue(dir, err, "delete_failed");
		}
	}
	if (normalized.changed || opts.forceWrite) {
		try {
			writeStore(store, agentDir);
		} catch (err) {
			if (err instanceof GitTokenVaultError && blockedMigrations.has(dir)) {
				return store;
			}
			const issue = recordVaultIssue(dir, err, "write_failed");
			if (normalized.pendingTokens.size > 0) blockedMigrations.add(dir);
			if (opts.legacy) {
				storageIssues.set(dir, issue);
			}
			return store;
		}
	}
	if (opts.legacy) {
		try {
			fs.unlinkSync(legacyTokenPath(agentDir));
		} catch {
			// already gone / not ours to delete
		}
	}
	if (normalized.pendingTokens.size > 0) clearIssue(agentDir);
	else if (storageIssues.get(dir)?.code === "store_corrupt") clearIssue(agentDir);
	return store;
}

/** Read metadata, migrating inline plaintext tokens / legacy single-token file. */
function readStore(agentDir?: string): GitAccountsFile {
	const dir = resolveAgentDir(agentDir);
	const file = accountsPath(agentDir);
	let rawText: string | null = null;
	try {
		rawText = fs.readFileSync(file, "utf8");
	} catch {
		// missing — try legacy
	}
	if (rawText !== null) {
		try {
			const parsed = JSON.parse(rawText) as Partial<GitAccountsFile> & { accounts?: unknown };
			if (Array.isArray(parsed.accounts)) {
				const rawAccounts = parsed.accounts.filter(isRawAccount);
				const normalized = normalizeStore({
					version: 1,
					activeByHost:
						parsed.activeByHost && typeof parsed.activeByHost === "object" && !Array.isArray(parsed.activeByHost)
							? (parsed.activeByHost as Record<string, string>)
							: {},
					accounts: rawAccounts as unknown as StoredGitAccountRecord[],
					repoBindings:
						parsed.repoBindings && typeof parsed.repoBindings === "object" && !Array.isArray(parsed.repoBindings)
							? (parsed.repoBindings as Record<string, GitRepoBindingRecord>)
							: {},
				});
				return commitMigration(normalized, agentDir);
			}
		} catch {
			// missing or corrupt → fall through to legacy/migration
		}
	}
	// First run on an upgraded install: adopt the old github-token.json.
	let legacyRaw: string | null = null;
	try {
		legacyRaw = fs.readFileSync(legacyTokenPath(agentDir), "utf8");
	} catch {
		// no legacy file — fresh install
	}
	if (legacyRaw !== null) {
		try {
			const parsed = JSON.parse(legacyRaw) as {
				token?: string;
				login?: string;
				email?: string;
				updatedAt?: string;
			};
			if (typeof parsed.token === "string" && parsed.token.length > 0) {
				const working = buildWorkingAccount({
					host: "github.com",
					kind: "github",
					apiBase: null,
					token: parsed.token,
					login: typeof parsed.login === "string" ? parsed.login : undefined,
					email: typeof parsed.email === "string" ? parsed.email : undefined,
					updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : undefined,
				});
				const stored = toStored(working);
				const migrated: NormalizeResult = {
					store: {
						version: 1,
						activeByHost: { [stored.host]: stored.id },
						accounts: [stored],
						repoBindings: {},
					},
					pendingTokens: new Map([[stored.credentialRef, parsed.token]]),
					droppedRefs: [],
					changed: true,
				};
				return commitMigration(migrated, agentDir, { legacy: true });
			}
		} catch {
			// corrupt legacy file — fall through to empty store
		}
		try {
			fs.unlinkSync(legacyTokenPath(agentDir));
		} catch {
			// best effort
		}
	}
	if (rawText !== null) {
		recordStoreIssue(
			agentDir,
			"Git account metadata file (git-accounts.json) is unreadable; account list fell back to the legacy source or empty state.",
		);
	}
	return emptyFile();
}

function buildWorkingAccount(input: {
	host: string;
	kind: GitAccountKind;
	apiBase: string | null;
	token: string;
	login?: string;
	userId?: number;
	email?: string;
	scopes?: string[];
	updatedAt?: string;
	credentialRef?: string;
}): WorkingAccount {
	const host = normalizeGitHost(input.host);
	const login = input.login?.trim() ? input.login.trim() : undefined;
	const id = `${host}/${login ?? "pat"}`;
	const credentialRef = input.credentialRef?.trim() || id;
	const scopes = normalizeGithubScopeList(input.scopes);
	return {
		id,
		host,
		kind: input.kind,
		apiBase: input.apiBase ?? DEFAULT_API_BASE[input.kind] ?? null,
		credentialRef,
		tokenTail: maskTail(input.token),
		token: input.token,
		login,
		...(typeof input.userId === "number" && Number.isFinite(input.userId) ? { userId: input.userId } : {}),
		email: input.email?.trim() ? input.email.trim() : undefined,
		...(scopes ? { scopes } : {}),
		updatedAt: input.updatedAt ?? new Date().toISOString(),
	};
}

function toStored(account: WorkingAccount): StoredGitAccountRecord {
	return {
		id: account.id,
		host: account.host,
		kind: account.kind,
		apiBase: account.apiBase,
		credentialRef: account.credentialRef,
		...(account.tokenTail !== undefined ? { tokenTail: account.tokenTail } : {}),
		...(account.login !== undefined ? { login: account.login } : {}),
		...(account.userId !== undefined ? { userId: account.userId } : {}),
		...(account.email !== undefined ? { email: account.email } : {}),
		...(account.scopes ? { scopes: account.scopes } : {}),
		updatedAt: account.updatedAt,
		...(account.invalidReason !== undefined ? { invalidReason: account.invalidReason } : {}),
		...(account.invalidAt !== undefined ? { invalidAt: account.invalidAt } : {}),
	};
}

function toPublic(stored: StoredGitAccountRecord, activeByHost: Record<string, string>): GitAccountPublic {
	return {
		id: stored.id,
		host: stored.host,
		kind: stored.kind,
		apiBase: stored.apiBase,
		login: stored.login,
		...(stored.userId !== undefined ? { userId: stored.userId } : {}),
		email: stored.email,
		...(stored.scopes ? { scopes: stored.scopes } : {}),
		updatedAt: stored.updatedAt,
		active: activeByHost[stored.host] === stored.id,
		tokenTail: stored.tokenTail ?? "",
		...(stored.invalidReason ? { invalidReason: stored.invalidReason } : {}),
	};
}

function hydrateStoredAccount(agentDir: string | undefined, stored: StoredGitAccountRecord): GitAccountRecord | null {
	let token: string | null;
	try {
		token = getGitTokenVault().get(resolveAgentDir(agentDir), stored.credentialRef);
	} catch (err) {
		recordVaultIssue(resolveAgentDir(agentDir), err, "unavailable");
		return null;
	}
	if (token === null || token === "") {
		recordVaultIssue(
			resolveAgentDir(agentDir),
			new GitTokenVaultError(
				"corrupted",
				currentGitTokenVaultBackend(),
				"the token entry is missing from secure storage",
			),
			"corrupted",
		);
		return null;
	}
	return {
		...stored,
		token,
		tokenTail: stored.tokenTail ?? maskTail(token),
	};
}

/** All accounts, newest first per host, with the raw token masked out. */
export function listGitAccounts(agentDir?: string): GitAccountPublic[] {
	const store = readStore(agentDir);
	const active = store.activeByHost;
	return [...store.accounts]
		.sort((a, b) => (a.host === b.host ? b.updatedAt.localeCompare(a.updatedAt) : a.host.localeCompare(b.host)))
		.map(stored => {
			if (stored.tokenTail === undefined) {
				try {
					const token = getGitTokenVault().get(resolveAgentDir(agentDir), stored.credentialRef);
					if (token) stored.tokenTail = maskTail(token);
				} catch (err) {
					recordVaultIssue(resolveAgentDir(agentDir), err, "unavailable");
				}
			}
			return toPublic(stored, active);
		});
}

function toRepoBindingView(key: string, binding: GitRepoBindingRecord, store: GitAccountsFile): GitRepoBindingView {
	const account = store.accounts.find(a => a.id === binding.accountId);
	return {
		key,
		kind: key.startsWith("remote:") ? "remote" : "path",
		host: binding.host,
		accountId: binding.accountId,
		...(account?.login ? { accountLogin: account.login } : {}),
		accountActive: store.activeByHost[binding.host] === binding.accountId,
		createdAt: binding.createdAt,
	};
}

/** All repo → account bindings, sorted by key, with resolved account metadata. */
export function listRepoBindings(agentDir?: string): GitRepoBindingView[] {
	const store = readStore(agentDir);
	return Object.keys(store.repoBindings)
		.sort((a, b) => a.localeCompare(b))
		.map(key => toRepoBindingView(key, store.repoBindings[key]!, store));
}

/** Bind a canonical repo key to a same-host account. Returns the view, or
 *  null when the account does not exist / belongs to another host / the key
 *  is malformed. Never copies the token into the binding. */
export function setRepoBinding(input: GitRepoBindingInput, agentDir?: string): GitRepoBindingView | null {
	const key = input.key.trim();
	if (!key.startsWith("remote:") && !key.startsWith("path:")) return null;
	const host = normalizeGitHost(input.host);
	if (!host) return null;
	if (key.startsWith("remote:")) {
		const rest = key.slice("remote:".length);
		const slash = rest.indexOf("/");
		const keyHost = slash > 0 ? normalizeGitHost(rest.slice(0, slash)) : "";
		if (!keyHost || keyHost !== host) return null;
	}
	const store = readStore(agentDir);
	const account = store.accounts.find(a => a.id === input.accountId);
	if (!account || account.host !== host) return null;
	const existing = store.repoBindings[key];
	const binding: GitRepoBindingRecord = {
		host,
		accountId: account.id,
		createdAt: existing?.createdAt ?? new Date().toISOString(),
	};
	store.repoBindings[key] = binding;
	try {
		writeStore(store, agentDir);
	} catch {
		// same tolerance as the account writers: the live store may be unavailable
	}
	return toRepoBindingView(key, binding, store);
}

/** Remove one repo binding. Returns whether it existed. */
export function clearRepoBinding(key: string, agentDir?: string): boolean {
	const store = readStore(agentDir);
	if (!(key in store.repoBindings)) return false;
	delete store.repoBindings[key];
	try {
		writeStore(store, agentDir);
	} catch {
		// best effort
	}
	return true;
}

/** The account bound to a canonical repo key, with its token (for credential
 *  injection only). Returns null when the key is unbound or the token cannot
 *  be read from secure storage. */
export function repoBindingAccount(key: string, agentDir?: string): GitAccountRecord | null {
	const store = readStore(agentDir);
	const binding = store.repoBindings[key];
	if (!binding) return null;
	const stored = store.accounts.find(a => a.id === binding.accountId && a.host === binding.host);
	if (!stored) return null;
	return (
		hydrateStoredAccount(agentDir, stored) ?? {
			...stored,
			token: "",
			tokenTail: stored.tokenTail ?? "",
		}
	);
}

/**
 * The credential RPC handlers spawn with (GH_TOKEN). One account per host
 * is active; adding an account makes it active (it was just validated, the
 * stale one was not). Fails closed to null when secure storage cannot read it.
 */
export function activeTokenForHost(host: string, agentDir?: string): GitAccountRecord | null {
	const store = readStore(agentDir);
	const id = store.activeByHost[normalizeGitHost(host)];
	if (!id) return null;
	const stored = store.accounts.find(a => a.id === id);
	if (!stored) return null;
	return hydrateStoredAccount(agentDir, stored);
}

/** Make an existing account the active credential for its host. Returns the
 *  record or null when the id is unknown; never touches any gh keyring. */
export function setActiveGitAccount(id: string, agentDir?: string): GitAccountRecord | null {
	const store = readStore(agentDir);
	const account = store.accounts.find(a => a.id === id);
	if (!account) return null;
	store.activeByHost[account.host] = account.id;
	try {
		writeStore(store, agentDir);
	} catch (err) {
		if (err instanceof GitTokenVaultError) throw err;
		// same tolerance as upsert: the live store may be unavailable
	}
	return { ...account, token: "" };
}

/** Insert or replace an account for (host, login) — same login re-login
 *  replaces the token, a different login adds a second account. Makes the
 *  account active for its host. Returns the stored record. Throws when secure
 *  storage cannot persist the token (no plaintext fallback). */
export function upsertGitAccount(
	input: {
		host: string;
		kind: GitAccountKind;
		apiBase?: string | null;
		token: string;
		login?: string;
		userId?: number;
		email?: string;
		scopes?: string[];
	},
	agentDir?: string,
): GitAccountRecord {
	const dir = resolveAgentDir(agentDir);
	const store = readStore(agentDir);
	if (blockedMigrations.has(dir)) throw migrationBlockedError(agentDir);
	const account = buildWorkingAccount({
		...input,
		apiBase: input.apiBase ?? null,
	});
	const sameId = store.accounts.find(a => a.id === account.id);
	// A zombie `host/pat` entry carrying the same login is superseded by the
	// canonical login id; drop it so a re-login never leaves two accounts and
	// move any repo bindings pointing at the zombie to the surviving account.
	const supersededRefs: string[] = [];
	if (account.login) {
		const superseded = store.accounts
			.filter(
				a =>
					a.host === account.host &&
					a.login?.toLowerCase() === account.login!.toLowerCase() &&
					a.id === `${a.host}/pat`,
			)
			.map(a => a.id);
		if (superseded.length > 0) {
			for (const removed of store.accounts.filter(a => superseded.includes(a.id))) {
				if (removed.credentialRef && removed.credentialRef !== sameId?.credentialRef) {
					supersededRefs.push(removed.credentialRef);
				}
			}
			store.accounts = store.accounts.filter(a => !superseded.includes(a.id));
			for (const [key, binding] of Object.entries(store.repoBindings)) {
				if (superseded.includes(binding.accountId)) {
					store.repoBindings[key] = { ...binding, accountId: account.id, host: account.host };
				}
			}
		}
	}
	account.credentialRef = sameId?.credentialRef ?? account.id;
	if (store.accounts.some(a => a.id !== account.id && a.credentialRef === account.credentialRef)) {
		account.credentialRef = `${account.id}#${randomUUID().slice(0, 8)}`;
	}
	try {
		getGitTokenVault().set(dir, account.credentialRef, input.token);
	} catch (err) {
		recordVaultIssue(dir, err, "unavailable");
		if (err instanceof GitTokenVaultError) throw err;
		const rawMessage = gitTokenVaultErrorText(err);
		const safeMessage = rawMessage
			.split(input.token)
			.join("[secret]")
			.split(Buffer.from(input.token, "utf8").toString("base64"))
			.join("[secret]");
		throw new GitTokenVaultError("write_failed", currentGitTokenVaultBackend(), safeMessage);
	}
	const stored = toStored(account);
	const idx = store.accounts.findIndex(a => a.id === account.id);
	if (idx >= 0) store.accounts[idx] = stored;
	else store.accounts.push(stored);
	store.activeByHost[account.host] = account.id;
	try {
		writeStore(store, agentDir);
	} catch (err) {
		const issue = recordVaultIssue(dir, err, "write_failed");
		throw new GitTokenVaultError(
			issue.code === "write_failed" ? "write_failed" : "unavailable",
			issue.backend,
			issue.message,
		);
	}
	clearIssue(agentDir);
	for (const ref of supersededRefs) {
		if (ref === account.credentialRef) continue;
		try {
			getGitTokenVault().delete(dir, ref);
		} catch (err) {
			recordVaultIssue(dir, err, "delete_failed");
		}
	}
	return { ...stored, token: input.token, tokenTail: maskTail(input.token) };
}

/** Merge a fresh identity lookup into the active account of a host —
 *  the background `gh api user` refresh must not clobber a concurrent
 *  re-login's newer token, so only identity fields move. A first device-flow
 *  login that wrote the placeholder `host/pat` account migrates its id to the
 *  canonical `host/login` and repairs the host pointer. */
export function updateGitAccountIdentity(
	host: string,
	identity: { login?: string; email?: string; userId?: number },
	agentDir?: string,
): void {
	const store = readStore(agentDir);
	const normalizedHost = normalizeGitHost(host);
	const id = store.activeByHost[normalizedHost];
	if (!id) return;
	const account = store.accounts.find(a => a.id === id);
	if (!account) return;
	const login = identity.login?.trim();
	if (login) {
		const canonical = `${normalizedHost}/${login}`;
		const previousId = account.id;
		if (account.id !== canonical) {
			// Merge into an existing canonical account if one exists (e.g. a
			// previous identity refresh already created it), keeping this
			// active account's token as the current credential.
			store.accounts = store.accounts.filter(a => a.id !== canonical || a.id === account.id);
			account.id = canonical;
			store.activeByHost[normalizedHost] = canonical;
			for (const [key, binding] of Object.entries(store.repoBindings)) {
				if (binding.accountId === previousId) {
					store.repoBindings[key] = { ...binding, accountId: canonical, host: account.host };
				}
			}
		}
		account.login = login;
	}
	if (identity.email?.trim()) account.email = identity.email.trim();
	if (typeof identity.userId === "number" && Number.isFinite(identity.userId)) account.userId = identity.userId;
	if (login || identity.email?.trim() || identity.userId !== undefined) {
		delete account.invalidReason;
		delete account.invalidAt;
	}
	account.updatedAt = new Date().toISOString();
	try {
		writeStore(store, agentDir);
	} catch {
		// same tolerance as the legacy write
	}
}

/** Replace the active account's observed OAuth scope list (from a token
 *  response or `X-OAuth-Scopes`). Pass undefined when the host reported no
 *  scope information: the existing metadata is left untouched rather than
 *  guessed. */
export function updateGitAccountScopes(host: string, scopes: readonly string[] | undefined, agentDir?: string): void {
	if (scopes === undefined) return;
	const store = readStore(agentDir);
	const id = store.activeByHost[normalizeGitHost(host)];
	if (!id) return;
	const account = store.accounts.find(a => a.id === id);
	if (!account) return;
	const normalized = normalizeGithubScopeList([...scopes]);
	if (JSON.stringify(account.scopes ?? null) === JSON.stringify(normalized ?? null)) return;
	if (normalized) account.scopes = normalized;
	else delete account.scopes;
	try {
		writeStore(store, agentDir);
	} catch {
		// best effort: scope metadata only refines diagnostics
	}
}

/** Mark an account's stored credential rejected (e.g. 401) until reconnected. */
export function markGitAccountInvalid(host: string, reason: string, agentDir?: string): void {
	const store = readStore(agentDir);
	const id = store.activeByHost[normalizeGitHost(host)];
	if (!id) return;
	const account = store.accounts.find(a => a.id === id);
	if (!account || account.invalidReason === reason) return;
	account.invalidReason = reason;
	account.invalidAt = new Date().toISOString();
	try {
		writeStore(store, agentDir);
	} catch {
		// best effort: a rejected token still fails at call time
	}
}

/** Clear a previously-recorded invalidation after a successful validation. */
export function markGitAccountValid(host: string, agentDir?: string): void {
	const store = readStore(agentDir);
	const id = store.activeByHost[normalizeGitHost(host)];
	if (!id) return;
	const account = store.accounts.find(a => a.id === id);
	if (!account || (!account.invalidReason && !account.invalidAt)) return;
	delete account.invalidReason;
	delete account.invalidAt;
	try {
		writeStore(store, agentDir);
	} catch {
		// best effort
	}
}

/** Remove one account. When it was the host's active credential, promote the
 *  host's most recently updated remaining account; only an empty host falls
 *  back to the gh CLI keyring (and that pointer is cleared explicitly). The
 *  secure-storage entry must be deleted first; a failure throws and leaves the
 *  metadata intact for a retry. */
export function removeGitAccount(id: string, agentDir?: string): boolean {
	const dir = resolveAgentDir(agentDir);
	const store = readStore(agentDir);
	if (blockedMigrations.has(dir)) throw migrationBlockedError(agentDir);
	const target = store.accounts.find(a => a.id === id);
	if (!target) return false;
	try {
		getGitTokenVault().delete(dir, target.credentialRef);
	} catch (err) {
		recordVaultIssue(dir, err, "delete_failed");
		throw err instanceof GitTokenVaultError
			? err
			: new GitTokenVaultError("delete_failed", currentGitTokenVaultBackend(), gitTokenVaultErrorText(err));
	}
	store.accounts = store.accounts.filter(a => a.id !== id);
	for (const [key, binding] of Object.entries(store.repoBindings)) {
		if (binding.accountId === id) delete store.repoBindings[key];
	}
	if (store.activeByHost[target.host] === id) {
		const next = newestAccountForHost(store.accounts, target.host);
		if (next) store.activeByHost[target.host] = next.id;
		else delete store.activeByHost[target.host];
	}
	try {
		writeStore(store, agentDir);
	} catch (err) {
		const issue = recordVaultIssue(dir, err, "write_failed");
		if (issue.code !== "write_failed")
			throw new GitTokenVaultError(issueVaultCode(issue), issue.backend, issue.message);
	}
	clearIssue(agentDir);
	return true;
}

/** Remove every stored git account (explicit "disconnect all"). Returns the
 *  host list that was cleared so callers can decide what gh keyring to drop.
 *  Secure-storage entries are cleared first; failure throws without rewriting
 *  metadata so the operation can be retried. */
export function removeAllGitAccounts(agentDir?: string): { removed: number; hosts: string[] } {
	const dir = resolveAgentDir(agentDir);
	const store = readStore(agentDir);
	if (blockedMigrations.has(dir)) throw migrationBlockedError(agentDir);
	const hosts = [...new Set(store.accounts.map(a => a.host))];
	const removed = store.accounts.length;
	if (removed === 0) return { removed: 0, hosts: [] };
	for (const ref of new Set(store.accounts.map(a => a.credentialRef))) {
		try {
			getGitTokenVault().delete(dir, ref);
		} catch (err) {
			recordVaultIssue(dir, err, "delete_failed");
			throw err instanceof GitTokenVaultError
				? err
				: new GitTokenVaultError("delete_failed", currentGitTokenVaultBackend(), gitTokenVaultErrorText(err));
		}
	}
	store.accounts = [];
	store.activeByHost = {};
	store.repoBindings = {};
	try {
		writeStore(store, agentDir);
	} catch (err) {
		const issue = recordVaultIssue(dir, err, "write_failed");
		if (issue.code !== "write_failed")
			throw new GitTokenVaultError(issueVaultCode(issue), issue.backend, issue.message);
	}
	clearIssue(agentDir);
	return { removed, hosts };
}

/**
 * The REST origin a host answers on. github.com is api.github.com; a
 * self-hosted GitHub Enterprise / compatible host answers under /api/v3.
 */
export function gitApiBaseForHost(host: string): string {
	const h = normalizeGitHost(host);
	return h === "github.com" ? "https://api.github.com" : `https://${h}/api/v3`;
}

/**
 * Validate a personal access token against the host's REST API and return
 * the identity it belongs to. `fetchImpl` is injectable so tests stay
 * offline. The token is sent as a Bearer credential and never persisted
 * here — callers upsert only after validation succeeds.
 */
export async function validateGitHubToken(
	host: string,
	token: string,
	fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
	timeoutMs: number = 10_000,
): Promise<{ login?: string; email?: string; userId?: number; scopes?: string[] } | { error: string }> {
	const apiBase = gitApiBaseForHost(host);
	let resp: Response;
	try {
		resp = await fetchImpl(`${apiBase}/user`, {
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2022-11-28",
			},
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (err) {
		return {
			error:
				err instanceof Error && err.name === "TimeoutError"
					? `timed out reaching ${apiBase}`
					: `cannot reach ${apiBase} (${err instanceof Error ? err.message : String(err)})`,
		};
	}
	if (resp.status === 401 || resp.status === 403) return { error: "token rejected by the host (401)" };
	if (!resp.ok) return { error: `host answered ${resp.status}` };
	const body = (await resp.json().catch(() => ({}))) as { login?: unknown; email?: unknown; id?: unknown };
	const scopes = parseGithubScopesHeader(resp.headers.get("x-oauth-scopes"));
	return {
		login: typeof body.login === "string" ? body.login : undefined,
		email: typeof body.email === "string" ? body.email : undefined,
		userId: typeof body.id === "number" && Number.isFinite(body.id) ? body.id : undefined,
		...(scopes ? { scopes } : {}),
	};
}

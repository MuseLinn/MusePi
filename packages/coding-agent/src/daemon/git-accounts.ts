/**
 * Git host accounts — the daemon's one store for source-control credentials.
 *
 * One JSON document per agent dir (`git-accounts.json`, mode 0600) holds
 * every connected account keyed by host, with one ACTIVE account per host.
 * The GUI lists accounts with masked tokens; RPC handlers receive the raw
 * token only through `activeTokenForHost`.
 *
 * Why a store instead of the old single `github-token.json`: the previous
 * shape held exactly one token for exactly github.com — no second account,
 * no enterprise host, no notion of which login a token belongs to. The
 * host-keyed shape is the persistence half of the provider-descriptor git
 * model (GitHub / GitHub Enterprise / GitLab / Gitea / Forgejo all reduce
 * to host + apiBase + token); hosts this build cannot drive yet simply
 * never get an account.
 *
 * Legacy migration: `github-token.json` (token/login/email/updatedAt)
 * imports as the active `github.com` account on first read, then the old
 * file is removed — one source of truth from then on.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";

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
	/** Raw credential. Never leaves this module except via activeTokenForHost. */
	token: string;
	login?: string;
	/** Numeric GitHub user id — lets the UI generate `<id>+<login>@users.noreply.github.com`. */
	userId?: number;
	email?: string;
	updatedAt: string;
	/** Last identity/credential validation failure (e.g. 401). Cleared on a new token or success. */
	invalidReason?: string;
	invalidAt?: string;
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

interface GitAccountsFile {
	version: 1;
	/** Account id carrying RPCs for each host. */
	activeByHost: Record<string, string>;
	accounts: GitAccountRecord[];
	/** Per-repo identity overrides; unbound repos fall back to activeByHost. */
	repoBindings: Record<string, GitRepoBindingRecord>;
}

const DEFAULT_API_BASE: Record<GitAccountKind, string | null> = {
	github: "https://api.github.com",
};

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

function newestAccountForHost(accounts: readonly GitAccountRecord[], host: string): GitAccountRecord | undefined {
	return accounts.filter(a => a.host === host).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/**
 * Repair legacy/duplicate document shapes on load: an account whose id still
 * says `github.com/pat` but now carries a login is migrated to the canonical
 * `host/login` id; a same-login zombie is dropped (preferring the newer token);
 * `activeByHost` pointers always point at a surviving account (promoting the
 * newest same-host account when the old pointer dangled).
 */
function normalizeStore(store: GitAccountsFile): { store: GitAccountsFile; changed: boolean } {
	let changed = false;
	const oldToNew = new Map<string, string>();
	const byId = new Map<string, GitAccountRecord>();
	for (const source of store.accounts) {
		const account = { ...source };
		const login = account.login?.trim() || undefined;
		const targetId = login ? `${account.host}/${login}` : account.id;
		if (targetId !== account.id) {
			account.id = targetId;
			changed = true;
		}
		if (typeof source.login === "string" && source.login !== (login ?? "")) {
			if (login) account.login = login;
			else delete account.login;
		}
		oldToNew.set(source.id, account.id);
		const existing = byId.get(account.id);
		if (!existing) {
			byId.set(account.id, account);
			continue;
		}
		const existingCanonical = existing.id === source.id;
		const candidateCanonical = account.id === source.id;
		const preferCandidate =
			existingCanonical !== candidateCanonical
				? candidateCanonical
				: account.updatedAt.localeCompare(existing.updatedAt) > 0;
		if (preferCandidate) {
			if (existing.email && !account.email) account.email = existing.email;
			byId.set(account.id, account);
		} else if (account.email && !existing.email) {
			existing.email = account.email;
		}
		changed = true;
	}
	const accounts = [...byId.values()];
	if (accounts.length !== store.accounts.length) changed = true;
	const activeByHost: Record<string, string> = { ...store.activeByHost };
	const seenHosts = new Set([...accounts.map(a => a.host), ...Object.keys(activeByHost)]);
	for (const host of seenHosts) {
		const current = activeByHost[host];
		const mapped = current ? (oldToNew.get(current) ?? current) : undefined;
		let next = mapped;
		if (!next || !byId.has(next)) {
			const promote = newestAccountForHost(accounts, host);
			next = promote?.id;
		}
		if (next) {
			if (activeByHost[host] !== next) activeByHost[host] = next;
		} else if (host in activeByHost) {
			delete activeByHost[host];
		}
		if (current !== activeByHost[host]) changed = true;
	}
	const normalized: GitAccountsFile = { version: 1, activeByHost, accounts, repoBindings: {} };
	// Repo bindings are cleaned alongside accounts: remap ids renamed during
	// normalization, drop malformed keys and bindings whose account vanished
	// or changed host, so an unbound repo falls back to the host active
	// account instead of pointing at a nonexistent credential.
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
		normalized.repoBindings[key] = next;
	}
	if (Object.keys(store.repoBindings ?? {}).length !== Object.keys(normalized.repoBindings).length) changed = true;
	if (JSON.stringify(normalized) !== JSON.stringify(store)) changed = true;
	return { store: normalized, changed };
}

/** Read the store, migrating the legacy single-token file on first use. */
function readStore(agentDir?: string): GitAccountsFile {
	const file = accountsPath(agentDir);
	try {
		const raw = fs.readFileSync(file, "utf8");
		const parsed = JSON.parse(raw) as Partial<GitAccountsFile>;
		if (Array.isArray(parsed.accounts)) {
			const normalized = normalizeStore({
				version: 1,
				activeByHost: parsed.activeByHost && typeof parsed.activeByHost === "object" ? parsed.activeByHost : {},
				accounts: parsed.accounts.filter(
					(a): a is GitAccountRecord =>
						typeof a?.id === "string" && typeof a?.host === "string" && typeof a?.token === "string",
				),
				repoBindings:
					parsed.repoBindings && typeof parsed.repoBindings === "object" && !Array.isArray(parsed.repoBindings)
						? (parsed.repoBindings as Record<string, GitRepoBindingRecord>)
						: {},
			});
			if (normalized.changed) writeStore(normalized.store, agentDir);
			return normalized.store;
		}
	} catch {
		// missing or corrupt → fall through to legacy/migration
	}
	// First run on an upgraded install: adopt the old github-token.json.
	try {
		const raw = fs.readFileSync(legacyTokenPath(agentDir), "utf8");
		const parsed = JSON.parse(raw) as { token?: string; login?: string; email?: string; updatedAt?: string };
		if (typeof parsed.token === "string" && parsed.token.length > 0) {
			const account = buildAccount({
				host: "github.com",
				kind: "github",
				apiBase: null,
				token: parsed.token,
				login: typeof parsed.login === "string" ? parsed.login : undefined,
				email: typeof parsed.email === "string" ? parsed.email : undefined,
				updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : undefined,
			});
			const migrated: GitAccountsFile = {
				version: 1,
				activeByHost: { "github.com": account.id },
				accounts: [account],
				repoBindings: {},
			};
			writeStore(migrated, agentDir);
			try {
				fs.unlinkSync(legacyTokenPath(agentDir));
			} catch {
				// leave the orphan — the new file is authoritative from here
			}
			return migrated;
		}
	} catch {
		// no legacy file — fresh install
	}
	try {
		fs.unlinkSync(legacyTokenPath(agentDir));
	} catch {
		// already gone / not ours to delete
	}
	return emptyFile();
}

function writeStore(store: GitAccountsFile, agentDir?: string): void {
	fs.writeFileSync(accountsPath(agentDir), JSON.stringify(store, null, 2), { mode: 0o600 });
}

function buildAccount(input: {
	host: string;
	kind: GitAccountKind;
	apiBase: string | null;
	token: string;
	login?: string;
	userId?: number;
	email?: string;
	updatedAt?: string;
}): GitAccountRecord {
	const host = normalizeGitHost(input.host);
	const login = input.login?.trim() ? input.login.trim() : undefined;
	return {
		id: `${host}/${login ?? "pat"}`,
		host,
		kind: input.kind,
		apiBase: input.apiBase ?? DEFAULT_API_BASE[input.kind] ?? null,
		token: input.token,
		login,
		...(typeof input.userId === "number" && Number.isFinite(input.userId) ? { userId: input.userId } : {}),
		email: input.email?.trim() ? input.email.trim() : undefined,
		updatedAt: input.updatedAt ?? new Date().toISOString(),
	};
}

/** All accounts, newest first per host, with the raw token masked out. */
export function listGitAccounts(agentDir?: string): GitAccountPublic[] {
	const store = readStore(agentDir);
	const active = store.activeByHost;
	return [...store.accounts]
		.sort((a, b) => (a.host === b.host ? b.updatedAt.localeCompare(a.updatedAt) : a.host.localeCompare(b.host)))
		.map(a => ({
			id: a.id,
			host: a.host,
			kind: a.kind,
			apiBase: a.apiBase,
			login: a.login,
			...(a.userId !== undefined ? { userId: a.userId } : {}),
			email: a.email,
			updatedAt: a.updatedAt,
			active: active[a.host] === a.id,
			tokenTail: maskTail(a.token),
			...(a.invalidReason ? { invalidReason: a.invalidReason } : {}),
		}));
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
 *  injection only). Returns null when the key is unbound. */
export function repoBindingAccount(key: string, agentDir?: string): GitAccountRecord | null {
	const store = readStore(agentDir);
	const binding = store.repoBindings[key];
	if (!binding) return null;
	return store.accounts.find(a => a.id === binding.accountId && a.host === binding.host) ?? null;
}

/**
 * The credential RPC handlers spawn with (GH_TOKEN). One account per host
 * is active; adding an account makes it active (it was just validated, the
 * stale one was not).
 */
export function activeTokenForHost(host: string, agentDir?: string): GitAccountRecord | null {
	const store = readStore(agentDir);
	const id = store.activeByHost[normalizeGitHost(host)];
	if (!id) return null;
	return store.accounts.find(a => a.id === id) ?? null;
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
	} catch {
		// same tolerance as upsert: the live store may be unavailable
	}
	return account;
}

/** Insert or replace an account for (host, login) — same login re-login
 *  replaces the token, a different login adds a second account. Makes the
 *  account active for its host. Returns the stored record. */
export function upsertGitAccount(
	input: {
		host: string;
		kind: GitAccountKind;
		apiBase?: string | null;
		token: string;
		login?: string;
		userId?: number;
		email?: string;
	},
	agentDir?: string,
): GitAccountRecord {
	const store = readStore(agentDir);
	const account = buildAccount({ ...input, apiBase: input.apiBase ?? null });
	// A zombie `host/pat` entry carrying the same login is superseded by the
	// canonical login id; drop it so a re-login never leaves two accounts and
	// move any repo bindings pointing at the zombie to the surviving account.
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
			store.accounts = store.accounts.filter(a => !superseded.includes(a.id));
			for (const [key, binding] of Object.entries(store.repoBindings)) {
				if (superseded.includes(binding.accountId)) {
					store.repoBindings[key] = { ...binding, accountId: account.id, host: account.host };
				}
			}
		}
	}
	// Same account (same id) is replaced in place; everything else keeps
	// its slot so list ordering stays stable across a re-login.
	const idx = store.accounts.findIndex(a => a.id === account.id);
	if (idx >= 0) store.accounts[idx] = account;
	else store.accounts.push(account);
	store.activeByHost[account.host] = account.id;
	try {
		writeStore(store, agentDir);
	} catch {
		// agent dir unavailable — account lost on restart, same tolerance
		// the legacy file had
	}
	return account;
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
 *  back to the gh CLI keyring (and that pointer is cleared explicitly). */
export function removeGitAccount(id: string, agentDir?: string): boolean {
	const store = readStore(agentDir);
	const target = store.accounts.find(a => a.id === id);
	if (!target) return false;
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
	} catch {
		// removal stays in-memory for this process — same tolerance as above
	}
	return true;
}

/** Remove every stored git account (explicit "disconnect all"). Returns the
 *  host list that was cleared so callers can decide what gh keyring to drop. */
export function removeAllGitAccounts(agentDir?: string): { removed: number; hosts: string[] } {
	const store = readStore(agentDir);
	const hosts = [...new Set(store.accounts.map(a => a.host))];
	const removed = store.accounts.length;
	if (removed === 0) return { removed: 0, hosts: [] };
	store.accounts = [];
	store.activeByHost = {};
	store.repoBindings = {};
	try {
		writeStore(store, agentDir);
	} catch {
		// best effort
	}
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
): Promise<{ login?: string; email?: string; userId?: number } | { error: string }> {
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
	return {
		login: typeof body.login === "string" ? body.login : undefined,
		email: typeof body.email === "string" ? body.email : undefined,
		userId: typeof body.id === "number" && Number.isFinite(body.id) ? body.id : undefined,
	};
}

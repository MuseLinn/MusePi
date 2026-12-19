/**
 * Agent-session GitHub auth: bind the daemon's git account to the workspace
 * repository for tool subprocesses only.
 *
 * Resolution order (shared by bash, git/github tools, GitService push/fetch/
 * pull, daemon `runGh` and the GitHub cache key):
 * 1. a repo binding on the canonical remote (`remote:<host>/<owner>/<repo>`),
 *    which already unifies HTTPS and SSH origins of the same repository;
 * 2. a path binding on the repository root (`path:<root>`), for repositories
 *    without a parseable origin;
 * 3. the host's active account (`activeByHost`).
 * A binding is authoritative: when its account is marked invalid, resolution
 * fails closed (returns null) instead of silently borrowing the host's active
 * account. Bindings always point at a same-host account; removed accounts
 * cascade out of the binding store so unbound repos fall back to active.
 *
 * The resolved account becomes an env delta for the child process: `GH_TOKEN`
 * (or `GH_ENTERPRISE_TOKEN` + `GH_HOST` for enterprise) and a per-invocation
 * git HTTPS auth header via `GIT_CONFIG_COUNT` env config — never written to
 * disk and never placed in the daemon process environment. No parseable origin
 * or no bound/active account means no injection. SSH remotes stay SSH; HTTPS
 * remotes use the resolved account. The existing tool approval policy gates
 * command execution, so all approval tiers receive the same injection; the
 * token does not widen tool permissions.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { activeTokenForHost, type GitAccountRecord, repoBindingAccount } from "../daemon/git-accounts";
import { canonicalRepoPathKey, canonicalRepoRemoteKey, isRemoteUrl, parseRemoteOrigin } from "../daemon/git-origin";
import { notifyAgentSecretSaved } from "../secrets/agent-runtime";

export interface AgentGithubAuth {
	host: string;
	accountId: string;
	login?: string;
	token: string;
	/** Observed OAuth scopes; absent when unknown (fine-grained PAT / legacy metadata). */
	scopes?: string[];
}

export interface WorkspaceRepoOrigin {
	/** Resolved absolute cwd used for the probe. */
	cwd: string;
	/** `git rev-parse --show-toplevel`, or null outside a repository. */
	root: string | null;
	/** Origin host, or null when there is no parseable origin URL. */
	host: string | null;
	/** `owner/repo` from origin, or null when the URL has no usable slug. */
	slug: string | null;
	/** `remote:<host>/<owner>/<repo>` (lowercase) when host + slug are known. */
	remoteKey: string | null;
	/** Fallback binding key `path:<normalized repo root (or cwd)>`. */
	pathKey: string;
}

/** Resolved credential source for a workspace repository. */
export interface ResolvedGitAccount {
	host: string;
	account: GitAccountRecord;
	via: "binding" | "active";
}

const ORIGIN_CACHE_MS = 5_000;
const originCache = new Map<string, { at: number; origin: WorkspaceRepoOrigin }>();

function gitProbe(cwd: string, args: string[]): string | null {
	try {
		// spawnSync keeps this probe out of the async Bun.spawn call stream used
		// by callers/tests that spy on Bun.spawn, and its bounded timeout makes
		// a starved git binary fail closed to "no origin".
		const res = Bun.spawnSync({
			cmd: ["git", ...args],
			cwd,
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
			timeout: 3_000,
		});
		if (res.exitCode !== 0) return null;
		const out = res.stdout.toString().trim();
		return out === "" ? null : out;
	} catch {
		return null;
	}
}

/** Probe the workspace's repository root and origin without caching. */
export function probeRepoOrigin(cwd: string): WorkspaceRepoOrigin {
	if (!cwd) {
		return { cwd: "", root: null, host: null, slug: null, remoteKey: null, pathKey: "" };
	}
	const key = path.resolve(cwd);
	const exists = fs.existsSync(key);
	const rootRaw = exists ? gitProbe(key, ["rev-parse", "--show-toplevel"]) : null;
	const root = rootRaw ? path.resolve(key, rootRaw) : null;
	const url = exists ? gitProbe(key, ["remote", "get-url", "origin"]) : null;
	let host: string | null = null;
	let slug: string | null = null;
	let remoteKey: string | null = null;
	if (url && isRemoteUrl(url)) {
		const parsed = parseRemoteOrigin(url);
		host = parsed.host || null;
		slug = parsed.slug;
		if (host && slug) remoteKey = canonicalRepoRemoteKey(host, slug);
	}
	return { cwd: key, root, host, slug, remoteKey, pathKey: canonicalRepoPathKey(root ?? key) };
}

/** Cached (5s) repository origin probe for the workspace cwd. */
export function resolveWorkspaceRepoOrigin(cwd: string): WorkspaceRepoOrigin {
	if (!cwd) return probeRepoOrigin(cwd);
	const key = path.resolve(cwd);
	const now = Date.now();
	const cached = originCache.get(key);
	if (cached && now - cached.at < ORIGIN_CACHE_MS) return cached.origin;
	const origin = probeRepoOrigin(key);
	originCache.set(key, { at: now, origin });
	return origin;
}

/** Resolve the workspace origin host (no fallback to github.com without an origin). */
export async function resolveWorkspaceGithubHost(cwd: string): Promise<string | null> {
	return resolveWorkspaceRepoOrigin(cwd).host;
}

/** Clear the origin resolution cache (tests and remote changes). */
export function clearGithubOriginCacheForTests(): void {
	originCache.clear();
}

function boundAccountForOrigin(
	origin: WorkspaceRepoOrigin,
	agentDir?: string,
): { host: string; account: GitAccountRecord } | null {
	if (origin.remoteKey) {
		const bound = repoBindingAccount(origin.remoteKey, agentDir);
		if (bound) return { host: bound.host, account: bound };
	}
	const pathBound = repoBindingAccount(origin.pathKey, agentDir);
	if (pathBound && (!origin.host || pathBound.host === origin.host)) {
		return { host: pathBound.host, account: pathBound };
	}
	return null;
}

/** The account explicitly bound to the workspace repo (no active fallback). */
export function resolveBoundGithubAccount(
	cwd: string,
	agentDir?: string,
): { host: string; account: GitAccountRecord } | null {
	if (!cwd) return null;
	return boundAccountForOrigin(resolveWorkspaceRepoOrigin(cwd), agentDir);
}

/** Resolve the credential source for a workspace: repo binding > host active.
 *  Does not filter invalid accounts (callers decide how to treat them). */
export function resolveRepoAccount(cwd: string, agentDir?: string): ResolvedGitAccount | null {
	if (!cwd) return null;
	const origin = resolveWorkspaceRepoOrigin(cwd);
	const bound = boundAccountForOrigin(origin, agentDir);
	if (bound) return { ...bound, via: "binding" };
	if (!origin.host) return null;
	const active = activeTokenForHost(origin.host, agentDir);
	if (!active) return null;
	return { host: active.host, account: active, via: "active" };
}

/** The workspace's resolved GitHub account, or null when none applies /
 *  the resolved (bound or active) account is marked invalid. */
export function resolveAgentGithubAuthSync(cwd: string, agentDir?: string): AgentGithubAuth | null {
	const resolved = resolveRepoAccount(cwd, agentDir);
	if (!resolved || resolved.account.invalidReason || !resolved.account.token) return null;
	return {
		host: resolved.host,
		accountId: resolved.account.id,
		login: resolved.account.login,
		token: resolved.account.token,
		...(resolved.account.scopes ? { scopes: resolved.account.scopes } : {}),
	};
}

export async function resolveAgentGithubAuth(cwd: string, agentDir?: string): Promise<AgentGithubAuth | null> {
	return resolveAgentGithubAuthSync(cwd, agentDir);
}

function gitAuthHeaderValue(token: string): string {
	const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
	return `Authorization: Basic ${basic}`;
}

/** Child-process env delta for the resolved account. Existing `GIT_CONFIG_*`
 *  entries in the base env are preserved by appending at the next index. */
export function githubAuthEnvDelta(
	auth: AgentGithubAuth | null,
	baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): Record<string, string> {
	if (!auth) return {};
	const delta: Record<string, string> = {};
	if (auth.host === "github.com") delta.GH_TOKEN = auth.token;
	else {
		delta.GH_ENTERPRISE_TOKEN = auth.token;
		delta.GH_HOST = auth.host;
	}
	const rawCount = baseEnv.GIT_CONFIG_COUNT;
	const parsed = rawCount === undefined ? 0 : Number.parseInt(rawCount, 10);
	const count = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
	delta[`GIT_CONFIG_KEY_${count}`] = `http.https://${auth.host}/.extraheader`;
	delta[`GIT_CONFIG_VALUE_${count}`] = gitAuthHeaderValue(auth.token);
	delta.GIT_CONFIG_COUNT = String(count + 1);
	return delta;
}

/** Values derived from the token that must never appear in any output. */
export function githubAuthRedactionValues(auth: AgentGithubAuth | null): string[] {
	if (!auth) return [];
	const header = gitAuthHeaderValue(auth.token);
	const basic = header.slice("Authorization: Basic ".length);
	return [...new Set([auth.token, `x-access-token:${auth.token}`, header, basic])].filter(value => value.length > 0);
}

/** Redact token material from a tool/subprocess output string. */
export function redactGithubAuthText(text: string, auth: AgentGithubAuth | null): string {
	if (!auth || text === "") return text;
	let out = text;
	for (const value of githubAuthRedactionValues(auth)) {
		if (value && out.includes(value)) out = out.split(value).join("[secret:GITHUB_TOKEN]");
	}
	return out;
}

/** Register resolved token material with the session obfuscator/exact guard. */
export function registerGithubAuthSecret(agentDir: string, auth: AgentGithubAuth | null): void {
	if (!auth) return;
	for (const value of githubAuthRedactionValues(auth)) {
		// Only long/opaque forms belong in the reversible obfuscator; every
		// derived form is at least as opaque as the raw token.
		if (value.length >= 8) notifyAgentSecretSaved(agentDir, "GITHUB_TOKEN", value);
	}
}

/**
 * Agent-session GitHub auth: bind the daemon's active git account to the
 * workspace's origin host for tool subprocesses only.
 *
 * The daemon-side `github.*` RPCs already choose the active account per host
 * (`github-cli.ts`). Agent tools (`github`, `bash`, `git.*`) used to rely on
 * the process environment / gh keyring, so a token connected in the GUI never
 * reached the agent. This module resolves the active account of the origin
 * host for a session cwd and returns an env delta for the child process:
 * `GH_TOKEN` (or `GH_ENTERPRISE_TOKEN` + `GH_HOST` for enterprise) and a
 * per-invocation git HTTPS auth header via `GIT_CONFIG_COUNT` env config —
 * never written to disk and never placed in the daemon process environment.
 *
 * Boundary: no parseable origin URL or no active account on that host means
 * no injection (identical to the pre-existing keyring/env path). SSH remotes
 * stay SSH; HTTPS remotes use the active account. The existing tool approval
 * policy gates command execution, so all approval tiers receive the same
 * injection; the token does not widen tool permissions.
 */
import * as path from "node:path";
import { activeTokenForHost } from "../daemon/git-accounts";
import { parseRemoteOrigin } from "../daemon/github-cli";
import { notifyAgentSecretSaved } from "../secrets/agent-runtime";

export interface AgentGithubAuth {
	host: string;
	accountId: string;
	login?: string;
	token: string;
}

/** Parseable Git remote URL forms (http/https/ssh/scp-like). Paths do not count. */
const ORIGIN_URL_RE = /^(?:https?:\/\/|ssh:\/\/|git@[^:\s]+:)/i;
const ORIGIN_CACHE_MS = 5_000;
const originCache = new Map<string, { at: number; host: string | null }>();

/** Resolve the workspace origin host (no fallback to github.com without an origin). */
export async function resolveWorkspaceGithubHost(cwd: string): Promise<string | null> {
	if (!cwd) return null;
	const key = path.resolve(cwd);
	const now = Date.now();
	const cached = originCache.get(key);
	if (cached && now - cached.at < ORIGIN_CACHE_MS) return cached.host;
	let host: string | null = null;
	try {
		// spawnSync keeps this origin probe out of the async Bun.spawn call
		// stream used by callers/tests that spy on Bun.spawn, and its bounded
		// timeout makes a starved git binary fail closed to "no host".
		const res = Bun.spawnSync({
			cmd: ["git", "remote", "get-url", "origin"],
			cwd: key,
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
			timeout: 3_000,
		});
		const url = res.exitCode === 0 ? res.stdout.toString().trim() : "";
		if (url !== "" && ORIGIN_URL_RE.test(url)) {
			const parsed = parseRemoteOrigin(url);
			host = parsed.host || null;
		}
	} catch {
		host = null;
	}
	originCache.set(key, { at: now, host });
	return host;
}

/** Clear the origin resolution cache (tests and remote changes). */
export function clearGithubOriginCacheForTests(): void {
	originCache.clear();
}

/** The workspace's active GitHub account, or null when none applies. */
export async function resolveAgentGithubAuth(cwd: string, agentDir?: string): Promise<AgentGithubAuth | null> {
	const host = await resolveWorkspaceGithubHost(cwd);
	if (!host) return null;
	const account = activeTokenForHost(host, agentDir);
	if (!account || account.invalidReason) return null;
	return {
		host,
		accountId: account.id,
		login: account.login,
		token: account.token,
	};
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

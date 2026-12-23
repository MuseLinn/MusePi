/**
 * gh CLI runner for the daemon `github.*` RPCs.
 *
 * The daemon owns the device-flow token instead of `gh auth login`, whose
 * validation requests api.github.com — unreachable on flaky networks, which
 * then fails an auth that already succeeded. RPCs hand the token to gh through
 * GH_TOKEN (higher precedence than the keyring); a self-hosted host
 * (GitHub Enterprise and compatible) uses GH_ENTERPRISE_TOKEN + GH_HOST, which
 * is how gh scopes a credential to a non-github.com host.
 *
 * Every call is spawned async with a hard timeout: a gh that blocks on the
 * keyring or the network must never pin the daemon event loop, because that
 * freezes every session's turn.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolveRepoAccount } from "../utils/github-agent-auth";
import { mapGithubScopeErrorText } from "../utils/github-scopes";
import {
	activeTokenForHost,
	listGitAccounts,
	removeGitAccount,
	updateGitAccountIdentity,
	upsertGitAccount,
} from "./git-accounts";
import { parseRemoteOrigin, type RemoteOrigin } from "./git-origin";
import { runGit } from "./git-runner";

export { parseRemoteOrigin, type RemoteOrigin } from "./git-origin";

/**
 * gh CLI path: PATH first, then common install locations. Daemons launched
 * from the GUI (Electron) or launchd often lack /opt/homebrew/bin in PATH,
 * so `Bun.which("gh")` alone reports "not installed" for brew users.
 */
let ghBin: string | null | undefined;
export function ghPath(): string | null {
	if (ghBin !== undefined) return ghBin;
	if (Bun.which("gh") !== null) {
		ghBin = "gh";
		return ghBin;
	}
	if (process.platform === "darwin") {
		for (const candidate of ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]) {
			if (fs.existsSync(candidate)) {
				ghBin = candidate;
				return ghBin;
			}
		}
	} else if (process.platform === "win32") {
		const programFiles = process.env.ProgramFiles;
		const candidate = programFiles ? path.join(programFiles, "GitHub CLI", "gh.exe") : "";
		if (candidate !== "" && fs.existsSync(candidate)) {
			ghBin = candidate;
			return ghBin;
		}
	}
	ghBin = null;
	return null;
}

/**
 * The active github.com credential: persisted by `daemon/git-accounts.ts`,
 * which also migrates the legacy github-token.json. This module only reads
 * the active account and writes re-login results back.
 */
export function readGhToken(agentDir?: string): {
	token: string;
	login?: string;
	userId?: number;
	email?: string;
	scopes?: string[];
	updatedAt: string;
	invalidReason?: string;
} | null {
	const account = activeTokenForHost("github.com", agentDir);
	return account
		? {
				token: account.token,
				login: account.login,
				userId: account.userId,
				email: account.email,
				...(account.scopes ? { scopes: account.scopes } : {}),
				updatedAt: account.updatedAt,
				invalidReason: account.invalidReason,
			}
		: null;
}

/**
 * cwd → origin { host, slug }: one `git remote get-url origin` probe, cached
 * per process. The default host is github.com and slug is null — a repo with
 * no origin (or a non-URL remote) behaves exactly as before the host-aware
 * token existed, and the board picker falls back to the directory name.
 */
const REMOTE_ORIGIN_CACHE = new Map<string, RemoteOrigin>();
export async function remoteOriginFor(cwd: string): Promise<RemoteOrigin> {
	const key = path.resolve(cwd);
	const cached = REMOTE_ORIGIN_CACHE.get(key);
	if (cached) return cached;
	let origin: RemoteOrigin = { host: "github.com", slug: null };
	try {
		const res = await runGit(key, ["remote", "get-url", "origin"], 5000);
		if (res.exitCode === 0) origin = parseRemoteOrigin(res.stdout);
	} catch {
		// keep the github.com default — a detection failure must not break RPCs
	}
	REMOTE_ORIGIN_CACHE.set(key, origin);
	return origin;
}

/** cwd → remote host (bare, lowercase). Kept for the token selection below. */
async function remoteHostFor(cwd: string): Promise<string> {
	return (await remoteOriginFor(cwd)).host;
}

/** `owner/repo` slug validation for the board's remote/aggregate modes:
 *  a caller may name a repo that has no local checkout, and every gh call
 *  then carries `--repo <slug>` instead of resolving from cwd. Anything
 *  that is not exactly one `owner/repo` pair is ignored. */
export function validRepoSlug(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const slug = value.trim();
	// GitHub login charset for the owner; repo names may carry dots/underscores
	// but "." and ".." alone are path segments, never repo names.
	const m = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)$/.exec(slug);
	if (!m) return null;
	if (m[2] === "." || m[2] === "..") return null;
	return slug;
}

export interface RepoListRow {
	slug: string;
	updatedAt: string;
	url: string;
}

/** Parse `gh repo list --json nameWithOwner,updatedAt,url` output (pure;
 *  unit-tested). Rows whose nameWithOwner is not a valid slug drop out;
 *  non-array payloads parse to an empty list; invalid JSON throws so the
 *  caller can fail-soft with a readable error. */
export function parseRepoList(stdout: string): RepoListRow[] {
	const parsed: unknown = JSON.parse(stdout);
	if (!Array.isArray(parsed)) return [];
	const rows: RepoListRow[] = [];
	for (const row of parsed) {
		if (typeof row !== "object" || row === null) continue;
		const record = row as { nameWithOwner?: unknown; updatedAt?: unknown; url?: unknown };
		const slug = validRepoSlug(record.nameWithOwner);
		if (!slug) continue;
		rows.push({
			slug,
			updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
			url: typeof record.url === "string" ? record.url : "",
		});
	}
	return rows;
}

/** Spawn `gh` with the account chosen for the workspace repo: an explicit
 *  repo binding wins over the host's active account (same resolution agent
 *  tools and `runGh` use). `exitCode` is null only when the CLI is missing. */
export async function runGh(
	cwd: string,
	args: string[],
	timeoutMs = 15_000,
	stdinText?: string,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
	const gh = ghPath();
	if (gh === null) return { exitCode: null, stdout: "", stderr: "gh CLI not installed" };
	const resolved = resolveRepoAccount(cwd);
	const fallbackHost = resolved ? resolved.host : await remoteHostFor(cwd);
	const account = resolved?.account ?? activeTokenForHost(fallbackHost);
	const host = resolved?.host ?? account?.host ?? fallbackHost;
	const proc = Bun.spawn({
		cmd: [gh, ...args],
		cwd,
		stdin: stdinText !== undefined ? new Response(stdinText) : undefined,
		stdout: "pipe",
		stderr: "pipe",
		env: account
			? {
					...process.env,
					...(host === "github.com"
						? { GH_TOKEN: account.token }
						: { GH_ENTERPRISE_TOKEN: account.token, GH_HOST: host }),
				}
			: undefined,
		windowsHide: true,
	});
	const timer = setTimeout(() => {
		try {
			proc.kill();
		} catch {
			// already exited
		}
	}, timeoutMs);
	timer.unref?.();
	let exitCode: number | null;
	let stdout: string;
	let rawStderr: string;
	try {
		[exitCode, stdout, rawStderr] = await Promise.all([
			proc.exited.catch(() => null),
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
	} finally {
		clearTimeout(timer);
	}
	return {
		exitCode,
		stdout,
		stderr: exitCode === 0 ? rawStderr : mapGithubScopeErrorText(rawStderr, { host, granted: account?.scopes }),
	};
}

export function writeGhToken(
	token: string,
	identity?: { login?: string; email?: string; userId?: number },
	agentDir?: string,
): void {
	if (identity?.login?.trim() || identity?.email?.trim() || identity?.userId !== undefined) {
		const existing = readGhToken(agentDir);
		if (existing) {
			updateGitAccountIdentity("github.com", identity, agentDir);
			return;
		}
	}
	// Merge the previous identity when the caller only passes a token — a
	// re-login without an api.github.com round trip keeps the known login.
	const prev = readGhToken(agentDir);
	upsertGitAccount(
		{
			host: "github.com",
			kind: "github",
			token,
			login: identity?.login ?? prev?.login,
			email: identity?.email ?? prev?.email,
			userId: identity?.userId ?? prev?.userId,
		},
		agentDir,
	);
}

/** Remove the active github.com account (used by legacy helpers/tests). */
export function clearGhToken(agentDir?: string): void {
	const active = listGitAccounts(agentDir).find(a => a.host === "github.com" && a.active);
	if (active) removeGitAccount(active.id, agentDir);
}

const GH_USER_JQ = '[(.id|tostring), .login, (.email // "")] | join("\\u0000")';

/** Parse the NUL-separated output of `.id / .login / .email` (`gh api user`).
 *  Tolerates the older two-field output by falling back to login/email. */
export function parseGhUserOutput(stdout: string): { login?: string; email?: string; userId?: number } | null {
	const trimmed = stdout.trim();
	if (!trimmed) return null;
	const parts = trimmed.split("\u0000");
	let userId: number | undefined;
	let login: string | undefined;
	let email: string | undefined;
	if (parts.length >= 3) {
		const id = Number(parts[0]);
		if (Number.isFinite(id) && id > 0) userId = id;
		login = parts[1]?.trim() || undefined;
		email = parts[2]?.trim() || undefined;
	} else {
		login = parts[0]?.trim() || undefined;
		email = parts[1]?.trim() || undefined;
	}
	if (!login && !email && userId === undefined) return null;
	return { ...(login ? { login } : {}), ...(email ? { email } : {}), ...(userId !== undefined ? { userId } : {}) };
}

/** Best-effort `gh api user` identity lookup with a token (no keyring). */
export function lookupGithubIdentityWithGh(
	token: string,
	deps: { ghPath?: () => string | null } = {},
): { login?: string; email?: string; userId?: number } | null {
	const gh = (deps.ghPath ?? ghPath)();
	if (gh === null) return null;
	const who = Bun.spawnSync({
		cmd: [gh, "api", "user", "--jq", GH_USER_JQ],
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, GH_TOKEN: token },
		windowsHide: true,
	});
	if (who.exitCode !== 0) return null;
	return parseGhUserOutput(who.stdout.toString());
}

/**
 * Classify device-flow fetch failures: transient network errors (EOF,
 * refused, timeout, DNS) keep polling per GitHub's device-flow guidance;
 * TLS/certificate failures are environmental and reported as a clear
 * message instead of the raw Bun fetch text.
 */
export function classifyNetworkError(err: unknown): "transient" | "fatal" {
	const msg = err instanceof Error ? err.message : String(err);
	if (/certificate|SSL|TLS|handshake/i.test(msg)) return "fatal";
	return "transient";
}

export function friendlyNetworkError(err: unknown): string {
	const msg = err instanceof Error ? err.message : String(err);
	if (/certificate|SSL|TLS|handshake/i.test(msg)) {
		return "无法验证 GitHub 的 TLS 证书——请检查系统代理/VPN 或网络拦截";
	}
	if (/ENOTFOUND|getaddrinfo|DNS/i.test(msg)) return "无法解析 GitHub 域名——请检查网络连接";
	if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EOF|fetch failed|network|Unable to connect/i.test(msg)) {
		return "连接 GitHub 失败（网络中断或代理拦截）——请检查网络后重试";
	}
	return msg;
}

/**
 * Best-effort git identity for the user gutter avatar, read through the
 * daemon's `git.identity` RPC (no shell access and no path guessing in the
 * renderer).
 *
 * The daemon runs `git config user.name/user.email` in the workspace cwd, so
 * local `.git/config`, the user's global config and Windows path conventions
 * all resolve on the machine where git actually runs. Missing configs are
 * cached as null so we don't re-query on every message.
 */

import type { RpcClient } from "@musepi/client-core";

export interface GitUser {
	name: string;
	email: string;
}

/** Parse a git config file's `[user]` section (name/email keys). Kept as a
 *  pure helper for callers/tests; `readGitUser` itself uses `git.identity`. */
export function parseGitConfig(content: string): GitUser | null {
	const lines = content.split(/\r?\n/);
	let inUser = false;
	let name = "";
	let email = "";
	for (const raw of lines) {
		const line = raw.trim();
		if (line.startsWith("[")) {
			inUser = /^\[user\]$/.test(line);
			continue;
		}
		if (!inUser || line === "" || line.startsWith("#") || line.startsWith(";")) continue;
		const eq = line.indexOf("=");
		if (eq < 0) continue;
		const key = line.slice(0, eq).trim().toLowerCase();
		const value = line.slice(eq + 1).trim();
		if (key === "name" && !name) name = value;
		else if (key === "email" && !email) email = value;
	}
	if (!name && !email) return null;
	return { name, email };
}

const cache = new Map<string, GitUser | null>();

/** Resolve the git identity for a workspace via the daemon's `git.identity` RPC. */
export async function readGitUser(rpc: RpcClient, cwd: string): Promise<GitUser | null> {
	if (!cwd) return null;
	const hit = cache.get(cwd);
	if (hit !== undefined) return hit;
	let user: GitUser | null = null;
	try {
		const res = await rpc.request<{
			name?: string | null;
			email?: string | null;
			source?: "local" | "global";
		} | null>("git.identity", { cwd });
		const name = typeof res?.name === "string" ? res.name.trim() : "";
		const email = typeof res?.email === "string" ? res.email.trim() : "";
		if (name || email) user = { name, email };
	} catch {
		user = null;
	}
	cache.set(cwd, user);
	return user;
}

/** Clear the per-cwd memo (tests / after changing git config). */
export function clearGitUserCacheForTests(): void {
	cache.clear();
}

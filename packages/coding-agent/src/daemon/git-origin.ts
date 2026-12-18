/**
 * Pure Git remote/origin helpers: parse an origin URL into host + owner/repo
 * and derive the canonical keys used by per-repo identity bindings.
 *
 * A repository binding is keyed by its canonical remote (`remote:<host>/<owner>/<repo>`,
 * lowercased and `.git`-stripped so HTTPS and SSH origins of the same repository
 * match) with a local-path fallback (`path:<normalized repo root>`) for
 * repositories without a parseable origin. No credentials are ever kept in a
 * key: URLs are reduced to host + slug.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeGitHost } from "./git-accounts";

export interface RemoteOrigin {
	host: string;
	/** `owner/repo` from the origin URL, or null when unparseable. */
	slug: string | null;
}

const REMOTE_URL_RE = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@[^:\s]+:)/i;

/** Whether the value looks like a remote URL rather than a local path. */
export function isRemoteUrl(url: string): boolean {
	return REMOTE_URL_RE.test(url.trim());
}

/** Parse an origin URL into host + `owner/repo` slug (pure; unit-tested). */
export function parseRemoteOrigin(url: string): RemoteOrigin {
	const trimmed = url.trim();
	const m =
		/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(trimmed) ??
		/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(trimmed) ??
		/^git:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(trimmed) ??
		/^git@([^:]+):(.+)$/.exec(trimmed);
	if (!m) return { host: "github.com", slug: null };
	const host = normalizeGitHost(m[1] as string) || "github.com";
	const segments = (m[2] as string)
		.split("/")
		.map(s => s.trim())
		.filter(s => s !== "");
	const owner = segments[0];
	const repo = segments[1]?.replace(/\.git$/, "");
	return { host, slug: owner && repo ? `${owner}/${repo}` : null };
}

/** Canonical key for a remote repository: `remote:<host>/<owner>/<repo>`.
 *  Host, owner and repo are lowercased so HTTPS and SSH URLs of the same
 *  GitHub repository share one binding (GitHub paths are case-insensitive). */
export function canonicalRepoRemoteKey(host: string, slug: string): string {
	const normalizedHost = normalizeGitHost(host);
	const normalizedSlug = slug
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.replace(/\.git$/i, "")
		.toLowerCase();
	return `remote:${normalizedHost}/${normalizedSlug}`;
}

/** Canonical key for a local repository root (resolved, forward slashes;
 *  case-folded on Windows so drive-letter case cannot split a binding). */
export function canonicalRepoPathKey(dir: string): string {
	let resolved = path.resolve(dir);
	try {
		resolved = fs.realpathSync.native(resolved);
	} catch {
		// path may not exist yet; the resolved form is still deterministic
	}
	let normalized = resolved.replace(/\\/g, "/").replace(/\/+$/g, "");
	if (normalized === "") normalized = "/";
	if (process.platform === "win32") normalized = normalized.toLowerCase();
	return `path:${normalized}`;
}

export type RepoBindingKind = "remote" | "path";

export function repoBindingKind(key: string): RepoBindingKind | null {
	if (key.startsWith("remote:")) return "remote";
	if (key.startsWith("path:")) return "path";
	return null;
}

/** Parse a canonical remote key back into host + lowered slug. */
export function parseRepoRemoteKey(key: string): { host: string; slug: string } | null {
	if (!key.startsWith("remote:")) return null;
	const rest = key.slice("remote:".length);
	const slash = rest.indexOf("/");
	if (slash <= 0) return null;
	const host = normalizeGitHost(rest.slice(0, slash));
	const slug = rest
		.slice(slash + 1)
		.replace(/^\/+|\/+$/g, "")
		.toLowerCase();
	if (!host || slug === "" || !slug.includes("/")) return null;
	return { host, slug };
}

/** Canonical remote key for a URL, or null when the URL has no usable slug. */
export function repoBindingKeyForUrl(url: string): string | null {
	if (!isRemoteUrl(url)) return null;
	const parsed = parseRemoteOrigin(url);
	if (!parsed.slug) return null;
	return canonicalRepoRemoteKey(parsed.host, parsed.slug);
}

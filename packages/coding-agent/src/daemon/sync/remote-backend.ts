/**
 * Remote storage backends for cross-device encrypted sync.
 *
 * Mirrors Magpie's `internal/davsync/dav.go` + `github.go` contract:
 *   - Read current remote ciphertext + opaque version token (Git blob SHA / ETag).
 *   - Conditional write with `expectedVersion` optimistic locking.
 *   - Distinct `SyncConflictError`, `SyncPublicRepoError`, and `SyncNotConfiguredError`
 *     so the merge loop retries stale writes cleanly and fails closed on unsafe repos.
 */

export type RemoteBackendKind = "github" | "webdav" | "gdrive";

export interface RemoteSyncObject {
	/** Raw encrypted MUSESYNC-1 bytes. */
	bytes: Uint8Array;
	/** Opaque optimistic-concurrency version token (Git blob SHA, ETag, or revision id). */
	version: string;
}

export interface RemoteSyncProbeResult {
	ok: boolean;
	kind: RemoteBackendKind;
	/** Human-readable target label (never contains tokens or passwords). */
	target: string;
	exists: boolean;
	version: string | null;
	detail?: string;
}

export interface RemoteSyncBackend {
	readonly kind: RemoteBackendKind;
	readonly targetLabel: string;
	probe(): Promise<RemoteSyncProbeResult>;
	read(): Promise<RemoteSyncObject | null>;
	/** Write ciphertext; `expectedVersion: null` means create-if-absent. */
	write(bytes: Uint8Array, expectedVersion: string | null): Promise<{ version: string }>;
	remove(expectedVersion: string): Promise<void>;
}

export class SyncConflictError extends Error {
	constructor(message = "Remote sync file was updated by another device.") {
		super(message);
		this.name = "SyncConflictError";
	}
}

export class SyncPublicRepoError extends Error {
	constructor(repo: string) {
		super(`Refusing to sync to public GitHub repository "${repo}". Use a private repository.`);
		this.name = "SyncPublicRepoError";
	}
}

export class SyncNotConfiguredError extends Error {
	constructor(kind: RemoteBackendKind, detail: string) {
		super(`${kind} sync backend is not configured: ${detail}`);
		this.name = "SyncNotConfiguredError";
	}
}

export type SyncFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const GITHUB_API_ORIGIN = "https://api.github.com";
const SYNC_FILE_NAME = "musepi-sync.musesync";
const REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface ParsedGitHubTarget {
	owner: string;
	repo: string;
	prefix: string;
	filePath: string;
	displayTarget: string;
}

/**
 * Parse `github://owner/repo[/prefix]` or `owner/repo[/prefix]` into a safe
 * GitHub Contents API path. Rejects traversal segments and query/fragment junk.
 */
export function parseGitHubSyncTarget(raw: string, prefixOverride?: string): ParsedGitHubTarget {
	let trimmed = raw.trim();
	if (/^github:\/\//i.test(trimmed)) {
		trimmed = trimmed.slice("github://".length);
	}
	trimmed = trimmed.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "");
	trimmed = trimmed.replace(/^\/+|\/+$/g, "");
	if (!trimmed || trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\")) {
		throw new Error("Invalid GitHub repository target. Use owner/repo or github://owner/repo[/prefix].");
	}
	const parts = trimmed.split("/").filter(Boolean);
	if (parts.length < 2) {
		throw new Error("GitHub target must include both owner and repository (owner/repo).");
	}
	const owner = parts[0]!;
	const repo = parts[1]!;
	if (
		!REPO_SEGMENT_RE.test(owner) ||
		!REPO_SEGMENT_RE.test(repo) ||
		owner === "." ||
		owner === ".." ||
		repo === "." ||
		repo === ".."
	) {
		throw new Error("Invalid GitHub owner or repository name.");
	}
	const rawPrefix = prefixOverride !== undefined ? prefixOverride.trim() : parts.slice(2).join("/");
	const prefixParts = rawPrefix
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter(Boolean);
	for (const seg of prefixParts) {
		if (seg === "." || seg === ".." || seg.includes("\\") || seg.includes("\0")) {
			throw new Error("Invalid GitHub sync path prefix.");
		}
	}
	const prefix = prefixParts.join("/");
	const filePath = prefix ? `${prefix}/${SYNC_FILE_NAME}` : SYNC_FILE_NAME;
	return {
		owner,
		repo,
		prefix,
		filePath,
		displayTarget: prefix ? `github://${owner}/${repo}/${prefix}` : `github://${owner}/${repo}`,
	};
}

function encodeContentsPath(filePath: string): string {
	return filePath
		.split("/")
		.map(seg => encodeURIComponent(seg))
		.join("/");
}

function isEmptyRepoConflict(status: number, bodyText: string): boolean {
	return status === 409 && /git repository is empty/i.test(bodyText);
}

export interface GitHubSyncBackendOptions {
	target: string;
	prefix?: string;
	branch?: string;
	token: string;
	fetchImpl?: SyncFetch;
}

/**
 * GitHub Private Repository Contents API backend with mandatory private-repo
 * verification, empty-repo initialization, and blob SHA optimistic locking.
 */
export class GitHubSyncBackend implements RemoteSyncBackend {
	readonly kind: RemoteBackendKind = "github";
	readonly targetLabel: string;
	readonly #parsed: ParsedGitHubTarget;
	readonly #branch: string | undefined;
	readonly #token: string;
	readonly #fetch: SyncFetch;
	#resolvedBranch: string | null = null;
	#repoVerified = false;

	constructor(options: GitHubSyncBackendOptions) {
		if (!options.token?.trim()) {
			throw new SyncNotConfiguredError("github", "GitHub personal access token required.");
		}
		this.#parsed = parseGitHubSyncTarget(options.target, options.prefix);
		this.#branch = options.branch?.trim() || undefined;
		this.#token = options.token.trim();
		this.#fetch = options.fetchImpl ?? globalThis.fetch;
		this.targetLabel = this.#branch ? `${this.#parsed.displayTarget}@${this.#branch}` : this.#parsed.displayTarget;
	}

	#headers(extra?: Record<string, string>): Record<string, string> {
		return {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${this.#token}`,
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "MusePi-Sync/1.0",
			...(extra ?? {}),
		};
	}

	#repoUrl(suffix = ""): string {
		return `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(this.#parsed.owner)}/${encodeURIComponent(this.#parsed.repo)}${suffix}`;
	}

	async #verifyPrivateRepo(): Promise<{ defaultBranch: string; targetBranch: string; emptyRepo: boolean }> {
		const res = await this.#fetch(this.#repoUrl(), { headers: this.#headers() });
		if (res.status === 401 || res.status === 403) {
			throw new Error(`GitHub authentication failed (HTTP ${res.status}). Check token repo Contents access.`);
		}
		if (res.status === 404) {
			throw new Error(`GitHub repository "${this.#parsed.owner}/${this.#parsed.repo}" not found or inaccessible.`);
		}
		if (!res.ok) {
			throw new Error(`GitHub repository check failed (HTTP ${res.status}).`);
		}
		const meta = (await res.json()) as { private?: unknown; default_branch?: unknown };
		if (meta.private !== true) {
			throw new SyncPublicRepoError(`${this.#parsed.owner}/${this.#parsed.repo}`);
		}
		const defaultBranch =
			typeof meta.default_branch === "string" && meta.default_branch.trim() ? meta.default_branch.trim() : "main";
		const targetBranch = this.#branch ?? defaultBranch;

		// Check ref existence cleanly so only an explicit 409 "empty repo" authorizes initial commit.
		const refRes = await this.#fetch(this.#repoUrl(`/git/ref/heads/${encodeURIComponent(targetBranch)}`), {
			headers: this.#headers(),
		});
		let emptyRepo = false;
		if (refRes.status === 409) {
			const text = await refRes.text();
			if (isEmptyRepoConflict(refRes.status, text)) {
				if (this.#branch && this.#branch !== defaultBranch) {
					throw new Error(`Repository is empty; branch "${this.#branch}" does not exist yet.`);
				}
				emptyRepo = true;
			} else {
				throw new Error(`GitHub branch check conflict (HTTP 409): ${text.slice(0, 160)}`);
			}
		} else if (refRes.status === 404) {
			throw new Error(
				`GitHub branch "${targetBranch}" does not exist in ${this.#parsed.owner}/${this.#parsed.repo}.`,
			);
		} else if (!refRes.ok) {
			throw new Error(`GitHub branch check failed (HTTP ${refRes.status}).`);
		}

		this.#resolvedBranch = targetBranch;
		this.#repoVerified = true;
		return { defaultBranch, targetBranch, emptyRepo };
	}

	async probe(): Promise<RemoteSyncProbeResult> {
		const repoInfo = await this.#verifyPrivateRepo();
		if (repoInfo.emptyRepo) {
			return {
				ok: true,
				kind: "github",
				target: this.targetLabel,
				exists: false,
				version: null,
				detail: "empty_repo",
			};
		}
		const existing = await this.#readContentsEntry(repoInfo.targetBranch);
		return {
			ok: true,
			kind: "github",
			target: this.targetLabel,
			exists: existing !== null,
			version: existing?.sha ?? null,
		};
	}

	async #readContentsEntry(branch: string): Promise<{ sha: string; bytes: Uint8Array } | null> {
		const url = this.#repoUrl(
			`/contents/${encodeContentsPath(this.#parsed.filePath)}?ref=${encodeURIComponent(branch)}`,
		);
		const res = await this.#fetch(url, { headers: this.#headers() });
		if (res.status === 404) return null;
		if (res.status === 409) {
			const text = await res.text();
			if (isEmptyRepoConflict(res.status, text)) return null;
			throw new Error(`GitHub read conflict (HTTP 409): ${text.slice(0, 160)}`);
		}
		if (res.status === 401 || res.status === 403) {
			throw new Error(`GitHub read unauthorized (HTTP ${res.status}).`);
		}
		if (!res.ok) {
			throw new Error(`GitHub read failed (HTTP ${res.status}).`);
		}
		const body = (await res.json()) as { type?: unknown; sha?: unknown; content?: unknown; encoding?: unknown };
		if (body.type !== "file" || typeof body.sha !== "string" || !body.sha) {
			throw new Error(`GitHub path "${this.#parsed.filePath}" is not a regular file.`);
		}
		// Large files (>1 MiB) omit inline `content` on Contents API; read via Git Blob API pinned to `sha`.
		if (typeof body.content === "string" && body.encoding === "base64") {
			const cleaned = body.content.replace(/\s+/g, "");
			return { sha: body.sha, bytes: new Uint8Array(Buffer.from(cleaned, "base64")) };
		}
		const blobRes = await this.#fetch(this.#repoUrl(`/git/blobs/${encodeURIComponent(body.sha)}`), {
			headers: this.#headers(),
		});
		if (!blobRes.ok) {
			throw new Error(`GitHub blob fetch failed (HTTP ${blobRes.status}).`);
		}
		const blob = (await blobRes.json()) as { content?: unknown; encoding?: unknown };
		if (typeof blob.content !== "string" || blob.encoding !== "base64") {
			throw new Error("GitHub blob response missing base64 content.");
		}
		return { sha: body.sha, bytes: new Uint8Array(Buffer.from(blob.content.replace(/\s+/g, ""), "base64")) };
	}

	async read(): Promise<RemoteSyncObject | null> {
		const repoInfo =
			this.#repoVerified && this.#resolvedBranch
				? { targetBranch: this.#resolvedBranch, emptyRepo: false }
				: await this.#verifyPrivateRepo();
		if (repoInfo.emptyRepo) return null;
		const entry = await this.#readContentsEntry(repoInfo.targetBranch);
		if (!entry) return null;
		return { bytes: entry.bytes, version: entry.sha };
	}

	async write(bytes: Uint8Array, expectedVersion: string | null): Promise<{ version: string }> {
		const repoInfo = await this.#verifyPrivateRepo();
		const payload: Record<string, unknown> = {
			message: expectedVersion
				? "chore(sync): update encrypted MusePi sync bundle"
				: "chore(sync): initialize encrypted MusePi sync bundle",
			content: Buffer.from(bytes).toString("base64"),
		};
		// Omit `branch` only on initial commit to an empty repository so GitHub initializes its default branch.
		if (!repoInfo.emptyRepo) {
			payload.branch = repoInfo.targetBranch;
		}
		if (expectedVersion) {
			payload.sha = expectedVersion;
		}
		const res = await this.#fetch(this.#repoUrl(`/contents/${encodeContentsPath(this.#parsed.filePath)}`), {
			method: "PUT",
			headers: this.#headers({ "Content-Type": "application/json" }),
			body: JSON.stringify(payload),
		});
		if (res.status === 409) {
			throw new SyncConflictError("GitHub sync bundle was changed by another device (409).");
		}
		if (res.status === 422) {
			const text = await res.text();
			if (/sha/i.test(text) && /match|expected|supplied|missing|invalid/i.test(text)) {
				throw new SyncConflictError("GitHub sync bundle SHA mismatch (422).");
			}
			throw new Error(`GitHub write rejected (HTTP 422): ${text.slice(0, 200)}`);
		}
		if (res.status === 401 || res.status === 403) {
			throw new Error(`GitHub write unauthorized (HTTP ${res.status}). Check Contents write permission.`);
		}
		if (res.status === 429) {
			throw new Error("GitHub API rate limit exceeded (HTTP 429). Retry shortly.");
		}
		if (!res.ok) {
			throw new Error(`GitHub write failed (HTTP ${res.status}).`);
		}
		const result = (await res.json()) as { content?: { sha?: unknown } };
		const newSha = typeof result.content?.sha === "string" ? result.content.sha : "";
		if (!newSha) {
			throw new Error("GitHub write succeeded without returning a blob SHA.");
		}
		return { version: newSha };
	}

	async remove(expectedVersion: string): Promise<void> {
		const repoInfo = await this.#verifyPrivateRepo();
		const res = await this.#fetch(this.#repoUrl(`/contents/${encodeContentsPath(this.#parsed.filePath)}`), {
			method: "DELETE",
			headers: this.#headers({ "Content-Type": "application/json" }),
			body: JSON.stringify({
				message: "chore(sync): remove MusePi sync bundle",
				sha: expectedVersion,
				branch: repoInfo.targetBranch,
			}),
		});
		if (res.status === 404) return;
		if (res.status === 409 || res.status === 422) {
			throw new SyncConflictError("GitHub sync bundle changed before removal.");
		}
		if (!res.ok) {
			throw new Error(`GitHub delete failed (HTTP ${res.status}).`);
		}
	}
}

export interface WebDavSyncBackendOptions {
	baseUrl: string;
	username?: string;
	password?: string;
	fetchImpl?: SyncFetch;
}

/**
 * WebDAV adapter implementing `RemoteSyncBackend` with ETag (`If-Match` /
 * `If-None-Match`) optimistic locking. Ready for self-hosted Nextcloud / NAS.
 */
export class WebDavSyncBackend implements RemoteSyncBackend {
	readonly kind: RemoteBackendKind = "webdav";
	readonly targetLabel: string;
	readonly #objectUrl: string;
	readonly #authHeader: string | null;
	readonly #fetch: SyncFetch;

	constructor(options: WebDavSyncBackendOptions) {
		const raw = options.baseUrl?.trim() ?? "";
		if (!raw) throw new SyncNotConfiguredError("webdav", "WebDAV endpoint URL required.");
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			throw new Error("Invalid WebDAV URL.");
		}
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
			throw new Error("WebDAV URL must use https:// or http://.");
		}
		const base = parsed.toString().replace(/\/+$/, "");
		this.targetLabel = base;
		this.#objectUrl = base.endsWith(".musesync") ? base : `${base}/${SYNC_FILE_NAME}`;
		this.#authHeader = options.username
			? `Basic ${Buffer.from(`${options.username}:${options.password ?? ""}`, "utf8").toString("base64")}`
			: null;
		this.#fetch = options.fetchImpl ?? globalThis.fetch;
	}

	#headers(extra?: Record<string, string>): Record<string, string> {
		return {
			...(this.#authHeader ? { Authorization: this.#authHeader } : {}),
			...(extra ?? {}),
		};
	}

	async probe(): Promise<RemoteSyncProbeResult> {
		const res = await this.#fetch(this.#objectUrl, { method: "HEAD", headers: this.#headers() });
		if (res.status === 404) {
			return { ok: true, kind: "webdav", target: this.targetLabel, exists: false, version: null };
		}
		if (!res.ok) {
			throw new Error(`WebDAV probe failed (HTTP ${res.status}).`);
		}
		return {
			ok: true,
			kind: "webdav",
			target: this.targetLabel,
			exists: true,
			version: res.headers.get("etag"),
		};
	}

	async read(): Promise<RemoteSyncObject | null> {
		const res = await this.#fetch(this.#objectUrl, { method: "GET", headers: this.#headers() });
		if (res.status === 404) return null;
		if (!res.ok) throw new Error(`WebDAV read failed (HTTP ${res.status}).`);
		const etag = res.headers.get("etag") ?? "";
		return { bytes: new Uint8Array(await res.arrayBuffer()), version: etag };
	}

	async write(bytes: Uint8Array, expectedVersion: string | null): Promise<{ version: string }> {
		const conditional: Record<string, string> = expectedVersion
			? { "If-Match": expectedVersion }
			: { "If-None-Match": "*" };
		const res = await this.#fetch(this.#objectUrl, {
			method: "PUT",
			headers: this.#headers({ "Content-Type": "application/octet-stream", ...conditional }),
			body: bytes,
		});
		if (res.status === 412 || res.status === 409) {
			throw new SyncConflictError("WebDAV sync bundle ETag mismatch.");
		}
		if (!res.ok) throw new Error(`WebDAV write failed (HTTP ${res.status}).`);
		return { version: res.headers.get("etag") ?? `"${Date.now()}"` };
	}

	async remove(expectedVersion: string): Promise<void> {
		const res = await this.#fetch(this.#objectUrl, {
			method: "DELETE",
			headers: this.#headers(expectedVersion ? { "If-Match": expectedVersion } : undefined),
		});
		if (res.status === 404) return;
		if (res.status === 412) throw new SyncConflictError("WebDAV sync bundle changed before removal.");
		if (!res.ok) throw new Error(`WebDAV delete failed (HTTP ${res.status}).`);
	}
}

export interface GoogleDriveAppDataOptions {
	accessToken?: string;
}

/**
 * Reserved Google Drive `appDataFolder` adapter contract (`drive.appdata` scope).
 * Keeps the `RemoteSyncBackend` seam explicit until Google OAuth2 client
 * credentials are enrolled.
 */
export class GoogleDriveAppDataBackend implements RemoteSyncBackend {
	readonly kind: RemoteBackendKind = "gdrive";
	readonly targetLabel = "gdrive://appDataFolder/musepi-sync.musesync";
	readonly #accessToken: string | undefined;

	constructor(options: GoogleDriveAppDataOptions = {}) {
		this.#accessToken = options.accessToken?.trim() || undefined;
	}

	#requireConfigured(): never {
		throw new SyncNotConfiguredError(
			"gdrive",
			this.#accessToken
				? "Google Drive appDataFolder transport is reserved for a future OAuth release; use GitHub private repo or WebDAV today."
				: "Connect Google Drive (drive.appdata scope) to enable appDataFolder sync.",
		);
	}

	async probe(): Promise<RemoteSyncProbeResult> {
		this.#requireConfigured();
	}

	async read(): Promise<RemoteSyncObject | null> {
		this.#requireConfigured();
	}

	async write(): Promise<{ version: string }> {
		this.#requireConfigured();
	}

	async remove(): Promise<void> {
		this.#requireConfigured();
	}
}

/** Construct the active backend adapter from non-secret config + vault token. */
export function createRemoteSyncBackend(input: {
	backend: RemoteBackendKind;
	target: string;
	branch?: string;
	prefix?: string;
	token?: string;
	username?: string;
	fetchImpl?: SyncFetch;
}): RemoteSyncBackend {
	if (input.backend === "github") {
		return new GitHubSyncBackend({
			target: input.target,
			branch: input.branch,
			prefix: input.prefix,
			token: input.token ?? "",
			fetchImpl: input.fetchImpl,
		});
	}
	if (input.backend === "webdav") {
		return new WebDavSyncBackend({
			baseUrl: input.target,
			username: input.username,
			password: input.token,
			fetchImpl: input.fetchImpl,
		});
	}
	return new GoogleDriveAppDataBackend({ accessToken: input.token });
}

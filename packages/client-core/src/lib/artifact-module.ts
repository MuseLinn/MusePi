/**
 * Import a compiled extension module.
 *
 * The daemon delivers one of two shapes: a `url` (the desktop asks for this —
 * every module is its own loopback HTTP resource, revisioned by content so a
 * URL's bytes never change) or the same module's `code` inline (transports
 * that cannot reach the daemon's origin).
 *
 * The bytes reach the page either way: a `file://` document cannot import a
 * cross-origin module URL, so the source is fetched first and evaluated from a
 * blob. The blob is released once the import has settled — revoking while the
 * import is in flight fails it.
 *
 * Cache identity follows dsh's materialization model: the revisioned URL (or
 * the exact inline source) identifies the desired code, and the module
 * materializes once per identity (`loadCache` in dsh's client-modules). The
 * lookup happens BEFORE any fetch, so a remount of an already-materialized
 * revision costs nothing. Loading a new revision of a slot evicts the
 * predecessor revision's entry (dsh's releaseReplaced, client-side): the
 * previously evaluated module object stays alive for whoever still holds it,
 * but the cache no longer hands it out. Failures evict immediately so a
 * retry can succeed.
 */

/** Distinct module identities kept; older entries evict FIFO past the cap. */
const MODULE_CACHE_MAX = 64;

const moduleCache = new Map<string, Promise<unknown>>();

/** Identity prefix of a revisioned artifact URL: `<kind>-<identity>-<rev>[-css]`
 *  in the last path segment. Two URLs sharing it are revisions of one slot. */
function artifactIdentityPrefix(key: string): string | null {
	const segment = key.slice(key.lastIndexOf("/") + 1);
	const parts = segment.split("-");
	if (parts.length < 3) return null;
	return parts.slice(0, 2).join("-");
}

async function loadBlobModule(source: string): Promise<unknown> {
	const blob = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
	try {
		return (await import(/* @vite-ignore */ blob)) as unknown;
	} finally {
		URL.revokeObjectURL(blob);
	}
}

const ARTIFACT_PATH_PREFIX = "/extensions/artifacts/";

function isLoopbackOrAnyHost(hostname: string): boolean {
	const bare = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	if (bare === "localhost" || bare === "::1" || bare === "0.0.0.0") return true;
	return /^127(?:\.\d{1,3}){3}$/.test(bare);
}

/**
 * Rewrite loopback/wildcard `/extensions/artifacts/*` URLs to the active
 * HTTP(S) page origin so remote browser sessions behind Tailscale, tunnels,
 * or reverse proxies load compiled plugin modules same-origin with cookies.
 * Leaves `file://` (Electron desktop) and non-artifact URLs untouched.
 */
export function resolveArtifactUrl(
	rawUrl: string,
	pageLocation?: { protocol: string; origin?: string; hostname: string },
): string {
	const loc = pageLocation ?? (typeof window !== "undefined" ? window.location : undefined);
	if (!loc || (loc.protocol !== "http:" && loc.protocol !== "https:") || !loc.origin || loc.origin === "null") {
		return rawUrl;
	}
	try {
		const parsed = new URL(rawUrl, loc.origin);
		if (parsed.pathname.startsWith(ARTIFACT_PATH_PREFIX) && isLoopbackOrAnyHost(parsed.hostname)) {
			return `${loc.origin}${parsed.pathname}${parsed.search}`;
		}
	} catch {
		return rawUrl;
	}
	return rawUrl;
}

/**
 * Append a cache-busting query parameter for targeted plugin retries while
 * preserving existing query parameters and hash fragments. Leaves `data:` /
 * `blob:` URLs and initial attempts (`attempt <= 0`) untouched.
 */
export function bustArtifactUrl(rawUrl: string, attempt: number): string {
	if (attempt <= 0 || !rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) {
		return rawUrl;
	}
	const hashIdx = rawUrl.indexOf("#");
	const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
	const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
	const sep = base.includes("?") ? "&" : "?";
	return `${base}${sep}retry=${attempt}${hash}`;
}

/**
 * Evict a compiled artifact's cached module promise (both exact URL/code key
 * and any revision-sibling cache entries sharing its artifact identity prefix)
 * so a targeted retry re-fetches and re-evaluates fresh bytes.
 */
export function invalidateCompiledModule(artifact: { code?: string; url?: string }): void {
	const resolvedUrl = artifact.url ? resolveArtifactUrl(artifact.url) : undefined;
	if (resolvedUrl) {
		moduleCache.delete(resolvedUrl);
		const prefix = artifactIdentityPrefix(resolvedUrl);
		if (prefix !== null) {
			for (const existing of [...moduleCache.keys()]) {
				if (artifactIdentityPrefix(existing) === prefix) {
					moduleCache.delete(existing);
				}
			}
		}
	}
	if (artifact.code) {
		moduleCache.delete(`code:${artifact.code}`);
	}
}

export interface ImportCompiledModuleOptions {
	/** Targeted retry counter (`> 0` appends `?retry=<attempt>` to bypass browser ESM cache). */
	attempt?: number;
	/** Evict any cached promise for this artifact before importing. */
	forceReload?: boolean;
}

export async function importCompiledModule(
	artifact: { code?: string; url?: string },
	options?: ImportCompiledModuleOptions,
): Promise<unknown> {
	// An HTTP-served shell imports the module URL directly — except while the
	// document runs from a dev server: a dev page's CSP (`script-src-elem`
	// without the artifact origin) blocks a fetched module URL, and the whole
	// surface then fails to mount. The blob below is how a `file://` document
	// already imports a cross-origin module, and it works under that CSP.
	const attempt = options?.attempt ?? 0;
	const forceReload = options?.forceReload === true;
	const baseResolvedUrl = artifact.url ? resolveArtifactUrl(artifact.url) : undefined;
	const resolvedUrl = baseResolvedUrl ? bustArtifactUrl(baseResolvedUrl, attempt) : undefined;
	if (forceReload) {
		invalidateCompiledModule(artifact);
	}
	const pageOrigin = typeof window !== "undefined" ? window.location.origin : undefined;
	const sameOrigin =
		resolvedUrl !== undefined &&
		typeof pageOrigin === "string" &&
		pageOrigin.length > 0 &&
		pageOrigin !== "null" &&
		resolvedUrl.startsWith(`${pageOrigin}/`);
	const devDocument = typeof window !== "undefined" && window.location.port !== "" && window.location.hostname !== "";
	const direct =
		resolvedUrl !== undefined &&
		typeof window !== "undefined" &&
		window.location.protocol !== "file:" &&
		(sameOrigin || !devDocument);
	const key = resolvedUrl ?? (artifact.code ? `code:${artifact.code}` : null);
	if (key !== null && !forceReload) {
		const hit = moduleCache.get(key);
		if (hit) return hit;
	}
	const task = (async () => {
		if (direct && resolvedUrl) {
			return (await import(/* @vite-ignore */ resolvedUrl)) as unknown;
		}
		const source = resolvedUrl ? await fetchSource(resolvedUrl) : (artifact.code ?? "");
		return loadBlobModule(source);
	})();
	if (key !== null) {
		// Release the predecessor revision of this slot (URL keys only): its
		// module object stays alive for current holders, but the cache stops
		// handing it out.
		if (resolvedUrl) {
			const prefix = artifactIdentityPrefix(key);
			if (prefix !== null) {
				for (const existing of [...moduleCache.keys()]) {
					if (existing !== key && artifactIdentityPrefix(existing) === prefix) {
						moduleCache.delete(existing);
					}
				}
			}
		}
		moduleCache.set(key, task);
		if (moduleCache.size > MODULE_CACHE_MAX) {
			const oldest = moduleCache.keys().next().value;
			if (oldest !== undefined) moduleCache.delete(oldest);
		}
		task.catch(() => {
			if (moduleCache.get(key) === task) moduleCache.delete(key);
		});
	}
	return task;
}

async function fetchSource(url: string): Promise<string> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`extension artifact ${url} returned HTTP ${response.status}`);
	return await response.text();
}

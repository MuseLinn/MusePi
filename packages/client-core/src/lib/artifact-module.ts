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

export async function importCompiledModule(artifact: { code?: string; url?: string }): Promise<unknown> {
	// An HTTP-served shell imports the module URL directly — except while the
	// document runs from a dev server: a dev page's CSP (`script-src-elem`
	// without the artifact origin) blocks a fetched module URL, and the whole
	// surface then fails to mount. The blob below is how a `file://` document
	// already imports a cross-origin module, and it works under that CSP.
	const devDocument = window.location.port !== "" && window.location.hostname !== "";
	const direct = artifact.url !== undefined && window.location.protocol !== "file:" && !devDocument;
	const key = artifact.url ?? (artifact.code ? `code:${artifact.code}` : null);
	if (key !== null) {
		const hit = moduleCache.get(key);
		if (hit) return hit;
	}
	const task = (async () => {
		if (direct && artifact.url) {
			return (await import(/* @vite-ignore */ artifact.url)) as unknown;
		}
		const source = artifact.url ? await fetchSource(artifact.url) : (artifact.code ?? "");
		return loadBlobModule(source);
	})();
	if (key !== null) {
		// Release the predecessor revision of this slot (URL keys only): its
		// module object stays alive for current holders, but the cache stops
		// handing it out.
		if (artifact.url) {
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

/**
 * Import a compiled extension module.
 *
 * The daemon delivers one of two shapes: a `url` (the desktop asks for this —
 * every module is its own loopback HTTP resource, so the browser revalidates it
 * with an ETag instead of transferring it again) or the same module's `code`
 * inline (transports that cannot reach the daemon's origin).
 *
 * The bytes reach the page either way: a `file://` document cannot import a
 * cross-origin module URL, so the source is fetched first and evaluated from a
 * blob. The blob is released once the import has settled — revoking while the
 * import is in flight fails it.
 */

/** Distinct module sources kept; older entries evict FIFO past the cap. */
const MODULE_CACHE_MAX = 64;

/**
 * Source-keyed module cache for the blob path. Every mount used to fetch,
 * blob-import and re-evaluate the module — re-running its top-level setup
 * and apply() — so a settings section switch (unmount + remount) flashed
 * blank while the new copy loaded. The cache keys on the source TEXT, not
 * the URL: a revalidated fetch that returns changed bytes is a new key and
 * imports fresh, while identical bytes return the already-evaluated module.
 * Failures evict immediately so a retry can succeed.
 */
const moduleCache = new Map<string, Promise<unknown>>();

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
	if (artifact.url && window.location.protocol !== "file:" && !devDocument) {
		return (await import(/* @vite-ignore */ artifact.url)) as unknown;
	}
	const source = artifact.url ? await fetchSource(artifact.url) : (artifact.code ?? "");
	const hit = moduleCache.get(source);
	if (hit) return hit;
	const task = loadBlobModule(source);
	moduleCache.set(source, task);
	if (moduleCache.size > MODULE_CACHE_MAX) {
		const oldest = moduleCache.keys().next().value;
		if (oldest !== undefined) moduleCache.delete(oldest);
	}
	task.catch(() => {
		if (moduleCache.get(source) === task) moduleCache.delete(source);
	});
	return task;
}

async function fetchSource(url: string): Promise<string> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`extension artifact ${url} returned HTTP ${response.status}`);
	return await response.text();
}

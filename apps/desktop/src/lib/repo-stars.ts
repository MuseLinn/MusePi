/**
 * GitHub star count for the General page banner (#W456).
 *
 * Best-effort and truthful: never invents a number. A successful response
 * (`stargazers_count` integer) is cached in localStorage for a few hours and
 * reused; any network, rate-limit, CORS or malformed-payload failure returns
 * `null` (or the last real cached count), so the banner renders the Star button
 * without a count instead of a placeholder/fake digit.
 */

export const REPO_URL = "https://github.com/MuseLinn/MusePi";
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
export const ISSUES_URL = `${REPO_URL}/issues`;
const STARS_API_URL = "https://api.github.com/repos/MuseLinn/MusePi";
const CACHE_KEY = "musepi-gui-repo-stars";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;

type FetchLike = (
	input: string,
	init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{
	ok: boolean;
	json(): Promise<unknown>;
}>;

function readCache(store: Pick<Storage, "getItem"> | null): { count: number; at: number } | null {
	if (!store) return null;
	try {
		const raw = store.getItem(CACHE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { count?: unknown; at?: unknown };
		if (typeof parsed.count !== "number" || !Number.isInteger(parsed.count) || parsed.count < 0) return null;
		return { count: parsed.count, at: typeof parsed.at === "number" ? parsed.at : 0 };
	} catch {
		return null;
	}
}

function writeCache(store: Pick<Storage, "setItem"> | null, count: number): void {
	if (!store) return;
	try {
		store.setItem(CACHE_KEY, JSON.stringify({ count, at: Date.now() }));
	} catch {
		// Storage unavailable/quota: the fetched number is still returned.
	}
}

export async function fetchRepoStars(
	options: {
		fetchImpl?: FetchLike;
		store?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
		now?: number;
	} = {},
): Promise<number | null> {
	const store =
		options.store === undefined ? (typeof localStorage === "undefined" ? null : localStorage) : options.store;
	const now = options.now ?? Date.now();
	const cached = readCache(store);
	if (cached && now - cached.at < CACHE_TTL_MS) return cached.count;
	const fetchImpl =
		options.fetchImpl ?? (typeof fetch === "function" ? (fetch.bind(globalThis) as unknown as FetchLike) : undefined);
	if (!fetchImpl) return cached?.count ?? null;
	const controller = typeof AbortController === "function" ? new AbortController() : null;
	const timer = setTimeout(() => controller?.abort(), FETCH_TIMEOUT_MS);
	try {
		const response = await fetchImpl(STARS_API_URL, {
			headers: { Accept: "application/vnd.github+json" },
			...(controller ? { signal: controller.signal } : {}),
		});
		if (!response.ok) return cached?.count ?? null;
		const payload = (await response.json()) as { stargazers_count?: unknown } | null;
		const count = payload?.stargazers_count;
		if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return cached?.count ?? null;
		writeCache(store, count);
		return count;
	} catch {
		return cached?.count ?? null;
	} finally {
		clearTimeout(timer);
	}
}

/** Compact localized count: 1.2K for large repositories, plain digits below 1000. */
export function formatStarCount(count: number, locale: string): string {
	if (count < 1000) return new Intl.NumberFormat(locale).format(count);
	return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(count);
}

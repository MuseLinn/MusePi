/**
 * Text-to-image search providers with automatic fallback:
 *   1. Brave Images API (`BRAVE_API_KEY`)
 *   2. Tavily Search API with images (`TAVILY_API_KEY`)
 *   3. SearXNG JSON API (`SEARXNG_ENDPOINT` or settings `searxng.endpoint`)
 *   4. DuckDuckGo Images (`vqd` + `/i.js`, zero-key public fallback)
 *   5. Bing Images Async HTML (`m="{...}"` extraction, zero-key public fallback)
 */
import {
	clampImageLimit,
	cleanText,
	type ConcreteImageSearchProviderId,
	createTimeoutSignal,
	decodeHtmlEntities,
	dedupeImageResults,
	DEFAULT_BROWSER_HEADERS,
	DEFAULT_IMAGE_TIMEOUT_MS,
	extractDomain,
	type FetchLike,
	type ImageAspectFilter,
	type ImageSearchOptions,
	type ImageSearchResponse,
	type ImageSearchResult,
	matchesAspectFilter,
	normalizeHttpUrl,
	type SafeSearchLevel,
	toPositiveInt,
} from "./image-search-types";

const BRAVE_IMAGES_URL = "https://api.search.brave.com/res/v1/images/search";
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";

interface ProviderCallContext {
	readonly query: string;
	readonly limit: number;
	readonly safesearch: SafeSearchLevel;
	readonly aspect: ImageAspectFilter;
	readonly signal: AbortSignal;
	readonly fetch: FetchLike;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly searxngEndpoint?: string | null;
}

/** Extract DuckDuckGo's `vqd` token from the initial search HTML. */
export function extractDuckDuckGoVqd(html: string): string | undefined {
	const patterns = [
		/vqd\s*=\s*'([^']+)'/i,
		/vqd\s*=\s*"([^"]+)"/i,
		/vqd=([0-9]+-[0-9a-zA-Z_-]+)/i,
		/"vqd"\s*:\s*"([^"]+)"/i,
	];
	for (const pattern of patterns) {
		const match = pattern.exec(html);
		if (match?.[1]?.trim()) return match[1].trim();
	}
	return undefined;
}

/** Parse Bing Images async HTML (`m="{...}"` JSON payloads). */
export function parseBingImagesHtml(html: string, limit: number, aspect: ImageAspectFilter): ImageSearchResult[] {
	const results: ImageSearchResult[] = [];
	const attrPattern = /\bm="([^"]+)"/g;
	for (const match of html.matchAll(attrPattern)) {
		const encoded = match[1];
		if (!encoded) continue;
		const decoded = decodeHtmlEntities(encoded);
		if (!decoded.startsWith("{")) continue;
		try {
			const payload = JSON.parse(decoded) as {
				murl?: unknown;
				turl?: unknown;
				purl?: unknown;
				t?: unknown;
				desc?: unknown;
			};
			const imageUrl = normalizeHttpUrl(payload.murl);
			if (!imageUrl) continue;
			const thumbnailUrl = normalizeHttpUrl(payload.turl);
			const sourceUrl = normalizeHttpUrl(payload.purl);
			const title = cleanText(payload.t, 160) ?? cleanText(payload.desc, 160) ?? extractDomain(sourceUrl) ?? "Image";
			const snippet = cleanText(payload.desc, 200);
			if (!matchesAspectFilter(undefined, undefined, aspect)) continue;
			results.push({
				title,
				imageUrl,
				...(thumbnailUrl ? { thumbnailUrl } : {}),
				...(sourceUrl ? { sourceUrl } : {}),
				...(extractDomain(sourceUrl ?? imageUrl) ? { sourceDomain: extractDomain(sourceUrl ?? imageUrl) } : {}),
				...(snippet && snippet !== title ? { snippet } : {}),
			});
			if (results.length >= limit * 2) break;
		} catch {
			// Skip malformed card JSON.
		}
	}
	return dedupeImageResults(results, limit);
}

async function searchBraveImages(ctx: ProviderCallContext): Promise<ImageSearchResult[]> {
	const apiKey = ctx.env.BRAVE_API_KEY?.trim();
	if (!apiKey) throw new Error("BRAVE_API_KEY is not configured");

	const url = new URL(BRAVE_IMAGES_URL);
	url.searchParams.set("q", ctx.query);
	url.searchParams.set("count", String(Math.min(20, ctx.limit * 2)));
	url.searchParams.set(
		"safesearch",
		ctx.safesearch === "strict" ? "strict" : ctx.safesearch === "off" ? "off" : "strict",
	);

	const response = await ctx.fetch(url.toString(), {
		method: "GET",
		headers: {
			Accept: "application/json",
			"X-Subscription-Token": apiKey,
		},
		signal: ctx.signal,
	});
	if (!response.ok) {
		throw new Error(`Brave image search failed with HTTP ${response.status}`);
	}
	const data = (await response.json()) as {
		results?: Array<{
			title?: unknown;
			url?: unknown;
			source?: unknown;
			thumbnail?: { src?: unknown };
			properties?: { url?: unknown; width?: unknown; height?: unknown; format?: unknown };
		}>;
	};
	const items: ImageSearchResult[] = [];
	for (const row of data.results ?? []) {
		const imageUrl = normalizeHttpUrl(row.properties?.url ?? row.thumbnail?.src);
		if (!imageUrl) continue;
		const width = toPositiveInt(row.properties?.width);
		const height = toPositiveInt(row.properties?.height);
		if (!matchesAspectFilter(width, height, ctx.aspect)) continue;
		const sourceUrl = normalizeHttpUrl(row.url);
		const thumbnailUrl = normalizeHttpUrl(row.thumbnail?.src);
		const title = cleanText(row.title, 160) ?? cleanText(row.source, 160) ?? extractDomain(sourceUrl) ?? "Image";
		const format = cleanText(row.properties?.format, 24);
		items.push({
			title,
			imageUrl,
			...(thumbnailUrl ? { thumbnailUrl } : {}),
			...(sourceUrl ? { sourceUrl } : {}),
			...(extractDomain(sourceUrl ?? imageUrl) ? { sourceDomain: extractDomain(sourceUrl ?? imageUrl) } : {}),
			...(width ? { width } : {}),
			...(height ? { height } : {}),
			...(format ? { format } : {}),
		});
	}
	return dedupeImageResults(items, ctx.limit);
}

async function searchTavilyImages(ctx: ProviderCallContext): Promise<ImageSearchResult[]> {
	const apiKey = ctx.env.TAVILY_API_KEY?.trim();
	if (!apiKey) throw new Error("TAVILY_API_KEY is not configured");

	const response = await ctx.fetch(TAVILY_SEARCH_URL, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify({
			api_key: apiKey,
			query: ctx.query,
			max_results: Math.min(10, ctx.limit),
			include_images: true,
			include_image_descriptions: true,
		}),
		signal: ctx.signal,
	});
	if (!response.ok) {
		throw new Error(`Tavily image search failed with HTTP ${response.status}`);
	}
	const data = (await response.json()) as {
		images?: Array<string | { url?: unknown; description?: unknown }>;
	};
	const items: ImageSearchResult[] = [];
	for (const entry of data.images ?? []) {
		const rawUrl = typeof entry === "string" ? entry : entry?.url;
		const imageUrl = normalizeHttpUrl(rawUrl);
		if (!imageUrl) continue;
		const desc = typeof entry === "string" ? undefined : cleanText(entry?.description, 180);
		items.push({
			title: desc ?? extractDomain(imageUrl) ?? "Image",
			imageUrl,
			...(extractDomain(imageUrl) ? { sourceDomain: extractDomain(imageUrl) } : {}),
			...(desc ? { snippet: desc } : {}),
		});
	}
	return dedupeImageResults(items, ctx.limit);
}

async function searchSearxngImages(ctx: ProviderCallContext): Promise<ImageSearchResult[]> {
	const endpoint = (ctx.searxngEndpoint ?? ctx.env.SEARXNG_ENDPOINT)?.trim();
	if (!endpoint) throw new Error("SEARXNG_ENDPOINT is not configured");

	const base = endpoint.replace(/\/+$/, "");
	const url = new URL(`${base}/search`);
	url.searchParams.set("q", ctx.query);
	url.searchParams.set("format", "json");
	url.searchParams.set("categories", "images");
	url.searchParams.set("safesearch", ctx.safesearch === "strict" ? "2" : ctx.safesearch === "off" ? "0" : "1");

	const headers: Record<string, string> = { Accept: "application/json" };
	const token = ctx.env.SEARXNG_TOKEN?.trim();
	if (token) headers.Authorization = `Bearer ${token}`;

	const response = await ctx.fetch(url.toString(), { method: "GET", headers, signal: ctx.signal });
	if (!response.ok) {
		throw new Error(`SearXNG image search failed with HTTP ${response.status}`);
	}
	const data = (await response.json()) as {
		results?: Array<{
			title?: unknown;
			url?: unknown;
			img_src?: unknown;
			thumbnail_src?: unknown;
			resolution?: unknown;
			content?: unknown;
		}>;
	};
	const items: ImageSearchResult[] = [];
	for (const row of data.results ?? []) {
		const imageUrl = normalizeHttpUrl(row.img_src ?? row.thumbnail_src);
		if (!imageUrl) continue;
		let width: number | undefined;
		let height: number | undefined;
		if (typeof row.resolution === "string") {
			const dims = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(row.resolution.trim());
			if (dims) {
				width = toPositiveInt(dims[1]);
				height = toPositiveInt(dims[2]);
			}
		}
		if (!matchesAspectFilter(width, height, ctx.aspect)) continue;
		const sourceUrl = normalizeHttpUrl(row.url);
		const thumbnailUrl = normalizeHttpUrl(row.thumbnail_src);
		const title = cleanText(row.title, 160) ?? extractDomain(sourceUrl ?? imageUrl) ?? "Image";
		const snippet = cleanText(row.content, 200);
		items.push({
			title,
			imageUrl,
			...(thumbnailUrl ? { thumbnailUrl } : {}),
			...(sourceUrl ? { sourceUrl } : {}),
			...(extractDomain(sourceUrl ?? imageUrl) ? { sourceDomain: extractDomain(sourceUrl ?? imageUrl) } : {}),
			...(width ? { width } : {}),
			...(height ? { height } : {}),
			...(snippet ? { snippet } : {}),
		});
	}
	return dedupeImageResults(items, ctx.limit);
}

async function searchDuckDuckGoImages(ctx: ProviderCallContext): Promise<ImageSearchResult[]> {
	const initUrl = new URL("https://duckduckgo.com/");
	initUrl.searchParams.set("q", ctx.query);
	initUrl.searchParams.set("iax", "images");
	initUrl.searchParams.set("ia", "images");

	const initResp = await ctx.fetch(initUrl.toString(), {
		method: "GET",
		headers: DEFAULT_BROWSER_HEADERS,
		signal: ctx.signal,
	});
	if (!initResp.ok) {
		throw new Error(`DuckDuckGo token fetch failed with HTTP ${initResp.status}`);
	}
	const html = await initResp.text();
	const vqd = extractDuckDuckGoVqd(html);
	if (!vqd) {
		throw new Error("DuckDuckGo did not return a vqd search token");
	}

	const apiUrl = new URL("https://duckduckgo.com/i.js");
	apiUrl.searchParams.set("l", "us-en");
	apiUrl.searchParams.set("o", "json");
	apiUrl.searchParams.set("q", ctx.query);
	apiUrl.searchParams.set("vqd", vqd);
	apiUrl.searchParams.set("p", ctx.safesearch === "strict" ? "1" : ctx.safesearch === "off" ? "-1" : "1");

	const apiResp = await ctx.fetch(apiUrl.toString(), {
		method: "GET",
		headers: {
			...DEFAULT_BROWSER_HEADERS,
			Accept: "application/json, text/javascript, */*; q=0.01",
			Referer: "https://duckduckgo.com/",
		},
		signal: ctx.signal,
	});
	if (!apiResp.ok) {
		throw new Error(`DuckDuckGo image API failed with HTTP ${apiResp.status}`);
	}
	const data = (await apiResp.json()) as {
		results?: Array<{
			title?: unknown;
			image?: unknown;
			thumbnail?: unknown;
			url?: unknown;
			width?: unknown;
			height?: unknown;
		}>;
	};
	const items: ImageSearchResult[] = [];
	for (const row of data.results ?? []) {
		const imageUrl = normalizeHttpUrl(row.image);
		if (!imageUrl) continue;
		const width = toPositiveInt(row.width);
		const height = toPositiveInt(row.height);
		if (!matchesAspectFilter(width, height, ctx.aspect)) continue;
		const sourceUrl = normalizeHttpUrl(row.url);
		const thumbnailUrl = normalizeHttpUrl(row.thumbnail);
		const title = cleanText(row.title, 160) ?? extractDomain(sourceUrl ?? imageUrl) ?? "Image";
		items.push({
			title,
			imageUrl,
			...(thumbnailUrl ? { thumbnailUrl } : {}),
			...(sourceUrl ? { sourceUrl } : {}),
			...(extractDomain(sourceUrl ?? imageUrl) ? { sourceDomain: extractDomain(sourceUrl ?? imageUrl) } : {}),
			...(width ? { width } : {}),
			...(height ? { height } : {}),
		});
	}
	return dedupeImageResults(items, ctx.limit);
}

async function searchBingImages(ctx: ProviderCallContext): Promise<ImageSearchResult[]> {
	const url = new URL("https://www.bing.com/images/async");
	url.searchParams.set("q", ctx.query);
	url.searchParams.set("first", "1");
	url.searchParams.set("count", String(Math.min(35, ctx.limit * 2)));
	url.searchParams.set("adlt", ctx.safesearch === "off" ? "off" : ctx.safesearch === "strict" ? "strict" : "moderate");
	if (ctx.aspect === "wide") url.searchParams.set("qft", "+filterui:aspect-wide");
	else if (ctx.aspect === "tall") url.searchParams.set("qft", "+filterui:aspect-tall");
	else if (ctx.aspect === "square") url.searchParams.set("qft", "+filterui:aspect-square");

	const response = await ctx.fetch(url.toString(), {
		method: "GET",
		headers: DEFAULT_BROWSER_HEADERS,
		signal: ctx.signal,
	});
	if (!response.ok) {
		throw new Error(`Bing image search failed with HTTP ${response.status}`);
	}
	const html = await response.text();
	return parseBingImagesHtml(html, ctx.limit, ctx.aspect);
}

const PROVIDERS: Record<ConcreteImageSearchProviderId, (ctx: ProviderCallContext) => Promise<ImageSearchResult[]>> = {
	brave: searchBraveImages,
	tavily: searchTavilyImages,
	searxng: searchSearxngImages,
	duckduckgo: searchDuckDuckGoImages,
	bing: searchBingImages,
};

function selectAutoProviders(
	env: Readonly<Record<string, string | undefined>>,
	searxngEndpoint?: string | null,
): ConcreteImageSearchProviderId[] {
	const order: ConcreteImageSearchProviderId[] = [];
	if (env.BRAVE_API_KEY?.trim()) order.push("brave");
	if (env.TAVILY_API_KEY?.trim()) order.push("tavily");
	if ((searxngEndpoint ?? env.SEARXNG_ENDPOINT)?.trim()) order.push("searxng");
	order.push("duckduckgo", "bing");
	return order;
}

/** Run a text-to-image search with explicit provider or automatic fallback. */
export async function searchImages(options: ImageSearchOptions): Promise<ImageSearchResponse> {
	const query = options.query.trim();
	if (!query) {
		throw new Error("image_search requires a non-empty query");
	}
	const limit = clampImageLimit(options.limit);
	const safesearch: SafeSearchLevel = options.safesearch ?? "moderate";
	const aspect: ImageAspectFilter = options.aspect ?? "any";
	const fetchImpl: FetchLike = options.fetch ?? (globalThis.fetch as FetchLike);
	const env = options.env ?? process.env;
	const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
	const signal = createTimeoutSignal(options.signal, timeoutMs);

	const candidates: ConcreteImageSearchProviderId[] =
		options.provider && options.provider !== "auto"
			? [options.provider]
			: selectAutoProviders(env, options.searxngEndpoint);

	const ctx: ProviderCallContext = {
		query,
		limit,
		safesearch,
		aspect,
		signal,
		fetch: fetchImpl,
		env,
		searxngEndpoint: options.searxngEndpoint,
	};

	const failures: string[] = [];
	for (const providerId of candidates) {
		if (options.signal?.aborted) {
			throw new Error("Image search aborted");
		}
		try {
			const results = await PROVIDERS[providerId](ctx);
			if (results.length > 0 || candidates.length === 1) {
				return {
					provider: providerId,
					query,
					results,
					...(failures.length > 0 ? { notes: [`Fallback used after: ${failures.join("; ")}`] } : {}),
				};
			}
			failures.push(`${providerId}: 0 results`);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			failures.push(`${providerId}: ${msg}`);
		}
	}

	throw new Error(`All image search providers failed (${failures.join("; ")})`);
}

/**
 * Reverse image search providers with automatic fallback:
 *   1. Custom JSON / Visual-Search endpoint (`REVERSE_IMAGE_ENDPOINT`, optional `REVERSE_IMAGE_API_KEY`)
 *   2. Bing Visual Search (`bing_visual`, zero-key public fallback or `BING_VISUAL_SEARCH_ENDPOINT` override)
 *
 * Accepts either a public HTTP(S) `imageUrl` or a local `imagePath` (up to 10 MiB).
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	clampImageLimit,
	cleanText,
	type ConcreteReverseImageProviderId,
	createTimeoutSignal,
	decodeHtmlEntities,
	DEFAULT_BROWSER_HEADERS,
	DEFAULT_IMAGE_TIMEOUT_MS,
	extractDomain,
	type FetchLike,
	normalizeHttpUrl,
	type ReverseImageMatch,
	type ReverseImageOptions,
	type ReverseImageResponse,
	toPositiveInt,
} from "./image-search-types";

export const MAX_LOCAL_IMAGE_BYTES = 10 * 1024 * 1024;

const BING_ORIGIN = "https://www.bing.com";

const SUPPORTED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".bmp": "image/bmp",
	".avif": "image/avif",
};

type ResolvedReverseInput =
	| { readonly kind: "url"; readonly ref: string; readonly url: string }
	| {
			readonly kind: "file";
			readonly ref: string;
			readonly filePath: string;
			readonly fileName: string;
			readonly mimeType: string;
			readonly bytes: Uint8Array;
	  };

interface ReverseProviderCallContext {
	readonly input: ResolvedReverseInput;
	readonly limit: number;
	readonly signal: AbortSignal;
	readonly fetch: FetchLike;
	readonly env: Readonly<Record<string, string | undefined>>;
}

/** Detect an image MIME type from magic bytes with an extension fallback. */
export function detectImageMime(bytes: Uint8Array, filePath?: string): string | undefined {
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		return "image/png";
	}
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
		return "image/gif";
	}
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
	if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
		return "image/bmp";
	}
	if (
		bytes.length >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70 &&
		bytes[8] === 0x61 &&
		bytes[9] === 0x76 &&
		bytes[10] === 0x69 &&
		bytes[11] === 0x66
	) {
		return "image/avif";
	}
	if (filePath) {
		const ext = path.extname(filePath).toLowerCase();
		return SUPPORTED_IMAGE_EXTENSIONS[ext];
	}
	return undefined;
}

function dedupeReverseMatches(matches: readonly ReverseImageMatch[], limit: number): ReverseImageMatch[] {
	const seen = new Set<string>();
	const out: ReverseImageMatch[] = [];
	for (const match of matches) {
		const key = `${match.pageUrl.toLowerCase()}|${(match.imageUrl ?? "").toLowerCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(match);
		if (out.length >= limit) break;
	}
	return out;
}

function toSimilarityScore(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		if (value > 1 && value <= 100) return value / 100;
		if (value >= 0 && value <= 1) return value;
	}
	if (typeof value === "string") {
		const cleaned = value.trim().replace(/%$/, "");
		const parsed = Number.parseFloat(cleaned);
		if (Number.isFinite(parsed)) {
			if (parsed > 1 && parsed <= 100) return parsed / 100;
			if (parsed >= 0 && parsed <= 1) return parsed;
		}
	}
	return undefined;
}

function mapGenericMatchRecord(raw: unknown): ReverseImageMatch | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const item = raw as Record<string, unknown>;
	const pageUrl =
		normalizeHttpUrl(item.pageUrl) ??
		normalizeHttpUrl(item.page_url) ??
		normalizeHttpUrl(item.hostPageUrl) ??
		normalizeHttpUrl(item.link) ??
		normalizeHttpUrl(item.url) ??
		normalizeHttpUrl(item.sourceUrl) ??
		normalizeHttpUrl(item.source_url);
	const imageUrl =
		normalizeHttpUrl(item.imageUrl) ??
		normalizeHttpUrl(item.image_url) ??
		normalizeHttpUrl(item.contentUrl) ??
		normalizeHttpUrl(item.image) ??
		normalizeHttpUrl(item.murl);
	const resolvedPageUrl = pageUrl ?? imageUrl;
	if (!resolvedPageUrl) return undefined;

	const thumbnailUrl =
		normalizeHttpUrl(item.thumbnailUrl) ??
		normalizeHttpUrl(item.thumbnail_url) ??
		normalizeHttpUrl(item.thumbnail) ??
		normalizeHttpUrl(item.turl);
	const title =
		cleanText(item.title, 180) ??
		cleanText(item.name, 180) ??
		cleanText(item.source, 120) ??
		extractDomain(resolvedPageUrl) ??
		"Match";
	const snippet =
		cleanText(item.snippet, 220) ??
		cleanText(item.description, 220) ??
		cleanText(item.desc, 220) ??
		cleanText(item.source, 120);

	return {
		title,
		pageUrl: resolvedPageUrl,
		imageUrl,
		thumbnailUrl,
		sourceDomain: extractDomain(resolvedPageUrl),
		similarity: toSimilarityScore(item.similarity ?? item.score ?? item.confidence),
		width: toPositiveInt(item.width),
		height: toPositiveInt(item.height),
		snippet,
	};
}

/** Parse generic or Lens-compatible reverse image search JSON payloads. */
export function parseCustomReverseImagePayload(
	payload: unknown,
	limit: number,
): { bestGuess?: string; matches: ReverseImageMatch[] } {
	if (!payload || typeof payload !== "object") {
		return { matches: [] };
	}
	const root = payload as Record<string, unknown>;
	const knowledgeGraph =
		root.knowledge_graph && typeof root.knowledge_graph === "object"
			? (root.knowledge_graph as Record<string, unknown>)
			: undefined;

	const bestGuess =
		cleanText(root.bestGuess, 160) ??
		cleanText(root.best_guess, 160) ??
		cleanText(root.bestRepresentativeQuery, 160) ??
		cleanText(knowledgeGraph?.title, 160) ??
		cleanText(root.query, 160);

	const arrays = [
		root.matches,
		root.visual_matches,
		root.pages_with_matching_images,
		root.exact_matches,
		root.results,
		root.images,
	];

	const collected: ReverseImageMatch[] = [];
	for (const candidate of arrays) {
		if (!Array.isArray(candidate)) continue;
		for (const item of candidate) {
			const mapped = mapGenericMatchRecord(item);
			if (mapped) collected.push(mapped);
		}
	}

	return {
		bestGuess,
		matches: dedupeReverseMatches(collected, limit),
	};
}

/** Parse Bing Visual Search JSON or HTML payloads into structured matches. */
export function parseBingVisualPayload(
	body: string,
	contentType: string | null | undefined,
	limit: number,
): { bestGuess?: string; matches: ReverseImageMatch[] } {
	const trimmed = body.trim();
	const isJson =
		(contentType?.toLowerCase().includes("json") ?? false) || trimmed.startsWith("{") || trimmed.startsWith("[");

	if (isJson) {
		try {
			const parsed = JSON.parse(trimmed) as {
				bestRepresentativeQuery?: { text?: unknown };
				tags?: Array<{
					displayName?: unknown;
					actions?: Array<{
						actionType?: unknown;
						displayName?: unknown;
						data?: { value?: unknown[] };
					}>;
				}>;
			};
			let bestGuess = cleanText(parsed.bestRepresentativeQuery?.text, 160);
			const matches: ReverseImageMatch[] = [];
			for (const tag of parsed.tags ?? []) {
				if (!bestGuess) bestGuess = cleanText(tag.displayName, 160);
				for (const action of tag.actions ?? []) {
					if (!bestGuess && action.actionType === "BestRepresentativeQuery") {
						bestGuess = cleanText(action.displayName, 160);
					}
					const values = action.data?.value;
					if (!Array.isArray(values)) continue;
					for (const item of values) {
						const mapped = mapGenericMatchRecord(item);
						if (mapped) matches.push(mapped);
					}
				}
			}
			if (matches.length > 0 || bestGuess) {
				return { bestGuess, matches: dedupeReverseMatches(matches, limit) };
			}
			return parseCustomReverseImagePayload(parsed, limit);
		} catch {
			// Fall through to HTML parsing below.
		}
	}

	let bestGuess: string | undefined;
	const guessPatterns = [
		/"bestRepresentativeQuery"\s*:\s*\{\s*"text"\s*:\s*"([^"]+)"/i,
		/"bestGuess"\s*:\s*"([^"]+)"/i,
		/<span[^>]*class="[^"]*b_entityTitle[^"]*"[^>]*>([^<]+)<\/span>/i,
	];
	for (const pattern of guessPatterns) {
		const found = pattern.exec(body);
		if (found?.[1]) {
			bestGuess = cleanText(found[1], 160);
			if (bestGuess) break;
		}
	}

	const matches: ReverseImageMatch[] = [];
	const attrPattern = /\bm="([^"]+)"/g;
	for (const attr of body.matchAll(attrPattern)) {
		const encoded = attr[1];
		if (!encoded) continue;
		const decoded = decodeHtmlEntities(encoded);
		if (!decoded.startsWith("{")) continue;
		try {
			const record = JSON.parse(decoded) as {
				purl?: unknown;
				murl?: unknown;
				turl?: unknown;
				t?: unknown;
				desc?: unknown;
			};
			const pageUrl = normalizeHttpUrl(record.purl) ?? normalizeHttpUrl(record.murl);
			if (!pageUrl) continue;
			matches.push({
				title: cleanText(record.t, 180) ?? cleanText(record.desc, 180) ?? extractDomain(pageUrl) ?? "Match",
				pageUrl,
				imageUrl: normalizeHttpUrl(record.murl),
				thumbnailUrl: normalizeHttpUrl(record.turl),
				sourceDomain: extractDomain(pageUrl),
				snippet: cleanText(record.desc, 220),
			});
		} catch {
			// Skip non-JSON attribute values.
		}
	}

	const hostPagePattern =
		/"hostPageUrl"\s*:\s*"(https?:[^"]+)"[^}]{0,600}?"name"\s*:\s*"([^"]+)"|"name"\s*:\s*"([^"]+)"[^}]{0,600}?"hostPageUrl"\s*:\s*"(https?:[^"]+)"/g;
	for (const entry of body.matchAll(hostPagePattern)) {
		const rawUrl = entry[1] ?? entry[4];
		const rawName = entry[2] ?? entry[3];
		const pageUrl = normalizeHttpUrl(rawUrl?.replace(/\\\//g, "/"));
		if (!pageUrl) continue;
		matches.push({
			title: cleanText(rawName, 180) ?? extractDomain(pageUrl) ?? "Match",
			pageUrl,
			sourceDomain: extractDomain(pageUrl),
		});
	}

	return {
		bestGuess,
		matches: dedupeReverseMatches(matches, limit),
	};
}

async function resolveReverseInput(options: ReverseImageOptions): Promise<ResolvedReverseInput> {
	const rawUrl = options.imageUrl?.trim();
	const rawPath = options.imagePath?.trim();

	if (!rawUrl && !rawPath) {
		throw new Error("reverse_image_search requires either `image_url` or `image_path`.");
	}

	if (rawUrl) {
		const normalized = normalizeHttpUrl(rawUrl);
		if (!normalized) {
			throw new Error("`image_url` must be a valid http(s) URL.");
		}
		return { kind: "url", ref: normalized, url: normalized };
	}

	const baseDir = options.cwd ?? process.cwd();
	const resolvedPath = path.isAbsolute(rawPath!) ? rawPath! : path.resolve(baseDir, rawPath!);
	let stat: Awaited<ReturnType<typeof fs.stat>>;
	try {
		stat = await fs.stat(resolvedPath);
	} catch {
		throw new Error(`Local image file not found: ${resolvedPath}`);
	}
	if (!stat.isFile()) {
		throw new Error(`Path is not a file: ${resolvedPath}`);
	}
	if (stat.size === 0) {
		throw new Error(`Local image file is empty: ${resolvedPath}`);
	}
	if (stat.size > MAX_LOCAL_IMAGE_BYTES) {
		throw new Error(
			`Local image exceeds the ${Math.round(MAX_LOCAL_IMAGE_BYTES / (1024 * 1024))} MiB limit (${stat.size} bytes).`,
		);
	}

	const rawBytes = await fs.readFile(resolvedPath);
	const bytes = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
	const mimeType = detectImageMime(bytes, resolvedPath);
	if (!mimeType) {
		throw new Error(
			`Unsupported image format for ${path.basename(resolvedPath)}. Supported formats: PNG, JPEG, WebP, GIF, BMP, AVIF.`,
		);
	}

	return {
		kind: "file",
		ref: resolvedPath,
		filePath: resolvedPath,
		fileName: path.basename(resolvedPath),
		mimeType,
		bytes,
	};
}

async function searchCustomEndpoint(ctx: ReverseProviderCallContext): Promise<ReverseImageResponse> {
	const endpoint = ctx.env.REVERSE_IMAGE_ENDPOINT?.trim();
	if (!endpoint) {
		throw new Error("REVERSE_IMAGE_ENDPOINT is not configured");
	}
	const normalizedEndpoint = normalizeHttpUrl(endpoint);
	if (!normalizedEndpoint) {
		throw new Error("REVERSE_IMAGE_ENDPOINT must be a valid http(s) URL");
	}

	const apiKey = ctx.env.REVERSE_IMAGE_API_KEY?.trim();
	const headers: Record<string, string> = {
		Accept: "application/json",
	};
	if (apiKey) {
		headers.Authorization = `Bearer ${apiKey}`;
		headers["X-API-Key"] = apiKey;
	}

	let response: Response;
	if (ctx.input.kind === "url") {
		headers["Content-Type"] = "application/json";
		response = await ctx.fetch(normalizedEndpoint, {
			method: "POST",
			headers,
			body: JSON.stringify({
				image_url: ctx.input.url,
				limit: ctx.limit,
			}),
			signal: ctx.signal,
		});
	} else {
		const form = new FormData();
		const copy = new Uint8Array(ctx.input.bytes.byteLength);
		copy.set(ctx.input.bytes);
		const blob = new Blob([copy], { type: ctx.input.mimeType });
		form.append("file", blob, ctx.input.fileName);
		form.append("limit", String(ctx.limit));
		response = await ctx.fetch(normalizedEndpoint, {
			method: "POST",
			headers,
			body: form,
			signal: ctx.signal,
		});
	}

	if (!response.ok) {
		throw new Error(`Custom reverse image endpoint returned HTTP ${response.status}`);
	}

	const payload = (await response.json()) as unknown;
	const parsed = parseCustomReverseImagePayload(payload, ctx.limit);
	return {
		provider: "custom_endpoint",
		input: { kind: ctx.input.kind, ref: ctx.input.ref },
		bestGuess: parsed.bestGuess,
		matches: parsed.matches,
	};
}

async function searchBingVisual(ctx: ReverseProviderCallContext): Promise<ReverseImageResponse> {
	const customEndpoint = ctx.env.BING_VISUAL_SEARCH_ENDPOINT?.trim();
	const baseUrl = customEndpoint ? normalizeHttpUrl(customEndpoint) : undefined;
	if (customEndpoint && !baseUrl) {
		throw new Error("BING_VISUAL_SEARCH_ENDPOINT must be a valid http(s) URL");
	}

	let response: Response;
	if (ctx.input.kind === "url") {
		const url = baseUrl ? new URL(baseUrl) : new URL("/images/search", BING_ORIGIN);
		if (!baseUrl) {
			url.searchParams.set("view", "detailv2");
			url.searchParams.set("iss", "sbi");
			url.searchParams.set("q", `imgurl:${ctx.input.url}`);
		} else {
			url.searchParams.set("imgurl", ctx.input.url);
		}
		response = await ctx.fetch(url.toString(), {
			method: "GET",
			headers: {
				...DEFAULT_BROWSER_HEADERS,
				Referer: `${BING_ORIGIN}/`,
			},
			signal: ctx.signal,
		});
	} else {
		const url = baseUrl ? new URL(baseUrl) : new URL("/images/search", BING_ORIGIN);
		if (!baseUrl) {
			url.searchParams.set("view", "detailv2");
			url.searchParams.set("iss", "sbiupload");
		}
		const form = new FormData();
		const copy = new Uint8Array(ctx.input.bytes.byteLength);
		copy.set(ctx.input.bytes);
		const blob = new Blob([copy], { type: ctx.input.mimeType });
		form.append("imageBin", blob, ctx.input.fileName);
		response = await ctx.fetch(url.toString(), {
			method: "POST",
			headers: {
				...DEFAULT_BROWSER_HEADERS,
				Referer: `${BING_ORIGIN}/`,
			},
			body: form,
			signal: ctx.signal,
		});
	}

	if (!response.ok) {
		throw new Error(`Bing Visual Search returned HTTP ${response.status}`);
	}

	const body = await response.text();
	const parsed = parseBingVisualPayload(body, response.headers.get("content-type"), ctx.limit);
	return {
		provider: "bing_visual",
		input: { kind: ctx.input.kind, ref: ctx.input.ref },
		bestGuess: parsed.bestGuess,
		matches: parsed.matches,
	};
}

const REVERSE_PROVIDER_HANDLERS: Record<
	ConcreteReverseImageProviderId,
	(ctx: ReverseProviderCallContext) => Promise<ReverseImageResponse>
> = {
	custom_endpoint: searchCustomEndpoint,
	bing_visual: searchBingVisual,
};

/** Run reverse image search across configured or fallback providers. */
export async function reverseImageSearch(options: ReverseImageOptions): Promise<ReverseImageResponse> {
	const resolvedInput = await resolveReverseInput(options);
	const limit = clampImageLimit(options.limit);
	const env = options.env ?? process.env;
	const fetchImpl = options.fetch ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
	const requested = options.provider ?? "auto";

	if (requested !== "auto") {
		const signal = createTimeoutSignal(options.signal, timeoutMs);
		return REVERSE_PROVIDER_HANDLERS[requested]({
			input: resolvedInput,
			limit,
			signal,
			fetch: fetchImpl,
			env,
		});
	}

	const candidates: ConcreteReverseImageProviderId[] = [];
	if (env.REVERSE_IMAGE_ENDPOINT?.trim()) {
		candidates.push("custom_endpoint");
	}
	candidates.push("bing_visual");

	const errors: string[] = [];
	let emptyResponse: ReverseImageResponse | undefined;

	for (const providerId of candidates) {
		const signal = createTimeoutSignal(options.signal, timeoutMs);
		try {
			const response = await REVERSE_PROVIDER_HANDLERS[providerId]({
				input: resolvedInput,
				limit,
				signal,
				fetch: fetchImpl,
				env,
			});
			if (response.matches.length > 0 || response.bestGuess) {
				if (errors.length > 0) {
					return {
						...response,
						notes: [...(response.notes ?? []), `Fallback used after: ${errors.join("; ")}`],
					};
				}
				return response;
			}
			emptyResponse ??= response;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			errors.push(`${providerId}: ${message}`);
		}
	}

	if (emptyResponse) {
		return errors.length > 0
			? { ...emptyResponse, notes: [...(emptyResponse.notes ?? []), `Fallback notes: ${errors.join("; ")}`] }
			: emptyResponse;
	}

	throw new Error(`All reverse image search providers failed (${errors.join("; ")})`);
}

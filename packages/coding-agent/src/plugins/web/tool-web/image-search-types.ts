/** Shared types and utilities for text-to-image and reverse image search tools. */

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type ImageSearchProviderId = "auto" | "brave" | "tavily" | "searxng" | "duckduckgo" | "bing";

export type ConcreteImageSearchProviderId = Exclude<ImageSearchProviderId, "auto">;

export type ReverseImageProviderId = "auto" | "custom_endpoint" | "bing_visual";

export type ConcreteReverseImageProviderId = Exclude<ReverseImageProviderId, "auto">;

export type SafeSearchLevel = "off" | "moderate" | "strict";

export type ImageAspectFilter = "any" | "wide" | "tall" | "square";

export interface ImageSearchResult {
	readonly title: string;
	readonly imageUrl: string;
	readonly thumbnailUrl?: string;
	readonly sourceUrl?: string;
	readonly sourceDomain?: string;
	readonly width?: number;
	readonly height?: number;
	readonly format?: string;
	readonly snippet?: string;
}

export interface ImageSearchResponse {
	readonly provider: ConcreteImageSearchProviderId;
	readonly query: string;
	readonly results: readonly ImageSearchResult[];
	readonly notes?: readonly string[];
}

export interface ImageSearchOptions {
	readonly query: string;
	readonly limit?: number;
	readonly provider?: ImageSearchProviderId;
	readonly safesearch?: SafeSearchLevel;
	readonly aspect?: ImageAspectFilter;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly fetch?: FetchLike;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly searxngEndpoint?: string | null;
}

export interface ReverseImageMatch {
	readonly title: string;
	readonly pageUrl: string;
	readonly imageUrl?: string;
	readonly thumbnailUrl?: string;
	readonly sourceDomain?: string;
	readonly similarity?: number;
	readonly width?: number;
	readonly height?: number;
	readonly snippet?: string;
}

export interface ReverseImageResponse {
	readonly provider: ConcreteReverseImageProviderId;
	readonly input: { readonly kind: "url" | "file"; readonly ref: string };
	readonly bestGuess?: string;
	readonly matches: readonly ReverseImageMatch[];
	readonly notes?: readonly string[];
}

export interface ReverseImageOptions {
	readonly imageUrl?: string;
	readonly imagePath?: string;
	readonly cwd?: string;
	readonly limit?: number;
	readonly provider?: ReverseImageProviderId;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly fetch?: FetchLike;
	readonly env?: Readonly<Record<string, string | undefined>>;
}

export const DEFAULT_IMAGE_SEARCH_LIMIT = 8;
export const MAX_IMAGE_SEARCH_LIMIT = 20;
export const DEFAULT_IMAGE_TIMEOUT_MS = 15_000;

export const DEFAULT_BROWSER_HEADERS: Readonly<Record<string, string>> = {
	Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
	"Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
	"User-Agent":
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
};

export function clampImageLimit(limit: number | undefined): number {
	if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_IMAGE_SEARCH_LIMIT;
	return Math.max(1, Math.min(MAX_IMAGE_SEARCH_LIMIT, Math.trunc(limit)));
}

export function normalizeHttpUrl(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 2048) return undefined;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

export function extractDomain(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname.replace(/^www\./i, "");
	} catch {
		return undefined;
	}
}

export function decodeHtmlEntities(input: string): string {
	return input
		.replace(/&quot;/g, '"')
		.replace(/&#34;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return Number.isFinite(code) ? String.fromCodePoint(code) : "";
		})
		.replace(/&#(\d+);/g, (_match, dec: string) => {
			const code = Number.parseInt(dec, 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : "";
		});
}

export function cleanText(value: unknown, maxLength = 200): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = decodeHtmlEntities(value)
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return undefined;
	return cleaned.length <= maxLength ? cleaned : `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function toPositiveInt(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.trunc(value);
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		const parsed = Number.parseInt(value.trim(), 10);
		if (parsed > 0) return parsed;
	}
	return undefined;
}

export function createTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	const timeoutSignal = AbortSignal.timeout(Math.max(500, timeoutMs));
	if (!parent) return timeoutSignal;
	if (typeof AbortSignal.any === "function") {
		return AbortSignal.any([parent, timeoutSignal]);
	}
	const controller = new AbortController();
	const onAbort = () => controller.abort(parent.reason ?? timeoutSignal.reason);
	if (parent.aborted || timeoutSignal.aborted) {
		onAbort();
		return controller.signal;
	}
	parent.addEventListener("abort", onAbort, { once: true });
	timeoutSignal.addEventListener("abort", onAbort, { once: true });
	return controller.signal;
}

export function matchesAspectFilter(
	width: number | undefined,
	height: number | undefined,
	aspect: ImageAspectFilter | undefined,
): boolean {
	if (!aspect || aspect === "any") return true;
	if (!width || !height) return true;
	const ratio = width / height;
	if (aspect === "wide") return ratio >= 1.15;
	if (aspect === "tall") return ratio <= 0.87;
	if (aspect === "square") return ratio > 0.87 && ratio < 1.15;
	return true;
}

export function dedupeImageResults(results: readonly ImageSearchResult[], limit: number): ImageSearchResult[] {
	const seen = new Set<string>();
	const out: ImageSearchResult[] = [];
	for (const item of results) {
		const key = item.imageUrl.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(item);
		if (out.length >= limit) break;
	}
	return out;
}

export function formatImageSearchForLLM(response: ImageSearchResponse): string {
	const lines: string[] = [];
	lines.push(`Image search (${response.provider}) for "${response.query}": ${response.results.length} result(s)`);
	if (response.notes && response.notes.length > 0) {
		for (const note of response.notes) lines.push(`Note: ${note}`);
	}
	for (const [index, item] of response.results.entries()) {
		const dims = item.width && item.height ? ` (${item.width}x${item.height})` : "";
		const domain = item.sourceDomain ? ` [${item.sourceDomain}]` : "";
		lines.push(`\n[${index + 1}] ${item.title}${dims}${domain}`);
		lines.push(`    Image: ${item.imageUrl}`);
		if (item.thumbnailUrl && item.thumbnailUrl !== item.imageUrl) {
			lines.push(`    Thumb: ${item.thumbnailUrl}`);
		}
		if (item.sourceUrl) {
			lines.push(`    Source: ${item.sourceUrl}`);
		}
		if (item.snippet) {
			lines.push(`    Note: ${item.snippet}`);
		}
	}
	return lines.join("\n");
}

export function formatReverseImageForLLM(response: ReverseImageResponse): string {
	const lines: string[] = [];
	lines.push(
		`Reverse image search (${response.provider}) for ${response.input.kind} "${response.input.ref}": ${response.matches.length} match(es)`,
	);
	if (response.bestGuess) {
		lines.push(`Best guess: ${response.bestGuess}`);
	}
	if (response.notes && response.notes.length > 0) {
		for (const note of response.notes) lines.push(`Note: ${note}`);
	}
	for (const [index, match] of response.matches.entries()) {
		const pct =
			typeof match.similarity === "number"
				? match.similarity <= 1
					? match.similarity * 100
					: match.similarity
				: undefined;
		const sim = pct !== undefined ? ` (${pct.toFixed(1)}% match)` : "";
		const domain = match.sourceDomain ? ` [${match.sourceDomain}]` : "";
		lines.push(`\n[${index + 1}] ${match.title}${sim}${domain}`);
		lines.push(`    Page: ${match.pageUrl}`);
		if (match.imageUrl) {
			lines.push(`    Image: ${match.imageUrl}`);
		}
		if (match.snippet) {
			lines.push(`    Note: ${match.snippet}`);
		}
	}
	return lines.join("\n");
}

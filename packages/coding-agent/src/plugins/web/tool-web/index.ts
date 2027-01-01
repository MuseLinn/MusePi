/** Web search, text-to-image search, and reverse image search over configured providers. */
import { type as arktype } from "@musepi/musepi-type";
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
import { WebSearchTool } from "@musepi/pi-coding-agent/web/search";
import { searchImages } from "./image-search-providers";
import {
	formatImageSearchForLLM,
	formatReverseImageForLLM,
	type ImageAspectFilter,
	type ImageSearchProviderId,
	type ReverseImageProviderId,
	type SafeSearchLevel,
} from "./image-search-types";
import { reverseImageSearch } from "./reverse-image-providers";

export const name = "musepi-tool-web";
export const inject = ["tools"] as const;

interface ImageSearchParams {
	query: string;
	limit?: number;
	provider?: ImageSearchProviderId;
	safesearch?: SafeSearchLevel;
	aspect?: ImageAspectFilter;
}

interface ReverseImageSearchParams {
	image_url?: string;
	image_path?: string;
	limit?: number;
	provider?: ReverseImageProviderId;
}

/** The web package provides `web_search`, `image_search`, and `reverse_image_search`. */
export function apply(ctx: PluginAPI): void {
	let cachedSearxngEndpoint: string | null | undefined;
	const webToolsEnabled = ({ settings }: { settings: { get(key: string): unknown } }): boolean => {
		const endpoint = settings.get("searxng.endpoint");
		cachedSearxngEndpoint = typeof endpoint === "string" && endpoint.trim() ? endpoint.trim() : null;
		return settings.get("web_search.enabled") !== false;
	};

	ctx.effect!(() => activateCapability("tool", "web_search"), "tool-web:search");
	ctx.effect!(
		() => registerToolProvider("web_search", session => new WebSearchTool(session)),
		"tool-web:provide:web-search",
	);

	ctx.tools.register({
		name: "image_search",
		label: "Image Search",
		description:
			"Search the web for images by text query. Automatically selects and falls back across configured providers (Brave, Tavily, SearXNG) and zero-key fallbacks (DuckDuckGo, Bing), returning direct image URLs, thumbnails, source pages, and dimensions.",
		parameters: arktype({
			query: arktype("string").describe("Text query describing the images to search for."),
			"limit?": arktype("number").describe("Maximum number of image results to return (1-20, default 8)."),
			"provider?": arktype("'auto' | 'brave' | 'tavily' | 'searxng' | 'duckduckgo' | 'bing'").describe(
				"Image search provider override (default: 'auto').",
			),
			"safesearch?": arktype("'off' | 'moderate' | 'strict'").describe(
				"Safe-search filter level (default: 'moderate').",
			),
			"aspect?": arktype("'any' | 'wide' | 'tall' | 'square'").describe(
				"Optional aspect-ratio filter applied when image dimensions are available (default: 'any').",
			),
		}),
		strict: false,
		approval: "read",
		enabled: webToolsEnabled,
		async execute(_toolCallId, params, signal) {
			const input = params as ImageSearchParams;
			const response = await searchImages({
				query: input.query,
				limit: input.limit,
				provider: input.provider,
				safesearch: input.safesearch,
				aspect: input.aspect,
				signal,
				searxngEndpoint: cachedSearxngEndpoint,
			});
			return {
				content: [{ type: "text", text: formatImageSearchForLLM(response) }],
				details: response,
			};
		},
	});

	ctx.tools.register({
		name: "reverse_image_search",
		label: "Reverse Image Search",
		description:
			"Find matching web pages, original sources, and visually similar images from an image URL (`image_url`) or a local image file (`image_path`, up to 10 MiB). Uses `REVERSE_IMAGE_ENDPOINT` when configured and falls back to Bing Visual Search.",
		parameters: arktype({
			"image_url?": arktype("string").describe("Public HTTP(S) URL of the image to search by."),
			"image_path?": arktype("string").describe(
				"Local path (absolute or relative to the workspace) of an image file (PNG, JPEG, WebP, GIF, BMP, AVIF; up to 10 MiB).",
			),
			"limit?": arktype("number").describe("Maximum number of matches to return (1-20, default 8)."),
			"provider?": arktype("'auto' | 'custom_endpoint' | 'bing_visual'").describe(
				"Reverse image search provider override (default: 'auto').",
			),
		}),
		strict: false,
		approval: "read",
		enabled: webToolsEnabled,
		async execute(_toolCallId, params, signal, _onUpdate, extCtx) {
			const input = params as ReverseImageSearchParams;
			const response = await reverseImageSearch({
				imageUrl: input.image_url,
				imagePath: input.image_path,
				cwd: extCtx?.cwd,
				limit: input.limit,
				provider: input.provider,
				signal,
			});
			return {
				content: [{ type: "text", text: formatReverseImageForLLM(response) }],
				details: response,
			};
		},
	});
}

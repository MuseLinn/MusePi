import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { disposePluginPrimitives } from "../../src/extensibility/plugins/runtime/cordis-primitives";
import { loadSessionPlugins } from "../../src/extensibility/plugins/runtime/session-loader";
import {
	extractDuckDuckGoVqd,
	parseBingImagesHtml,
	searchImages,
} from "../../src/plugins/web/tool-web/image-search-providers";
import {
	type FetchLike,
	formatImageSearchForLLM,
	formatReverseImageForLLM,
} from "../../src/plugins/web/tool-web/image-search-types";
import {
	detectImageMime,
	parseBingVisualPayload,
	parseCustomReverseImagePayload,
	reverseImageSearch,
} from "../../src/plugins/web/tool-web/reverse-image-providers";
import { EventBus } from "../../src/utils/event-bus";

const TOOL_WEB_ENTRY = path.resolve(import.meta.dir, "../../src/plugins/web/tool-web/index.ts");
const MOCK_ORIGIN = "https://www.bing.com";

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function htmlResponse(html: string, status = 200): Response {
	return new Response(html, {
		status,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});
}

describe("tool-web: image_search", () => {
	it("queries Brave Images API and filters by aspect ratio", async () => {
		const calls: Array<{ url: URL; headers: Headers }> = [];
		const mockFetch: FetchLike = async (input, init) => {
			calls.push({ url: new URL(String(input)), headers: new Headers(init?.headers) });
			return jsonResponse({
				results: [
					{
						title: "Wide Alpine Ridge",
						url: `${MOCK_ORIGIN}/alpine-post`,
						properties: {
							url: `${MOCK_ORIGIN}/cdn/alpine-wide.jpg`,
							width: 1920,
							height: 1080,
							format: "jpeg",
						},
						thumbnail: { src: `${MOCK_ORIGIN}/cdn/alpine-wide-thumb.jpg` },
					},
					{
						title: "Tall Waterfall",
						url: `${MOCK_ORIGIN}/waterfall`,
						properties: {
							url: `${MOCK_ORIGIN}/cdn/waterfall-tall.jpg`,
							width: 800,
							height: 1400,
							format: "jpeg",
						},
					},
					{
						title: "Wide Alpine Ridge Duplicate",
						url: `${MOCK_ORIGIN}/alpine-dup`,
						properties: {
							url: `${MOCK_ORIGIN}/cdn/alpine-wide.jpg`,
							width: 1920,
							height: 1080,
						},
					},
				],
			});
		};

		const result = await searchImages({
			query: "alpine sunrise",
			provider: "brave",
			aspect: "wide",
			limit: 5,
			fetch: mockFetch,
			env: { BRAVE_API_KEY: "test-brave-key" },
		});

		expect(calls).toHaveLength(1);
		expect(calls[0]!.url.pathname).toBe("/res/v1/images/search");
		expect(calls[0]!.headers.get("X-Subscription-Token")).toBe("test-brave-key");
		expect(result.provider).toBe("brave");
		expect(result.results).toHaveLength(1);
		expect(result.results[0]!.imageUrl).toBe(`${MOCK_ORIGIN}/cdn/alpine-wide.jpg`);
		expect(result.results[0]!.sourceDomain).toBe("bing.com");

		const formatted = formatImageSearchForLLM(result);
		expect(formatted).toContain("Image search (brave)");
		expect(formatted).toContain("Wide Alpine Ridge");
		expect(formatted).toContain("1920x1080");
	});

	it("queries Tavily Search API with include_images", async () => {
		const mockFetch: FetchLike = async (_input, init) => {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			expect(body.include_images).toBe(true);
			expect(body.include_image_descriptions).toBe(true);
			return jsonResponse({
				images: [
					{ url: `${MOCK_ORIGIN}/images/radar.png`, description: "GPR cross-section diagram" },
					`${MOCK_ORIGIN}/images/antenna.webp`,
				],
			});
		};

		const result = await searchImages({
			query: "ground penetrating radar",
			provider: "tavily",
			limit: 4,
			fetch: mockFetch,
			env: { TAVILY_API_KEY: "test-tavily-key" },
		});

		expect(result.provider).toBe("tavily");
		expect(result.results).toHaveLength(2);
		expect(result.results[0]!.title).toBe("GPR cross-section diagram");
		expect(result.results[1]!.imageUrl).toBe(`${MOCK_ORIGIN}/images/antenna.webp`);
	});

	it("queries SearXNG images category", async () => {
		const mockFetch: FetchLike = async input => {
			const parsed = new URL(String(input));
			expect(parsed.searchParams.get("categories")).toBe("images");
			expect(parsed.searchParams.get("format")).toBe("json");
			return jsonResponse({
				results: [
					{
						title: "Kyoto Bamboo Grove",
						img_src: `${MOCK_ORIGIN}/media/kyoto.jpg`,
						thumbnail_src: `${MOCK_ORIGIN}/media/kyoto-thumb.jpg`,
						url: `${MOCK_ORIGIN}/travel/kyoto`,
						resolution: "1600x900",
					},
				],
			});
		};

		const result = await searchImages({
			query: "kyoto bamboo",
			provider: "searxng",
			searxngEndpoint: MOCK_ORIGIN,
			fetch: mockFetch,
			env: {},
		});

		expect(result.provider).toBe("searxng");
		expect(result.results).toHaveLength(1);
		expect(result.results[0]!.width).toBe(1600);
		expect(result.results[0]!.height).toBe(900);
	});

	it("extracts DuckDuckGo vqd token and parses /i.js results", async () => {
		expect(extractDuckDuckGoVqd(`<script>vqd='4-1234567890_abc';</script>`)).toBe("4-1234567890_abc");

		let step = 0;
		const mockFetch: FetchLike = async input => {
			step += 1;
			const parsed = new URL(String(input));
			if (step === 1) {
				expect(parsed.pathname).toBe("/");
				return htmlResponse(`<html><script>vqd="4-9876543210_xyz";</script></html>`);
			}
			expect(parsed.pathname).toBe("/i.js");
			expect(parsed.searchParams.get("vqd")).toBe("4-9876543210_xyz");
			return jsonResponse({
				results: [
					{
						title: "Shinkansen N700S",
						image: `${MOCK_ORIGIN}/rail/n700s.jpg`,
						thumbnail: `${MOCK_ORIGIN}/rail/n700s-thumb.jpg`,
						url: `${MOCK_ORIGIN}/articles/n700s`,
						width: 1200,
						height: 800,
					},
				],
			});
		};

		const result = await searchImages({
			query: "shinkansen n700s",
			provider: "duckduckgo",
			fetch: mockFetch,
			env: {},
		});

		expect(result.provider).toBe("duckduckgo");
		expect(result.results).toHaveLength(1);
		expect(result.results[0]!.imageUrl).toBe(`${MOCK_ORIGIN}/rail/n700s.jpg`);
	});

	it("parses Bing async HTML payloads and supports auto fallback", async () => {
		const bingHtml = `
			<a class="iusc" m="{&quot;murl&quot;:&quot;${MOCK_ORIGIN}/photos/fuji.jpg&quot;,&quot;turl&quot;:&quot;${MOCK_ORIGIN}/th/fuji.jpg&quot;,&quot;purl&quot;:&quot;${MOCK_ORIGIN}/guide/fuji&quot;,&quot;t&quot;:&quot;Mount Fuji Dawn&quot;}"></a>
		`;
		const parsed = parseBingImagesHtml(bingHtml, 5, "any");
		expect(parsed).toHaveLength(1);
		expect(parsed[0]!.title).toBe("Mount Fuji Dawn");

		const mockFetch: FetchLike = async input => {
			const parsedUrl = new URL(String(input));
			if (parsedUrl.pathname === "/res/v1/images/search") {
				return new Response("rate limited", { status: 429 });
			}
			if (parsedUrl.pathname === "/" || parsedUrl.pathname === "/i.js") {
				return new Response("blocked", { status: 403 });
			}
			if (parsedUrl.pathname === "/images/async") {
				return htmlResponse(bingHtml);
			}
			return new Response("not found", { status: 404 });
		};

		const result = await searchImages({
			query: "mount fuji dawn",
			provider: "auto",
			fetch: mockFetch,
			env: { BRAVE_API_KEY: "test-key" },
		});

		expect(result.provider).toBe("bing");
		expect(result.results).toHaveLength(1);
		expect(result.notes?.some(note => note.includes("Fallback used after:"))).toBe(true);
	});
});

describe("tool-web: reverse_image_search", () => {
	let tempDir = "";
	let pngFile = "";
	let badFile = "";

	beforeAll(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-reverse-img-"));
		pngFile = path.join(tempDir, "sample.png");
		fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]));
		badFile = path.join(tempDir, "notes.txt");
		fs.writeFileSync(badFile, "plain text, not an image");
	});

	afterAll(() => {
		try {
			fs.rmSync(tempDir, { recursive: true, force: true });
		} catch {
			// Ignore cleanup races on Windows.
		}
	});

	it("detects PNG and JPEG magic bytes and rejects non-image files", () => {
		expect(detectImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
		expect(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(detectImageMime(new Uint8Array([0x41, 0x42, 0x43, 0x44]), "notes.txt")).toBeUndefined();
	});

	it("parses custom Lens-style JSON responses for image_url", async () => {
		const mockFetch: FetchLike = async (input, init) => {
			expect(String(input)).toBe(`${MOCK_ORIGIN}/reverse`);
			const headers = new Headers(init?.headers);
			expect(headers.get("Authorization")).toBe("Bearer secret-token");
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			expect(body.image_url).toBe(`${MOCK_ORIGIN}/target.jpg`);
			return jsonResponse({
				knowledge_graph: { title: "Tokyo Tower" },
				visual_matches: [
					{
						title: "Tokyo Tower Official Guide",
						link: `${MOCK_ORIGIN}/tower`,
						thumbnail: `${MOCK_ORIGIN}/tower-thumb.jpg`,
						similarity: 94.5,
					},
				],
			});
		};

		const result = await reverseImageSearch({
			imageUrl: `${MOCK_ORIGIN}/target.jpg`,
			provider: "custom_endpoint",
			fetch: mockFetch,
			env: {
				REVERSE_IMAGE_ENDPOINT: `${MOCK_ORIGIN}/reverse`,
				REVERSE_IMAGE_API_KEY: "secret-token",
			},
		});

		expect(result.provider).toBe("custom_endpoint");
		expect(result.bestGuess).toBe("Tokyo Tower");
		expect(result.matches).toHaveLength(1);
		expect(result.matches[0]!.similarity).toBeCloseTo(0.945, 3);

		const formatted = formatReverseImageForLLM(result);
		expect(formatted).toContain("Best guess: Tokyo Tower");
		expect(formatted).toContain("Tokyo Tower Official Guide");
		expect(formatted).toContain("94.5% match");
	});

	it("uploads local image files to custom_endpoint and falls back to bing_visual on failure", async () => {
		const seenUrls: string[] = [];
		const mockFetch: FetchLike = async (input, init) => {
			const url = String(input);
			seenUrls.push(url);
			if (new URL(url).pathname === "/reverse") {
				expect(init?.body).toBeInstanceOf(FormData);
				return new Response("upstream down", { status: 503 });
			}
			expect(init?.method).toBe("POST");
			expect(init?.body).toBeInstanceOf(FormData);
			return jsonResponse({
				bestRepresentativeQuery: { text: "Sample Icon" },
				tags: [
					{
						displayName: "Sample Icon",
						actions: [
							{
								actionType: "PagesIncluding",
								data: {
									value: [
										{
											name: "Icon Source Repo",
											hostPageUrl: `${MOCK_ORIGIN}/icons/sample`,
											contentUrl: `${MOCK_ORIGIN}/icons/sample.png`,
										},
									],
								},
							},
						],
					},
				],
			});
		};

		const result = await reverseImageSearch({
			imagePath: "sample.png",
			cwd: tempDir,
			provider: "auto",
			fetch: mockFetch,
			env: {
				REVERSE_IMAGE_ENDPOINT: `${MOCK_ORIGIN}/reverse`,
			},
		});

		expect(seenUrls).toHaveLength(2);
		expect(result.provider).toBe("bing_visual");
		expect(result.input.kind).toBe("file");
		expect(result.bestGuess).toBe("Sample Icon");
		expect(result.matches).toHaveLength(1);
		expect(result.notes?.some(note => note.includes("Fallback used after:"))).toBe(true);
	});

	it("parses Bing Visual HTML payloads and validates bad inputs", async () => {
		const parsedHtml = parseBingVisualPayload(
			`<span class="b_entityTitle">Golden Gate Bridge</span><a m="{&quot;purl&quot;:&quot;${MOCK_ORIGIN}/bridge&quot;,&quot;murl&quot;:&quot;${MOCK_ORIGIN}/bridge.jpg&quot;,&quot;t&quot;:&quot;Golden Gate Photo&quot;}"></a>`,
			"text/html",
			5,
		);
		expect(parsedHtml.bestGuess).toBe("Golden Gate Bridge");
		expect(parsedHtml.matches).toHaveLength(1);
		expect(parsedHtml.matches[0]!.pageUrl).toBe(`${MOCK_ORIGIN}/bridge`);

		const parsedCustom = parseCustomReverseImagePayload({ results: [] }, 5);
		expect(parsedCustom.matches).toEqual([]);

		await expect(reverseImageSearch({ env: {} })).rejects.toThrow("requires either `image_url` or `image_path`");
		await expect(reverseImageSearch({ imagePath: badFile, env: {} })).rejects.toThrow("Unsupported image format");
		await expect(reverseImageSearch({ imagePath: path.join(tempDir, "missing.png"), env: {} })).rejects.toThrow(
			"Local image file not found",
		);
	});
});

describe("tool-web Cordis plugin lifecycle", () => {
	it("registers image_search and reverse_image_search and reclaims them on dispose", async () => {
		const result = await loadSessionPlugins([TOOL_WEB_ENTRY], process.cwd(), new EventBus());
		expect(result.errors).toEqual([]);

		const toolWeb = result.extensions.find(ext => ext.tools.has("image_search"));
		expect(toolWeb).toBeDefined();
		expect(toolWeb!.tools.has("image_search")).toBe(true);
		expect(toolWeb!.tools.has("reverse_image_search")).toBe(true);

		const imageSearchTool = toolWeb!.tools.get("image_search")!.definition;
		const reverseImageTool = toolWeb!.tools.get("reverse_image_search")!.definition;
		expect(imageSearchTool.approval).toBe("read");
		expect(reverseImageTool.approval).toBe("read");
		expect(imageSearchTool.enabled?.({ settings: { get: () => true } } as never)).toBe(true);
		expect(imageSearchTool.enabled?.({ settings: { get: () => false } } as never)).toBe(false);

		await disposePluginPrimitives(toolWeb!);
		expect(toolWeb!.tools.has("image_search")).toBe(false);
		expect(toolWeb!.tools.has("reverse_image_search")).toBe(false);
	});
});

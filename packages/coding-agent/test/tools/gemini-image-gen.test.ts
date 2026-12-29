import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Model } from "@musepi/pi-ai";
import type { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import type { CustomToolContext } from "@musepi/pi-coding-agent/extensibility/custom-tools";
import type { ReadonlySessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import {
	buildGeminiImageInteractionRequest,
	DEFAULT_GEMINI_IMAGE_MODEL,
	GEMINI_INTERACTIONS_API_REVISION,
	generateGeminiInteractionImages,
	resolveGeminiImageSize,
	validateGeminiImageRequest,
} from "@musepi/pi-coding-agent/tools/gemini-image-gen";
import { imageGenTool, setImageProviderOrder } from "@musepi/pi-coding-agent/tools/image-gen";

const TEST_API_KEY = "AIzaSyTestNanoBananaKey1234567890abcdef";
const TINY_PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
const TINY_SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>Hi</text></svg>').toString("base64");

let tempDir = "";
const origGeminiKey = Bun.env.GEMINI_API_KEY;
const origGoogleKey = Bun.env.GOOGLE_API_KEY;
const origBaseUrl = Bun.env.GOOGLE_GEMINI_BASE_URL;

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-gemini-image-"));
	delete Bun.env.GEMINI_API_KEY;
	delete Bun.env.GOOGLE_API_KEY;
	delete Bun.env.GOOGLE_GEMINI_BASE_URL;
	setImageProviderOrder(["gemini"]);
});

afterEach(async () => {
	setImageProviderOrder([]);
	if (origGeminiKey === undefined) delete Bun.env.GEMINI_API_KEY;
	else Bun.env.GEMINI_API_KEY = origGeminiKey;
	if (origGoogleKey === undefined) delete Bun.env.GOOGLE_API_KEY;
	else Bun.env.GOOGLE_API_KEY = origGoogleKey;
	if (origBaseUrl === undefined) delete Bun.env.GOOGLE_GEMINI_BASE_URL;
	else Bun.env.GOOGLE_GEMINI_BASE_URL = origBaseUrl;
	if (tempDir) {
		await fs.rm(tempDir, { recursive: true, force: true });
		tempDir = "";
	}
});

interface RecordedRequest {
	url: string;
	headers: Headers;
	body: Record<string, unknown>;
}

function createContext(
	fetchImpl: typeof fetch,
	keys: Record<string, string | undefined> = { gemini: TEST_API_KEY },
): CustomToolContext {
	return {
		fetch: fetchImpl,
		sessionManager: {
			getCwd: () => tempDir,
			getSessionId: () => "session-gemini-image",
			getArtifactsDir: () => tempDir,
		} as unknown as ReadonlySessionManager,
		modelRegistry: {
			getApiKey: async () => undefined,
			getApiKeyForProvider: async (provider: string) => keys[provider],
			getProviderBaseUrl: () => undefined,
			getAll: () => [],
			authStorage: {
				hasNonEnvCredential: (provider: string) => Boolean(keys[provider]),
				rotateSessionCredential: async () => false,
			},
			resolver: (provider: string) => async () => keys[provider],
		} as unknown as ModelRegistry,
		model: {
			api: "google-generative-ai",
			provider: "google",
			id: "gemini-helium",
			name: "Gemini Helium",
		} as Model,
		isIdle: () => true,
		hasQueuedMessages: () => false,
		abort: () => {},
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("gemini-image-gen (Nano Banana 3)", () => {
	it("maps image sizes to Nano Banana 3 tiers", () => {
		expect(resolveGeminiImageSize("1K")).toBe("1K");
		expect(resolveGeminiImageSize("2K")).toBe("2K");
		expect(resolveGeminiImageSize("3K")).toBe("4K");
		expect(resolveGeminiImageSize("4K")).toBe("4K");
		expect(resolveGeminiImageSize("8K")).toBe("8K");
		expect(resolveGeminiImageSize("1024x1024")).toBe("1K");
		expect(resolveGeminiImageSize("1536x1024")).toBe("2K");
		expect(resolveGeminiImageSize("1024x1536")).toBe("2K");
		expect(resolveGeminiImageSize(undefined)).toBeUndefined();
	});

	it("calls /v1beta/interactions with transparent PNG, 3:2 aspect ratio, thinking_level, and no max_output_tokens", async () => {
		const recorded: RecordedRequest[] = [];
		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			recorded.push({
				url: input.toString(),
				headers: new Headers(init?.headers),
				body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			});
			return jsonResponse({
				id: "v1_nb3_1",
				steps: [
					{
						type: "model_output",
						content: [
							{ type: "text", text: "Generated compass icon" },
							{ type: "image", mime_type: "image/png", data: TINY_PNG_B64 },
						],
					},
				],
				usage: { total_input_tokens: 12, total_output_tokens: 80, total_tokens: 92 },
			});
		}) as typeof fetch;

		const result = await imageGenTool.execute(
			"call-nb3-1",
			{
				subject: "A brass steampunk compass icon",
				provider: "gemini",
				background: "transparent",
				mime_type: "image/png",
				image_size: "2K",
				aspect_ratio: "3:2",
				thinking_level: "medium",
			},
			undefined,
			createContext(fetchMock),
		);

		expect(recorded).toHaveLength(1);
		const req = recorded[0]!;
		expect(req.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
		expect(req.headers.get("x-goog-api-key")).toBe(TEST_API_KEY);
		expect(req.headers.get("Api-Revision")).toBe(GEMINI_INTERACTIONS_API_REVISION);
		expect(req.body.model).toBe(DEFAULT_GEMINI_IMAGE_MODEL);
		expect(req.body.store).toBe(true);
		expect(req.body.max_output_tokens).toBeUndefined();
		expect(req.body.response_modalities).toEqual(["text", "image"]);
		expect(req.body.response_format).toEqual({
			type: "image",
			background: "transparent",
			mime_type: "image/png",
			aspect_ratio: "3:2",
			image_size: "2K",
		});
		expect(req.body.generation_config).toEqual({ thinking_level: "medium" });

		expect(result.details?.provider).toBe("gemini");
		expect(result.details?.model).toBe("gemini-nano-banana-3");
		expect(result.details?.interactionId).toBe("v1_nb3_1");
		expect(result.details?.imageCount).toBe(1);
		expect(result.details?.imagePaths[0]?.endsWith(".png")).toBe(true);
		expect(result.details?.usage).toEqual({
			promptTokenCount: 12,
			candidatesTokenCount: 80,
			totalTokenCount: 92,
		});
		expect((result.content[0] as { text?: string })?.text).toContain("Interaction ID: v1_nb3_1");
	});

	it("saves both layered SVG and flattened PNG preview for task='svg_layering'", async () => {
		const fetchMock = (async () =>
			jsonResponse({
				id: "v1_nb3_svg",
				steps: [
					{
						type: "model_output",
						content: [
							{ type: "image", mime_type: "image/svg+xml", data: TINY_SVG_B64 },
							{ type: "image", mime_type: "image/png", data: TINY_PNG_B64 },
						],
					},
				],
			})) as unknown as typeof fetch;

		const result = await imageGenTool.execute(
			"call-nb3-svg",
			{
				subject: "Minimalist jazz festival poster",
				provider: "gemini",
				task: "svg_layering",
				thinking_level: "high",
			},
			undefined,
			createContext(fetchMock),
		);

		expect(result.details?.imageCount).toBe(2);
		expect(result.details?.imagePaths[0]?.endsWith(".svg")).toBe(true);
		expect(result.details?.imagePaths[1]?.endsWith(".png")).toBe(true);
		const svgContent = await Bun.file(result.details?.imagePaths[0] ?? "").text();
		expect(svgContent).toContain("<svg");
	});

	it("sends image-only input without aspect_ratio for task='upscale'", () => {
		const req = buildGeminiImageInteractionRequest({
			model: DEFAULT_GEMINI_IMAGE_MODEL,
			promptText: "Ignored prompt for upscale",
			images: [{ data: TINY_PNG_B64, mimeType: "image/png" }],
			aspectRatio: "16:9",
			imageSize: "4K",
			task: "upscale",
		});

		expect(req.input).toEqual([{ type: "image", mime_type: "image/png", data: TINY_PNG_B64 }]);
		expect(req.response_modalities).toEqual(["image"]);
		expect(req.response_format).toEqual({ type: "image", image_size: "4K" });
		expect(req.generation_config).toEqual({ image_config: { task: "upscale" } });
	});

	it("attaches image_metadata annotations for hard mask editing", async () => {
		const recorded: RecordedRequest[] = [];
		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			recorded.push({
				url: input.toString(),
				headers: new Headers(init?.headers),
				body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			});
			return jsonResponse({
				id: "v1_nb3_mask",
				steps: [
					{
						type: "model_output",
						content: [{ type: "image", mime_type: "image/png", data: TINY_PNG_B64 }],
					},
				],
			});
		}) as typeof fetch;

		await imageGenTool.execute(
			"call-nb3-mask",
			{
				subject: "Replace the masked area with a matte terracotta mug",
				provider: "gemini",
				previous_interaction_id: "v1_prev_9",
				input: [
					{ data: TINY_PNG_B64, mime_type: "image/png", reference_type: "base_image" },
					{ data: TINY_PNG_B64, mime_type: "image/png", reference_type: "mask" },
				],
			},
			undefined,
			createContext(fetchMock),
		);

		const body = recorded[0]!.body;
		expect(body.previous_interaction_id).toBe("v1_prev_9");
		const input = body.input as Array<Record<string, unknown>>;
		expect(input[0]?.annotations).toEqual([{ type: "image_metadata", reference_type: "base_image" }]);
		expect(input[1]?.annotations).toEqual([{ type: "image_metadata", reference_type: "mask" }]);
	});

	it("validates Nano Banana 3 constraints before calling the API", () => {
		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "logo",
				images: [],
				background: "transparent",
				mimeType: "image/jpeg",
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "",
				images: [],
				task: "upscale",
				imageSize: "4K",
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "",
				images: [{ data: TINY_PNG_B64, mimeType: "image/png" }],
				task: "upscale",
				imageSize: "1K",
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "poster",
				images: [],
				task: "svg_layering",
				previousInteractionId: "v1_prev",
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "poster",
				images: [],
				task: "svg_layering",
				thinkingLevel: "minimal",
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "edit",
				images: [{ data: TINY_PNG_B64, mimeType: "image/png", referenceType: "mask" }],
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "edit",
				images: [
					{ data: TINY_PNG_B64, mimeType: "image/png", referenceType: "base_image" },
					{ data: TINY_PNG_B64, mimeType: "image/jpeg", referenceType: "mask" },
				],
			}),
		).toMatchObject({ ok: false });

		expect(
			validateGeminiImageRequest({
				model: DEFAULT_GEMINI_IMAGE_MODEL,
				promptText: "too many",
				images: Array.from({ length: 15 }, () => ({ data: TINY_PNG_B64, mimeType: "image/png" })),
			}),
		).toMatchObject({ ok: false });
	});

	it("redacts API keys on HTTP errors and lets generate_image fall back to xAI", async () => {
		await expect(
			generateGeminiInteractionImages({
				apiKey: TEST_API_KEY,
				params: { model: DEFAULT_GEMINI_IMAGE_MODEL, promptText: "test", images: [] },
				fetchImpl: (async () =>
					jsonResponse({ error: { message: `bad key ${TEST_API_KEY}` } }, 500)) as unknown as typeof fetch,
			}),
		).rejects.toThrow(/\[REDACTED_KEY\]/);

		const requestUrls: string[] = [];
		const fetchMock = (async (input: string | URL | Request) => {
			const url = input.toString();
			requestUrls.push(url);
			if (url.includes("/v1beta/interactions")) {
				return jsonResponse({ error: { message: "temporary failure" } }, 500);
			}
			return jsonResponse({ data: [{ b64_json: TINY_PNG_B64 }] });
		}) as typeof fetch;

		setImageProviderOrder(["gemini", "xai"]);
		const result = await imageGenTool.execute(
			"call-nb3-fallback",
			{ subject: "a cat" },
			undefined,
			createContext(fetchMock, { gemini: TEST_API_KEY, "xai-oauth": "test-xai-token" }),
		);

		expect(requestUrls).toEqual([
			"https://generativelanguage.googleapis.com/v1beta/interactions",
			"https://api.x.ai/v1/images/generations",
		]);
		expect(result.details?.provider).toBe("xai");
	});
});

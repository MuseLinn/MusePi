import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type } from "@musepi/musepi-type";
import {
	type ApiKey,
	type FetchImpl,
	getEnvApiKey,
	getOpenRouterHeaders,
	type Model,
	resolveApiKeyOnce,
	withAuth,
} from "@musepi/pi-ai";
import { ProviderHttpError } from "@musepi/pi-ai/error";
import {
	CODEX_BASE_URL,
	getCodexAccountId,
	OPENAI_HEADER_VALUES,
	OPENAI_HEADERS,
	URL_PATHS,
} from "@musepi/pi-catalog/wire/codex";
import { getAntigravityUserAgent } from "@musepi/pi-catalog/wire/gemini-headers";
import {
	$env,
	isEnoent,
	parseImageMetadata,
	prompt,
	ptree,
	readSseJson,
	Snowflake,
	USER_AGENT,
	untilAborted,
} from "@musepi/pi-utils";
import { isAuthenticated, type ModelRegistry } from "../config/model-registry";
import { ModelsConfigFile } from "../config/models-config";
import { settings } from "../config/settings";
import type { CustomTool } from "../extensibility/custom-tools/types";
import { resolveXAIHttpCredentials } from "../lib/xai-http";
import imageGenDescription from "../prompts/tools/image-gen.md" with { type: "text" };
import { resolveReadPath } from "../render/path-utils";
import {
	DEFAULT_GEMINI_IMAGE_MODEL,
	GEMINI_IMAGE_BACKGROUNDS,
	GEMINI_IMAGE_MIME_TYPES,
	GEMINI_IMAGE_REFERENCE_TYPES,
	GEMINI_IMAGE_TASKS,
	GEMINI_IMAGE_THINKING_LEVELS,
	GEMINI_IMAGE_TIMEOUT_MS,
	type GeminiImageReferenceType,
	generateGeminiInteractionImages,
} from "./gemini-image-gen";
import {
	AUTO_IMAGE_PROVIDER_ORDER,
	buildOpenAICompatMediaUrl,
	type CustomMediaProviderEntry,
	extractCustomMediaProvidersFromModelsConfig,
	getExtensionMediaProvider,
	getExtensionMediaProviders,
	type ImageProvider,
	isImageProviderId,
	mergeCustomMediaProviders,
	parseCustomMediaProviders,
} from "./image-providers";

const DEFAULT_MODEL = DEFAULT_GEMINI_IMAGE_MODEL;
const DEFAULT_OPENROUTER_MODEL = "google/gemini-3-pro-image-preview";
const DEFAULT_ANTIGRAVITY_MODEL = "gemini-3-pro-image";
const DEFAULT_XAI_IMAGE_MODEL = "grok-imagine-image";
const DEFAULT_AGNES_MODEL = "agnes-image-2.1-flash";
const DEFAULT_MINIMAX_IMAGE_MODEL = "image-01";
const DEFAULT_META_IMAGE_MODEL = "muse-image-1.0";
const MINIMAX_BASE_URL = "https://api.minimax.io/v1";
const META_IMAGE_BASE_URL = "https://api.meta.ai/v1";
// Mainland China endpoint — https://www.agnes-ai.cn; international endpoint —
// https://agnes-ai.com. Mirrors the agnes / agnes-global catalog base URLs in
// `@musepi/pi-catalog` provider-models; the active session model decides which
// one is used.
const AGNES_BASE_URL_CN = "https://api.agnes-ai.cn/v1";
const AGNES_BASE_URL_GLOBAL = "https://apihub.agnes-ai.com/v1";
const IMAGE_TIMEOUT = 3 * 60 * 1000; // 3 minutes
const MAX_IMAGE_SIZE = 35 * 1024 * 1024;
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const OPENAI_IMAGE_OUTPUT_FORMAT = "webp";
const OPENAI_IMAGE_MIME_TYPE = "image/webp";

const DEFAULT_ANTIGRAVITY_ENDPOINT_PROD = "https://daily-cloudcode-pa.googleapis.com";
const DEFAULT_ANTIGRAVITY_ENDPOINT_SANDBOX = "https://daily-cloudcode-pa.sandbox.googleapis.com";
const IMAGE_SYSTEM_INSTRUCTION =
	"You are an AI image generator. Generate images based on user descriptions. Focus on creating high-quality, visually appealing images that match the user's request.";

export type { ImageProvider } from "./image-providers";
export type ImageProviderPreference = ImageProvider | "auto";

interface ImageApiKey {
	provider: ImageProvider;
	apiKey: ApiKey;
	projectId?: string;
	model?: Model;
	baseUrl?: string;
}

const COMMON_IMAGE_ASPECT_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"] as const;
const XAI_IMAGE_ASPECT_RATIOS = [...COMMON_IMAGE_ASPECT_RATIOS, "3:2", "2:3"] as const;
// Agnes docs (agnes-image-2.1-flash) add 2:3 / 3:2 / 21:9 on top of the common set.
const AGNES_IMAGE_ASPECT_RATIOS = [...COMMON_IMAGE_ASPECT_RATIOS, "2:3", "3:2", "21:9"] as const;
const ALL_IMAGE_ASPECT_RATIOS = [...COMMON_IMAGE_ASPECT_RATIOS, "3:2", "2:3", "21:9"] as const;
// Agnes tier sizes (1K-4K) per docs; other providers map them to the nearest exact pixel size.
const AGNES_TIER_IMAGE_SIZES = ["1K", "2K", "3K", "4K", "8K"] as const;
const ALL_IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536", ...AGNES_TIER_IMAGE_SIZES] as const;
const IMAGE_PROVIDER_REQUEST_CHOICES = ["auto", ...AUTO_IMAGE_PROVIDER_ORDER] as const;
const IMAGE_PROVIDER_PREFERENCES = new Set<string>(IMAGE_PROVIDER_REQUEST_CHOICES);

const responseModalitySchema = type('"IMAGE" | "TEXT"');

const aspectRatioSchema = type.enumerated(...ALL_IMAGE_ASPECT_RATIOS).describe("aspect ratio");
const imageSizeSchema = type
	.enumerated(...ALL_IMAGE_SIZES)
	.describe("image size; 1K-4K tiers are native to Agnes, other providers map to the nearest exact size");

const inputImageSchema = type({
	"path?": type("string").describe("input image path"),
	"data?": type("string").describe("base64 image data"),
	"mime_type?": type("string").describe("mime type"),
	"reference_type?": type
		.enumerated(...GEMINI_IMAGE_REFERENCE_TYPES)
		.describe("hard mask editing role for Gemini Nano Banana 3: base_image or lossless PNG mask"),
});

const imageProviderSchema = type
	.enumerated(...IMAGE_PROVIDER_REQUEST_CHOICES)
	.describe("image provider for this request; overrides the providers.imageOrder setting (default: use the setting)");

export const imageGenSchema = type({
	subject: type("string").describe("main subject"),
	"action?": type("string").describe("what subject is doing"),
	"scene?": type("string").describe("location or environment"),
	"composition?": type("string").describe("camera angle and framing"),
	"lighting?": type("string").describe("lighting setup"),
	"style?": type("string").describe("artistic style"),
	"text?": type("string").describe("text to render"),
	"changes?": type("string[]").describe("edits to make"),
	"aspect_ratio?": aspectRatioSchema,
	"image_size?": imageSizeSchema,
	"input?": inputImageSchema.array().describe("input images"),
	"provider?": imageProviderSchema,
	"background?": type
		.enumerated(...GEMINI_IMAGE_BACKGROUNDS)
		.describe("output background mode for Gemini Nano Banana 3: auto, transparent (RGBA PNG), or opaque"),
	"mime_type?": type
		.enumerated(...GEMINI_IMAGE_MIME_TYPES)
		.describe("output MIME type for Gemini Nano Banana 3: image/png or image/jpeg"),
	"task?": type
		.enumerated(...GEMINI_IMAGE_TASKS)
		.describe(
			"specialized Gemini Nano Banana 3 task: upscale (image-only input, 2K/4K/8K) or svg_layering (single-turn)",
		),
	"thinking_level?": type
		.enumerated(...GEMINI_IMAGE_THINKING_LEVELS)
		.describe("reasoning level for Gemini Nano Banana 3: minimal, medium (default), or high"),
	"previous_interaction_id?": type("string").describe(
		"prior Gemini interactionId for multi-turn image editing without re-uploading assets",
	),
});
export type ImageGenParams = typeof imageGenSchema.infer;
export type GeminiResponseModality = typeof responseModalitySchema.infer;

/**
 * Assembles a structured prompt from the provided parameters.
 * For generation: builds "subject, action, scene. composition. lighting. camera. style."
 * For edits: appends change instructions and preserve directives.
 */
function assemblePrompt(params: ImageGenParams): string {
	const parts: string[] = [];

	// Core subject line: subject + action + scene
	const subjectParts = [params.subject];
	if (params.action) subjectParts.push(params.action);
	if (params.scene) subjectParts.push(params.scene);
	parts.push(subjectParts.join(", "));

	// Technical details as separate sentences
	if (params.composition) parts.push(params.composition);
	if (params.lighting) parts.push(params.lighting);
	if (params.style) parts.push(params.style);

	// Join with periods for sentence structure
	let prompt = `${parts.map(p => p.replace(/[.!,;:]+$/, "")).join(". ")}.`;

	// Text rendering specs
	if (params.text) {
		prompt += `\n\nText: ${params.text}`;
	}

	// Edit mode: changes and preserve directives
	if (params.changes?.length) {
		prompt += `\n\nChanges:\n${params.changes.map(c => `- ${c}`).join("\n")}`;
	}

	return prompt;
}

interface GeminiInlineData {
	data?: string;
	mimeType?: string;
}

interface GeminiPart {
	text?: string;
	inlineData?: GeminiInlineData;
}

interface GeminiCandidate {
	content?: { parts?: GeminiPart[] };
}

interface GeminiSafetyRating {
	category?: string;
	probability?: string;
}

interface GeminiPromptFeedback {
	blockReason?: string;
	safetyRatings?: GeminiSafetyRating[];
}

interface GeminiUsageMetadata {
	promptTokenCount?: number;
	candidatesTokenCount?: number;
	totalTokenCount?: number;
}

interface GeminiGenerateContentResponse {
	candidates?: GeminiCandidate[];
	promptFeedback?: GeminiPromptFeedback;
	usageMetadata?: GeminiUsageMetadata;
}

interface OpenAIResponsesUsage {
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
}

type ImageUsageMetadata = GeminiUsageMetadata | OpenAIResponsesUsage;

type OpenAIImageAction = "edit" | "generate";

interface OpenAIInputTextContent {
	type: "input_text";
	text: string;
}

interface OpenAIInputImageContent {
	type: "input_image";
	detail: "auto";
	image_url: string;
}

type OpenAIInputContent = OpenAIInputTextContent | OpenAIInputImageContent;

interface OpenAIImageGenerationTool {
	type: "image_generation";
	action: OpenAIImageAction;
	output_format: typeof OPENAI_IMAGE_OUTPUT_FORMAT;
	size?: string;
}

interface OpenAIHostedImageRequest {
	model: string;
	instructions?: string;
	input: Array<{ role: "user"; content: OpenAIInputContent[] }>;
	tools: OpenAIImageGenerationTool[];
	tool_choice: { type: "image_generation" };
	store: false;
	stream?: boolean;
}

interface OpenAIImageGenerationCall {
	id?: string;
	type: "image_generation_call";
	result?: string;
	revised_prompt?: string;
	status?: string;
}

interface OpenAIOutputText {
	type: "output_text" | "refusal";
	text?: string;
	refusal?: string;
}

interface OpenAIOutputMessage {
	id?: string;
	type: "message";
	content?: OpenAIOutputText[];
}

type OpenAIResponseOutput = OpenAIImageGenerationCall | OpenAIOutputMessage;

interface OpenAIHostedImageResponse {
	output?: OpenAIResponseOutput[];
	usage?: OpenAIResponsesUsage;
	error?: { code?: string; message?: string };
}

interface OpenAISseEvent {
	type?: string;
	item?: OpenAIResponseOutput;
	response?: OpenAIHostedImageResponse;
	code?: string;
	message?: string;
	error?: { code?: string; message?: string };
}

interface OpenAIHostedImageResult {
	images: InlineImageData[];
	responseText?: string;
	revisedPrompt?: string;
	usage?: OpenAIResponsesUsage;
}

interface OpenRouterImageUrl {
	url: string;
}

interface OpenRouterContentPart {
	type: "text" | "image_url";
	text?: string;
	image_url?: OpenRouterImageUrl;
}

interface OpenRouterMessage {
	content?: string | OpenRouterContentPart[];
	images?: Array<string | { image_url?: OpenRouterImageUrl }>;
}

interface OpenRouterChoice {
	message?: OpenRouterMessage;
}

interface OpenRouterResponse {
	choices?: OpenRouterChoice[];
}

interface AntigravityRequest {
	project: string;
	model: string;
	request: {
		contents: Array<{ role: "user"; parts: Array<{ text?: string; inlineData?: InlineImageData }> }>;
		systemInstruction?: { parts: Array<{ text: string }> };
		generationConfig?: {
			responseModalities?: GeminiResponseModality[];
			imageConfig?: { aspectRatio?: string; imageSize?: string };
			candidateCount?: number;
		};
		safetySettings?: Array<{ category: string; threshold: string }>;
	};
	requestType?: string;
	userAgent?: string;
	requestId?: string;
}

interface XAIImageReference {
	// OpenAI-compat discriminator. Every code example at
	// docs.x.ai/developers/rest-api-reference/inference/images sends this
	// alongside `url`; the schema text doesn't strictly require it, but
	// matching the documented wire format avoids relying on schema-vs-example.
	readonly type: "image_url";
	readonly url: string;
}

interface XAIImageRequestBase {
	readonly model: string;
	readonly prompt: string;
	readonly aspect_ratio: string;
	readonly resolution: "1k" | "2k";
	readonly n: number;
	readonly response_format: "b64_json" | "url";
}

// xAI image request body. Three shapes:
//   1. text-only generation                  → POST /v1/images/generations
//   2. single-source edit (image field)      → POST /v1/images/edits
//   3. multi-reference edit (images field)   → POST /v1/images/edits
// `image` and `images` are mutually exclusive per docs.x.ai; the discriminated
// union enforces that statically. The runtime cap (XAI_MAX_EDIT_IMAGES) bounds
// the array length, which TypeScript cannot encode without lossy tuple unions.
type XAIImageRequestBody =
	| (XAIImageRequestBase & { readonly image?: never; readonly images?: never })
	| (XAIImageRequestBase & { readonly image: XAIImageReference; readonly images?: never })
	| (XAIImageRequestBase & { readonly images: readonly XAIImageReference[]; readonly image?: never });

interface AntigravityResponseChunk {
	response?: {
		candidates?: Array<{
			content?: {
				role: string;
				parts?: Array<{
					text?: string;
					inlineData?: { mimeType?: string; data?: string };
				}>;
			};
		}>;
		usageMetadata?: GeminiUsageMetadata;
	};
}

interface ImageGenToolDetails {
	provider: ImageProvider;
	model: string;
	imageCount: number;
	imagePaths: string[];
	images: InlineImageData[];
	responseText?: string;
	promptFeedback?: GeminiPromptFeedback;
	revisedPrompt?: string;
	usage?: ImageUsageMetadata;
	interactionId?: string;
}

interface ImageInput {
	path?: string;
	data?: string;
	mime_type?: string;
	reference_type?: GeminiImageReferenceType;
}

interface InlineImageData {
	data: string;
	mimeType: string;
}

function normalizeDataUrl(data: string): { data: string; mimeType?: string } {
	const match = data.match(/^data:([^;]+);base64,(.+)$/);
	if (!match) return { data };
	return { data: match[2] ?? "", mimeType: match[1] };
}

function resolveOpenRouterModel(model: string): string {
	return model.includes("/") ? model : `google/${model}`;
}

function toDataUrl(image: InlineImageData): string {
	return `data:${image.mimeType};base64,${image.data}`;
}

async function loadImageFromUrl(
	imageUrl: string,
	fetchImpl: FetchImpl,
	signal?: AbortSignal,
): Promise<InlineImageData> {
	if (imageUrl.startsWith("data:")) {
		const normalized = normalizeDataUrl(imageUrl.trim());
		if (!normalized.mimeType) {
			throw new Error("mime_type is required when providing raw base64 data.");
		}
		if (!normalized.data) {
			throw new Error("Image data is empty.");
		}
		return { data: normalized.data, mimeType: normalized.mimeType };
	}

	const response = await fetchImpl(imageUrl, { signal });
	if (!response.ok) {
		const rawText = await response.text();
		throw new Error(`Image download failed (${response.status}): ${rawText}`);
	}
	const contentType = response.headers.get("content-type")?.split(";")[0];
	if (!contentType?.startsWith("image/")) {
		throw new Error(`Unsupported image type from URL: ${imageUrl}`);
	}
	const buffer = Buffer.from(await response.arrayBuffer());
	return { data: buffer.toString("base64"), mimeType: contentType };
}

function collectOpenRouterResponseText(message: OpenRouterMessage | undefined): string | undefined {
	if (!message) return undefined;
	if (typeof message.content === "string") {
		const trimmed = message.content.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	}
	if (Array.isArray(message.content)) {
		const texts = message.content
			.filter(part => part.type === "text")
			.map(part => part.text)
			.filter((text): text is string => Boolean(text));
		const combined = texts.join("\n").trim();
		return combined.length > 0 ? combined : undefined;
	}
	return undefined;
}

function extractOpenRouterImageUrls(message: OpenRouterMessage | undefined): string[] {
	const urls: string[] = [];
	if (!message) return urls;
	for (const image of message.images ?? []) {
		if (typeof image === "string") {
			urls.push(image);
			continue;
		}
		if (image.image_url?.url) {
			urls.push(image.image_url.url);
		}
	}
	if (Array.isArray(message.content)) {
		for (const part of message.content) {
			if (part.type === "image_url" && part.image_url?.url) {
				urls.push(part.image_url.url);
			}
		}
	}
	return urls;
}

/** Configured provider priority set via `providers.imageOrder` (default: none). */
let configuredImageProviderOrder: readonly ImageProvider[] = [];

export function isImageProviderPreference(value: unknown): value is ImageProviderPreference {
	return typeof value === "string" && IMAGE_PROVIDER_PREFERENCES.has(value);
}

/** Set the configured image-provider priority from settings; invalid IDs are dropped. */
export function setImageProviderOrder(providers: readonly string[]): void {
	configuredImageProviderOrder = providers.filter(isImageProviderId);
}
// Extension providers don't appear in this table — the execute loop treats a
// missing entry as "no constraint" (the extension validates its own params).
const BUILTIN_ASPECT_RATIOS_BY_PROVIDER: Record<Exclude<ImageProvider, string & {}>, readonly string[]> = {
	agnes: AGNES_IMAGE_ASPECT_RATIOS,
	"agnes-global": AGNES_IMAGE_ASPECT_RATIOS,
	antigravity: COMMON_IMAGE_ASPECT_RATIOS,
	gemini: ALL_IMAGE_ASPECT_RATIOS,
	openai: COMMON_IMAGE_ASPECT_RATIOS,
	"openai-codex": COMMON_IMAGE_ASPECT_RATIOS,
	openrouter: COMMON_IMAGE_ASPECT_RATIOS,
	xai: XAI_IMAGE_ASPECT_RATIOS,
	minimax: COMMON_IMAGE_ASPECT_RATIOS,
	meta: COMMON_IMAGE_ASPECT_RATIOS,
};
const ASPECT_RATIOS_BY_PROVIDER: ReadonlyMap<string, readonly string[]> = new Map(
	Object.entries(BUILTIN_ASPECT_RATIOS_BY_PROVIDER),
);

function assertImageAspectRatioSupported(provider: ImageProvider, aspectRatio: ImageGenParams["aspect_ratio"]): void {
	if (!aspectRatio) return;
	const supported = ASPECT_RATIOS_BY_PROVIDER.get(provider);
	if (!supported) return;
	if (supported.includes(aspectRatio)) return;
	throw new Error(
		`Aspect ratio ${aspectRatio} is not supported by ${provider} image generation. Supported ratios: ${supported.join(", ")}.`,
	);
}

interface ParsedAntigravityCredentials {
	accessToken: string;
	projectId: string;
}

function parseAntigravityCredentials(raw: string): ParsedAntigravityCredentials | null {
	try {
		const parsed = JSON.parse(raw) as { token?: string; projectId?: string };
		if (parsed.token && parsed.projectId) {
			return { accessToken: parsed.token, projectId: parsed.projectId };
		}
	} catch {
		// Invalid JSON
	}
	return null;
}

async function findAntigravityCredentials(
	modelRegistry: ModelRegistry,
	sessionId?: string,
): Promise<ImageApiKey | null> {
	const apiKey = await modelRegistry.getApiKeyForProvider("google-antigravity", sessionId, {
		modelId: DEFAULT_ANTIGRAVITY_MODEL,
	});
	if (!apiKey) return null;

	const parsed = parseAntigravityCredentials(apiKey);
	if (!parsed) return null;

	return {
		provider: "antigravity",
		apiKey: parsed.accessToken,
		projectId: parsed.projectId,
	};
}

async function findXAIImageCredentials(modelRegistry?: ModelRegistry): Promise<ImageApiKey | null> {
	if (modelRegistry) {
		const creds = await resolveXAIHttpCredentials(modelRegistry);
		if (creds) return { provider: "xai", apiKey: creds.apiKey };
		return null;
	}
	const apiKey = $env.XAI_API_KEY;
	if (apiKey) return { provider: "xai", apiKey };
	return null;
}

async function findOpenRouterImageCredentials(
	modelRegistry?: ModelRegistry,
	sessionId?: string,
): Promise<ImageApiKey | null> {
	if (modelRegistry) {
		// AuthStorage.getApiKey already falls back to env keys, so this covers OPENROUTER_API_KEY too.
		const apiKey = await modelRegistry.getApiKeyForProvider("openrouter", sessionId);
		if (apiKey) return { provider: "openrouter", apiKey: modelRegistry.resolver("openrouter", { sessionId }) };
		return null;
	}
	const apiKey = getEnvApiKey("openrouter");
	if (apiKey) return { provider: "openrouter", apiKey };
	return null;
}

async function findGeminiImageCredentials(
	modelRegistry?: ModelRegistry,
	sessionId?: string,
): Promise<ImageApiKey | null> {
	if (modelRegistry) {
		const geminiKey = await modelRegistry.getApiKeyForProvider("gemini", sessionId);
		if (geminiKey) return { provider: "gemini", apiKey: modelRegistry.resolver("gemini", { sessionId }) };
		// AuthStorage.getApiKey already falls back to env keys (GEMINI_API_KEY), so only
		// GOOGLE_API_KEY needs the explicit check below.
		const apiKey = await modelRegistry.getApiKeyForProvider("google", sessionId);
		if (apiKey) return { provider: "gemini", apiKey: modelRegistry.resolver("google", { sessionId }) };
	} else {
		const envKey = getEnvApiKey("google");
		if (envKey) return { provider: "gemini", apiKey: envKey };
	}
	const googleKey = $env.GOOGLE_API_KEY;
	if (googleKey) return { provider: "gemini", apiKey: googleKey };
	return null;
}

async function findOpenAIHostedImageCredentials(
	modelRegistry: ModelRegistry | undefined,
	activeModel: Model | undefined,
	sessionId?: string,
): Promise<ImageApiKey | null> {
	if (!modelRegistry || !isOpenAIHostedImageModel(activeModel)) return null;
	const apiKey = await modelRegistry.getApiKey(activeModel, sessionId);
	if (!isAuthenticated(apiKey)) return null;
	return {
		provider: getOpenAIHostedImageProvider(activeModel),
		apiKey,
		model: activeModel,
	};
}

async function findAgnesImageCredentials(
	modelRegistry?: ModelRegistry,
	activeModel?: Model,
	sessionId?: string,
	explicitProvider?: "agnes" | "agnes-global",
): Promise<ImageApiKey | null> {
	// Route by the explicit request first, then the active chat model's provider:
	// agnes-global hits the international endpoint, everything else stays on the
	// mainland CN endpoint. The returned ImageApiKey.provider stays "agnes" so
	// execute dispatch is unchanged; baseUrl carries the endpoint choice.
	const provider: "agnes" | "agnes-global" =
		explicitProvider ?? (activeModel?.provider === "agnes-global" ? "agnes-global" : "agnes");
	const baseUrl = provider === "agnes-global" ? AGNES_BASE_URL_GLOBAL : AGNES_BASE_URL_CN;
	if (modelRegistry) {
		const apiKey = await modelRegistry.getApiKeyForProvider(provider, sessionId);
		if (apiKey) {
			const model = modelRegistry.find(provider, DEFAULT_AGNES_MODEL);
			return { provider: "agnes", apiKey: modelRegistry.resolver(provider, { sessionId }), model, baseUrl };
		}
		return null;
	}
	const apiKey = getEnvApiKey(provider);
	if (apiKey) return { provider: "agnes", apiKey, baseUrl };
	return null;
}

// Codex (ChatGPT subscription) chat models that carry OpenAI's hosted
// `image_generation` tool. Priority: newest general model first, then Codex
// variants; any available openai-codex hosted-image model is the last resort.
const CODEX_IMAGE_MODEL_PRIORITY = ["gpt-5.5", "gpt-5.4", "gpt-5.1", "gpt-5", "gpt-5-codex"] as const;

function resolveDefaultCodexImageModel(modelRegistry: ModelRegistry): Model | undefined {
	for (const id of CODEX_IMAGE_MODEL_PRIORITY) {
		const model = modelRegistry.find("openai-codex", id);
		if (model && isOpenAIHostedImageModel(model)) return model;
	}
	return modelRegistry.getAll().find(model => model.provider === "openai-codex" && isOpenAIHostedImageModel(model));
}

/**
 * Codex subscription (ChatGPT OAuth) image credentials — engages OpenAI's hosted
 * `image_generation` tool through a CONNECTED Codex account, independent of the
 * active chat model. This is what lets image generation run on a ChatGPT
 * subscription (no metered OPENAI_API_KEY) even when the active model is, e.g.,
 * Claude. The active-model-is-codex case is already served by
 * {@link findOpenAIHostedImageCredentials}, so it is skipped here to avoid a
 * duplicate resolution.
 */
async function findCodexSubscriptionImageCredentials(
	modelRegistry: ModelRegistry | undefined,
	activeModel: Model | undefined,
	sessionId?: string,
): Promise<ImageApiKey | null> {
	if (!modelRegistry) return null;
	if (isOpenAIHostedImageModel(activeModel) && getOpenAIHostedImageProvider(activeModel) === "openai-codex") {
		return null;
	}
	// A Codex subscription credential is an OAuth JWT with an account claim. API
	// keys stored under this provider cannot use the ChatGPT backend and must not
	// prevent fallback providers from being selected.
	const token = await modelRegistry.getApiKeyForProvider("openai-codex", sessionId);
	if (!token || !getCodexAccountId(token)) return null;
	const model = resolveDefaultCodexImageModel(modelRegistry);
	if (!model) return null;
	const apiKey = await modelRegistry.getApiKey(model, sessionId);
	if (!isAuthenticated(apiKey) || !getCodexAccountId(apiKey)) return null;
	return { provider: "openai-codex", apiKey, model };
}

function activeImageProvider(model: Model | undefined): Exclude<ImageProviderPreference, "auto"> | null {
	switch (model?.provider) {
		case "agnes":
		case "agnes-global":
			return "agnes";
		case "openai":
		case "openai-codex":
			return "openai";
		case "google-antigravity":
			return "antigravity";
		case "xai":
		case "xai-oauth":
			return "xai";
		case "openrouter":
			return "openrouter";
		case "minimax":
			return "minimax";
		case "meta":
			return "meta";
		case "google":
			return "gemini";
		default:
			return null;
	}
}

function imageProviderOrder(
	activeModel: Model | undefined,
	requested?: ImageProviderPreference,
	customImageIds: readonly string[] = [],
): ImageProvider[] {
	const providers: ImageProvider[] = [];
	const added = new Set<ImageProvider>();
	const add = (provider: ImageProvider | null): void => {
		if (!provider || added.has(provider)) return;
		added.add(provider);
		providers.push(provider);
	};
	// Per-request provider wins, then the configured priority list, then the
	// active session's provider, then the built-in auto order, then any
	// extension-registered or user-configured custom media providers.
	if (requested !== undefined && requested !== "auto") add(requested);
	for (const provider of configuredImageProviderOrder) add(provider);
	add(activeImageProvider(activeModel));
	for (const provider of AUTO_IMAGE_PROVIDER_ORDER) add(provider);
	for (const config of getExtensionMediaProviders()) add(config.id);
	for (const id of customImageIds) add(id);
	return providers;
}

async function findImageApiKey(
	provider: Exclude<ImageProviderPreference, "auto">,
	modelRegistry?: ModelRegistry,
	activeModel?: Model,
	sessionId?: string,
	customImageById?: ReadonlyMap<string, CustomMediaProviderEntry>,
): Promise<ImageApiKey | null> {
	switch (provider) {
		case "openai":
			return findOpenAIHostedImageCredentials(modelRegistry, activeModel, sessionId);
		case "openai-codex":
			return findCodexSubscriptionImageCredentials(modelRegistry, activeModel, sessionId);
		case "antigravity":
			return modelRegistry ? findAntigravityCredentials(modelRegistry, sessionId) : null;
		case "xai":
			return findXAIImageCredentials(modelRegistry);
		case "openrouter":
			return findOpenRouterImageCredentials(modelRegistry, sessionId);
		case "gemini":
			return findGeminiImageCredentials(modelRegistry, sessionId);
		case "agnes":
			return findAgnesImageCredentials(modelRegistry, activeModel, sessionId);
		case "agnes-global":
			// Explicit international request: force the global endpoint/key even
			// when the active chat model is the CN provider.
			return findAgnesImageCredentials(modelRegistry, activeModel, sessionId, "agnes-global");
		case "minimax":
		case "meta": {
			// Both are catalog providers: the key can come from the local
			// credential store (已在此页或「模型与供应商」保存) or the provider env.
			if (modelRegistry) {
				const apiKey = await modelRegistry.getApiKeyForProvider(provider, sessionId);
				if (!apiKey) return null;
				return { provider, apiKey: modelRegistry.resolver(provider, { sessionId }) };
			}
			const apiKey = getEnvApiKey(provider);
			return apiKey ? { provider, apiKey } : null;
		}
		default: {
			// Extension-registered or user-configured custom media provider:
			// credential comes from the shared auth storage.
			const config = getExtensionMediaProvider(provider);
			if (config) {
				const apiKey = modelRegistry ? await modelRegistry.getApiKeyForProvider(provider, sessionId) : undefined;
				if (!apiKey) return null;
				return { provider, apiKey, baseUrl: config.baseUrl };
			}
			const custom = customImageById?.get(provider);
			if (!custom) return null;
			const apiKey = modelRegistry ? await modelRegistry.getApiKeyForProvider(provider, sessionId) : undefined;
			if (!apiKey) return null;
			return { provider, apiKey, baseUrl: custom.baseUrl };
		}
	}
}

async function loadImageFromPath(imagePath: string, cwd: string): Promise<InlineImageData> {
	const resolved = resolveReadPath(imagePath, cwd);
	try {
		const buffer = await Bun.file(resolved).bytes();
		if (buffer.length > MAX_IMAGE_SIZE) {
			throw new Error(`Image file too large: ${imagePath}`);
		}

		const metadata = parseImageMetadata(buffer);
		const mimeType = metadata?.mimeType;
		if (!mimeType) {
			throw new Error(`Unsupported image type: ${imagePath}`);
		}

		return { data: buffer.toBase64(), mimeType };
	} catch (err) {
		if (isEnoent(err)) throw new Error(`Image file not found: ${imagePath}`);
		throw err;
	}
}

async function resolveInputImage(input: ImageInput, cwd: string): Promise<InlineImageData> {
	if (input.path) {
		return loadImageFromPath(input.path, cwd);
	}

	if (input.data) {
		const normalized = normalizeDataUrl(input.data.trim());
		const mimeType = normalized.mimeType ?? input.mime_type;
		if (!mimeType) {
			throw new Error("mime_type is required when providing raw base64 data.");
		}
		if (!normalized.data) {
			throw new Error("Image data is empty.");
		}
		return { data: normalized.data, mimeType };
	}

	throw new Error("input_images entries must include either path or data.");
}

function getExtensionForMime(mimeType: string): string {
	const map: Record<string, string> = {
		"image/png": "png",
		"image/jpeg": "jpg",
		"image/gif": "gif",
		"image/webp": "webp",
		"image/svg+xml": "svg",
	};
	return map[mimeType] ?? "png";
}

/**
 * Where a generated image lands, and whether that location outlives the session.
 *
 * A persisted session writes into its own artifacts directory (the same one
 * `artifact://` and `local://` resolve against), so the file survives the turn
 * and moves with a fork. A session with no durable file yet has no such
 * directory — those still need somewhere to put bytes, and the OS temp dir is
 * the only location guaranteed writable, so the path is reported as ephemeral
 * instead of silently pretending to be durable.
 */
interface SavedImage {
	path: string;
	ephemeral: boolean;
}

async function saveImage(image: InlineImageData, artifactsDir: string | null): Promise<SavedImage> {
	const ext = getExtensionForMime(image.mimeType);
	const filename = `omp-image-${Snowflake.next()}.${ext}`;
	if (artifactsDir === null) {
		const filepath = path.join(os.tmpdir(), filename);
		await Bun.write(filepath, Buffer.from(image.data, "base64"));
		return { path: filepath, ephemeral: true };
	}
	await fs.mkdir(artifactsDir, { recursive: true });
	const filepath = path.join(artifactsDir, filename);
	await Bun.write(filepath, Buffer.from(image.data, "base64"));
	return { path: filepath, ephemeral: false };
}

function buildResponseSummary(
	provider: ImageProvider,
	model: string,
	saved: SavedImage[],
	responseText: string | undefined,
	interactionId?: string,
): string {
	const lines = [
		`Provider: ${provider}`,
		`Model: ${model}`,
		...(interactionId ? [`Interaction ID: ${interactionId}`] : []),
		`Generated ${saved.length} image(s):`,
	];
	for (const image of saved) {
		lines.push(`  ${image.path}`);
	}
	// Say it here rather than letting a temp path read as a delivered file: the
	// model quotes this text back to the user, and "saved at /tmp/..." without
	// the caveat invites a broken reference later.
	if (saved.some(image => image.ephemeral)) {
		lines.push(
			"",
			"These files are in the OS temp directory and will be cleaned up; copy one into the workspace before relying on it.",
		);
	}
	if (responseText) {
		lines.push("", responseText.trim());
	}
	return lines.join("\n");
}

function collectResponseText(parts: GeminiPart[]): string | undefined {
	const texts = parts.map(part => part.text).filter((text): text is string => Boolean(text));
	const combined = texts.join("\n").trim();
	return combined.length > 0 ? combined : undefined;
}

function collectInlineImages(parts: GeminiPart[]): InlineImageData[] {
	const images: InlineImageData[] = [];
	for (const part of parts) {
		const data = part.inlineData?.data;
		const mimeType = part.inlineData?.mimeType;
		if (!data || !mimeType) continue;
		images.push({ data, mimeType });
	}
	return images;
}

function isOpenAIHostedImageModel(model: Model | undefined): model is Model {
	if (!model) return false;
	if (model.provider !== "openai" && model.provider !== "openai-codex") return false;
	if (model.api !== "openai-responses" && model.api !== "openai-codex-responses") return false;
	const modelId = model.id.toLowerCase();
	return modelId.startsWith("gpt-") || modelId === "o3" || modelId.startsWith("o3-");
}

function getOpenAIHostedImageProvider(model: Model): ImageProvider {
	return model.api === "openai-codex-responses" || model.provider === "openai-codex" ? "openai-codex" : "openai";
}

/**
 * Maps Agnes tier sizes (1K-4K) to exact pixel sizes for providers that only
 * accept pixel values (OpenAI hosted, Gemini/Antigravity). 2K+ caps at 2048x2048
 * — the largest size those providers advertise; unsupported sizes surface as
 * ProviderHttpError and ride the existing provider fallback chain.
 */
function resolvePixelImageSize(imageSize: string | undefined): string | undefined {
	if (!imageSize) return undefined;
	switch (imageSize) {
		case "1K":
			return "1024x1024";
		case "2K":
		case "3K":
		case "4K":
		case "8K":
			return "2048x2048";
		default:
			return imageSize;
	}
}

function resolveOpenAIImageSize(aspectRatio: string | undefined, imageSize: string | undefined): string | undefined {
	if (imageSize) return resolvePixelImageSize(imageSize);
	switch (aspectRatio) {
		case "1:1":
			return "1024x1024";
		case "3:4":
		case "9:16":
			return "1024x1536";
		case "4:3":
		case "16:9":
			return "1536x1024";
		default:
			return undefined;
	}
}

function buildOpenAIHostedImageRequest(
	model: Model,
	promptText: string,
	params: ImageGenParams,
	inputImages: InlineImageData[],
	stream: boolean,
): OpenAIHostedImageRequest {
	const content: OpenAIInputContent[] = [{ type: "input_text", text: promptText }];
	for (const image of inputImages) {
		content.push({ type: "input_image", detail: "auto", image_url: toDataUrl(image) });
	}

	const size = resolveOpenAIImageSize(params.aspect_ratio, params.image_size);
	const tool: OpenAIImageGenerationTool = {
		type: "image_generation",
		action: inputImages.length > 0 ? "edit" : "generate",
		output_format: OPENAI_IMAGE_OUTPUT_FORMAT,
		...(size ? { size } : {}),
	};

	return {
		model: model.id,
		input: [{ role: "user", content }],
		tools: [tool],
		tool_choice: { type: "image_generation" },
		store: false,
		...(stream
			? {
					instructions:
						"You are an AI image generator. Generate images based on user descriptions. Focus on creating high-quality, visually appealing images that match the user's request.",
				}
			: {}),
		...(stream ? { stream: true } : {}),
	};
}

function createOpenAIInlineImage(data: string): InlineImageData {
	const bytes = Buffer.from(data, "base64");
	const mimeType = parseImageMetadata(bytes)?.mimeType ?? OPENAI_IMAGE_MIME_TYPE;
	return { data, mimeType };
}

function collectOpenAIHostedImageResult(response: OpenAIHostedImageResponse): OpenAIHostedImageResult {
	const images: InlineImageData[] = [];
	const textParts: string[] = [];
	let revisedPrompt: string | undefined;

	for (const output of response.output ?? []) {
		if (output.type === "image_generation_call") {
			if (output.result) {
				images.push(createOpenAIInlineImage(output.result));
			}
			if (output.revised_prompt) {
				revisedPrompt = output.revised_prompt;
			}
			continue;
		}

		for (const part of output.content ?? []) {
			if (part.type === "output_text" && part.text) {
				textParts.push(part.text);
			} else if (part.type === "refusal" && part.refusal) {
				textParts.push(part.refusal);
			}
		}
	}

	const responseText = textParts.join("\n").trim();
	return {
		images,
		revisedPrompt,
		responseText: responseText.length > 0 ? responseText : undefined,
		usage: response.usage,
	};
}

function getOpenAIResponseErrorMessage(rawText: string): string {
	try {
		const parsed = JSON.parse(rawText) as { error?: { message?: string } };
		return parsed.error?.message ?? rawText;
	} catch {
		return rawText;
	}
}

function getOpenAIBaseUrl(model: Model): string {
	const fallback =
		model.api === "openai-codex-responses" || model.provider === "openai-codex"
			? CODEX_BASE_URL
			: DEFAULT_OPENAI_BASE_URL;
	return (model.baseUrl || fallback).replace(/\/+$/, "");
}

function getOpenAIResponsesUrl(model: Model): string {
	const baseUrl = getOpenAIBaseUrl(model);
	if (model.api !== "openai-codex-responses" && model.provider !== "openai-codex") {
		return `${baseUrl}/responses`;
	}
	const baseWithSlash = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
	return new URL(URL_PATHS.RESPONSES.slice(1), baseWithSlash)
		.toString()
		.replace(URL_PATHS.RESPONSES, URL_PATHS.CODEX_RESPONSES);
}

function buildOpenAIImageHeaders(model: Model, apiKey: string, sessionId: string | undefined): Headers {
	const headers = new Headers(model.headers ?? {});
	headers.set("Content-Type", "application/json");
	headers.set("Authorization", `Bearer ${apiKey}`);

	if (model.api === "openai-codex-responses" || model.provider === "openai-codex") {
		const accountId = getCodexAccountId(apiKey);
		headers.delete("x-api-key");
		if (accountId) {
			headers.set(OPENAI_HEADERS.ACCOUNT_ID, accountId);
		}
		headers.set(OPENAI_HEADERS.BETA, OPENAI_HEADER_VALUES.BETA_RESPONSES);
		headers.set(OPENAI_HEADERS.ORIGINATOR, OPENAI_HEADER_VALUES.ORIGINATOR_CODEX);
		headers.set("User-Agent", USER_AGENT);
		if (sessionId) {
			headers.set(OPENAI_HEADERS.CONVERSATION_ID, sessionId);
			headers.set(OPENAI_HEADERS.SESSION_ID, sessionId);
		}
	}

	return headers;
}

async function parseOpenAIHostedImageSse(response: Response, signal?: AbortSignal): Promise<OpenAIHostedImageResult> {
	if (!response.body) {
		throw new Error("No response body");
	}

	const fallbackOutput: OpenAIResponseOutput[] = [];
	let completedResponse: OpenAIHostedImageResponse | undefined;

	for await (const event of readSseJson<OpenAISseEvent>(response.body, signal)) {
		if (event.type === "error") {
			const message = event.error?.message ?? event.message ?? "OpenAI image request failed";
			throw new Error(message);
		}
		if (event.type === "response.failed") {
			const message = event.response?.error?.message ?? "OpenAI image request failed";
			throw new Error(message);
		}
		if (event.type === "response.output_item.done" && event.item) {
			fallbackOutput.push(event.item);
		}
		if ((event.type === "response.completed" || event.type === "response.done") && event.response) {
			completedResponse = event.response;
		}
	}

	return collectOpenAIHostedImageResult(
		completedResponse?.output?.length
			? completedResponse
			: { output: fallbackOutput, usage: completedResponse?.usage },
	);
}

async function generateOpenAIHostedImage(
	apiKey: string,
	model: Model,
	params: ImageGenParams,
	inputImages: InlineImageData[],
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
	sessionId: string | undefined,
): Promise<OpenAIHostedImageResult> {
	const promptText = assemblePrompt(params);
	const stream = model.api === "openai-codex-responses" || model.provider === "openai-codex";
	const requestBody = buildOpenAIHostedImageRequest(model, promptText, params, inputImages, stream);
	const response = await fetchImpl(getOpenAIResponsesUrl(model), {
		method: "POST",
		headers: buildOpenAIImageHeaders(model, apiKey, sessionId),
		body: JSON.stringify(requestBody),
		signal,
	});

	if (!response.ok) {
		const errorText = await response.text();
		throw new ProviderHttpError(
			`OpenAI image request failed (${response.status}): ${getOpenAIResponseErrorMessage(errorText)}`,
			response.status,
			{ headers: response.headers },
		);
	}

	const contentType = response.headers.get("content-type") ?? "";
	if (stream || contentType.includes("text/event-stream")) {
		return parseOpenAIHostedImageSse(response, signal);
	}

	const data = (await response.json()) as OpenAIHostedImageResponse;
	return collectOpenAIHostedImageResult(data);
}

function combineParts(response: GeminiGenerateContentResponse): GeminiPart[] {
	const parts: GeminiPart[] = [];
	for (const candidate of response.candidates ?? []) {
		const candidateParts = candidate.content?.parts ?? [];
		parts.push(...candidateParts);
	}
	return parts;
}

function buildAntigravityRequest(
	prompt: string,
	model: string,
	projectId: string,
	aspectRatio: string | undefined,
	imageSize: string | undefined,
	inputImages: InlineImageData[],
): AntigravityRequest {
	const parts: Array<{ text?: string; inlineData?: InlineImageData }> = [];
	for (const image of inputImages) {
		parts.push({ inlineData: image });
	}
	parts.push({ text: prompt });

	const imageConfig =
		aspectRatio || imageSize ? { aspectRatio: aspectRatio, imageSize: resolvePixelImageSize(imageSize) } : undefined;

	return {
		project: projectId,
		model,
		request: {
			contents: [{ role: "user", parts }],
			systemInstruction: { parts: [{ text: IMAGE_SYSTEM_INSTRUCTION }] },
			generationConfig: {
				responseModalities: ["IMAGE"],
				imageConfig,
				candidateCount: 1,
			},
			safetySettings: [
				{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
				{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
				{ category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
				{ category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
				{ category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_ONLY_HIGH" },
			],
		},
		requestType: "agent",
		requestId: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
		userAgent: "antigravity",
	};
}

// xAI image-edit cap per docs.x.ai (POST /v1/images/edits supports up to 3
// source images for multi-reference editing).
const XAI_MAX_EDIT_IMAGES = 3;

// Map the OpenAI-style pixel-size enum (image_size) to xAI's discrete tier.
// "1024x1024" → "1k"; anything wider (1536x... or ...x1536) → "2k". Absent
// image_size defaults to "1k", matching hermes-agent's DEFAULT_RESOLUTION
// (plugins/image_gen/xai/__init__.py:71).
function resolveXAIResolution(imageSize: string | undefined): "1k" | "2k" {
	// 1K tier (or the exact 1024x1024 pixel value) → 1k; anything larger (2K+
	// tiers, 1536x1024, …) → 2k, xAI's ceiling.
	if (!imageSize || imageSize === "1K" || imageSize === "1024x1024") return "1k";
	return "2k";
}

// Build the discriminated edit body. Caller must ensure images.length is in
// [1, XAI_MAX_EDIT_IMAGES]; the bound check fires earlier in execute().
function buildXAIEditPayload(base: XAIImageRequestBase, images: readonly InlineImageData[]): XAIImageRequestBody {
	const refs: readonly XAIImageReference[] = images.map(img => ({
		type: "image_url",
		url: toDataUrl(img),
	}));
	const [first, ...rest] = refs;
	if (first === undefined) return base; // unreachable: caller checked images.length > 0
	return rest.length === 0 ? { ...base, image: first } : { ...base, images: refs };
}

interface AntigravitySseResult {
	images: InlineImageData[];
	text: string[];
	usage?: GeminiUsageMetadata;
}

async function parseAntigravitySseForImage(response: Response, signal?: AbortSignal): Promise<AntigravitySseResult> {
	if (!response.body) {
		throw new Error("No response body");
	}

	const textParts: string[] = [];
	const images: InlineImageData[] = [];
	let usage: GeminiUsageMetadata | undefined;

	for await (const chunk of readSseJson<AntigravityResponseChunk>(response.body, signal)) {
		const responseData = chunk.response;
		if (!responseData) continue;
		if (!responseData.candidates) continue;
		for (const candidate of responseData.candidates) {
			const parts = candidate.content?.parts;
			if (!parts) continue;
			for (const part of parts) {
				if (part.text) {
					textParts.push(part.text);
				}
				const inlineData = part.inlineData;
				if (inlineData?.data && inlineData.mimeType) {
					images.push({ data: inlineData.data, mimeType: inlineData.mimeType });
				}
			}
		}
		if (responseData.usageMetadata) {
			usage = responseData.usageMetadata;
		}
	}

	return { images, text: textParts, usage };
}

/** OpenAI-compatible `images/generations` body (DeepInfra-style providers and
 *  Meta's Muse Image endpoint share this shape; the caller supplies base URL). */
export function buildOpenAICompatibleImageRequest(
	model: string,
	prompt: string,
	params: { aspect_ratio?: string; image_size?: string },
): Record<string, unknown> {
	const size = resolveOpenAIImageSize(params.aspect_ratio, params.image_size);
	return size ? { model, prompt, n: 1, size } : { model, prompt, n: 1 };
}

/** MiniMax `POST /image_generation` body: presets by aspect ratio, inline
 *  base64 output (URLs expire after 24 hours). */
export function buildMiniMaxImageRequest(
	model: string,
	prompt: string,
	params: { aspect_ratio?: string },
): Record<string, unknown> {
	return { model, prompt, n: 1, aspect_ratio: params.aspect_ratio ?? "1:1", response_format: "base64" };
}

async function inlineImagesFromEntries(
	entries: ReadonlyArray<{ b64?: string; url?: string }>,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
): Promise<InlineImageData[]> {
	const images: InlineImageData[] = [];
	for (const entry of entries) {
		if (entry.b64) {
			const bytes = Buffer.from(entry.b64, "base64");
			images.push({ data: entry.b64, mimeType: parseImageMetadata(bytes)?.mimeType ?? "image/png" });
		} else if (entry.url) {
			images.push(await loadImageFromUrl(entry.url, fetchImpl, signal));
		}
	}
	return images;
}

export const imageGenTool: CustomTool<typeof imageGenSchema, ImageGenToolDetails> = {
	name: "generate_image",
	label: "GenerateImage",
	strict: false,
	approval: "write",
	description: prompt.render(imageGenDescription),
	parameters: imageGenSchema,
	async execute(_toolCallId, params, _onUpdate, ctx, signal) {
		return untilAborted(signal, async () => {
			const sessionId = ctx.sessionManager.getSessionId();
			const legacyMedia = parseCustomMediaProviders(ctx.settings?.get?.("providers.customMedia"));
			const modelsConfigMedia = extractCustomMediaProvidersFromModelsConfig(ModelsConfigFile.tryLoad().value);
			const customImageProviders = mergeCustomMediaProviders(legacyMedia, modelsConfigMedia).filter(entry =>
				entry.kinds.includes("image"),
			);
			const customImageById = new Map(customImageProviders.map(entry => [entry.id, entry]));
			const configuredImageModels = ctx.settings?.get?.("providers.imageModels") as
				| Readonly<Record<string, string>>
				| undefined;
			const providerOrder = imageProviderOrder(
				ctx.model,
				params.provider,
				customImageProviders.map(entry => entry.id),
			);
			const cwd = ctx.sessionManager.getCwd();
			// Resolved once: the directory only appears when the session has a
			// durable file, and every provider branch below saves through it.
			const artifactsDir = ctx.sessionManager.getArtifactsDir?.() ?? null;
			const requestSignal = ptree.combineSignals(signal, IMAGE_TIMEOUT);
			const fetchImpl = ctx.fetch ?? fetch;
			const failures: Array<{ provider: ImageProvider; error: ProviderHttpError }> = [];
			let unsupportedAspectRatioProvider: ImageProvider | undefined;
			let foundCredentials = false;
			let resolvedImageCache: InlineImageData[] | undefined;

			for (const preferredProvider of providerOrder) {
				const apiKey = await findImageApiKey(
					preferredProvider,
					ctx.modelRegistry,
					ctx.model,
					sessionId,
					customImageById,
				);
				if (!apiKey) continue;
				foundCredentials = true;
				if (!resolvedImageCache) {
					resolvedImageCache = [];
					if (params.input?.length) {
						for (const input of params.input) {
							resolvedImageCache.push(await resolveInputImage(input, cwd));
						}
					}
				}
				const resolvedImages = resolvedImageCache;

				const provider = apiKey.provider;
				try {
					const modelOverride = configuredImageModels?.[provider]?.trim() || undefined;
					const model =
						modelOverride ??
						(provider === "openai" || provider === "openai-codex"
							? (apiKey.model?.id ?? "gpt")
							: provider === "antigravity"
								? DEFAULT_ANTIGRAVITY_MODEL
								: provider === "openrouter"
									? DEFAULT_OPENROUTER_MODEL
									: provider === "xai"
										? DEFAULT_XAI_IMAGE_MODEL
										: provider === "agnes"
											? DEFAULT_AGNES_MODEL
											: provider === "minimax"
												? DEFAULT_MINIMAX_IMAGE_MODEL
												: provider === "meta"
													? DEFAULT_META_IMAGE_MODEL
													: DEFAULT_MODEL);
					const resolvedModel = provider === "openrouter" ? resolveOpenRouterModel(model) : model;
					// Only enforce the closed aspect-ratio table on built-in providers listed in it;
					// extension and user-configured custom providers accept/handle their own ratios.
					const supportedRatios = ASPECT_RATIOS_BY_PROVIDER.get(provider);
					if (params.aspect_ratio && supportedRatios && !supportedRatios.includes(params.aspect_ratio)) {
						unsupportedAspectRatioProvider ??= provider;
						continue;
					}
					// Extension-registered provider: the extension owns request +
					// response handling via config.execute; the tool resolves the
					// credential (auth storage) and hands it over with the prompt.
					const extensionConfig = getExtensionMediaProvider(provider);
					if (extensionConfig?.execute) {
						const extModel = modelOverride ?? extensionConfig.models[0]?.id ?? provider;
						const result = await extensionConfig.execute({
							apiKey: typeof apiKey.apiKey === "string" ? apiKey.apiKey : undefined,
							prompt: assemblePrompt(params),
							model: extModel,
							aspectRatio: params.aspect_ratio,
							signal: requestSignal,
						});
						if (result.error) {
							failures.push({
								provider,
								error: new ProviderHttpError(result.error, 0, {}),
							});
							continue;
						}
						const produced: InlineImageData[] = [];
						if (Array.isArray(result.images) && result.images.length > 0) {
							for (const img of result.images) {
								if (img.data && img.mimeType) {
									produced.push({ data: img.data, mimeType: img.mimeType });
								} else if (img.url) {
									produced.push(await loadImageFromUrl(img.url, fetchImpl, requestSignal));
								}
							}
						} else if (result.data && result.mimeType) {
							produced.push({ data: result.data, mimeType: result.mimeType });
						} else if (result.url) {
							produced.push(await loadImageFromUrl(result.url, fetchImpl, requestSignal));
						}
						if (produced.length > 0) {
							const saved = await Promise.all(produced.map(image => saveImage(image, artifactsDir)));
							const imagePaths = saved.map(image => image.path);
							return {
								content: [
									{
										type: "text",
										text: buildResponseSummary(provider, extModel, saved, undefined),
									},
								],
								details: {
									provider,
									model: extModel,
									imageCount: produced.length,
									imagePaths,
									images: produced,
								},
							};
						}
						continue;
					}
					// User-configured custom OpenAI-compatible image provider (providers.customMedia)
					const customConfig = customImageById.get(provider);
					if (customConfig) {
						const customModel = modelOverride ?? customConfig.models[0] ?? provider;
						const endpoint = buildOpenAICompatMediaUrl(customConfig.baseUrl, "/images/generations");
						const rawKey = await resolveApiKeyOnce(apiKey.apiKey, requestSignal);
						const OPENAI_COMPAT_SIZE_BY_RATIO: Record<string, string> = {
							"1:1": "1024x1024",
							"16:9": "1536x1024",
							"9:16": "1024x1536",
							"4:3": "1280x960",
							"3:4": "960x1280",
							"3:2": "1536x1024",
							"2:3": "1024x1536",
						};
						const mappedSize = params.aspect_ratio ? OPENAI_COMPAT_SIZE_BY_RATIO[params.aspect_ratio] : undefined;
						const body: Record<string, unknown> = {
							model: customModel,
							prompt: assemblePrompt(params),
							n: 1,
							...(mappedSize ? { size: mappedSize } : {}),
						};
						const resp = await fetchImpl(endpoint, {
							method: "POST",
							headers: {
								"Content-Type": "application/json",
								...(rawKey ? { Authorization: `Bearer ${rawKey}` } : {}),
							},
							body: JSON.stringify(body),
							signal: requestSignal,
						});
						const json = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
						if (!resp.ok) {
							const errMsg =
								(typeof json?.error === "string"
									? json.error
									: typeof (json?.error as { message?: unknown } | undefined)?.message === "string"
										? String((json?.error as { message: string } | undefined)?.message)
										: undefined) ?? `HTTP ${resp.status}`;
							failures.push({
								provider,
								error: new ProviderHttpError(errMsg, resp.status, {}),
							});
							continue;
						}
						const dataItems = Array.isArray(json?.data) ? json.data : [];
						const produced: InlineImageData[] = [];
						for (const item of dataItems) {
							if (!item || typeof item !== "object") continue;
							const rec = item as Record<string, unknown>;
							if (typeof rec.b64_json === "string" && rec.b64_json) {
								produced.push({ data: rec.b64_json, mimeType: "image/png" });
							} else if (typeof rec.url === "string" && rec.url) {
								produced.push(await loadImageFromUrl(rec.url, fetchImpl, requestSignal));
							}
						}
						if (produced.length === 0) {
							failures.push({
								provider,
								error: new ProviderHttpError(
									`Custom image provider "${provider}" returned no image data`,
									0,
									{},
								),
							});
							continue;
						}
						const saved = await Promise.all(produced.map(image => saveImage(image, artifactsDir)));
						const imagePaths = saved.map(image => image.path);
						return {
							content: [
								{
									type: "text",
									text: buildResponseSummary(provider, customModel, saved, undefined),
								},
							],
							details: {
								provider,
								model: customModel,
								imageCount: produced.length,
								imagePaths,
								images: produced,
							},
						};
					}
					if (provider === "openai" || provider === "openai-codex") {
						if (!apiKey.model) {
							throw new Error("Missing active GPT model for OpenAI image generation");
						}

						const hostedModel = apiKey.model;
						const hostedKey: ApiKey = ctx.modelRegistry.resolver(hostedModel, sessionId);

						const parsed = await withAuth(
							hostedKey,
							key =>
								generateOpenAIHostedImage(
									key,
									hostedModel,
									params,
									resolvedImages,
									fetchImpl,
									requestSignal,
									sessionId,
								),
							{ signal: requestSignal },
						);

						if (parsed.images.length === 0) {
							const messageText = parsed.responseText ? `\n\n${parsed.responseText}` : "";
							return {
								content: [{ type: "text", text: `No image data returned.${messageText}` }],
								details: {
									provider,
									model,
									imageCount: 0,
									imagePaths: [],
									images: [],
									responseText: parsed.responseText,
									revisedPrompt: parsed.revisedPrompt,
									usage: parsed.usage,
								},
							};
						}

						const saved = await Promise.all(parsed.images.map(image => saveImage(image, artifactsDir)));
						const imagePaths = saved.map(image => image.path);

						return {
							content: [
								{ type: "text", text: buildResponseSummary(provider, model, saved, parsed.responseText) },
							],
							details: {
								provider,
								model,
								imageCount: parsed.images.length,
								imagePaths,
								images: parsed.images,
								responseText: parsed.responseText,
								revisedPrompt: parsed.revisedPrompt,
								usage: parsed.usage,
							},
						};
					}

					if (provider === "antigravity") {
						if (!apiKey.projectId) {
							throw new Error("Missing projectId in antigravity credentials");
						}

						const prompt = assemblePrompt(params);
						const antigravityKey: ApiKey = ctx.modelRegistry.resolver("google-antigravity", {
							sessionId,
							modelId: DEFAULT_ANTIGRAVITY_MODEL,
						});

						const response = await withAuth(
							antigravityKey,
							async key => {
								// On a retry the resolver yields the raw stored credential JSON
								// ({ token, projectId }); the initial seed is the already-parsed
								// access token. Tolerate both, falling back to the seed projectId.
								const rotated = parseAntigravityCredentials(key);
								const bearer = rotated?.accessToken ?? key;
								const projectId = rotated?.projectId ?? apiKey.projectId!;
								const requestBody = buildAntigravityRequest(
									prompt,
									model,
									projectId,
									params.aspect_ratio,
									params.image_size,
									resolvedImages,
								);

								let endpoints = [DEFAULT_ANTIGRAVITY_ENDPOINT_PROD, DEFAULT_ANTIGRAVITY_ENDPOINT_SANDBOX];
								try {
									const mode = settings.get("providers.antigravityEndpoint");
									if (mode === "production") {
										endpoints = [DEFAULT_ANTIGRAVITY_ENDPOINT_PROD];
									} else if (mode === "sandbox") {
										endpoints = [DEFAULT_ANTIGRAVITY_ENDPOINT_SANDBOX];
									}
								} catch {
									// Ignored
								}

								let resp: Response | undefined;
								let lastError: Error | undefined;

								for (let i = 0; i < endpoints.length; i++) {
									const endpoint = endpoints[i];
									const isLastEndpoint = i === endpoints.length - 1;
									try {
										resp = await fetchImpl(`${endpoint}/v1internal:streamGenerateContent?alt=sse`, {
											method: "POST",
											headers: {
												Authorization: `Bearer ${bearer}`,
												"Content-Type": "application/json",
												Accept: "text/event-stream",
												"User-Agent": getAntigravityUserAgent(),
											},
											body: JSON.stringify(requestBody),
											signal: requestSignal,
										});

										if (resp.ok) {
											break;
										}

										const errorText = await resp.text();
										let message = errorText;
										try {
											const parsedErr = JSON.parse(errorText) as { error?: { message?: string } };
											message = parsedErr.error?.message ?? message;
										} catch {
											// Keep raw text.
										}

										lastError = new ProviderHttpError(
											`Antigravity image request failed (${resp.status}): ${message}`,
											resp.status,
											{ headers: resp.headers },
										);

										if (resp.status === 429 || (resp.status >= 500 && resp.status < 600)) {
											if (!isLastEndpoint) {
												continue;
											}
										}
										break;
									} catch (error) {
										lastError = error as Error;
										if (isLastEndpoint) {
											break;
										}
									}
								}

								if (!resp?.ok) {
									throw lastError ?? new Error("Antigravity image generation failed");
								}

								return resp;
							},
							{ signal: requestSignal },
						);

						const parsed = await parseAntigravitySseForImage(response, requestSignal);
						const responseText = parsed.text.length > 0 ? parsed.text.join(" ") : undefined;

						if (parsed.images.length === 0) {
							const messageText = responseText ? `\n\n${responseText}` : "";
							return {
								content: [{ type: "text", text: `No image data returned.${messageText}` }],
								details: {
									provider,
									model,
									imageCount: 0,
									imagePaths: [],
									images: [],
									responseText,
									usage: parsed.usage,
								},
							};
						}

						const saved = await Promise.all(parsed.images.map(image => saveImage(image, artifactsDir)));
						const imagePaths = saved.map(image => image.path);

						return {
							content: [{ type: "text", text: buildResponseSummary(provider, model, saved, responseText) }],
							details: {
								provider,
								model,
								imageCount: parsed.images.length,
								imagePaths,
								images: parsed.images,
								responseText,
								usage: parsed.usage,
							},
						};
					}

					if (provider === "xai") {
						if (!ctx.modelRegistry) {
							throw new Error("Missing modelRegistry for xAI image generation");
						}
						const xaiCreds = await resolveXAIHttpCredentials(ctx.modelRegistry, resolvedModel);
						if (!xaiCreds) {
							throw new Error(
								"No xAI credentials. Run /login → xAI Grok OAuth (SuperGrok or X Premium+) or set XAI_API_KEY.",
							);
						}

						const prompt = assemblePrompt(params);
						const aspectRatio = params.aspect_ratio ?? "1:1";
						const xaiResolution = resolveXAIResolution(params.image_size);

						const isEdit = resolvedImages.length > 0;
						if (isEdit && resolvedImages.length > XAI_MAX_EDIT_IMAGES) {
							throw new Error(
								`xAI image edits accept up to ${XAI_MAX_EDIT_IMAGES} reference images; got ${resolvedImages.length}.`,
							);
						}

						const xaiBaseBody: XAIImageRequestBase = {
							model: resolvedModel,
							prompt,
							aspect_ratio: aspectRatio,
							resolution: xaiResolution,
							n: 1,
							response_format: "b64_json",
						};
						const xaiBody: XAIImageRequestBody = isEdit
							? buildXAIEditPayload(xaiBaseBody, resolvedImages)
							: xaiBaseBody;
						const xaiEndpoint = isEdit ? "/images/edits" : "/images/generations";

						const xaiKey: ApiKey = ctx.modelRegistry.resolver(xaiCreds.provider, {
							sessionId,
							baseUrl: xaiCreds.baseURL,
						});

						const xaiRawText = await withAuth(
							xaiKey,
							async key => {
								const resp = await fetchImpl(`${xaiCreds.baseURL}${xaiEndpoint}`, {
									method: "POST",
									headers: {
										Authorization: `Bearer ${key}`,
										"Content-Type": "application/json",
										"User-Agent": USER_AGENT,
									},
									body: JSON.stringify(xaiBody),
									signal: requestSignal,
								});
								const rawText = await resp.text();
								if (!resp.ok) {
									let message = rawText;
									try {
										const parsedErr = JSON.parse(rawText) as { error?: { message?: string } };
										message = parsedErr.error?.message ?? message;
									} catch {
										// Keep raw text.
									}
									throw new ProviderHttpError(
										`xAI image request failed (${resp.status}): ${message}`,
										resp.status,
										{
											headers: resp.headers,
										},
									);
								}
								return rawText;
							},
							{ signal: requestSignal },
						);

						const xaiData = JSON.parse(xaiRawText) as {
							data?: Array<{ b64_json?: string; url?: string }>;
						};
						const xaiInlineImages: InlineImageData[] = [];
						for (const entry of xaiData.data ?? []) {
							if (entry.b64_json) {
								const bytes = Buffer.from(entry.b64_json, "base64");
								const mimeType = parseImageMetadata(bytes)?.mimeType ?? "image/png";
								xaiInlineImages.push({ data: entry.b64_json, mimeType });
							} else if (entry.url) {
								xaiInlineImages.push(await loadImageFromUrl(entry.url, fetchImpl, requestSignal));
							}
						}

						if (xaiInlineImages.length === 0) {
							return {
								content: [{ type: "text", text: "No image data returned." }],
								details: {
									provider,
									model: resolvedModel,
									imageCount: 0,
									imagePaths: [],
									images: [],
								},
							};
						}

						const xaiSaved = await Promise.all(xaiInlineImages.map(image => saveImage(image, artifactsDir)));
						const xaiImagePaths = xaiSaved.map(image => image.path);

						return {
							content: [
								{ type: "text", text: buildResponseSummary(provider, resolvedModel, xaiSaved, undefined) },
							],
							details: {
								provider,
								model: resolvedModel,
								imageCount: xaiInlineImages.length,
								imagePaths: xaiImagePaths,
								images: xaiInlineImages,
							},
						};
					}

					if (provider === "openrouter") {
						const prompt = assemblePrompt(params);
						const contentParts: OpenRouterContentPart[] = [{ type: "text", text: prompt }];
						for (const image of resolvedImages) {
							contentParts.push({ type: "image_url", image_url: { url: toDataUrl(image) } });
						}

						const requestBody = {
							model: resolvedModel,
							messages: [{ role: "user" as const, content: contentParts }],
						};

						const rawText = await withAuth(
							apiKey.apiKey,
							async key => {
								const resp = await fetchImpl("https://openrouter.ai/api/v1/chat/completions", {
									method: "POST",
									headers: {
										"Content-Type": "application/json",
										Authorization: `Bearer ${key}`,
										...getOpenRouterHeaders(),
									},
									body: JSON.stringify(requestBody),
									signal: requestSignal,
								});
								const text = await resp.text();
								if (!resp.ok) {
									let message = text;
									try {
										const parsed = JSON.parse(text) as { error?: { message?: string } };
										message = parsed.error?.message ?? message;
									} catch {
										// Keep raw text.
									}
									throw new ProviderHttpError(
										`OpenRouter image request failed (${resp.status}): ${message}`,
										resp.status,
										{ headers: resp.headers },
									);
								}
								return text;
							},
							{ signal: requestSignal },
						);

						const data = JSON.parse(rawText) as OpenRouterResponse;
						const message = data.choices?.[0]?.message;
						const responseText = collectOpenRouterResponseText(message);
						const imageUrls = extractOpenRouterImageUrls(message);
						const inlineImages: InlineImageData[] = [];
						for (const imageUrl of imageUrls) {
							inlineImages.push(await loadImageFromUrl(imageUrl, fetchImpl, requestSignal));
						}

						if (inlineImages.length === 0) {
							const messageText = responseText ? `\n\n${responseText}` : "";
							return {
								content: [{ type: "text", text: `No image data returned.${messageText}` }],
								details: {
									provider,
									model: resolvedModel,
									imageCount: 0,
									imagePaths: [],
									images: [],
									responseText,
								},
							};
						}

						const saved = await Promise.all(inlineImages.map(image => saveImage(image, artifactsDir)));
						const imagePaths = saved.map(image => image.path);

						return {
							content: [
								{ type: "text", text: buildResponseSummary(provider, resolvedModel, saved, responseText) },
							],
							details: {
								provider,
								model: resolvedModel,
								imageCount: inlineImages.length,
								imagePaths,
								images: inlineImages,
								responseText,
							},
						};
					}

					if (provider === "agnes") {
						const prompt = assemblePrompt(params);
						// Docs (agnes-image-2.1-flash): size accepts 1K-4K tiers or legacy
						// exact sizes; ratio pairs with tier sizes; img2img / multi-image
						// composition goes in extra_body.image as public URL or Data URI
						// Base64 (response_format must live in extra_body, never top level).
						const agnesRequestBody: Record<string, unknown> = {
							model: DEFAULT_AGNES_MODEL,
							prompt,
							n: 1,
							size: params.image_size ?? "1K",
						};
						if (params.aspect_ratio) {
							agnesRequestBody.ratio = params.aspect_ratio;
						}
						if (resolvedImages.length > 0) {
							agnesRequestBody.extra_body = {
								image: resolvedImages.map(toDataUrl),
								response_format: "b64_json",
							};
						}
						const agnesBaseUrl = (apiKey.baseUrl ?? AGNES_BASE_URL_CN).replace(/\/+$/, "");

						const agnesRawText = await withAuth(
							apiKey.apiKey,
							async key => {
								const resp = await fetchImpl(`${agnesBaseUrl}/images/generations`, {
									method: "POST",
									headers: {
										Authorization: `Bearer ${key}`,
										"Content-Type": "application/json",
									},
									body: JSON.stringify(agnesRequestBody),
									signal: requestSignal,
								});
								const text = await resp.text();
								if (!resp.ok) {
									let message = text;
									try {
										const parsed = JSON.parse(text) as { error?: { message?: string } };
										message = parsed.error?.message ?? message;
									} catch {
										// Keep raw text.
									}
									throw new ProviderHttpError(
										`Agnes image request failed (${resp.status}): ${message}`,
										resp.status,
										{ headers: resp.headers },
									);
								}
								return text;
							},
							{ signal: requestSignal },
						);

						const agnesData = JSON.parse(agnesRawText) as {
							data?: Array<{ b64_json?: string; url?: string }>;
						};
						const agnesInlineImages: InlineImageData[] = [];
						for (const entry of agnesData.data ?? []) {
							if (entry.b64_json) {
								const bytes = Buffer.from(entry.b64_json, "base64");
								const mimeType = parseImageMetadata(bytes)?.mimeType ?? "image/png";
								agnesInlineImages.push({ data: entry.b64_json, mimeType });
							} else if (entry.url) {
								agnesInlineImages.push(await loadImageFromUrl(entry.url, fetchImpl, requestSignal));
							}
						}

						if (agnesInlineImages.length === 0) {
							return {
								content: [{ type: "text", text: "No image data returned." }],
								details: {
									provider,
									model: DEFAULT_AGNES_MODEL,
									imageCount: 0,
									imagePaths: [],
									images: [],
								},
							};
						}

						const agnesSaved = await Promise.all(agnesInlineImages.map(image => saveImage(image, artifactsDir)));
						const agnesImagePaths = agnesSaved.map(image => image.path);

						return {
							content: [
								{
									type: "text",
									text: buildResponseSummary(provider, DEFAULT_AGNES_MODEL, agnesSaved, undefined),
								},
							],
							details: {
								provider,
								model: DEFAULT_AGNES_MODEL,
								imageCount: agnesInlineImages.length,
								imagePaths: agnesImagePaths,
								images: agnesInlineImages,
							},
						};
					}

					if (provider === "minimax" || provider === "meta") {
						const isMiniMax = provider === "minimax";
						const prompt = assemblePrompt(params);
						const requestBody = isMiniMax
							? buildMiniMaxImageRequest(resolvedModel, prompt, params)
							: buildOpenAICompatibleImageRequest(resolvedModel, prompt, params);
						const endpoint = isMiniMax
							? `${MINIMAX_BASE_URL}/image_generation`
							: `${META_IMAGE_BASE_URL}/images/generations`;
						const providerName = isMiniMax ? "MiniMax" : "Meta";

						const rawText = await withAuth(
							apiKey.apiKey,
							async key => {
								const resp = await fetchImpl(endpoint, {
									method: "POST",
									headers: {
										Authorization: `Bearer ${key}`,
										"Content-Type": "application/json",
									},
									body: JSON.stringify(requestBody),
									signal: requestSignal,
								});
								const text = await resp.text();
								if (!resp.ok) {
									let message = text;
									try {
										const parsed = JSON.parse(text) as { error?: { message?: string } };
										message = parsed.error?.message ?? message;
									} catch {
										// Keep raw text.
									}
									throw new ProviderHttpError(
										`${providerName} image request failed (${resp.status}): ${message}`,
										resp.status,
										{ headers: resp.headers },
									);
								}
								return text;
							},
							{ signal: requestSignal },
						);

						const entries: Array<{ b64?: string; url?: string }> = [];
						if (isMiniMax) {
							const data = JSON.parse(rawText) as {
								data?: { image_base64?: string[]; image_urls?: string[] };
								base_resp?: { status_code?: number; status_msg?: string };
								metadata?: { failed_count?: number | string };
							};
							const status = data.base_resp;
							if (status?.status_code !== undefined && status.status_code !== 0) {
								throw new ProviderHttpError(
									`MiniMax image request failed (${status.status_code}): ${status.status_msg ?? "unknown error"}`,
									400,
									{},
								);
							}
							for (const b64 of data.data?.image_base64 ?? []) entries.push({ b64 });
							for (const url of data.data?.image_urls ?? []) entries.push({ url });
						} else {
							const data = JSON.parse(rawText) as {
								data?: Array<{ b64_json?: string; url?: string }>;
								error?: { message?: string };
							};
							if (data.error?.message) {
								throw new ProviderHttpError(`Meta image request failed: ${data.error.message}`, 400, {});
							}
							for (const entry of data.data ?? []) entries.push({ b64: entry.b64_json, url: entry.url });
						}

						const generated = await inlineImagesFromEntries(entries, fetchImpl, requestSignal);
						if (generated.length === 0) {
							return {
								content: [{ type: "text", text: "No image data returned." }],
								details: {
									provider,
									model: resolvedModel,
									imageCount: 0,
									imagePaths: [],
									images: [],
								},
							};
						}
						const saved = await Promise.all(generated.map(image => saveImage(image, artifactsDir)));
						return {
							content: [{ type: "text", text: buildResponseSummary(provider, resolvedModel, saved, undefined) }],
							details: {
								provider,
								model: resolvedModel,
								imageCount: generated.length,
								imagePaths: saved.map(image => image.path),
								images: generated,
							},
						};
					}

					const geminiSignal = ptree.combineSignals(signal, GEMINI_IMAGE_TIMEOUT_MS);
					const geminiResult = await generateGeminiInteractionImages({
						apiKey: apiKey.apiKey,
						params: {
							model,
							promptText: assemblePrompt(params),
							images: resolvedImages.map((img, i) => ({
								data: img.data,
								mimeType: img.mimeType,
								referenceType: params.input?.[i]?.reference_type,
							})),
							aspectRatio: params.aspect_ratio,
							imageSize: params.image_size,
							background: params.background,
							mimeType: params.mime_type,
							task: params.task,
							thinkingLevel: params.thinking_level,
							previousInteractionId: params.previous_interaction_id,
						},
						fetchImpl,
						signal: geminiSignal,
					});

					const inlineImages: InlineImageData[] = geminiResult.images;
					const responseText = geminiResult.responseText;

					if (inlineImages.length === 0) {
						return {
							content: [
								{
									type: "text",
									text: `No image data returned.${responseText ? `\n\n${responseText}` : ""}`,
								},
							],
							details: {
								provider,
								model,
								imageCount: 0,
								imagePaths: [],
								images: [],
								responseText,
								usage: geminiResult.usage,
								...(geminiResult.interactionId ? { interactionId: geminiResult.interactionId } : {}),
							},
						};
					}

					const saved = await Promise.all(inlineImages.map(image => saveImage(image, artifactsDir)));
					const imagePaths = saved.map(image => image.path);

					return {
						content: [
							{
								type: "text",
								text: buildResponseSummary(provider, model, saved, responseText, geminiResult.interactionId),
							},
						],
						details: {
							provider,
							model,
							imageCount: inlineImages.length,
							imagePaths,
							images: inlineImages,
							responseText,
							usage: geminiResult.usage,
							...(geminiResult.interactionId ? { interactionId: geminiResult.interactionId } : {}),
						},
					};
				} catch (error) {
					if (!(error instanceof ProviderHttpError) || requestSignal?.aborted) {
						throw error;
					}
					failures.push({ provider, error });
				}
			}

			if (!foundCredentials) {
				throw new Error(
					"No image API credentials found. Connect a Codex (ChatGPT) subscription, use a GPT Responses/Codex model with OpenAI credentials, log in with google-antigravity or xAI Grok OAuth, or set OPENAI_API_KEY, XAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, or GOOGLE_API_KEY.",
				);
			}

			if (failures.length === 0 && unsupportedAspectRatioProvider) {
				assertImageAspectRatioSupported(unsupportedAspectRatioProvider, params.aspect_ratio);
			}

			throw new AggregateError(
				failures.map(failure => failure.error),
				`Image generation failed for all credentialed providers: ${failures.map(failure => failure.provider).join(", ")}`,
			);
		});
	},
};

export async function getImageGenTools(
	_modelRegistry?: ModelRegistry,
	_activeModel?: Model,
): Promise<Array<CustomTool<typeof imageGenSchema, ImageGenToolDetails>>> {
	return [imageGenTool];
}

export async function getImageGenToolsWithRegistry(
	_modelRegistry: ModelRegistry,
	_activeModel?: Model,
): Promise<Array<CustomTool<typeof imageGenSchema, ImageGenToolDetails>>> {
	return [imageGenTool];
}

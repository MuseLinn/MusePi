/**
 * Gemini Nano Banana 3 image generation & editing backend (`gemini-nano-banana-3`).
 *
 * Calls the Gemini Interactions API (`/v1beta/interactions`) directly over
 * `fetchImpl` with zero `@google/genai` SDK startup cost. Supports native alpha
 * transparency, lossless PNG, 1K-8K sizing, direct upscaling (`upscale`),
 * layered editable SVG (`svg_layering`), hard mask editing (`image_metadata`
 * annotations), and multi-turn editing (`previous_interaction_id`).
 */
import { type ApiKey, type FetchImpl, withAuth } from "@musepi/pi-ai";
import { ProviderHttpError } from "@musepi/pi-ai/error";
import { resolveGeminiApiBaseUrl, sanitizeGeminiError } from "./gemini-video-gen";

export const DEFAULT_GEMINI_IMAGE_MODEL = "gemini-nano-banana-3";
export const GEMINI_IMAGE_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_GEMINI_REFERENCE_IMAGES = 14;
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";

export const GEMINI_IMAGE_BACKGROUNDS = ["auto", "transparent", "opaque"] as const;
export const GEMINI_IMAGE_MIME_TYPES = ["image/png", "image/jpeg"] as const;
export const GEMINI_IMAGE_TASKS = ["upscale", "svg_layering"] as const;
export const GEMINI_IMAGE_THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export const GEMINI_IMAGE_REFERENCE_TYPES = ["base_image", "mask"] as const;

export type GeminiImageBackground = (typeof GEMINI_IMAGE_BACKGROUNDS)[number];
export type GeminiImageMimeType = (typeof GEMINI_IMAGE_MIME_TYPES)[number];
export type GeminiImageTask = (typeof GEMINI_IMAGE_TASKS)[number];
export type GeminiImageThinkingLevel = (typeof GEMINI_IMAGE_THINKING_LEVELS)[number];
export type GeminiImageReferenceType = (typeof GEMINI_IMAGE_REFERENCE_TYPES)[number];
export type GeminiImageTierSize = "1K" | "2K" | "4K" | "8K";

export interface GeminiImageInputPart {
	readonly data: string;
	readonly mimeType: string;
	readonly referenceType?: GeminiImageReferenceType;
}

export interface GeminiImageRequestParams {
	readonly model: string;
	readonly promptText: string;
	readonly images: readonly GeminiImageInputPart[];
	readonly aspectRatio?: string;
	readonly imageSize?: string;
	readonly background?: GeminiImageBackground;
	readonly mimeType?: GeminiImageMimeType;
	readonly task?: GeminiImageTask;
	readonly thinkingLevel?: GeminiImageThinkingLevel;
	readonly previousInteractionId?: string;
}

export interface GeminiInlineImage {
	readonly data: string;
	readonly mimeType: string;
}

export interface GeminiImageUsage {
	readonly promptTokenCount?: number;
	readonly candidatesTokenCount?: number;
	readonly totalTokenCount?: number;
}

export interface GeminiImageInteractionResult {
	readonly interactionId?: string;
	readonly images: GeminiInlineImage[];
	readonly responseText?: string;
	readonly usage?: GeminiImageUsage;
}

interface GeminiInteractionImagePayload {
	readonly id?: string;
	readonly steps?: readonly unknown[];
	readonly usage?: {
		readonly total_input_tokens?: unknown;
		readonly total_output_tokens?: unknown;
		readonly total_tokens?: unknown;
	};
}

/** Map generic `image_size` values to Nano Banana 3 tier sizes (`1K`, `2K`, `4K`, `8K`). */
export function resolveGeminiImageSize(imageSize: string | undefined): GeminiImageTierSize | undefined {
	if (!imageSize) return undefined;
	switch (imageSize) {
		case "1K":
		case "2K":
		case "4K":
		case "8K":
			return imageSize;
		case "3K":
			return "4K";
		case "1024x1024":
			return "1K";
		case "1536x1024":
		case "1024x1536":
			return "2K";
		default:
			return undefined;
	}
}

/**
 * Validate Nano Banana 3 parameter constraints before sending an HTTP request.
 */
export function validateGeminiImageRequest(
	params: GeminiImageRequestParams,
): { ok: true } | { ok: false; error: string } {
	if (params.images.length > MAX_GEMINI_REFERENCE_IMAGES) {
		return {
			ok: false,
			error: `Gemini Nano Banana 3 supports at most ${MAX_GEMINI_REFERENCE_IMAGES} reference images; got ${params.images.length}.`,
		};
	}

	if (params.background === "transparent" && params.mimeType === "image/jpeg") {
		return {
			ok: false,
			error: 'background="transparent" cannot be combined with mime_type="image/jpeg". Use "image/png" or omit mime_type.',
		};
	}

	const resolvedSize = resolveGeminiImageSize(params.imageSize);
	if (params.task === "upscale") {
		if (params.images.length === 0) {
			return {
				ok: false,
				error: 'task="upscale" requires between 1 and 14 input images.',
			};
		}
		const targetSize = resolvedSize ?? "2K";
		if (targetSize === "1K") {
			return {
				ok: false,
				error: 'task="upscale" requires target image_size of "2K", "4K", or "8K" (got "1K").',
			};
		}
	}

	if (params.task === "svg_layering") {
		if (params.previousInteractionId) {
			return {
				ok: false,
				error: 'task="svg_layering" is single-turn only and cannot be combined with previous_interaction_id.',
			};
		}
		if (params.thinkingLevel === "minimal") {
			return {
				ok: false,
				error: 'task="svg_layering" requires thinking_level "medium" or "high" ("minimal" is not supported).',
			};
		}
	}

	const masks = params.images.filter(img => img.referenceType === "mask");
	if (masks.length > 0) {
		const hasBaseImage = params.images.some(img => img.referenceType === "base_image");
		if (!hasBaseImage) {
			return {
				ok: false,
				error: 'Hard mask editing requires at least one input image with reference_type="base_image".',
			};
		}
		for (const mask of masks) {
			if (mask.mimeType !== "image/png") {
				return {
					ok: false,
					error: `Hard mask images must use lossless image/png (got ${mask.mimeType}).`,
				};
			}
		}
	}

	return { ok: true };
}

/**
 * Build the Gemini Interactions API (`v1beta`) JSON body for Nano Banana 3.
 * Never includes `max_output_tokens`, which Nano Banana models reject.
 */
export function buildGeminiImageInteractionRequest(params: GeminiImageRequestParams): Record<string, unknown> {
	const inputParts: Array<Record<string, unknown>> = [];
	for (const img of params.images) {
		const part: Record<string, unknown> = {
			type: "image",
			mime_type: img.mimeType,
			data: img.data,
		};
		if (img.referenceType) {
			part.annotations = [{ type: "image_metadata", reference_type: img.referenceType }];
		}
		inputParts.push(part);
	}

	// Direct upscaling expects image-only input with no text prompt.
	if (params.task !== "upscale") {
		inputParts.push({ type: "text", text: params.promptText });
	}

	const responseFormat: Record<string, unknown> = { type: "image" };
	if (params.background) responseFormat.background = params.background;
	if (params.mimeType) responseFormat.mime_type = params.mimeType;
	if (params.aspectRatio && params.task !== "upscale") {
		responseFormat.aspect_ratio = params.aspectRatio;
	}
	const resolvedSize = resolveGeminiImageSize(params.imageSize);
	const targetSize = params.task === "upscale" ? (resolvedSize ?? "2K") : resolvedSize;
	if (targetSize) responseFormat.image_size = targetSize;

	const generationConfig: Record<string, unknown> = {};
	if (params.thinkingLevel) generationConfig.thinking_level = params.thinkingLevel;
	if (params.task) generationConfig.image_config = { task: params.task };

	const body: Record<string, unknown> = {
		model: params.model,
		input: inputParts,
		store: true,
		response_modalities: params.task === "upscale" ? ["image"] : ["text", "image"],
		response_format: responseFormat,
	};
	if (Object.keys(generationConfig).length > 0) {
		body.generation_config = generationConfig;
	}
	if (params.previousInteractionId) {
		body.previous_interaction_id = params.previousInteractionId;
	}
	return body;
}

/**
 * Extract generated images (including `image/svg+xml` for `svg_layering`),
 * trailing text, interaction id, and usage metadata from an Interactions payload.
 */
export function extractGeminiInteractionImages(payload: GeminiInteractionImagePayload): GeminiImageInteractionResult {
	const images: GeminiInlineImage[] = [];
	const textParts: string[] = [];

	if (Array.isArray(payload.steps)) {
		for (const rawStep of payload.steps) {
			if (!rawStep || typeof rawStep !== "object") continue;
			const step = rawStep as Record<string, unknown>;
			const nested = step.step && typeof step.step === "object" ? (step.step as Record<string, unknown>) : null;
			const stepType =
				typeof step.type === "string" ? step.type : typeof nested?.type === "string" ? nested.type : "";
			if (stepType !== "model_output") continue;
			const content = step.content;
			if (!Array.isArray(content)) continue;
			for (const rawItem of content) {
				if (!rawItem || typeof rawItem !== "object") continue;
				const item = rawItem as Record<string, unknown>;
				if (item.type === "image" && typeof item.data === "string" && item.data.length > 0) {
					const mimeType =
						typeof item.mime_type === "string" && item.mime_type.length > 0 ? item.mime_type : "image/png";
					images.push({ data: item.data, mimeType });
				} else if (item.type === "text" && typeof item.text === "string" && item.text.trim().length > 0) {
					textParts.push(item.text);
				}
			}
		}
	}

	const rawUsage = payload.usage;
	let usage: GeminiImageUsage | undefined;
	if (rawUsage && typeof rawUsage === "object") {
		const promptTokenCount =
			typeof rawUsage.total_input_tokens === "number" ? rawUsage.total_input_tokens : undefined;
		const candidatesTokenCount =
			typeof rawUsage.total_output_tokens === "number" ? rawUsage.total_output_tokens : undefined;
		const totalTokenCount = typeof rawUsage.total_tokens === "number" ? rawUsage.total_tokens : undefined;
		if (promptTokenCount !== undefined || candidatesTokenCount !== undefined || totalTokenCount !== undefined) {
			usage = { promptTokenCount, candidatesTokenCount, totalTokenCount };
		}
	}

	return {
		interactionId: typeof payload.id === "string" && payload.id.length > 0 ? payload.id : undefined,
		images,
		responseText: textParts.length > 0 ? textParts.join("\n").trim() : undefined,
		usage,
	};
}

/**
 * Call Gemini Nano Banana 3 over the Interactions API (`v1beta`).
 */
export async function generateGeminiInteractionImages(opts: {
	readonly apiKey: ApiKey;
	readonly params: GeminiImageRequestParams;
	readonly fetchImpl: FetchImpl;
	readonly signal?: AbortSignal;
}): Promise<GeminiImageInteractionResult> {
	const validation = validateGeminiImageRequest(opts.params);
	if (!validation.ok) {
		throw new ProviderHttpError(`Gemini image validation failed: ${validation.error}`, 400, {});
	}

	const baseUrl = resolveGeminiApiBaseUrl();
	const requestBody = buildGeminiImageInteractionRequest(opts.params);

	const rawText = await withAuth(
		opts.apiKey,
		async key => {
			const resp = await opts.fetchImpl(`${baseUrl}/v1beta/interactions`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"x-goog-api-key": key,
					"Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
				},
				body: JSON.stringify(requestBody),
				signal: opts.signal,
			});
			const text = await resp.text().catch(() => "");
			if (!resp.ok) {
				let message = text;
				try {
					const parsed = JSON.parse(text) as { error?: { message?: string } };
					if (typeof parsed.error?.message === "string" && parsed.error.message.length > 0) {
						message = parsed.error.message;
					}
				} catch {
					// Preserve raw text before sanitizing.
				}
				throw new ProviderHttpError(
					`Gemini image request failed (${resp.status}): ${sanitizeGeminiError(message, key)}`,
					resp.status,
					{ headers: resp.headers },
				);
			}
			return text;
		},
		{ signal: opts.signal },
	);

	let parsed: GeminiInteractionImagePayload;
	try {
		parsed = JSON.parse(rawText) as GeminiInteractionImagePayload;
	} catch {
		throw new ProviderHttpError("Invalid JSON response from Gemini image API", 502, {});
	}

	return extractGeminiInteractionImages(parsed);
}

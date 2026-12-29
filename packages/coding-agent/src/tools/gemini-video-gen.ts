/**
 * Gemini Omni 1.2 Flash video generation backend (`gemini-omni-1.2-flash`).
 *
 * Calls the Gemini Interactions API (`/v1beta/interactions`) and Files API
 * (`/upload/v1beta/files`, `/v1beta/files/{id}`) directly over `fetchImpl`
 * with zero `@google/genai` SDK startup cost. All credentials travel via
 * `x-goog-api-key` headers — never in query parameters.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import { type ApiKey, type FetchImpl, getEnvApiKey, withAuth } from "@musepi/pi-ai";
import { $env, isEnoent, Snowflake } from "@musepi/pi-utils";
import type { CustomToolContext } from "../extensibility/custom-tools/types";
import { formatPathRelativeToCwd, resolveReadPath, resolveToCwd } from "../render/path-utils";
import { resolveApprovalMode } from "./approval-mode";
import { assertWritableUnder, sandboxModeForSettings } from "./execution/workspace-boundary";
import type { VideoGenerationDetails } from "./video-providers";

export const DEFAULT_GEMINI_VIDEO_MODEL = "gemini-omni-1.2-flash";
export const DEFAULT_GEMINI_API_BASE = "https://generativelanguage.googleapis.com";
export const GEMINI_VIDEO_ASPECT_RATIOS = ["16:9", "9:16"] as const;
export const GEMINI_VIDEO_RESOLUTIONS = ["360p", "720p", "1080p", "4k"] as const;
export const GEMINI_VIDEO_TASKS = ["text_to_video", "image_to_video", "reference_to_video", "edit", "extend"] as const;

export type GeminiVideoAspectRatio = (typeof GEMINI_VIDEO_ASPECT_RATIOS)[number];
export type GeminiVideoResolution = (typeof GEMINI_VIDEO_RESOLUTIONS)[number];
export type GeminiVideoTask = (typeof GEMINI_VIDEO_TASKS)[number];

const MIN_DURATION_SECONDS = 3;
const MAX_DURATION_SECONDS = 15;
const MAX_INTERPOLATION_OR_EXTEND_SECONDS = 10;
const MAX_REFERENCE_IMAGES = 6;
const MAX_REFERENCE_VIDEOS_SHORT = 3;
const MAX_REFERENCE_VIDEOS_LONG = 1;
const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_FILE_POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const FILE_POLL_TIMEOUT_MS = 5 * 60 * 1000;
const VERSION_SEGMENT_RE = /\/v\d+(?:beta\d*)?$/i;

const VIDEO_DIMENSIONS: Readonly<Record<GeminiVideoResolution, Readonly<Record<GeminiVideoAspectRatio, string>>>> = {
	"360p": { "16:9": "640x360", "9:16": "360x640" },
	"720p": { "16:9": "1280x720", "9:16": "720x1280" },
	"1080p": { "16:9": "1920x1080", "9:16": "1080x1920" },
	"4k": { "16:9": "3840x2160", "9:16": "2160x3840" },
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".mpeg": "video/mpeg",
	".mpg": "video/mpeg",
};

const MIME_TO_EXT: Readonly<Record<string, string>> = {
	"video/mp4": "mp4",
	"video/webm": "webm",
	"video/quicktime": "mov",
	"video/mpeg": "mpeg",
};

const REGIONAL_RESTRICTION_NOTE =
	"Note: Uploading videos to use for video edits, extensions, or references is unavailable in the EEA, Switzerland, the United Kingdom, and some US states.";

export interface GeminiVideoParams {
	readonly prompt: string;
	readonly model?: string;
	readonly image?: string;
	readonly width?: number;
	readonly height?: number;
	readonly num_frames?: number;
	readonly frame_rate?: number;
	readonly negative_prompt?: string;
	readonly keyframes?: readonly string[];
	readonly wait?: boolean;
	readonly aspect_ratio?: GeminiVideoAspectRatio;
	readonly resolution?: GeminiVideoResolution;
	readonly duration_seconds?: number;
	readonly first_frame?: string;
	readonly last_frame?: string;
	readonly reference_images?: readonly string[];
	readonly source_video?: string;
	readonly extend_video?: string;
	readonly reference_videos?: readonly string[];
	readonly previous_interaction_id?: string;
	readonly task?: GeminiVideoTask;
	readonly output_path?: string;
}

export interface GeminiVideoExecutionOptions {
	readonly model?: string;
	readonly onUpdate?: AgentToolUpdateCallback<VideoGenerationDetails>;
	readonly signal?: AbortSignal;
	readonly pollIntervalMs?: number;
	readonly filePollIntervalMs?: number;
}

export type GeminiVideoResult = AgentToolResult<VideoGenerationDetails>;

interface NormalizedGeminiVideoParams {
	readonly prompt: string;
	readonly aspectRatio: GeminiVideoAspectRatio;
	readonly resolution: GeminiVideoResolution | undefined;
	readonly durationSeconds: number | undefined;
	readonly firstFrame: string | undefined;
	readonly lastFrame: string | undefined;
	readonly referenceImages: readonly string[];
	readonly sourceVideo: string | undefined;
	readonly extendVideo: string | undefined;
	readonly referenceVideos: readonly string[];
	readonly previousInteractionId: string | undefined;
	readonly task: GeminiVideoTask | undefined;
	readonly negativePrompt: string | undefined;
	readonly outputPath: string | undefined;
	readonly wait: boolean | undefined;
}

interface UploadedMedia {
	readonly uri: string;
	readonly mimeType: string;
}

interface ExtractedVideoOutput {
	readonly uri?: string;
	readonly data?: string;
	readonly mimeType: string;
}

interface GeminiInteractionResponse {
	readonly id?: string;
	readonly status?: string;
	readonly error?: string | { readonly message?: string; readonly code?: string | number };
	readonly steps?: readonly unknown[];
}

interface GeminiFileMeta {
	readonly name?: string;
	readonly uri?: string;
	readonly mimeType?: string;
	readonly mime_type?: string;
	readonly state?: string | { readonly name?: string };
	readonly error?: { readonly message?: string };
}

/**
 * Redact Google API keys, OAuth tokens, Bearer headers, and sensitive query
 * parameters before surfacing any error message.
 */
export function sanitizeGeminiError(err: unknown, activeKey?: string): string {
	let text = err instanceof Error ? err.message : String(err ?? "");
	if (activeKey && activeKey.length >= 8) {
		text = text.replaceAll(activeKey, "[REDACTED_KEY]");
	}
	text = text.replace(/AIza[0-9A-Za-z_-]{30,}/g, "[REDACTED_KEY]");
	text = text.replace(/AQ\.[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]");
	text = text.replace(/ya29\.[0-9A-Za-z_-]+/g, "[REDACTED_TOKEN]");
	text = text.replace(/Bearer\s+[A-Za-z0-9_.-]+/gi, "Bearer [REDACTED_TOKEN]");
	text = text.replace(/([?&](?:key|api_key|apiKey|access_token|auth|signature)=)[^&\s"'<>()]+/g, "$1[REDACTED]");
	text = text.replace(/\s+/g, " ").trim();
	if (text.length > 500) {
		return `${text.slice(0, 497)}...`;
	}
	return text;
}

/**
 * Resolve Gemini API credentials in the same order as `image-gen.ts`:
 * registry `"gemini"` -> registry `"google"` -> `GEMINI_API_KEY` -> `GOOGLE_API_KEY`.
 */
export async function resolveGeminiVideoApiKey(ctx: CustomToolContext, sessionId: string): Promise<ApiKey | null> {
	const registry = ctx.modelRegistry;
	if (registry) {
		const geminiKey = await registry.getApiKeyForProvider("gemini", sessionId);
		if (geminiKey) {
			return typeof registry.resolver === "function" ? registry.resolver("gemini", { sessionId }) : geminiKey;
		}
		const googleKey = await registry.getApiKeyForProvider("google", sessionId);
		if (googleKey) {
			return typeof registry.resolver === "function" ? registry.resolver("google", { sessionId }) : googleKey;
		}
	}
	const envKey = getEnvApiKey("google");
	if (envKey) return envKey;
	const googleKey = $env.GOOGLE_API_KEY;
	if (googleKey) return googleKey;
	return null;
}

export async function hasGeminiVideoCredentials(ctx: CustomToolContext, sessionId: string): Promise<boolean> {
	return (await resolveGeminiVideoApiKey(ctx, sessionId)) !== null;
}

/**
 * Resolve the Gemini API host (without a trailing `/v1` or `/v1beta` segment)
 * from `GOOGLE_GEMINI_BASE_URL` or the default Google endpoint.
 */
export function resolveGeminiApiBaseUrl(): string {
	const raw = Bun.env.GOOGLE_GEMINI_BASE_URL?.trim() ?? "";
	const host = raw || DEFAULT_GEMINI_API_BASE;
	let parsed: URL;
	try {
		parsed = new URL(host);
	} catch {
		throw new Error("GOOGLE_GEMINI_BASE_URL must be a valid absolute URL");
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("GOOGLE_GEMINI_BASE_URL must use HTTP or HTTPS");
	}
	return host.replace(/\/+$/, "").replace(VERSION_SEGMENT_RE, "");
}

function stripQueryParams(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl);
		parsed.search = "";
		parsed.hash = "";
		return parsed.toString();
	} catch {
		return rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
	}
}

function isGeminiFileUri(value: string): boolean {
	if (!value) return false;
	return (
		value.startsWith("files/") || (value.includes("/files/") && value.includes("generativelanguage.googleapis.com"))
	);
}

function extractGeminiFileId(value: string): string | null {
	const match = /(?:^|\/)files\/([a-zA-Z0-9_-]+)/.exec(value);
	return match?.[1] ?? null;
}

function normalizeGeminiFileUri(value: string): string {
	const fileId = extractGeminiFileId(value);
	if (fileId) return `https://generativelanguage.googleapis.com/files/${fileId}`;
	return stripQueryParams(value);
}

function inferMimeType(nameOrUrl: string, fallback: string): string {
	const clean = stripQueryParams(nameOrUrl);
	const ext = path.extname(clean).toLowerCase();
	return EXT_TO_MIME[ext] ?? fallback;
}

function inferResolutionFromDimensions(width?: number, height?: number): GeminiVideoResolution | undefined {
	if (!width && !height) return undefined;
	const w = width ?? 0;
	const h = height ?? 0;
	const longEdge = Math.max(w, h);
	const shortEdge = Math.min(w, h);
	if (shortEdge >= 2160 || longEdge >= 3840) return "4k";
	if (shortEdge >= 1080 || longEdge >= 1920) return "1080p";
	if (shortEdge >= 720 || longEdge >= 1280) return "720p";
	return "360p";
}

function mapDimensionsString(
	aspectRatio: GeminiVideoAspectRatio,
	resolution: GeminiVideoResolution | undefined,
): string {
	const resolved = resolution ?? "720p";
	return VIDEO_DIMENSIONS[resolved][aspectRatio];
}

/**
 * Normalize legacy `generate_video` parameters into Gemini Omni 1.2 Flash
 * terms and enforce documented constraints before any uploads or network calls.
 */
export function normalizeAndValidateGeminiVideoParams(
	params: GeminiVideoParams,
): { ok: true; value: NormalizedGeminiVideoParams } | { ok: false; error: string } {
	const keyframes = params.keyframes?.filter(item => item.trim().length > 0) ?? [];
	if (!params.last_frame && keyframes.length > 2) {
		return {
			ok: false,
			error: "Gemini Omni supports at most 2 keyframes (first_frame + last_frame). For more images (up to 6), pass them in reference_images instead.",
		};
	}

	const firstFrame = params.first_frame?.trim() || params.image?.trim() || keyframes[0]?.trim() || undefined;
	const lastFrame =
		params.last_frame?.trim() || (keyframes.length === 2 ? keyframes[1]?.trim() : undefined) || undefined;

	if (lastFrame && !firstFrame) {
		return {
			ok: false,
			error: "last_frame must be used with first_frame (Gemini Omni requires a starting frame when specifying a final frame).",
		};
	}

	let durationSeconds: number | undefined;
	if (params.duration_seconds !== undefined) {
		durationSeconds = params.duration_seconds;
	} else if (params.num_frames !== undefined) {
		const fps = params.frame_rate && params.frame_rate > 0 ? params.frame_rate : 24;
		durationSeconds = Math.round(params.num_frames / fps);
	}

	if (durationSeconds !== undefined) {
		if (!Number.isInteger(durationSeconds)) {
			return {
				ok: false,
				error: `duration_seconds must be an integer between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS}; got ${durationSeconds}.`,
			};
		}
		if (durationSeconds < MIN_DURATION_SECONDS || durationSeconds > MAX_DURATION_SECONDS) {
			return {
				ok: false,
				error: `duration_seconds must be between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS} seconds; got ${durationSeconds}.`,
			};
		}
	}

	const sourceVideo = params.source_video?.trim() || undefined;
	const extendVideo = params.extend_video?.trim() || undefined;
	const previousInteractionId = params.previous_interaction_id?.trim() || undefined;
	const task = params.task;

	if (durationSeconds !== undefined && durationSeconds > MAX_INTERPOLATION_OR_EXTEND_SECONDS) {
		if (firstFrame && lastFrame) {
			return {
				ok: false,
				error: `First-and-last-frame transitions support ${MIN_DURATION_SECONDS} to ${MAX_INTERPOLATION_OR_EXTEND_SECONDS} seconds maximum; got ${durationSeconds}s.`,
			};
		}
		if (extendVideo || task === "extend") {
			return {
				ok: false,
				error: `Video extensions support ${MIN_DURATION_SECONDS} to ${MAX_INTERPOLATION_OR_EXTEND_SECONDS} seconds per turn maximum; got ${durationSeconds}s.`,
			};
		}
	}

	const referenceImages = params.reference_images?.map(item => item.trim()).filter(Boolean) ?? [];
	if (referenceImages.length > MAX_REFERENCE_IMAGES) {
		return {
			ok: false,
			error: `Up to ${MAX_REFERENCE_IMAGES} reference_images are supported; got ${referenceImages.length}.`,
		};
	}

	if (task === "extend" && referenceImages.length > 0) {
		return {
			ok: false,
			error: "task='extend' cannot be combined with reference_images. Omit task to use prompt-based video extension with reference_images.",
		};
	}

	const referenceVideos = params.reference_videos?.map(item => item.trim()).filter(Boolean) ?? [];
	if (referenceVideos.length > 0) {
		if (sourceVideo || extendVideo || previousInteractionId || task === "edit" || task === "extend") {
			return {
				ok: false,
				error: "reference_videos are only supported when generating a new video, not during video editing, extension, or previous_interaction_id turns.",
			};
		}
		const maxRefVideos =
			durationSeconds !== undefined && durationSeconds > MAX_INTERPOLATION_OR_EXTEND_SECONDS
				? MAX_REFERENCE_VIDEOS_LONG
				: MAX_REFERENCE_VIDEOS_SHORT;
		if (referenceVideos.length > maxRefVideos) {
			return {
				ok: false,
				error: `Up to ${maxRefVideos} reference_videos supported for ${durationSeconds !== undefined ? `${durationSeconds}s` : "default (10s)"} generation; got ${referenceVideos.length}.`,
			};
		}
	}

	const aspectRatio: GeminiVideoAspectRatio =
		params.aspect_ratio ?? (params.width && params.height && params.height > params.width ? "9:16" : "16:9");
	const resolution = params.resolution ?? inferResolutionFromDimensions(params.width, params.height);

	return {
		ok: true,
		value: {
			prompt: params.prompt.trim(),
			aspectRatio,
			resolution,
			durationSeconds,
			firstFrame,
			lastFrame,
			referenceImages,
			sourceVideo,
			extendVideo,
			referenceVideos,
			previousInteractionId,
			task,
			negativePrompt: params.negative_prompt?.trim() || undefined,
			outputPath: params.output_path?.trim() || undefined,
			wait: params.wait,
		},
	};
}

function appendSentence(base: string, sentence: string): string {
	if (!base) return sentence;
	const sep = /[.!?。！？]$/.test(base) ? "" : ".";
	return `${base}${sep} ${sentence}`;
}

function buildNaturalLanguagePrompt(normalized: NormalizedGeminiVideoParams): string {
	let text = normalized.prompt;
	if (normalized.negativePrompt) {
		text = appendSentence(text, `Avoid: ${normalized.negativePrompt}.`);
	}
	const lower = text.toLowerCase();
	if (normalized.extendVideo) {
		if (!/(?:extend|continue|continuation|keep going)/.test(lower)) {
			text = text ? `Extend this video. ${text}` : "Extend this video.";
		}
	} else if (normalized.firstFrame && normalized.lastFrame) {
		if (!lower.includes("starting frame") && !lower.includes("first frame")) {
			if (normalized.firstFrame === normalized.lastFrame) {
				const ref = normalized.referenceImages.length > 0 ? "the first image" : "this image";
				text = appendSentence(text, `Use ${ref} as both the starting frame and the final frame.`);
			} else {
				text = appendSentence(
					text,
					"Use the first image as the starting frame and the second image as the final frame.",
				);
			}
		}
	} else if (normalized.firstFrame) {
		if (!lower.includes("starting frame") && !lower.includes("first frame")) {
			const ref = normalized.referenceImages.length > 0 ? "the first image" : "this image";
			text = appendSentence(text, `Use ${ref} as the starting frame.`);
		}
	}
	return text;
}

/**
 * Assemble ordered Interactions API input parts using natural-language role
 * binding (no deprecated `<FIRST_FRAME>` / `<IMAGE_REF_*>` tags).
 */
export function buildGeminiVideoInputParts(
	normalized: NormalizedGeminiVideoParams,
	media: {
		readonly firstFrame?: UploadedMedia;
		readonly lastFrame?: UploadedMedia;
		readonly referenceImages: readonly UploadedMedia[];
		readonly extendVideo?: UploadedMedia;
		readonly sourceVideo?: UploadedMedia;
		readonly referenceVideos: readonly UploadedMedia[];
	},
): Array<Record<string, unknown>> {
	const parts: Array<Record<string, unknown>> = [];
	if (media.firstFrame) {
		parts.push({ type: "image", uri: media.firstFrame.uri, mime_type: media.firstFrame.mimeType });
	}
	if (media.lastFrame) {
		parts.push({ type: "image", uri: media.lastFrame.uri, mime_type: media.lastFrame.mimeType });
	}
	for (const img of media.referenceImages) {
		parts.push({ type: "image", uri: img.uri, mime_type: img.mimeType });
	}
	if (media.extendVideo) {
		parts.push({ type: "video", uri: media.extendVideo.uri, mime_type: media.extendVideo.mimeType });
	}
	if (media.sourceVideo) {
		parts.push({ type: "video", uri: media.sourceVideo.uri, mime_type: media.sourceVideo.mimeType });
	}
	for (const vid of media.referenceVideos) {
		parts.push({ type: "video", uri: vid.uri, mime_type: vid.mimeType });
	}
	parts.push({ type: "text", text: buildNaturalLanguagePrompt(normalized) });
	return parts;
}

async function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) {
		if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
		return;
	}
	if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const timer = setTimeout(() => {
		signal?.removeEventListener("abort", onAbort);
		resolve();
	}, ms);
	const onAbort = (): void => {
		clearTimeout(timer);
		reject(signal?.reason ?? new Error("Aborted"));
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	await promise;
}

function fileStateName(meta: GeminiFileMeta): string {
	if (typeof meta.state === "string") return meta.state.toUpperCase();
	if (meta.state && typeof meta.state.name === "string") return meta.state.name.toUpperCase();
	return "";
}

async function uploadBytesToGeminiFiles(
	bytes: Uint8Array,
	mimeType: string,
	displayName: string,
	apiKey: ApiKey,
	baseUrl: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
	filePollIntervalMs: number,
): Promise<UploadedMedia> {
	const uploadedMeta = await withAuth(
		apiKey,
		async key => {
			const startResp = await fetchImpl(`${baseUrl}/upload/v1beta/files`, {
				method: "POST",
				headers: {
					"x-goog-api-key": key,
					"Content-Type": "application/json",
					"X-Goog-Upload-Protocol": "resumable",
					"X-Goog-Upload-Command": "start",
					"X-Goog-Upload-Header-Content-Length": String(bytes.byteLength),
					"X-Goog-Upload-Header-Content-Type": mimeType,
				},
				body: JSON.stringify({ file: { display_name: displayName } }),
				signal,
			});
			if (!startResp.ok) {
				const errText = await startResp.text().catch(() => "");
				throw new Error(
					`Gemini Files API upload init failed (${startResp.status}): ${sanitizeGeminiError(errText, key)}`,
				);
			}
			const uploadUrl = startResp.headers.get("x-goog-upload-url")?.trim();
			if (!uploadUrl) {
				throw new Error("Gemini Files API upload init did not return x-goog-upload-url");
			}
			const uploadResp = await fetchImpl(uploadUrl, {
				method: "POST",
				headers: {
					"X-Goog-Upload-Command": "upload, finalize",
					"X-Goog-Upload-Offset": "0",
					"Content-Length": String(bytes.byteLength),
					"Content-Type": mimeType,
				},
				body: bytes,
				signal,
			});
			const uploadText = await uploadResp.text().catch(() => "");
			if (!uploadResp.ok) {
				throw new Error(
					`Gemini Files API upload failed (${uploadResp.status}): ${sanitizeGeminiError(uploadText, key)}`,
				);
			}
			let parsed: Record<string, unknown>;
			try {
				parsed = JSON.parse(uploadText) as Record<string, unknown>;
			} catch {
				throw new Error("Invalid JSON response from Gemini Files API upload");
			}
			const fileObj =
				parsed.file && typeof parsed.file === "object"
					? (parsed.file as GeminiFileMeta)
					: (parsed as GeminiFileMeta);
			return fileObj;
		},
		{ signal },
	);

	let current = uploadedMeta;
	let state = fileStateName(current);
	const startTime = Date.now();
	while (state === "PROCESSING") {
		if (Date.now() - startTime > FILE_POLL_TIMEOUT_MS) {
			throw new Error(`Timed out waiting for Gemini uploaded file ${current.name ?? displayName} to become ACTIVE`);
		}
		if (!current.name) {
			throw new Error("Gemini Files API returned PROCESSING state without a file name");
		}
		await waitMs(filePollIntervalMs, signal);
		const filePathName = current.name.startsWith("files/") ? current.name : `files/${current.name}`;
		current = await withAuth(
			apiKey,
			async key => {
				const pollResp = await fetchImpl(`${baseUrl}/v1beta/${filePathName}`, {
					method: "GET",
					headers: { "x-goog-api-key": key },
					signal,
				});
				const pollText = await pollResp.text().catch(() => "");
				if (!pollResp.ok) {
					throw new Error(
						`Gemini Files API status check failed (${pollResp.status}): ${sanitizeGeminiError(pollText, key)}`,
					);
				}
				const parsed = JSON.parse(pollText) as Record<string, unknown>;
				return parsed.file && typeof parsed.file === "object"
					? (parsed.file as GeminiFileMeta)
					: (parsed as GeminiFileMeta);
			},
			{ signal },
		);
		state = fileStateName(current);
	}

	if (state === "FAILED") {
		throw new Error(
			`Gemini uploaded file processing failed: ${sanitizeGeminiError(current.error?.message ?? current.name ?? displayName)}`,
		);
	}

	const rawUri = current.uri ?? (current.name ? `https://generativelanguage.googleapis.com/${current.name}` : "");
	if (!rawUri) {
		throw new Error("Gemini Files API did not return a file URI");
	}
	const returnedMime = current.mimeType ?? current.mime_type ?? mimeType;
	return {
		uri: normalizeGeminiFileUri(rawUri),
		mimeType: returnedMime,
	};
}

/**
 * Resolve a Gemini File URI, remote HTTP(S) URL, or local filesystem path into
 * an ACTIVE Gemini Files API URI.
 */
export async function resolveOrUploadGeminiMedia(
	asset: string,
	defaultMimeType: string,
	cwd: string,
	apiKey: ApiKey,
	baseUrl: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
	filePollIntervalMs = DEFAULT_FILE_POLL_INTERVAL_MS,
): Promise<UploadedMedia> {
	if (isGeminiFileUri(asset)) {
		return {
			uri: normalizeGeminiFileUri(asset),
			mimeType: inferMimeType(asset, defaultMimeType),
		};
	}

	if (/^https?:\/\//i.test(asset)) {
		const resp = await fetchImpl(asset, { method: "GET", signal });
		if (!resp.ok) {
			throw new Error(`Failed to fetch media URL (${resp.status}): ${stripQueryParams(asset)}`);
		}
		const bytes = new Uint8Array(await resp.arrayBuffer());
		const headerMime = resp.headers.get("content-type")?.split(";", 1)[0]?.trim();
		const mimeType =
			headerMime && headerMime !== "application/octet-stream" ? headerMime : inferMimeType(asset, defaultMimeType);
		const displayName = path.basename(stripQueryParams(asset)) || "media";
		return uploadBytesToGeminiFiles(
			bytes,
			mimeType,
			displayName,
			apiKey,
			baseUrl,
			fetchImpl,
			signal,
			filePollIntervalMs,
		);
	}

	const resolvedPath = resolveReadPath(asset, cwd);
	let bytes: Uint8Array;
	try {
		bytes = await fs.readFile(resolvedPath);
	} catch (err) {
		if (isEnoent(err)) {
			throw new Error(`Media file not found: ${asset}`);
		}
		throw err;
	}
	const mimeType = inferMimeType(resolvedPath, defaultMimeType);
	const displayName = path.basename(resolvedPath) || "media";
	return uploadBytesToGeminiFiles(
		bytes,
		mimeType,
		displayName,
		apiKey,
		baseUrl,
		fetchImpl,
		signal,
		filePollIntervalMs,
	);
}

/**
 * Extract the last video output item from a Gemini Interactions REST payload.
 */
export function extractVideoFromInteraction(payload: GeminiInteractionResponse): ExtractedVideoOutput | null {
	const steps = payload.steps;
	if (!Array.isArray(steps)) return null;
	for (let i = steps.length - 1; i >= 0; i--) {
		const rawStep = steps[i];
		if (!rawStep || typeof rawStep !== "object") continue;
		const step = rawStep as Record<string, unknown>;
		const nested = step.step && typeof step.step === "object" ? (step.step as Record<string, unknown>) : null;
		const stepType = typeof step.type === "string" ? step.type : typeof nested?.type === "string" ? nested.type : "";
		if (stepType !== "model_output") continue;
		const content = step.content;
		if (!Array.isArray(content)) continue;
		for (let j = content.length - 1; j >= 0; j--) {
			const rawItem = content[j];
			if (!rawItem || typeof rawItem !== "object") continue;
			const item = rawItem as Record<string, unknown>;
			if (item.type !== "video") continue;
			const uri = typeof item.uri === "string" && item.uri.length > 0 ? item.uri : undefined;
			const data = typeof item.data === "string" && item.data.length > 0 ? item.data : undefined;
			if (!uri && !data) continue;
			const mimeType =
				typeof item.mime_type === "string" && item.mime_type.length > 0 ? item.mime_type : "video/mp4";
			return { uri, data, mimeType };
		}
	}
	return null;
}

function parseInteractionError(error: GeminiInteractionResponse["error"], activeKey?: string): string {
	if (!error) return "unknown error";
	if (typeof error === "string") return sanitizeGeminiError(error, activeKey);
	return sanitizeGeminiError(error.message ?? JSON.stringify(error), activeKey);
}

function parseRetryAfterMs(headers: Headers): number | null {
	const raw = headers.get("retry-after")?.trim();
	if (!raw) return null;
	const seconds = Number(raw);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(seconds * 1000, 65_000);
	}
	return null;
}

async function pollGeminiInteraction(
	initial: GeminiInteractionResponse,
	interactionId: string,
	apiKey: ApiKey,
	baseUrl: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
	pollIntervalMs: number,
	usedVideoInput: boolean,
): Promise<{ interaction: GeminiInteractionResponse; video: ExtractedVideoOutput }> {
	let current = initial;
	const startTime = Date.now();
	let backoffMs = pollIntervalMs;

	while (true) {
		const status = (current.status ?? "").toLowerCase();
		const extracted = extractVideoFromInteraction(current);
		if (extracted && (status === "" || status === "completed" || status === "succeeded")) {
			return { interaction: current, video: extracted };
		}
		if (status === "completed" || status === "succeeded") {
			const baseMsg = "Gemini interaction completed without returning any video output.";
			throw new Error(usedVideoInput ? `${baseMsg}\n${REGIONAL_RESTRICTION_NOTE}` : baseMsg);
		}
		if (status === "failed" || status === "cancelled") {
			throw new Error(`Gemini video generation ${status}: ${parseInteractionError(current.error)}`);
		}
		if (Date.now() - startTime > POLL_TIMEOUT_MS) {
			throw new Error(`Gemini video generation timed out after ${POLL_TIMEOUT_MS / 1000}s`);
		}
		if (!interactionId) {
			throw new Error("Gemini interaction is incomplete and did not return an interaction id to poll");
		}

		await waitMs(backoffMs, signal);

		const polled = await withAuth<{ data: GeminiInteractionResponse | null; retryAfterMs: number | null }>(
			apiKey,
			async key => {
				const resp = await fetchImpl(`${baseUrl}/v1beta/interactions/${encodeURIComponent(interactionId)}`, {
					method: "GET",
					headers: { "x-goog-api-key": key },
					signal,
				});
				if (resp.status === 429) {
					return { data: null, retryAfterMs: parseRetryAfterMs(resp.headers) };
				}
				const text = await resp.text().catch(() => "");
				if (!resp.ok) {
					throw new Error(`Gemini interaction status failed (${resp.status}): ${sanitizeGeminiError(text, key)}`);
				}
				return { data: JSON.parse(text) as GeminiInteractionResponse, retryAfterMs: null };
			},
			{ signal },
		);

		if (polled.data === null) {
			backoffMs = polled.retryAfterMs ?? Math.min(Math.max(backoffMs * 2, pollIntervalMs), 65_000);
			continue;
		}
		backoffMs = pollIntervalMs;
		current = polled.data;
	}
}

function resolveDownloadUrl(uri: string, baseUrl: string): string {
	if (uri.includes(":download") || /[?&]alt=media\b/.test(uri)) {
		if (/[?&]alt=media\b/.test(uri)) return uri;
		return `${uri}${uri.includes("?") ? "&" : "?"}alt=media`;
	}
	const fileId = extractGeminiFileId(uri);
	if (fileId) {
		return `${baseUrl}/v1beta/files/${fileId}:download?alt=media`;
	}
	return `${uri}${uri.includes("?") ? "&" : "?"}alt=media`;
}

async function saveGeminiVideoOutput(
	video: ExtractedVideoOutput,
	outputPath: string | undefined,
	ctx: CustomToolContext,
	apiKey: ApiKey,
	baseUrl: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
): Promise<{ filePath: string; displayPath: string }> {
	const cwd = ctx.sessionManager.getCwd();
	const ext = MIME_TO_EXT[video.mimeType.toLowerCase()] ?? "mp4";
	let targetPath: string;

	if (outputPath) {
		targetPath = resolveToCwd(outputPath, cwd);
		const approvalMode = resolveApprovalMode(ctx.settings).mode;
		const additionalDirs = ctx.sessionManager.getAdditionalDirectories?.() ?? [];
		assertWritableUnder(
			targetPath,
			[cwd, ...additionalDirs],
			approvalMode,
			sandboxModeForSettings(ctx.settings, approvalMode),
		);
	} else {
		const artifactsDir = ctx.sessionManager.getArtifactsDir?.() ?? null;
		const filename = `musepi-video-${Snowflake.next()}.${ext}`;
		if (artifactsDir) {
			await fs.mkdir(artifactsDir, { recursive: true });
			targetPath = path.join(artifactsDir, filename);
		} else {
			targetPath = path.join(os.tmpdir(), filename);
		}
	}

	if (video.data) {
		await Bun.write(targetPath, Buffer.from(video.data, "base64"));
	} else if (video.uri) {
		const downloadUrl = resolveDownloadUrl(video.uri, baseUrl);
		const bytes = await withAuth(
			apiKey,
			async key => {
				const resp = await fetchImpl(downloadUrl, {
					method: "GET",
					headers: { "x-goog-api-key": key },
					signal,
				});
				if (!resp.ok) {
					const errText = await resp.text().catch(() => "");
					throw new Error(`Gemini video download failed (${resp.status}): ${sanitizeGeminiError(errText, key)}`);
				}
				return new Uint8Array(await resp.arrayBuffer());
			},
			{ signal },
		);
		await Bun.write(targetPath, bytes);
	} else {
		throw new Error("Gemini video output contained neither data nor uri");
	}

	return {
		filePath: targetPath,
		displayPath: outputPath ? formatPathRelativeToCwd(targetPath, cwd) : targetPath,
	};
}

function formatGeminiVideoResult(details: VideoGenerationDetails, displayPath: string): string {
	const lines = [
		`Provider: gemini`,
		...(details.model ? [`Model: ${details.model}`] : []),
		...(details.interactionId ? [`Interaction ID: ${details.interactionId}`] : []),
		`Status: ${details.status}`,
		...(details.size ? [`Size: ${details.size}`] : []),
		...(details.durationSeconds !== undefined ? [`Duration: ${details.durationSeconds}s`] : []),
		`Saved: ${displayPath}`,
		...(details.videoUrl ? [`URL: ${details.videoUrl}`] : []),
	];
	return lines.join("\n");
}

/**
 * Execute video generation, keyframe interpolation, editing, or extension
 * via Gemini Omni 1.2 Flash.
 */
export async function executeGeminiVideoGen(
	params: GeminiVideoParams,
	ctx: CustomToolContext,
	options: GeminiVideoExecutionOptions = {},
): Promise<GeminiVideoResult> {
	const validated = normalizeAndValidateGeminiVideoParams(params);
	if (!validated.ok) {
		return {
			isError: true,
			content: [{ type: "text", text: validated.error }],
			details: {
				taskId: "",
				videoId: "",
				status: "invalid_parameters",
				provider: "gemini",
				model: options.model ?? params.model ?? DEFAULT_GEMINI_VIDEO_MODEL,
			},
		};
	}

	const normalized = validated.value;
	const sessionId = ctx.sessionManager.getSessionId();
	const model = options.model?.trim() || params.model?.trim() || DEFAULT_GEMINI_VIDEO_MODEL;
	const apiKey = await resolveGeminiVideoApiKey(ctx, sessionId);
	if (!apiKey) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: "No Gemini API key configured. Set GEMINI_API_KEY or GOOGLE_API_KEY, or log in with google in Providers.",
				},
			],
			details: { taskId: "", videoId: "", status: "missing_credentials", provider: "gemini", model },
		};
	}

	const baseUrl = resolveGeminiApiBaseUrl();
	const fetchImpl = ctx.fetch ?? fetch;
	const signal = options.signal;
	const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	const filePollIntervalMs = options.filePollIntervalMs ?? DEFAULT_FILE_POLL_INTERVAL_MS;
	const cwd = ctx.sessionManager.getCwd();

	// Validate explicit output_path against workspace boundaries before uploading/generating.
	if (normalized.outputPath) {
		const candidatePath = resolveToCwd(normalized.outputPath, cwd);
		const approvalMode = resolveApprovalMode(ctx.settings).mode;
		const additionalDirs = ctx.sessionManager.getAdditionalDirectories?.() ?? [];
		assertWritableUnder(
			candidatePath,
			[cwd, ...additionalDirs],
			approvalMode,
			sandboxModeForSettings(ctx.settings, approvalMode),
		);
	}

	const firstFrameMedia = normalized.firstFrame
		? await resolveOrUploadGeminiMedia(
				normalized.firstFrame,
				"image/png",
				cwd,
				apiKey,
				baseUrl,
				fetchImpl,
				signal,
				filePollIntervalMs,
			)
		: undefined;
	const lastFrameMedia = normalized.lastFrame
		? normalized.lastFrame === normalized.firstFrame && firstFrameMedia
			? firstFrameMedia
			: await resolveOrUploadGeminiMedia(
					normalized.lastFrame,
					"image/png",
					cwd,
					apiKey,
					baseUrl,
					fetchImpl,
					signal,
					filePollIntervalMs,
				)
		: undefined;

	const referenceImageMedia: UploadedMedia[] = [];
	for (const img of normalized.referenceImages) {
		referenceImageMedia.push(
			await resolveOrUploadGeminiMedia(
				img,
				"image/png",
				cwd,
				apiKey,
				baseUrl,
				fetchImpl,
				signal,
				filePollIntervalMs,
			),
		);
	}

	const extendVideoMedia = normalized.extendVideo
		? await resolveOrUploadGeminiMedia(
				normalized.extendVideo,
				"video/mp4",
				cwd,
				apiKey,
				baseUrl,
				fetchImpl,
				signal,
				filePollIntervalMs,
			)
		: undefined;

	const sourceVideoMedia = normalized.sourceVideo
		? await resolveOrUploadGeminiMedia(
				normalized.sourceVideo,
				"video/mp4",
				cwd,
				apiKey,
				baseUrl,
				fetchImpl,
				signal,
				filePollIntervalMs,
			)
		: undefined;

	const referenceVideoMedia: UploadedMedia[] = [];
	for (const vid of normalized.referenceVideos) {
		referenceVideoMedia.push(
			await resolveOrUploadGeminiMedia(
				vid,
				"video/mp4",
				cwd,
				apiKey,
				baseUrl,
				fetchImpl,
				signal,
				filePollIntervalMs,
			),
		);
	}

	const inputParts = buildGeminiVideoInputParts(normalized, {
		firstFrame: firstFrameMedia,
		lastFrame: lastFrameMedia,
		referenceImages: referenceImageMedia,
		extendVideo: extendVideoMedia,
		sourceVideo: sourceVideoMedia,
		referenceVideos: referenceVideoMedia,
	});

	const responseFormat: Record<string, unknown> = {
		type: "video",
		delivery: "uri",
	};
	if (normalized.task !== "extend") {
		responseFormat.aspect_ratio = normalized.aspectRatio;
	}
	if (normalized.durationSeconds !== undefined) {
		responseFormat.duration = `${normalized.durationSeconds}s`;
	}
	if (normalized.resolution) {
		responseFormat.resolution = normalized.resolution;
	}

	const requestBody: Record<string, unknown> = {
		model,
		input: inputParts,
		store: true,
		background: true,
		response_format: responseFormat,
	};
	if (normalized.task && !normalized.previousInteractionId) {
		requestBody.generation_config = { video_config: { task: normalized.task } };
	}
	if (normalized.previousInteractionId) {
		requestBody.previous_interaction_id = normalized.previousInteractionId;
	}

	const createResponse = await withAuth(
		apiKey,
		async key => {
			const resp = await fetchImpl(`${baseUrl}/v1beta/interactions`, {
				method: "POST",
				headers: {
					"x-goog-api-key": key,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(requestBody),
				signal,
			});
			const text = await resp.text().catch(() => "");
			if (!resp.ok) {
				throw new Error(`Gemini video create failed (${resp.status}): ${sanitizeGeminiError(text, key)}`);
			}
			return JSON.parse(text) as GeminiInteractionResponse;
		},
		{ signal },
	);

	const interactionId = typeof createResponse.id === "string" ? createResponse.id : "";
	const initialStatus = (createResponse.status ?? "").toLowerCase();
	const usedVideoInput = Boolean(sourceVideoMedia || extendVideoMedia || referenceVideoMedia.length > 0);
	const size = mapDimensionsString(normalized.aspectRatio, normalized.resolution);
	const durationSeconds = normalized.durationSeconds ?? 10;

	const finishAndSave = async (
		runSignal: AbortSignal | undefined,
	): Promise<{ text: string; details: VideoGenerationDetails }> => {
		const { interaction, video } = await pollGeminiInteraction(
			createResponse,
			interactionId,
			apiKey,
			baseUrl,
			fetchImpl,
			runSignal,
			pollIntervalMs,
			usedVideoInput,
		);
		const saved = await saveGeminiVideoOutput(
			video,
			normalized.outputPath,
			ctx,
			apiKey,
			baseUrl,
			fetchImpl,
			runSignal,
		);
		const finalInteractionId = interaction.id || interactionId;
		const details: VideoGenerationDetails = {
			taskId: finalInteractionId,
			videoId: finalInteractionId,
			status: "completed",
			provider: "gemini",
			model,
			...(finalInteractionId ? { interactionId: finalInteractionId } : {}),
			videoPath: saved.filePath,
			videoUrl: pathToFileURL(saved.filePath).href,
			durationSeconds,
			size,
		};
		return {
			text: formatGeminiVideoResult(details, saved.displayPath),
			details,
		};
	};

	const manager = ctx.asyncJobManager;
	const alreadyCompleted =
		initialStatus === "completed" ||
		initialStatus === "succeeded" ||
		extractVideoFromInteraction(createResponse) !== null;

	if (normalized.wait === true || !manager || alreadyCompleted) {
		const finished = await finishAndSave(signal);
		return {
			content: [{ type: "text", text: finished.text }],
			details: finished.details,
		};
	}

	const label = normalized.prompt.slice(0, 96) + (normalized.prompt.length > 96 ? "…" : "");
	const jobId = manager.register(
		"agnes-video",
		label,
		async ({ jobId: runJobId, signal: runSignal, reportProgress }) => {
			const finished = await finishAndSave(runSignal);
			await reportProgress(finished.text, {
				async: { state: "completed", jobId: runJobId, type: "agnes-video" },
				status: finished.details.status,
				provider: "gemini",
				model,
				...(finished.details.interactionId ? { interactionId: finished.details.interactionId } : {}),
				...(finished.details.videoPath ? { videoPath: finished.details.videoPath } : {}),
				...(finished.details.videoUrl ? { videoUrl: finished.details.videoUrl } : {}),
				durationSeconds: finished.details.durationSeconds,
				size: finished.details.size,
			});
			return finished.text;
		},
		{ ownerId: ctx.agentId },
	);

	return {
		content: [
			{
				type: "text",
				text: `Gemini video generation submitted (interaction ${interactionId || "pending"}); backgrounded as job ${jobId}; result will be delivered automatically.`,
			},
		],
		details: {
			taskId: interactionId,
			videoId: interactionId,
			status: "queued",
			provider: "gemini",
			model,
			...(interactionId ? { interactionId } : {}),
			durationSeconds,
			size,
			async: { state: "running", jobId, type: "agnes-video" },
		},
	};
}

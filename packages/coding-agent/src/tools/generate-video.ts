/**
 * `generate_video` — provider-agnostic video generation tool.
 *
 * Routes requests through `video-providers.ts` so both built-in backends
 * (`agnes`, `agnes-global`) and extension/user-registered custom video
 * providers share one tool name, schema, and transcript card contract.
 * `agnes_video_gen` remains registered as a backwards-compatible alias.
 */
import { type } from "@musepi/musepi-type";
import { untilAborted } from "@musepi/pi-utils";
import { ModelsConfigFile } from "../config/models-config";
import type { CustomTool } from "../extensibility/custom-tools/types";
import { agnesVideoGenTool } from "./agnes-video-gen";
import {
	buildOpenAICompatMediaUrl,
	extractCustomMediaProvidersFromModelsConfig,
	mergeCustomMediaProviders,
	parseCustomMediaProviders,
} from "./image-providers";
import {
	candidateVideoProviders,
	getVideoProvider,
	resolveVideoModel,
	type VideoGenerationDetails,
	type VideoProvider,
	type VideoProviderResolveContext,
} from "./video-providers";

const generateVideoSchema = type({
	prompt: type("string").describe("Text description of the video content"),
	"provider?": type("string").describe(
		"Optional video provider id (built-in: agnes, agnes-global; or any registered custom provider). Defaults to auto-resolution.",
	),
	"model?": type("string").describe("Optional provider-specific video model id"),
	"image?": type("string").describe("Image URL for image-to-video workflows"),
	"mode?": type.enumerated("ti2vid", "keyframes").describe("Generation mode"),
	"height?": type("number").describe("Video height (default 768)"),
	"width?": type("number").describe("Video width (default 1152)"),
	"num_frames?": type("number.integer <= 441").describe("Number of frames (<= 441, 8n+1 for Agnes)"),
	"frame_rate?": type("number >= 1").and("number <= 60").describe("Frame rate (1-60)"),
	"negative_prompt?": type("string").describe("Negative prompt describing content to avoid"),
	"seed?": type("number").describe("Random seed for reproducible results"),
	"num_inference_steps?": type("number").describe("Number of inference steps"),
	"keyframes?": type("string[]").describe("Keyframe image URLs for keyframe animation"),
	"wait?": type("boolean").describe(
		"Wait for generation to finish before returning (default false: submit and deliver as a background job)",
	),
});

export const generateVideoTool: CustomTool<typeof generateVideoSchema, VideoGenerationDetails> = {
	name: "generate_video",
	label: "GenerateVideo",
	strict: false,
	approval: "write",
	description:
		"Generate a video from a text prompt (and optional reference image/keyframes) using the active or requested video generation provider (built-in or extension-registered).",
	parameters: generateVideoSchema,
	async execute(toolCallId, params, onUpdate, ctx, signal) {
		return untilAborted(signal, async () => {
			const sessionId = ctx.sessionManager.getSessionId();
			const fetchImpl = ctx.fetch ?? fetch;
			const resolveCtx: VideoProviderResolveContext = {
				sessionId,
				activeModelProvider: ctx.model?.provider,
				getApiKeyForProvider: (provider, sid) => ctx.modelRegistry.getApiKeyForProvider(provider, sid),
			};

			const configuredOrder = ctx.settings?.get?.("providers.videoOrder") as readonly VideoProvider[] | undefined;
			const configuredModels = ctx.settings?.get?.("providers.videoModels") as
				| Readonly<Record<string, string>>
				| undefined;
			const legacyMedia = parseCustomMediaProviders(ctx.settings?.get?.("providers.customMedia"));
			const modelsConfigMedia = extractCustomMediaProvidersFromModelsConfig(ModelsConfigFile.tryLoad().value);
			const customVideoProviders = mergeCustomMediaProviders(legacyMedia, modelsConfigMedia).filter(entry =>
				entry.kinds.includes("video"),
			);
			const customVideoById = new Map(customVideoProviders.map(entry => [entry.id, entry]));
			const requested = params.provider?.trim() || undefined;
			const baseCandidates = candidateVideoProviders(
				requested,
				ctx.model?.provider,
				configuredOrder && configuredOrder.length > 0 ? configuredOrder : undefined,
			);
			const candidates = [...baseCandidates];
			for (const entry of customVideoProviders) {
				if (!candidates.includes(entry.id as VideoProvider)) candidates.push(entry.id as VideoProvider);
			}

			for (const providerId of candidates) {
				const resolvedModel = resolveVideoModel(providerId, params.model, configuredModels);
				const custom = getVideoProvider(providerId);
				if (custom) {
					const available = custom.isAvailable ? await custom.isAvailable(resolveCtx) : true;
					if (!available) continue;
					const result = await custom.generate(
						{
							prompt: params.prompt,
							image: params.image,
							mode: params.mode,
							width: params.width,
							height: params.height,
							numFrames: params.num_frames,
							frameRate: typeof params.frame_rate === "number" ? params.frame_rate : undefined,
							negativePrompt: params.negative_prompt,
							seed: params.seed,
							numInferenceSteps: params.num_inference_steps,
							keyframes: params.keyframes,
							wait: params.wait,
							model: resolvedModel,
							signal,
							fetchImpl,
						},
						resolveCtx,
					);
					return {
						content: [{ type: "text", text: result.text }],
						details: {
							...result.details,
							taskId: result.details.taskId ?? "",
							videoId: result.details.videoId ?? "",
							provider: result.details.provider ?? providerId,
							...(resolvedModel ? { model: result.details.model ?? resolvedModel } : {}),
						},
					};
				}

				const customConfig = customVideoById.get(providerId);
				if (customConfig) {
					const apiKey = await resolveCtx.getApiKeyForProvider(providerId, sessionId);
					if (!apiKey) continue;
					const modelId = resolvedModel ?? customConfig.models[0] ?? providerId;
					const endpoint = buildOpenAICompatMediaUrl(customConfig.baseUrl, "/videos/generations");
					const body: Record<string, unknown> = {
						model: modelId,
						prompt: params.prompt,
						...(params.image ? { image: params.image } : {}),
						...(params.width && params.height ? { size: `${params.width}x${params.height}` } : {}),
						...(params.negative_prompt ? { negative_prompt: params.negative_prompt } : {}),
						...(typeof params.seed === "number" ? { seed: params.seed } : {}),
					};
					const resp = await fetchImpl(endpoint, {
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							Authorization: `Bearer ${apiKey}`,
						},
						body: JSON.stringify(body),
						signal,
					});
					const json = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
					if (!resp.ok) {
						const errMsg =
							(typeof json?.error === "string"
								? json.error
								: typeof (json?.error as { message?: unknown } | undefined)?.message === "string"
									? String((json?.error as { message: string } | undefined)?.message)
									: undefined) ?? `HTTP ${resp.status}`;
						return {
							content: [{ type: "text", text: `Custom video provider "${providerId}" failed: ${errMsg}` }],
							details: { taskId: "", videoId: "", status: "failed", provider: providerId, model: modelId },
						};
					}
					const extractVideoUrl = (payload: Record<string, unknown> | null): string | undefined => {
						if (!payload) return undefined;
						const firstData =
							Array.isArray(payload.data) && payload.data[0] && typeof payload.data[0] === "object"
								? (payload.data[0] as Record<string, unknown>)
								: null;
						return typeof payload.video_url === "string"
							? payload.video_url
							: typeof payload.videoUrl === "string"
								? payload.videoUrl
								: typeof payload.url === "string"
									? payload.url
									: typeof firstData?.url === "string"
										? firstData.url
										: undefined;
					};
					let videoUrl = extractVideoUrl(json);
					const taskId =
						typeof json?.id === "string" ? json.id : typeof json?.task_id === "string" ? json.task_id : "";
					let finalStatus = videoUrl ? "succeeded" : "submitted";
					let pollError: string | undefined;

					if (!videoUrl && taskId && params.wait) {
						const pollUrl = `${endpoint}/${encodeURIComponent(taskId)}`;
						const maxAttempts = 20;
						for (let attempt = 1; attempt <= maxAttempts; attempt++) {
							await new Promise<void>((resolve, reject) => {
								if (signal?.aborted) {
									reject(signal.reason ?? new Error("Aborted"));
									return;
								}
								const timer = setTimeout(resolve, 3000);
								signal?.addEventListener(
									"abort",
									() => {
										clearTimeout(timer);
										reject(signal.reason ?? new Error("Aborted"));
									},
									{ once: true },
								);
							});
							onUpdate?.({
								content: [
									{
										type: "text",
										text: `Polling ${customConfig.label} task ${taskId} (${attempt}/${maxAttempts})…`,
									},
								],
								details: {
									taskId,
									videoId: taskId,
									status: "running",
									provider: providerId,
									model: modelId,
								},
							});
							const pollResp = await fetchImpl(pollUrl, {
								method: "GET",
								headers: { Authorization: `Bearer ${apiKey}` },
								signal,
							});
							const pollJson = (await pollResp.json().catch(() => null)) as Record<string, unknown> | null;
							if (!pollResp.ok) continue;
							videoUrl = extractVideoUrl(pollJson);
							const rawStatus = typeof pollJson?.status === "string" ? pollJson.status.trim().toLowerCase() : "";
							if (videoUrl || rawStatus === "succeeded" || rawStatus === "completed") {
								finalStatus = videoUrl ? "succeeded" : rawStatus || "succeeded";
								break;
							}
							if (rawStatus === "failed" || rawStatus === "error" || rawStatus === "cancelled") {
								finalStatus = "failed";
								pollError =
									typeof pollJson?.error === "string"
										? pollJson.error
										: typeof (pollJson?.error as { message?: unknown } | undefined)?.message === "string"
											? String((pollJson?.error as { message?: string } | undefined)?.message ?? "")
											: `Task ${rawStatus}`;
								break;
							}
						}
					}
					return {
						content: [
							{
								type: "text",
								text: videoUrl
									? `Generated video (${customConfig.label} · ${modelId}): ${videoUrl}`
									: pollError
										? `Custom video provider "${providerId}" failed: ${pollError}`
										: `Submitted video request to ${customConfig.label} (${modelId})${taskId ? ` (task ${taskId})` : ""}.`,
							},
						],
						details: {
							taskId,
							videoId: taskId,
							status: finalStatus,
							provider: providerId,
							model: modelId,
							...(videoUrl ? { videoUrl } : {}),
						},
					};
				}

				if (providerId === "agnes" || providerId === "agnes-global") {
					const agnesResult = await agnesVideoGenTool.execute(toolCallId, params, onUpdate, ctx, signal);
					const agnesDetails = agnesResult.details;
					return {
						content: agnesResult.content,
						details: {
							taskId: agnesDetails?.taskId ?? "",
							videoId: agnesDetails?.videoId ?? "",
							status: agnesDetails?.status ?? "succeeded",
							...(agnesDetails?.progress !== undefined ? { progress: agnesDetails.progress } : {}),
							...(agnesDetails?.videoUrl ? { videoUrl: agnesDetails.videoUrl } : {}),
							...(agnesDetails?.durationSeconds !== undefined
								? { durationSeconds: agnesDetails.durationSeconds }
								: {}),
							...(agnesDetails?.size ? { size: agnesDetails.size } : {}),
							...(agnesDetails?.async ? { async: agnesDetails.async } : {}),
							provider: providerId as VideoProvider,
							...(resolvedModel ? { model: resolvedModel } : {}),
						},
					};
				}
			}

			return {
				content: [
					{
						type: "text",
						text: requested
							? `Requested video provider "${requested}" is not registered or unavailable.`
							: "No video generation provider is available. Configure AGNES_API_KEY / AGNES_GLOBAL_API_KEY or add a custom video provider in Media Settings.",
					},
				],
				details: { taskId: "", videoId: "", status: "missing_provider" },
			};
		});
	},
};

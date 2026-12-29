/**
 * Video Generation Providers
 *
 * Leaf module mirroring `image-providers.ts`: defines the provider union
 * (built-in ids + open `(string & {})` hole for extension/custom providers),
 * auto-resolution fallback order, settings choices, and a lightweight
 * runtime registry so new built-in or user-defined video backends plug into
 * the generic `generate_video` tool without renaming the tool or changing the
 * transcript card contract.
 */
import type { FetchImpl } from "@musepi/pi-ai";

export type VideoProvider = "agnes" | "agnes-global" | "gemini" | (string & {});

export const AUTO_VIDEO_PROVIDER_ORDER: readonly VideoProvider[] = ["agnes", "agnes-global", "gemini"];

export interface VideoProviderChoice {
	readonly value: VideoProvider;
	readonly label: string;
	readonly description: string;
}

export const VIDEO_PROVIDER_CHOICES: readonly VideoProviderChoice[] = [
	{
		value: "agnes",
		label: "Agnes",
		description: "Requires AGNES_API_KEY",
	},
	{
		value: "agnes-global",
		label: "Agnes (Global)",
		description: "Requires AGNES_GLOBAL_API_KEY",
	},
	{
		value: "gemini",
		label: "Gemini",
		description: "Requires GEMINI_API_KEY (gemini-omni-1.2-flash)",
	},
];

/** Default video model id per provider (single source of truth; user settings override via `providers.videoModels`). */
export const DEFAULT_VIDEO_MODELS: Readonly<Record<string, string>> = {
	agnes: "agnes-video-v2.0",
	"agnes-global": "agnes-video-v2.0",
	gemini: "gemini-omni-1.2-flash",
};

/** Resolve video model id: explicit tool arg > user `providers.videoModels[provider]` > built-in default. */
export function resolveVideoModel(
	provider: VideoProvider,
	requested?: string,
	configuredModels?: Readonly<Record<string, string>>,
): string | undefined {
	const explicit = requested?.trim();
	if (explicit) return explicit;
	const configured = configuredModels?.[provider]?.trim();
	if (configured) return configured;
	return DEFAULT_VIDEO_MODELS[provider];
}

export interface VideoGenerationRequest {
	readonly prompt: string;
	readonly image?: string;
	readonly mode?: "ti2vid" | "keyframes";
	readonly width?: number;
	readonly height?: number;
	readonly numFrames?: number;
	readonly frameRate?: number;
	readonly negativePrompt?: string;
	readonly seed?: number;
	readonly numInferenceSteps?: number;
	readonly keyframes?: readonly string[];
	readonly wait?: boolean;
	readonly model?: string;
	readonly signal?: AbortSignal;
	readonly fetchImpl: FetchImpl;
}

export interface VideoGenerationDetails {
	readonly taskId: string;
	readonly videoId: string;
	readonly status: string;
	readonly provider?: VideoProvider;
	readonly model?: string;
	readonly progress?: number;
	readonly videoUrl?: string;
	readonly videoPath?: string;
	readonly interactionId?: string;
	readonly durationSeconds?: number;
	readonly size?: string;
	readonly async?: {
		readonly state: "running";
		readonly jobId: string;
		readonly type: string;
	};
}

export interface VideoGenerationProviderAdapter {
	readonly id: VideoProvider;
	readonly label: string;
	/** Return true if this adapter currently has credentials / configuration. */
	isAvailable?(ctx: VideoProviderResolveContext): boolean | Promise<boolean>;
	generate(
		request: VideoGenerationRequest,
		ctx: VideoProviderResolveContext,
	): Promise<{
		readonly text: string;
		readonly details: VideoGenerationDetails;
	}>;
}

export interface VideoProviderResolveContext {
	readonly sessionId: string;
	readonly activeModelProvider?: string;
	readonly getApiKeyForProvider: (provider: string, sessionId: string) => Promise<string | undefined>;
}

const registeredVideoProviders = new Map<string, VideoGenerationProviderAdapter>();

/** Register a custom or extension-provided video generation backend. */
export function registerVideoProvider(adapter: VideoGenerationProviderAdapter): () => void {
	registeredVideoProviders.set(adapter.id, adapter);
	return () => {
		if (registeredVideoProviders.get(adapter.id) === adapter) {
			registeredVideoProviders.delete(adapter.id);
		}
	};
}

/** Retrieve a registered video provider adapter by id. */
export function getVideoProvider(id: VideoProvider): VideoGenerationProviderAdapter | undefined {
	return registeredVideoProviders.get(id);
}

/** List all registered video provider adapters. */
export function listVideoProviders(): readonly VideoGenerationProviderAdapter[] {
	return [...registeredVideoProviders.values()];
}

/**
 * Resolve which video provider id should serve a request:
 * 1. explicit `requested` argument when supplied
 * 2. active session model provider if it matches a known/registered provider
 * 3. configured order / default built-in fallback order + registered custom ids
 */
export function candidateVideoProviders(
	requested?: VideoProvider,
	activeModelProvider?: string,
	configuredOrder: readonly VideoProvider[] = AUTO_VIDEO_PROVIDER_ORDER,
): readonly VideoProvider[] {
	if (requested) return [requested];
	const order: VideoProvider[] = [];
	const push = (id: string | undefined): void => {
		if (id && !order.includes(id)) order.push(id);
	};
	const normalizedActiveProvider = activeModelProvider === "google" ? "gemini" : activeModelProvider;
	if (
		normalizedActiveProvider &&
		(AUTO_VIDEO_PROVIDER_ORDER.includes(normalizedActiveProvider) ||
			registeredVideoProviders.has(normalizedActiveProvider))
	) {
		push(normalizedActiveProvider);
	}
	for (const id of configuredOrder) push(id);
	for (const id of registeredVideoProviders.keys()) push(id);
	return order;
}

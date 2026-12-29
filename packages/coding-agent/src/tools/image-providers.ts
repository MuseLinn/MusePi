import type { MediaProviderConfig } from "../extensibility/extensions/types";

/**
 * Image Generation Providers
 *
 * Leaf module (no runtime deps) shared by the image_gen tool, the settings
 * schema, and settings migrations — mirrors `web/search/types.ts` so the
 * provider list, auto order, and settings choices never drift apart.
 */

/** Image generation backends, in settings/tool vocabulary. Builtin ids form
 *  the closed base union; extension-registered provider ids join the same
 *  string space at runtime (an `(string & {})` hole keeps builtin literals
 *  autocompleting while admitting extension ids). */
export type ImageProvider =
	| "agnes"
	| "agnes-global"
	| "antigravity"
	| "gemini"
	| "openai"
	| "openai-codex"
	| "openrouter"
	| "xai"
	| "minimax"
	| "meta"
	| (string & {});

/** Auto-resolution fallback order when no configured entry or session provider matches. */
export const AUTO_IMAGE_PROVIDER_ORDER: readonly ImageProvider[] = [
	"agnes",
	"agnes-global",
	"openai",
	"openai-codex",
	"antigravity",
	"xai",
	"openrouter",
	"gemini",
	"minimax",
	"meta",
];

/** Settings choices for `providers.imageOrder` (labels shared with the retired single-preference enum). */
export const IMAGE_PROVIDER_CHOICES = [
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
		value: "openai",
		label: "OpenAI",
		description: "OPENAI_API_KEY (gpt-image-2) or active GPT model; falls back to a connected Codex subscription",
	},
	{
		value: "openai-codex",
		label: "OpenAI Codex (ChatGPT)",
		description: "Uses a connected Codex / ChatGPT subscription — no OPENAI_API_KEY needed",
	},
	{
		value: "antigravity",
		label: "Antigravity",
		description: "Requires google-antigravity OAuth",
	},
	{
		value: "xai",
		label: "xAI Grok Imagine",
		description: "Requires xAI Grok OAuth or XAI_API_KEY",
	},
	{ value: "gemini", label: "Gemini", description: "Requires GEMINI_API_KEY" },
	{ value: "openrouter", label: "OpenRouter", description: "Requires OPENROUTER_API_KEY" },
	{ value: "minimax", label: "MiniMax", description: "Requires MINIMAX_API_KEY (image-01)" },
	{
		value: "meta",
		label: "Meta Muse Image",
		description: "Requires MODEL_API_KEY or META_API_KEY (muse-image)",
	},
] as const satisfies ReadonlyArray<{ value: ImageProvider; label: string; description: string }>;

export function isImageProviderId(value: unknown): value is ImageProvider {
	return typeof value === "string" && AUTO_IMAGE_PROVIDER_ORDER.includes(value as ImageProvider);
}

/** Default image model id per provider (single source of truth; user settings override via `providers.imageModels`). */
export const DEFAULT_IMAGE_MODELS: Readonly<Record<string, string>> = {
	agnes: "agnes-image-2.1-flash",
	"agnes-global": "agnes-image-2.1-flash",
	antigravity: "gemini-3-pro-image",
	gemini: "gemini-nano-banana-3",
	openai: "gpt-image-2",
	"openai-codex": "gpt-image-2",
	openrouter: "google/gemini-3-pro-image-preview",
	xai: "grok-imagine-image",
	minimax: "image-01",
	meta: "muse-image-1.0",
};

/** Curated image model choices surfaced by `media.providers` for providers with multiple current options. */
export const IMAGE_PROVIDER_MODELS: Readonly<Record<string, readonly string[]>> = {
	gemini: ["gemini-nano-banana-3", "gemini-nano-banana-2.1"],
};

/** Resolve image model id: explicit tool arg > user `providers.imageModels[provider]` > built-in default. */
export function resolveImageModel(
	provider: ImageProvider,
	requested?: string,
	configuredModels?: Readonly<Record<string, string>>,
): string | undefined {
	const explicit = requested?.trim();
	if (explicit) return explicit;
	const configured = configuredModels?.[provider]?.trim();
	if (configured) return configured;
	return DEFAULT_IMAGE_MODELS[provider];
}

/** Video generation backends surfaced by the daemon `media.providers` RPC.
 *  Agnes runs text/keyframes-to-video on the same credentials as its image
 *  models (`agnes_video_gen` tool); the model id mirrors
 *  DEFAULT_VIDEO_MODEL in `tools/agnes-video-gen.ts`. */
export const VIDEO_PROVIDER_CHOICES = [
	{ value: "agnes", label: "Agnes", description: "Requires AGNES_API_KEY", models: ["agnes-video-v2.0"] },
	{
		value: "agnes-global",
		label: "Agnes (Global)",
		description: "Requires AGNES_GLOBAL_API_KEY",
		models: ["agnes-video-v2.0"],
	},
	{
		value: "gemini",
		label: "Gemini",
		description: "Requires GEMINI_API_KEY",
		models: ["gemini-omni-1.2-flash"],
	},
] as const satisfies ReadonlyArray<{ value: string; label: string; description: string; models: readonly string[] }>;

// ============================================================================
// Extension media provider registry
// ============================================================================

/**
 * Runtime registry of media generation providers contributed by extensions
 * (pi.registerMediaProvider). Built-in providers live in the closed union
 * above and never enter this map; ids that shadow a built-in are rejected at
 * registration so the tool's built-in dispatch stays authoritative.
 */
const extensionMediaProviders = new Map<string, { config: MediaProviderConfig; sourceId: string }>();

/** Register an extension media provider. Throws when the id shadows a built-in or an existing registration. */
export function registerExtensionMediaProvider(config: MediaProviderConfig, sourceId: string): void {
	if (isImageProviderId(config.id)) {
		throw new Error(`registerMediaProvider: id "${config.id}" collides with a built-in image provider`);
	}
	if (extensionMediaProviders.has(config.id)) {
		throw new Error(`registerMediaProvider: id "${config.id}" is already registered`);
	}
	extensionMediaProviders.set(config.id, { config, sourceId });
}

/** Remove one extension media provider registration. No-op when unknown. */
export function unregisterExtensionMediaProvider(id: string): void {
	extensionMediaProviders.delete(id);
}

/** Remove every extension media provider registered from one extension source. */
export function clearExtensionMediaProviders(sourceId: string): void {
	for (const [id, registration] of extensionMediaProviders) {
		if (registration.sourceId === sourceId) extensionMediaProviders.delete(id);
	}
}

/** All extension-registered media providers (registration order). */
export function getExtensionMediaProviders(): readonly MediaProviderConfig[] {
	return [...extensionMediaProviders.values()].map(registration => registration.config);
}

/** Look up one extension media provider by id. */
export function getExtensionMediaProvider(id: string): MediaProviderConfig | undefined {
	return extensionMediaProviders.get(id)?.config;
}

// ============================================================================
// User-configured custom media providers (settings: providers.customMedia)
// ============================================================================

export interface CustomMediaProviderEntry {
	id: string;
	label: string;
	kind: "image" | "video";
	kinds: ("image" | "video")[];
	apiStyle: "openai-images" | "openai-videos";
	baseUrl: string;
	models: string[];
}

const BUILTIN_VIDEO_ID_SET = new Set<string>(VIDEO_PROVIDER_CHOICES.map(choice => choice.value));

/** Validate and normalize user-configured custom media providers from settings. */
export function parseCustomMediaProviders(raw: unknown): CustomMediaProviderEntry[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: CustomMediaProviderEntry[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as Record<string, unknown>;
		const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
		if (!id || !/^[a-z0-9][a-z0-9_-]*$/.test(id)) continue;
		if (seen.has(id) || isImageProviderId(id) || BUILTIN_VIDEO_ID_SET.has(id)) continue;
		const parsedKinds: ("image" | "video")[] = [];
		if (Array.isArray(rec.kinds)) {
			for (const entry of rec.kinds) {
				if ((entry === "image" || entry === "video") && !parsedKinds.includes(entry)) {
					parsedKinds.push(entry);
				}
			}
		}
		const fallbackKind: "image" | "video" = rec.kind === "video" ? "video" : "image";
		const kinds: ("image" | "video")[] = parsedKinds.length > 0 ? parsedKinds : [fallbackKind];
		const kind: "image" | "video" = kinds[0];
		const rawBaseUrl = typeof rec.baseUrl === "string" ? rec.baseUrl.trim() : "";
		if (!/^https?:\/\//i.test(rawBaseUrl)) continue;
		const baseUrl = rawBaseUrl.replace(/\/+$/, "");
		const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : id;
		const apiStyle: "openai-images" | "openai-videos" = kind === "video" ? "openai-videos" : "openai-images";
		const models = Array.isArray(rec.models)
			? rec.models
					.filter((m): m is string => typeof m === "string")
					.map(m => m.trim())
					.filter(Boolean)
			: typeof rec.models === "string"
				? rec.models
						.split(",")
						.map(m => m.trim())
						.filter(Boolean)
				: [];
		seen.add(id);
		out.push({ id, label, kind, kinds, apiStyle, baseUrl, models });
	}
	return out;
}

/** Normalize an OpenAI-compatible base URL and append the endpoint path without duplicating `/v1`. */
export function buildOpenAICompatMediaUrl(
	baseUrl: string,
	path: "/images/generations" | "/videos/generations",
): string {
	const trimmed = baseUrl.trim().replace(/\/+$/, "");
	if (/\/v1$/i.test(trimmed)) return `${trimmed}${path}`;
	return `${trimmed}/v1${path}`;
}

/**
 * Extract image/video media provider entries from a loaded `models.yml` object.
 *
 * A provider qualifies when it has a valid http(s) `baseUrl` and at least one
 * model whose `kind` is `"image"` / `"video"` or whose `api` (model- or
 * provider-level) is `"openai-images"` / `"openai-videos"`.
 */
export function extractCustomMediaProvidersFromModelsConfig(config: unknown): CustomMediaProviderEntry[] {
	if (!config || typeof config !== "object" || Array.isArray(config)) return [];
	const providers = (config as { providers?: unknown }).providers;
	if (!providers || typeof providers !== "object" || Array.isArray(providers)) return [];
	const out: CustomMediaProviderEntry[] = [];
	for (const [rawId, rawProvider] of Object.entries(providers as Record<string, unknown>)) {
		if (!rawProvider || typeof rawProvider !== "object" || Array.isArray(rawProvider)) continue;
		const id = rawId.trim().toLowerCase();
		if (!id || !/^[a-z0-9][a-z0-9_-]*$/.test(id)) continue;
		if (isImageProviderId(id) || BUILTIN_VIDEO_ID_SET.has(id)) continue;
		const provider = rawProvider as {
			label?: unknown;
			baseUrl?: unknown;
			api?: unknown;
			models?: unknown;
		};
		const rawBaseUrl = typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "";
		if (!/^https?:\/\//i.test(rawBaseUrl)) continue;
		const baseUrl = rawBaseUrl.replace(/\/+$/, "");
		const providerApi = typeof provider.api === "string" ? provider.api : undefined;
		const rawModels = Array.isArray(provider.models) ? provider.models : [];
		const kinds: ("image" | "video")[] = [];
		const models: string[] = [];
		for (const rawModel of rawModels) {
			if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) continue;
			const model = rawModel as { id?: unknown; kind?: unknown; api?: unknown; baseUrl?: unknown };
			const modelId = typeof model.id === "string" ? model.id.trim() : "";
			if (!modelId) continue;
			const api = typeof model.api === "string" ? model.api : providerApi;
			const kind: "image" | "video" | undefined =
				model.kind === "image" || api === "openai-images"
					? "image"
					: model.kind === "video" || api === "openai-videos"
						? "video"
						: undefined;
			if (!kind) continue;
			if (!kinds.includes(kind)) kinds.push(kind);
			if (!models.includes(modelId)) models.push(modelId);
		}
		if (kinds.length === 0) continue;
		const label = typeof provider.label === "string" && provider.label.trim() ? provider.label.trim() : id;
		const kind = kinds[0]!;
		const apiStyle: "openai-images" | "openai-videos" = kind === "video" ? "openai-videos" : "openai-images";
		out.push({ id, label, kind, kinds, apiStyle, baseUrl, models });
	}
	return out;
}

/**
 * Merge legacy `providers.customMedia` entries with entries derived from `models.yml`.
 * Legacy entries win on id collision so existing settings remain strictly backward-compatible.
 */
export function mergeCustomMediaProviders(
	legacy: readonly CustomMediaProviderEntry[],
	fromModelsConfig: readonly CustomMediaProviderEntry[],
): CustomMediaProviderEntry[] {
	const byId = new Map<string, CustomMediaProviderEntry>();
	for (const entry of legacy) {
		byId.set(entry.id, entry);
	}
	for (const entry of fromModelsConfig) {
		const existing = byId.get(entry.id);
		if (!existing) {
			byId.set(entry.id, entry);
			continue;
		}
		// Keep legacy baseUrl/label, but union any newly declared kinds/models from models.yml.
		const mergedKinds = [...existing.kinds];
		for (const k of entry.kinds) {
			if (!mergedKinds.includes(k)) mergedKinds.push(k);
		}
		const mergedModels = [...existing.models];
		for (const m of entry.models) {
			if (!mergedModels.includes(m)) mergedModels.push(m);
		}
		byId.set(entry.id, {
			...existing,
			kinds: mergedKinds,
			models: mergedModels,
		});
	}
	return [...byId.values()];
}

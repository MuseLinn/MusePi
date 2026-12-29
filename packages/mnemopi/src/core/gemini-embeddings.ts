/**
 * Native Gemini Embedding API client (`gemini-embedding-2` and `gemini-embedding-001`).
 *
 * Calls `/v1beta/models/{model}:batchEmbedContents` directly with zero
 * `@google/genai` SDK startup cost. All credentials travel via `x-goog-api-key`
 * headers — never in URL query parameters.
 *
 * Model-specific conventions:
 * - `gemini-embedding-2`: encodes retrieval role inside the text string
 *   (`task: search result | query: ...` / `title: none | text: ...`), sends one
 *   independent `EmbedContentRequest` per input text (never packs multiple texts
 *   into one `content.parts` array, which would aggregate them into one vector),
 *   and returns already unit-normalized vectors at requested MRL dimensions.
 * - `gemini-embedding-001`: passes `taskType` (`RETRIEVAL_QUERY` /
 *   `RETRIEVAL_DOCUMENT`) and requires L2 normalization when requesting
 *   dimensions below 3,072.
 */
import { type ApiKey, type FetchImpl, withAuth } from "@musepi/pi-ai";
import { ProviderHttpError } from "@musepi/pi-ai/error";
import { extractHttpStatusFromError, fetchWithRetry, logger } from "@musepi/pi-utils";

export const DEFAULT_GEMINI_EMBEDDING_BASE_URL = "https://generativelanguage.googleapis.com";
export const GEMINI_EMBEDDING_BATCH_LIMIT = 100;
export const GEMINI_FULL_DIMENSION = 3072;
export const GEMINI_DEFAULT_DIMENSION = 1536;

const GEMINI_EMBEDDING_MODEL_RE = /^(?:google\/)?gemini-embedding-[0-9a-z.-]+$/i;
const GEMINI_EMBEDDING_V2_RE = /^gemini-embedding-2(?:\b|-|$)/i;
const VERSION_SEGMENT_RE = /\/v\d+(?:beta\d*)?$/i;

export type GeminiEmbeddingKind = "document" | "query";

/** True for current Gemini embedding models (`gemini-embedding-2`, `gemini-embedding-001`). */
export function isGeminiEmbeddingModel(model: string): boolean {
	return GEMINI_EMBEDDING_MODEL_RE.test(model.trim());
}

/** Strip optional `google/` or `models/` namespace prefixes. */
export function bareGeminiEmbeddingModel(model: string): string {
	return model
		.trim()
		.replace(/^models\//i, "")
		.replace(/^google\//i, "");
}

export function isGeminiEmbeddingV2(model: string): boolean {
	return GEMINI_EMBEDDING_V2_RE.test(bareGeminiEmbeddingModel(model));
}

/** Normalize a Gemini API host URL without trailing slashes or `/v1`/`/v1beta`. */
export function normalizeGeminiEmbeddingBaseUrl(rawUrl: string | undefined): string {
	const trimmed = rawUrl?.trim() ?? "";
	const host = trimmed || DEFAULT_GEMINI_EMBEDDING_BASE_URL;
	return host.replace(/\/+$/, "").replace(VERSION_SEGMENT_RE, "");
}

/** L2-normalize a vector into a `Float32Array` (no-op on zero vectors). */
export function l2Normalize(values: readonly number[]): Float32Array {
	let sumSq = 0;
	for (let i = 0; i < values.length; i++) {
		const v = values[i] ?? 0;
		sumSq += v * v;
	}
	const out = new Float32Array(values.length);
	if (sumSq === 0) return out;
	const invNorm = 1 / Math.sqrt(sumSq);
	for (let i = 0; i < values.length; i++) {
		out[i] = (values[i] ?? 0) * invNorm;
	}
	return out;
}

/** Apply the documented `gemini-embedding-2` text retrieval framing. */
export function formatGeminiEmbeddingV2Text(text: string, kind: GeminiEmbeddingKind): string {
	return kind === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

/**
 * Build one independent `EmbedContentRequest` per text for `:batchEmbedContents`.
 */
export function buildGeminiBatchEmbedRequests(opts: {
	readonly model: string;
	readonly texts: readonly string[];
	readonly kind: GeminiEmbeddingKind;
	readonly outputDimensionality?: number;
}): Array<Record<string, unknown>> {
	const bare = bareGeminiEmbeddingModel(opts.model);
	const isV2 = isGeminiEmbeddingV2(bare);
	const modelPath = `models/${bare}`;
	const includeDim = typeof opts.outputDimensionality === "number" && opts.outputDimensionality > 0;

	return opts.texts.map(text => {
		if (isV2) {
			return {
				model: modelPath,
				content: { parts: [{ text: formatGeminiEmbeddingV2Text(text, opts.kind) }] },
				...(includeDim ? { outputDimensionality: opts.outputDimensionality } : {}),
			};
		}
		return {
			model: modelPath,
			content: { parts: [{ text }] },
			taskType: opts.kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
			...(includeDim ? { outputDimensionality: opts.outputDimensionality } : {}),
		};
	});
}

/**
 * Embed one or more texts via Gemini `:batchEmbedContents`, chunking by 100
 * items per request. Returns `null` on transport or API failures so callers
 * degrade gracefully just like `embedApi()`.
 */
export async function embedViaGeminiApi(opts: {
	readonly model: string;
	readonly texts: readonly string[];
	readonly kind: GeminiEmbeddingKind;
	readonly outputDimensionality?: number;
	readonly apiKey: ApiKey;
	readonly baseUrl?: string;
	readonly fetchImpl?: FetchImpl;
}): Promise<Float32Array[] | null> {
	if (opts.texts.length === 0) return [];
	const bare = bareGeminiEmbeddingModel(opts.model);
	const isV2 = isGeminiEmbeddingV2(bare);
	const needsNormalize =
		!isV2 && typeof opts.outputDimensionality === "number" && opts.outputDimensionality < GEMINI_FULL_DIMENSION;
	const host = normalizeGeminiEmbeddingBaseUrl(opts.baseUrl);
	const endpoint = `${host}/v1beta/models/${encodeURIComponent(bare)}:batchEmbedContents`;

	const results: Float32Array[] = [];
	try {
		for (let offset = 0; offset < opts.texts.length; offset += GEMINI_EMBEDDING_BATCH_LIMIT) {
			const chunk = opts.texts.slice(offset, offset + GEMINI_EMBEDDING_BATCH_LIMIT);
			const body = JSON.stringify({
				requests: buildGeminiBatchEmbedRequests({
					model: bare,
					texts: chunk,
					kind: opts.kind,
					outputDimensionality: opts.outputDimensionality,
				}),
			});

			const response = await withAuth(opts.apiKey, async key => {
				const headers: Record<string, string> = {
					"Content-Type": "application/json",
				};
				if (key !== "") {
					headers["x-goog-api-key"] = key;
				}
				const init: RequestInit = {
					method: "POST",
					headers,
					body,
					signal: AbortSignal.timeout(30_000),
				};
				const res = opts.fetchImpl
					? await opts.fetchImpl(endpoint, init)
					: await fetchWithRetry(endpoint, {
							...init,
							maxAttempts: 3,
							defaultDelayMs: attempt => 2 ** attempt * 1000,
						});
				if (res.status === 401) {
					throw new ProviderHttpError("mnemopi gemini embedding request unauthorized (401)", 401, {
						headers: res.headers,
					});
				}
				return res;
			});

			if (!response.ok) {
				return null;
			}
			const data = (await response.json()) as { embeddings?: Array<{ values?: number[] }> };
			const embeddings = data.embeddings;
			if (!Array.isArray(embeddings) || embeddings.length !== chunk.length) {
				return null;
			}
			for (const entry of embeddings) {
				if (!Array.isArray(entry.values)) return null;
				results.push(needsNormalize ? l2Normalize(entry.values) : new Float32Array(entry.values));
			}
		}
		return results;
	} catch (error) {
		logger.debug("mnemopi gemini embedding request failed", { status: extractHttpStatusFromError(error) });
		return null;
	}
}

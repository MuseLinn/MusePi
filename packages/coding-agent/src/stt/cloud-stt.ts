/**
 * Cloud speech-to-text client (zero external dependencies).
 *
 * Supports:
 * - OpenAI-compatible gateways (`{baseUrl}/audio/transcriptions` via
 *   multipart/form-data: OpenAI, Groq, SiliconFlow, etc.)
 * - Gemini Transcribe 1 (`gemini-transcribe-1` / `gemini-3.5-transcribe` over
 *   `/v1beta/interactions` with `x-goog-api-key` auth, 93-language auto-detect,
 *   and up to 1,000 `custom_vocabulary` terms from `stt.wordReplacements`).
 */

import { normalizeChineseScript } from "./zh-hans";

export const DEFAULT_CLOUD_STT_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_CLOUD_STT_MODEL = "gpt-4o-mini-transcribe";
export const DEFAULT_GEMINI_STT_BASE_URL = "https://generativelanguage.googleapis.com";
export const DEFAULT_GEMINI_STT_MODEL = "gemini-transcribe-1";
export const MAX_GEMINI_CUSTOM_VOCABULARY = 1_000;
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";
const DEFAULT_TIMEOUT_MS = 25_000;
const GEMINI_VERSION_SEGMENT_RE = /\/v\d+(?:beta\d*)?$/i;

const BCP47_SHORTCUTS: Readonly<Record<string, string>> = {
	zh: "zh-CN",
	en: "en-US",
	ja: "ja-JP",
	ko: "ko-KR",
	fr: "fr-FR",
	de: "de-DE",
	es: "es-ES",
};

export interface CloudSttConfig {
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	language?: string;
	prompt?: string;
	customVocabulary?: readonly string[];
	mode?: "smart" | "verbatim";
	timeoutMs?: number;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export function isGeminiSttTarget(baseUrl?: string, model?: string): boolean {
	const lowerModel = (model ?? "").trim().toLowerCase();
	if (lowerModel.startsWith("gemini-transcribe") || lowerModel.startsWith("gemini-3.5-transcribe")) {
		return true;
	}
	return (baseUrl ?? "").toLowerCase().includes("generativelanguage.googleapis.com");
}

export function normalizeGeminiSttBaseUrl(baseUrl?: string): string {
	const raw = (baseUrl ?? "").trim() || process.env.GOOGLE_GEMINI_BASE_URL?.trim() || DEFAULT_GEMINI_STT_BASE_URL;
	return raw.replace(/\/+$/, "").replace(GEMINI_VERSION_SEGMENT_RE, "");
}

export function normalizeGeminiBcp47Language(language?: string): string | undefined {
	const raw = (language ?? "").trim();
	if (!raw || raw.toLowerCase() === "auto") return undefined;
	return BCP47_SHORTCUTS[raw.toLowerCase()] ?? raw;
}

function redactKey(text: string, apiKey: string): string {
	if (!text) return "";
	let out = apiKey && apiKey.length >= 6 ? text.replaceAll(apiKey, "[REDACTED]") : text;
	out = out.replace(/AIza[0-9A-Za-z_-]{30,}/g, "[REDACTED]");
	out = out.replace(/AQ\.[0-9A-Za-z_-]{20,}/g, "[REDACTED]");
	return out;
}

/** Encode mono Float32 samples ([-1, 1]) into a standard 16-bit PCM WAV buffer. */
export function encodeMonoWav16(samples: Float32Array, sampleRate = 16_000): Uint8Array {
	const dataBytes = samples.length * 2;
	const buffer = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buffer);

	const writeAscii = (offset: number, text: string): void => {
		for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
	};

	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true); // PCM subchunk size
	view.setUint16(20, 1, true); // AudioFormat = PCM
	view.setUint16(22, 1, true); // NumChannels = 1
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true); // ByteRate = sampleRate * channels * 2
	view.setUint16(32, 2, true); // BlockAlign
	view.setUint16(34, 16, true); // BitsPerSample
	writeAscii(36, "data");
	view.setUint32(40, dataBytes, true);

	let offset = 44;
	for (let i = 0; i < samples.length; i += 1) {
		const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
		const pcm = clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767);
		view.setInt16(offset, pcm, true);
		offset += 2;
	}
	return new Uint8Array(buffer);
}

/**
 * Extract target vocabulary terms from `stt.wordReplacements` (`heard => target`)
 * and combine them with an explicit `stt.cloudPrompt` so cloud ASR gets domain
 * biasing without requiring users to maintain two separate term lists.
 */
export function buildCloudSttPrompt(explicitPrompt?: string, wordReplacements?: string): string | undefined {
	const parts: string[] = [];
	const base = (explicitPrompt ?? "").trim();
	if (base) parts.push(base);

	if (wordReplacements) {
		const terms = new Set<string>();
		for (const rawLine of wordReplacements.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;
			const sep = line.search(/=>|->|→/);
			if (sep < 0) continue;
			const sepLen = line.startsWith("=>", sep) || line.startsWith("->", sep) ? 2 : 1;
			const to = line.slice(sep + sepLen).trim();
			if (to) terms.add(to);
		}
		if (terms.size > 0) parts.push([...terms].slice(0, 40).join(", "));
	}

	const joined = parts.join("\n").trim();
	return joined || undefined;
}

/**
 * Collect deduplicated vocabulary terms from `stt.cloudPrompt` and
 * `stt.wordReplacements` (`heard => target`) for Gemini Transcribe 1
 * `custom_vocabulary` (capped at 1,000 terms).
 */
export function buildCloudSttVocabulary(
	explicitPrompt?: string,
	wordReplacements?: string,
	limit = MAX_GEMINI_CUSTOM_VOCABULARY,
): string[] {
	const terms = new Set<string>();
	const addTerm = (raw: string): void => {
		const trimmed = raw.trim();
		if (trimmed && terms.size < limit) terms.add(trimmed);
	};

	const base = (explicitPrompt ?? "").trim();
	if (base) {
		for (const part of base.split(/[\r\n,;，、；]+/)) {
			addTerm(part);
		}
	}

	if (wordReplacements) {
		for (const rawLine of wordReplacements.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;
			const sep = line.search(/=>|->|→/);
			if (sep < 0) continue;
			const sepLen = line.startsWith("=>", sep) || line.startsWith("->", sep) ? 2 : 1;
			addTerm(line.slice(sep + sepLen));
		}
	}

	return [...terms];
}

export function resolveCloudSttEndpoint(baseUrl?: string, model?: string): string {
	if (isGeminiSttTarget(baseUrl, model)) {
		return `${normalizeGeminiSttBaseUrl(baseUrl)}/v1beta/interactions`;
	}
	const raw = (baseUrl ?? "").trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_CLOUD_STT_BASE_URL;
	const trimmed = raw.replace(/\/+$/, "");
	if (/\/audio\/transcriptions$/i.test(trimmed)) return trimmed;
	return `${trimmed}/audio/transcriptions`;
}

export type CloudSttEnvKeySource =
	| "OPENAI_API_KEY"
	| "GROQ_API_KEY"
	| "SILICONFLOW_API_KEY"
	| "GEMINI_API_KEY"
	| "GOOGLE_API_KEY";

export function detectCloudSttEnvKey(baseUrl?: string, model?: string): CloudSttEnvKeySource | null {
	if (isGeminiSttTarget(baseUrl, model)) {
		if (process.env.GEMINI_API_KEY?.trim()) return "GEMINI_API_KEY";
		if (process.env.GOOGLE_API_KEY?.trim()) return "GOOGLE_API_KEY";
		return null;
	}
	const lowerUrl = (baseUrl ?? "").toLowerCase();
	if (lowerUrl.includes("groq.com") && process.env.GROQ_API_KEY?.trim()) return "GROQ_API_KEY";
	if (lowerUrl.includes("siliconflow") && process.env.SILICONFLOW_API_KEY?.trim()) return "SILICONFLOW_API_KEY";
	if (process.env.OPENAI_API_KEY?.trim()) return "OPENAI_API_KEY";
	if (process.env.GROQ_API_KEY?.trim()) return "GROQ_API_KEY";
	if (process.env.SILICONFLOW_API_KEY?.trim()) return "SILICONFLOW_API_KEY";
	return null;
}

export function resolveCloudSttApiKey(explicitKey?: string, baseUrl?: string, model?: string): string {
	const direct = (explicitKey ?? "").trim();
	if (direct) return direct;
	const source = detectCloudSttEnvKey(baseUrl, model);
	return source ? (process.env[source]?.trim() ?? "") : "";
}

export interface CloudSttTestResult {
	ok: boolean;
	latencyMs: number;
	endpoint: string;
	envKeySource: CloudSttEnvKeySource | null;
	message?: string;
}

/**
 * Lightweight connectivity + auth check against an OpenAI-compatible gateway.
 * Probes `{baseUrl}/models` with Bearer auth so no billable audio request is
 * required; gateways that omit `/models` (404/405) are still treated as
 * reachable as long as auth isn't rejected (401/403).
 */
export async function testCloudSttConnection(config: CloudSttConfig = {}): Promise<CloudSttTestResult> {
	const isGemini = isGeminiSttTarget(config.baseUrl, config.model);
	const endpoint = resolveCloudSttEndpoint(config.baseUrl, config.model);
	const envKeySource = detectCloudSttEnvKey(config.baseUrl, config.model);
	const apiKey = resolveCloudSttApiKey(config.apiKey, config.baseUrl, config.model);
	if (!apiKey) {
		return {
			ok: false,
			latencyMs: 0,
			endpoint,
			envKeySource,
			message: isGemini
				? "未配置 API Key，且未检测到 GEMINI_API_KEY / GOOGLE_API_KEY"
				: "未配置 API Key，且未检测到 OPENAI_API_KEY / GROQ_API_KEY / SILICONFLOW_API_KEY",
		};
	}

	const probeUrl = isGemini
		? `${normalizeGeminiSttBaseUrl(config.baseUrl)}/v1beta/models/${encodeURIComponent((config.model ?? "").trim() || DEFAULT_GEMINI_STT_MODEL)}`
		: endpoint.replace(/\/audio\/transcriptions$/i, "/models");
	const probeHeaders: Record<string, string> = isGemini
		? { "x-goog-api-key": apiKey }
		: { Authorization: `Bearer ${apiKey}` };
	const controller = new AbortController();
	const timeoutMs = config.timeoutMs ?? 8_000;
	const timer = setTimeout(() => controller.abort(new Error(`连接超时（${timeoutMs}ms）`)), timeoutMs);
	const startedAt = Date.now();
	try {
		const fetchFn = config.fetchImpl ?? fetch;
		const response = await fetchFn(probeUrl, {
			method: "GET",
			headers: probeHeaders,
			signal: controller.signal,
		});
		const latencyMs = Math.max(1, Date.now() - startedAt);
		if (response.status === 401 || response.status === 403) {
			return {
				ok: false,
				latencyMs,
				endpoint,
				envKeySource,
				message: `鉴权失败（HTTP ${response.status}），请检查 API Key`,
			};
		}
		if (response.ok || (!isGemini && (response.status === 404 || response.status === 405))) {
			return { ok: true, latencyMs, endpoint, envKeySource };
		}
		const detail = redactKey(await response.text().catch(() => ""), apiKey);
		return {
			ok: false,
			latencyMs,
			endpoint,
			envKeySource,
			message: `网关返回 HTTP ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`,
		};
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			latencyMs: Math.max(1, Date.now() - startedAt),
			endpoint,
			envKeySource,
			message: redactKey(msg, apiKey),
		};
	} finally {
		clearTimeout(timer);
	}
}

function extractGeminiTranscriptText(payload: unknown): string {
	if (!payload || typeof payload !== "object") return "";
	const steps = (payload as { steps?: unknown }).steps;
	if (!Array.isArray(steps)) return "";
	const parts: string[] = [];
	for (const rawStep of steps) {
		if (!rawStep || typeof rawStep !== "object") continue;
		const step = rawStep as Record<string, unknown>;
		const nested = step.step && typeof step.step === "object" ? (step.step as Record<string, unknown>) : null;
		const stepType = typeof step.type === "string" ? step.type : typeof nested?.type === "string" ? nested.type : "";
		if (stepType !== "model_output") continue;
		const content = step.content;
		if (!Array.isArray(content)) continue;
		for (const rawItem of content) {
			if (!rawItem || typeof rawItem !== "object") continue;
			const item = rawItem as Record<string, unknown>;
			if (item.type === "text" && typeof item.text === "string" && item.text.length > 0) {
				parts.push(item.text);
			}
		}
	}
	return parts.join(" ").trim();
}

async function transcribeGeminiCloudAudio(audio: Float32Array, config: CloudSttConfig): Promise<string> {
	const endpoint = resolveCloudSttEndpoint(config.baseUrl, config.model);
	const apiKey = resolveCloudSttApiKey(config.apiKey, config.baseUrl, config.model);
	if (!apiKey) {
		throw new Error("Gemini STT API key is not configured (set stt.cloudApiKey, GEMINI_API_KEY, or GOOGLE_API_KEY)");
	}

	const model = (config.model ?? "").trim() || DEFAULT_GEMINI_STT_MODEL;
	const wav = encodeMonoWav16(audio, 16_000);
	const b64 = Buffer.from(wav).toString("base64");
	const lang = (config.language ?? "").trim();
	const bcp47 = normalizeGeminiBcp47Language(lang);
	const vocab = config.customVocabulary
		? [...new Set(config.customVocabulary.map(t => t.trim()).filter(Boolean))].slice(0, MAX_GEMINI_CUSTOM_VOCABULARY)
		: buildCloudSttVocabulary(config.prompt);

	const transcriptionConfig: Record<string, unknown> = {
		mode: config.mode ?? "smart",
	};
	if (vocab.length > 0) transcriptionConfig.custom_vocabulary = vocab;
	if (bcp47) transcriptionConfig.language_codes = [bcp47];

	const controller = new AbortController();
	const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const timer = setTimeout(() => controller.abort(new Error(`Gemini STT timed out after ${timeoutMs}ms`)), timeoutMs);
	const onExternalAbort = (): void => controller.abort(config.signal?.reason);
	if (config.signal) {
		if (config.signal.aborted) controller.abort(config.signal.reason);
		else config.signal.addEventListener("abort", onExternalAbort, { once: true });
	}

	try {
		const fetchFn = config.fetchImpl ?? fetch;
		const response = await fetchFn(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-goog-api-key": apiKey,
				"Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
			},
			body: JSON.stringify({
				model,
				input: [{ type: "audio", data: b64, mime_type: "audio/wav" }],
				generation_config: { transcription_config: transcriptionConfig },
			}),
			signal: controller.signal,
		});
		if (!response.ok) {
			const detail = redactKey(await response.text().catch(() => ""), apiKey);
			throw new Error(`Gemini STT HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
		}
		const payload = await response.json().catch(() => null);
		const rawText = extractGeminiTranscriptText(payload);
		return normalizeChineseScript(rawText, lang || undefined);
	} finally {
		clearTimeout(timer);
		config.signal?.removeEventListener("abort", onExternalAbort);
	}
}

export async function transcribeCloudAudio(audio: Float32Array, config: CloudSttConfig = {}): Promise<string> {
	if (audio.length === 0) return "";
	if (isGeminiSttTarget(config.baseUrl, config.model)) {
		return transcribeGeminiCloudAudio(audio, config);
	}
	const endpoint = resolveCloudSttEndpoint(config.baseUrl, config.model);
	const apiKey = resolveCloudSttApiKey(config.apiKey, config.baseUrl, config.model);
	if (!apiKey) {
		throw new Error("Cloud STT API key is not configured (set stt.cloudApiKey or OPENAI_API_KEY)");
	}

	const model = (config.model ?? "").trim() || DEFAULT_CLOUD_STT_MODEL;
	const wav = encodeMonoWav16(audio, 16_000);
	const form = new FormData();
	form.append("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
	form.append("model", model);
	form.append("response_format", "json");
	const lang = (config.language ?? "").trim();
	if (lang && lang.toLowerCase() !== "auto") {
		form.append("language", lang.split("-")[0]!.toLowerCase());
	}
	const prompt = (config.prompt ?? "").trim();
	if (prompt) form.append("prompt", prompt);

	const controller = new AbortController();
	const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const timer = setTimeout(() => controller.abort(new Error(`Cloud STT timed out after ${timeoutMs}ms`)), timeoutMs);
	const onExternalAbort = (): void => controller.abort(config.signal?.reason);
	if (config.signal) {
		if (config.signal.aborted) controller.abort(config.signal.reason);
		else config.signal.addEventListener("abort", onExternalAbort, { once: true });
	}

	try {
		const fetchFn = config.fetchImpl ?? fetch;
		const response = await fetchFn(endpoint, {
			method: "POST",
			headers: { Authorization: `Bearer ${apiKey}` },
			body: form,
			signal: controller.signal,
		});
		if (!response.ok) {
			const detail = await response.text().catch(() => "");
			throw new Error(`Cloud STT HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
		}
		const contentType = response.headers.get("content-type") ?? "";
		let rawText = "";
		if (contentType.includes("application/json")) {
			const data = (await response.json()) as { text?: unknown };
			rawText = typeof data?.text === "string" ? data.text : "";
		} else {
			rawText = await response.text();
		}
		return normalizeChineseScript(rawText.trim(), lang || undefined);
	} finally {
		clearTimeout(timer);
		config.signal?.removeEventListener("abort", onExternalAbort);
	}
}

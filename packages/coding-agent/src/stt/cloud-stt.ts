/**
 * OpenAI-compatible cloud speech-to-text client (zero external dependencies).
 *
 * Encodes 16 kHz mono Float32 PCM into a standard 16-bit PCM WAV buffer and
 * posts it to `{baseUrl}/audio/transcriptions` via multipart/form-data. Works
 * with OpenAI (`gpt-4o-mini-transcribe`, `gpt-4o-transcribe`, `whisper-1`),
 * Groq (`whisper-large-v3-turbo`), SiliconFlow, and any OpenAI-compatible
 * transcription gateway.
 */

import { normalizeChineseScript } from "./zh-hans";

export const DEFAULT_CLOUD_STT_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_CLOUD_STT_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_TIMEOUT_MS = 25_000;

export interface CloudSttConfig {
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	language?: string;
	prompt?: string;
	timeoutMs?: number;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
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

export function resolveCloudSttEndpoint(baseUrl?: string): string {
	const raw = (baseUrl ?? "").trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_CLOUD_STT_BASE_URL;
	const trimmed = raw.replace(/\/+$/, "");
	if (/\/audio\/transcriptions$/i.test(trimmed)) return trimmed;
	return `${trimmed}/audio/transcriptions`;
}

export type CloudSttEnvKeySource = "OPENAI_API_KEY" | "GROQ_API_KEY" | "SILICONFLOW_API_KEY";

export function detectCloudSttEnvKey(baseUrl?: string): CloudSttEnvKeySource | null {
	const lowerUrl = (baseUrl ?? "").toLowerCase();
	if (lowerUrl.includes("groq.com") && process.env.GROQ_API_KEY?.trim()) return "GROQ_API_KEY";
	if (lowerUrl.includes("siliconflow") && process.env.SILICONFLOW_API_KEY?.trim()) return "SILICONFLOW_API_KEY";
	if (process.env.OPENAI_API_KEY?.trim()) return "OPENAI_API_KEY";
	if (process.env.GROQ_API_KEY?.trim()) return "GROQ_API_KEY";
	if (process.env.SILICONFLOW_API_KEY?.trim()) return "SILICONFLOW_API_KEY";
	return null;
}

export function resolveCloudSttApiKey(explicitKey?: string, baseUrl?: string): string {
	const direct = (explicitKey ?? "").trim();
	if (direct) return direct;
	const source = detectCloudSttEnvKey(baseUrl);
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
	const endpoint = resolveCloudSttEndpoint(config.baseUrl);
	const envKeySource = detectCloudSttEnvKey(endpoint);
	const apiKey = resolveCloudSttApiKey(config.apiKey, endpoint);
	if (!apiKey) {
		return {
			ok: false,
			latencyMs: 0,
			endpoint,
			envKeySource,
			message: "未配置 API Key，且未检测到 OPENAI_API_KEY / GROQ_API_KEY / SILICONFLOW_API_KEY",
		};
	}

	const modelsUrl = endpoint.replace(/\/audio\/transcriptions$/i, "/models");
	const controller = new AbortController();
	const timeoutMs = config.timeoutMs ?? 8_000;
	const timer = setTimeout(() => controller.abort(new Error(`连接超时（${timeoutMs}ms）`)), timeoutMs);
	const startedAt = Date.now();
	try {
		const fetchFn = config.fetchImpl ?? fetch;
		const response = await fetchFn(modelsUrl, {
			method: "GET",
			headers: { Authorization: `Bearer ${apiKey}` },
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
		if (response.ok || response.status === 404 || response.status === 405) {
			return { ok: true, latencyMs, endpoint, envKeySource };
		}
		const detail = await response.text().catch(() => "");
		return {
			ok: false,
			latencyMs,
			endpoint,
			envKeySource,
			message: `网关返回 HTTP ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`,
		};
	} catch (error) {
		return {
			ok: false,
			latencyMs: Math.max(1, Date.now() - startedAt),
			endpoint,
			envKeySource,
			message: error instanceof Error ? error.message : String(error),
		};
	} finally {
		clearTimeout(timer);
	}
}

export async function transcribeCloudAudio(audio: Float32Array, config: CloudSttConfig = {}): Promise<string> {
	if (audio.length === 0) return "";
	const endpoint = resolveCloudSttEndpoint(config.baseUrl);
	const apiKey = resolveCloudSttApiKey(config.apiKey, endpoint);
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

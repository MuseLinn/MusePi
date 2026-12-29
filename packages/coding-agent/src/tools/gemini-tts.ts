/**
 * Gemini 3.8 Flash TTS backend (`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`).
 *
 * Calls the Gemini Interactions API (`/v1beta/interactions`) directly over
 * `fetchImpl` with zero `@google/genai` SDK startup cost. Supports expressive
 * single-speaker synthesis with `speech_metadata.style` annotations, inline
 * vocal tags (e.g. `<short pause>`, `<laugh>`), multi-speaker dialogue turns,
 * and native RIFF WAV (`audio/wav`) output on unary requests.
 */
import { type ApiKey, type FetchImpl, withAuth } from "@musepi/pi-ai";
import { ProviderHttpError } from "@musepi/pi-ai/error";
import { GEMINI_INTERACTIONS_API_REVISION } from "./gemini-image-gen";
import { resolveGeminiApiBaseUrl, sanitizeGeminiError } from "./gemini-video-gen";

export const DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
export const GEMINI_TTS_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"] as const;
export const DEFAULT_GEMINI_TTS_VOICE = "Kore";
export const GEMINI_TTS_PRESET_VOICES = [
	"Kore",
	"Puck",
	"Charon",
	"Fenrir",
	"Aoede",
	"Leda",
	"Orus",
	"Zephyr",
] as const;
export const GEMINI_TTS_TIMEOUT_MS = 120_000;

export interface GeminiTtsDialogueTurn {
	readonly speaker: string;
	readonly text: string;
	readonly style?: string;
}

export interface GeminiTtsRequestParams {
	readonly model?: string;
	readonly text?: string;
	readonly voice?: string;
	readonly style?: string;
	readonly dialogue?: readonly GeminiTtsDialogueTurn[];
	readonly speakers?: Readonly<Record<string, string>>;
}

export interface GeminiTtsAudioResult {
	readonly bytes: Uint8Array;
	readonly mimeType: string;
	readonly model: string;
	readonly voiceLabel: string;
	readonly interactionId?: string;
}

interface GeminiTtsInteractionPayload {
	readonly id?: string;
	readonly steps?: readonly unknown[];
}

interface ExtractedGeminiAudio {
	readonly data: string;
	readonly mimeType: string;
	readonly interactionId?: string;
}

/** Validate single-speaker or multi-speaker Gemini 3.8 TTS input. */
export function validateGeminiTtsParams(params: GeminiTtsRequestParams): { ok: true } | { ok: false; error: string } {
	const dialogue = params.dialogue ?? [];
	if (dialogue.length > 0) {
		for (let i = 0; i < dialogue.length; i++) {
			const turn = dialogue[i]!;
			if (!turn.speaker?.trim()) {
				return { ok: false, error: `dialogue[${i}].speaker must be a non-empty string.` };
			}
			if (!turn.text?.trim()) {
				return { ok: false, error: `dialogue[${i}].text must be a non-empty string.` };
			}
		}
		return { ok: true };
	}

	if (!params.text?.trim()) {
		return { ok: false, error: "Provide non-empty text or a non-empty dialogue array for Gemini TTS." };
	}
	return { ok: true };
}

/**
 * Build the Gemini Interactions API (`v1beta`) JSON body for Gemini 3.8 TTS.
 * Keeps spoken transcripts verbatim and routes `speaker`/`style` directions
 * exclusively through `speech_metadata` annotations.
 */
export function buildGeminiTtsInteractionRequest(params: GeminiTtsRequestParams): {
	readonly body: Record<string, unknown>;
	readonly model: string;
	readonly voiceLabel: string;
} {
	const model = params.model?.trim() || DEFAULT_GEMINI_TTS_MODEL;
	const dialogue = params.dialogue ?? [];

	if (dialogue.length > 0) {
		const speakerOrder: string[] = [];
		const speakerVoiceMap = new Map<string, string>();
		const contentItems: Array<Record<string, unknown>> = [];

		for (const turn of dialogue) {
			const speaker = turn.speaker.trim();
			if (!speakerVoiceMap.has(speaker)) {
				const configuredVoice = params.speakers?.[speaker]?.trim();
				const fallbackVoice = GEMINI_TTS_PRESET_VOICES[speakerOrder.length % GEMINI_TTS_PRESET_VOICES.length]!;
				speakerOrder.push(speaker);
				speakerVoiceMap.set(speaker, configuredVoice || fallbackVoice);
			}
			const annotation: Record<string, unknown> = {
				type: "speech_metadata",
				speaker,
			};
			const style = turn.style?.trim();
			if (style) annotation.style = style;
			contentItems.push({
				type: "text",
				text: turn.text.trim(),
				annotations: [annotation],
			});
		}

		const speechConfig = speakerOrder.map(speaker => ({
			speaker,
			voice: speakerVoiceMap.get(speaker)!,
		}));
		const voiceLabel = speechConfig.map(entry => `${entry.speaker}:${entry.voice}`).join(",");

		return {
			model,
			voiceLabel,
			body: {
				model,
				input: [{ type: "user_input", content: contentItems }],
				response_format: { type: "audio", mime_type: "audio/wav" },
				generation_config: { speech_config: speechConfig },
			},
		};
	}

	const voice = params.voice?.trim() || DEFAULT_GEMINI_TTS_VOICE;
	const style = params.style?.trim();
	const textItem: Record<string, unknown> = {
		type: "text",
		text: (params.text ?? "").trim(),
	};
	if (style) {
		textItem.annotations = [{ type: "speech_metadata", style }];
	}

	return {
		model,
		voiceLabel: voice,
		body: {
			model,
			input: [{ type: "user_input", content: [textItem] }],
			response_format: { type: "audio", mime_type: "audio/wav" },
			generation_config: { speech_config: [{ voice }] },
		},
	};
}

/**
 * Extract the last audio block from a Gemini Interactions REST payload.
 */
export function extractGeminiInteractionAudio(payload: GeminiTtsInteractionPayload): ExtractedGeminiAudio | null {
	const steps = payload.steps;
	if (!Array.isArray(steps)) return null;
	const interactionId = typeof payload.id === "string" && payload.id.length > 0 ? payload.id : undefined;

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
			if (item.type !== "audio" || typeof item.data !== "string" || item.data.length === 0) continue;
			const mimeType =
				typeof item.mime_type === "string" && item.mime_type.length > 0 ? item.mime_type : "audio/wav";
			return { data: item.data, mimeType, interactionId };
		}
	}
	return null;
}

/**
 * Synthesize WAV speech audio via Gemini 3.8 Flash TTS (`v1beta/interactions`).
 */
export async function synthesizeGeminiAudio(opts: {
	readonly apiKey: ApiKey;
	readonly params: GeminiTtsRequestParams;
	readonly fetchImpl: FetchImpl;
	readonly signal?: AbortSignal;
}): Promise<GeminiTtsAudioResult> {
	const validation = validateGeminiTtsParams(opts.params);
	if (!validation.ok) {
		throw new ProviderHttpError(`Gemini TTS validation failed: ${validation.error}`, 400, {});
	}

	const baseUrl = resolveGeminiApiBaseUrl();
	const { body, model, voiceLabel } = buildGeminiTtsInteractionRequest(opts.params);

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
				body: JSON.stringify(body),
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
					// Preserve raw text before redacting.
				}
				throw new ProviderHttpError(
					`Gemini TTS failed (${resp.status}): ${sanitizeGeminiError(message, key)}`,
					resp.status,
					{ headers: resp.headers },
				);
			}
			return text;
		},
		{ signal: opts.signal },
	);

	let parsed: GeminiTtsInteractionPayload;
	try {
		parsed = JSON.parse(rawText) as GeminiTtsInteractionPayload;
	} catch {
		throw new ProviderHttpError("Invalid JSON response from Gemini TTS API", 502, {});
	}

	const audio = extractGeminiInteractionAudio(parsed);
	if (!audio) {
		throw new ProviderHttpError("Gemini TTS response contained no audio output", 502, {});
	}

	return {
		bytes: new Uint8Array(Buffer.from(audio.data, "base64")),
		mimeType: audio.mimeType,
		model,
		voiceLabel,
		interactionId: audio.interactionId,
	};
}

// Ported from NousResearch/hermes-agent (MIT) — tools/tts_tool.py L167-171, L896-959.
// The xAI Grok Voice path below is preserved intact; a local on-device neural TTS
// backend (Kokoro-82M via kokoro-js on the shared ONNX worker) is layered on behind
// the `providers.tts` switch.

import { type } from "@musepi/musepi-type";
import type { AgentToolResult } from "@musepi/pi-agent-core";
import { type ApiKey, withAuth } from "@musepi/pi-ai";
import { ProviderHttpError } from "@musepi/pi-ai/error";
import { USER_AGENT } from "@musepi/pi-utils";
import { settings } from "../config/settings";
import type { CustomTool, CustomToolContext } from "../extensibility/custom-tools/types";
import { resolveXAIHttpCredentials } from "../lib/xai-http";
import { formatPathRelativeToCwd, resolveToCwd } from "../render/path-utils";
import { DEFAULT_EDGE_TTS_VOICE, EDGE_TTS_VOICES, synthesizeEdgeAudio } from "../tts/edge-tts";
import {
	DEFAULT_TTS_LOCAL_MODEL_KEY,
	DEFAULT_TTS_VOICE,
	isTtsLocalModelKey,
	KOKORO_VOICES,
	KOKORO_ZH_VOICES,
} from "../tts/models";
import { ttsClient } from "../tts/tts-client";
import { encodeWav } from "../tts/wav";
import { resolveApprovalMode } from "./approval-mode";
import { assertWritableUnder, sandboxModeForSettings } from "./execution/workspace-boundary";
import {
	DEFAULT_GEMINI_TTS_MODEL,
	DEFAULT_GEMINI_TTS_VOICE,
	GEMINI_TTS_PRESET_VOICES,
	GEMINI_TTS_TIMEOUT_MS,
	synthesizeGeminiAudio,
} from "./gemini-tts";
import { hasGeminiVideoCredentials, resolveGeminiVideoApiKey } from "./gemini-video-gen";

// Hermes tts_tool.py L167-171
const DEFAULT_XAI_VOICE_ID = "eve" as const;
const DEFAULT_XAI_SAMPLE_RATE = 24_000;
const DEFAULT_XAI_BIT_RATE = 128_000;
const XAI_MAX_TEXT_LENGTH = 15_000;

// Built-in voices per xAI Tier-1 docs (2026-05-16). xAI also accepts custom voice IDs,
// so the schema does NOT enum-restrict voice_id; this constant only drives the description.
const XAI_BUILTIN_VOICES = ["ara", "eve", "leo", "rex", "sal"] as const;

const formatVoiceList = (): string =>
	XAI_BUILTIN_VOICES.map(v => (v === DEFAULT_XAI_VOICE_ID ? `${v} (default)` : v)).join(", ");

type TtsCodec = "mp3" | "wav";
type TtsBackend = "local" | "edge" | "gemini" | "xai";

const ttsDialogueTurnSchema = type({
	speaker: "string",
	text: "string",
	"style?": "string",
});

const ttsSchema = type({
	"text?": "string",
	"voice_id?": "string",
	language: "string = 'en'",
	output_path: "string",
	"provider?": type.enumerated("auto", "local", "edge", "gemini", "xai"),
	"model?": "string",
	"style?": "string",
	"dialogue?": ttsDialogueTurnSchema.array(),
	"speakers?": type("Record<string, string>"),
	sample_rate: "number.integer?",
	bit_rate: "number.integer?",
});

type TtsSchemaType = typeof ttsSchema.infer;

interface TtsToolDetails {
	bytes: number;
	voiceId: string;
	codec: TtsCodec;
	backend: TtsBackend;
	model?: string;
	interactionId?: string;
}

/**
 * Pick the synthesis backend. Pure for testability.
 *
 * - Explicit `gemini` / `xai` / `local` preferences are honored verbatim (each
 *   cloud path surfaces its own "no credentials" error when creds are missing).
 * - `auto` routes to Gemini when the caller uses Gemini-specific features
 *   (`dialogue`, `style`, or a `gemini-*` model) and Gemini creds exist;
 *   otherwise keeps the existing rule: prefer local on-device, except route
 *   `.mp3` to xAI when xAI credentials exist.
 */
export function resolveTtsBackend(opts: {
	preference: string;
	wantsMp3: boolean;
	hasXaiCreds: boolean;
	hasGeminiCreds?: boolean;
	prefersGeminiFeatures?: boolean;
}): TtsBackend {
	if (opts.preference === "edge") return "edge";
	if (opts.preference === "gemini") return "gemini";
	if (opts.preference === "xai") return "xai";
	if (opts.preference === "local") return "local";
	if (opts.prefersGeminiFeatures && opts.hasGeminiCreds) return "gemini";
	if (opts.wantsMp3 && opts.hasXaiCreds) return "xai";
	return "local";
}

function resolveEdgeMp3Path(outputPath: string): { mp3Path: string; substituted: boolean } {
	if (outputPath.toLowerCase().endsWith(".mp3")) return { mp3Path: outputPath, substituted: false };
	const slash = Math.max(outputPath.lastIndexOf("/"), outputPath.lastIndexOf("\\"));
	const dot = outputPath.lastIndexOf(".");
	const base = dot > slash ? outputPath.slice(0, dot) : outputPath;
	return { mp3Path: `${base}.mp3`, substituted: true };
}

/**
 * Resolve the on-disk path for local synthesis. Local output is always WAV (no
 * MP3 encoder is bundled), so an `.mp3` (or any non-`.wav`) request is rewritten
 * to a sibling `.wav` and flagged so the tool result can note the substitution.
 */
export function resolveLocalWavPath(outputPath: string): { wavPath: string; substituted: boolean } {
	const lower = outputPath.toLowerCase();
	if (lower.endsWith(".wav")) return { wavPath: outputPath, substituted: false };
	const slash = Math.max(outputPath.lastIndexOf("/"), outputPath.lastIndexOf("\\"));
	const dot = outputPath.lastIndexOf(".");
	const base = dot > slash ? outputPath.slice(0, dot) : outputPath;
	return { wavPath: `${base}.wav`, substituted: true };
}

function readStringSetting(
	key: "providers.tts" | "tts.localModel" | "tts.localVoice" | "tts.edgeVoice" | "tts.geminiModel" | "tts.geminiVoice",
): string | undefined {
	try {
		const value = settings.get(key);
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}

function readNumberSetting(key: "tts.rate"): number | undefined {
	try {
		const value = settings.get(key);
		return typeof value === "number" && Number.isFinite(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

function readCtxOrGlobalSetting(
	ctx: CustomToolContext,
	key: "providers.tts" | "tts.geminiModel" | "tts.geminiVoice",
): string | undefined {
	try {
		const value = ctx.settings?.get?.(key);
		if (typeof value === "string" && value.trim()) return value.trim();
	} catch {
		// Fall through to global settings.
	}
	return readStringSetting(key)?.trim() || undefined;
}

async function synthesizeXai(
	params: TtsSchemaType,
	ctx: CustomToolContext,
	outputPath: string,
	displayPath: string,
	codec: TtsCodec,
	signal: AbortSignal | undefined,
): Promise<AgentToolResult<TtsToolDetails, TtsSchemaType>> {
	const creds = await resolveXAIHttpCredentials(ctx.modelRegistry);
	if (!creds) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: "No xAI credentials. Run /login → xAI Grok OAuth (SuperGrok or X Premium+) or set XAI_API_KEY.",
				},
			],
		};
	}

	const voiceId = params.voice_id || DEFAULT_XAI_VOICE_ID;
	const language = params.language;
	const sampleRate = params.sample_rate ?? DEFAULT_XAI_SAMPLE_RATE;
	const bitRate = params.bit_rate ?? DEFAULT_XAI_BIT_RATE;

	const payload: Record<string, unknown> = {
		text: params.text ?? "",
		voice_id: voiceId,
		language,
	};
	// Hermes tts_tool.py L926-940 — only send output_format when caller overrides a default.
	const codecOverridden = codec !== "mp3";
	const sampleRateOverridden = sampleRate !== DEFAULT_XAI_SAMPLE_RATE;
	const bitRateOverridden = codec === "mp3" && bitRate !== DEFAULT_XAI_BIT_RATE;
	if (codecOverridden || sampleRateOverridden || bitRateOverridden) {
		const fmt: Record<string, unknown> = { codec };
		if (sampleRate) fmt.sample_rate = sampleRate;
		if (codec === "mp3" && bitRate) fmt.bit_rate = bitRate;
		payload.output_format = fmt;
	}

	// Compose the caller signal with a 60 s timeout fence.
	const timeoutSignal = AbortSignal.timeout(60_000);
	const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

	const sessionId = ctx.sessionManager.getSessionId();
	const apiKey: ApiKey = ctx.modelRegistry.resolver(creds.provider, {
		sessionId,
		baseUrl: creds.baseURL,
	});

	let response: Response;
	try {
		response = await withAuth(
			apiKey,
			async key => {
				const resp = await fetch(`${creds.baseURL}/tts`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${key}`,
						"Content-Type": "application/json",
						"User-Agent": USER_AGENT,
					},
					body: JSON.stringify(payload),
					signal: combinedSignal,
				});
				if (!resp.ok) {
					const detail = await resp.text();
					throw new ProviderHttpError(`xAI TTS failed (${resp.status}): ${detail.slice(0, 300)}`, resp.status, {
						headers: resp.headers,
					});
				}
				return resp;
			},
			{ signal: combinedSignal },
		);
	} catch (error) {
		const status = (error as { status?: unknown }).status;
		if (error instanceof Error && typeof status === "number") {
			return {
				isError: true,
				content: [{ type: "text", text: error.message }],
			};
		}
		throw error;
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	await Bun.write(outputPath, bytes);
	return {
		content: [
			{
				type: "text",
				text: `Saved ${bytes.length} bytes to ${displayPath} (voice=${voiceId}, codec=${codec}, backend=xai).`,
			},
		],
		details: { bytes: bytes.length, voiceId, codec, backend: "xai" },
	};
}

async function synthesizeLocal(
	params: TtsSchemaType,
	cwd: string,
	outputPath: string,
	signal: AbortSignal | undefined,
): Promise<AgentToolResult<TtsToolDetails, TtsSchemaType>> {
	const modelSetting = readStringSetting("tts.localModel");
	const modelKey = modelSetting && isTtsLocalModelKey(modelSetting) ? modelSetting : DEFAULT_TTS_LOCAL_MODEL_KEY;
	const voice = params.voice_id?.trim() || readStringSetting("tts.localVoice") || DEFAULT_TTS_VOICE;
	const rate = readNumberSetting("tts.rate");
	const speed = rate !== undefined ? Math.min(2, Math.max(0.5, rate)) : undefined;

	const audio = await ttsClient.synthesize(modelKey, params.text ?? "", {
		voice,
		signal,
		...(speed !== undefined ? { speed } : {}),
	});
	if (!audio) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: `Local TTS synthesis failed (model=${modelKey}). The on-device worker may be unavailable or the model download was interrupted.`,
				},
			],
		};
	}

	const { wavPath, substituted } = resolveLocalWavPath(outputPath);
	const wav = encodeWav(audio.pcm, audio.sampleRate);
	await Bun.write(wavPath, wav);
	const displayPath = formatPathRelativeToCwd(wavPath, cwd);
	const note = substituted
		? ` No local MP3 encoder is bundled, so WAV (PCM16) was written instead of the requested container.`
		: "";
	return {
		content: [
			{
				type: "text",
				text: `Saved ${wav.length} bytes to ${displayPath} (voice=${modelKey}/${voice}, codec=wav, backend=local, ${audio.sampleRate} Hz).${note}`,
			},
		],
		details: { bytes: wav.length, voiceId: `${modelKey}/${voice}`, codec: "wav", backend: "local" },
	};
}

async function synthesizeEdge(
	params: TtsSchemaType,
	cwd: string,
	outputPath: string,
	signal: AbortSignal | undefined,
): Promise<AgentToolResult<TtsToolDetails, TtsSchemaType>> {
	const voice = params.voice_id?.trim() || readStringSetting("tts.edgeVoice") || DEFAULT_EDGE_TTS_VOICE;
	const rate = readNumberSetting("tts.rate");
	try {
		const result = await synthesizeEdgeAudio({
			text: params.text ?? "",
			voice,
			rate,
			signal,
		});
		const { mp3Path, substituted } = resolveEdgeMp3Path(outputPath);
		await Bun.write(mp3Path, result.bytes);
		const displayPath = formatPathRelativeToCwd(mp3Path, cwd);
		const note = substituted ? " Edge Neural TTS emits 24 kHz MP3, so MP3 was written instead." : "";
		return {
			content: [
				{
					type: "text",
					text: `Saved ${result.bytes.length} bytes to ${displayPath} (voice=${result.voice}, codec=mp3, backend=edge, ${result.sampleRate} Hz).${note}`,
				},
			],
			details: { bytes: result.bytes.length, voiceId: result.voice, codec: "mp3", backend: "edge" },
		};
	} catch (error) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: `Edge Neural TTS failed: ${error instanceof Error ? error.message : String(error)}`,
				},
			],
		};
	}
}

async function synthesizeGemini(
	params: TtsSchemaType,
	ctx: CustomToolContext,
	cwd: string,
	outputPath: string,
	signal: AbortSignal | undefined,
): Promise<AgentToolResult<TtsToolDetails, TtsSchemaType>> {
	const sessionId = ctx.sessionManager.getSessionId();
	const apiKey = await resolveGeminiVideoApiKey(ctx, sessionId);
	if (!apiKey) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: "No Gemini credentials. Set GEMINI_API_KEY (Free tier available) or GOOGLE_API_KEY, or configure google in Providers.",
				},
			],
		};
	}

	const timeoutSignal = AbortSignal.timeout(GEMINI_TTS_TIMEOUT_MS);
	const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

	const configuredModel = readCtxOrGlobalSetting(ctx, "tts.geminiModel");
	const configuredVoice = readCtxOrGlobalSetting(ctx, "tts.geminiVoice");

	let result: { bytes: Uint8Array; mimeType: string; model: string; voiceLabel: string; interactionId?: string };
	try {
		result = await synthesizeGeminiAudio({
			apiKey,
			params: {
				model: params.model?.trim() || configuredModel,
				text: params.text,
				voice: params.voice_id?.trim() || configuredVoice,
				style: params.style,
				dialogue: params.dialogue,
				speakers: params.speakers,
			},
			fetchImpl: ctx.fetch ?? fetch,
			signal: combinedSignal,
		});
	} catch (error) {
		const status = (error as { status?: unknown }).status;
		if (error instanceof Error && typeof status === "number") {
			return {
				isError: true,
				content: [{ type: "text", text: error.message }],
			};
		}
		throw error;
	}

	const { wavPath, substituted } = resolveLocalWavPath(outputPath);
	await Bun.write(wavPath, result.bytes);
	const displayPath = formatPathRelativeToCwd(wavPath, cwd);
	const note = substituted
		? " Gemini 3.8 TTS emits RIFF WAV (audio/wav), so WAV was written instead of the requested container."
		: "";
	const idFragment = result.interactionId ? `, interaction=${result.interactionId}` : "";
	return {
		content: [
			{
				type: "text",
				text: `Saved ${result.bytes.length} bytes to ${displayPath} (voice=${result.voiceLabel}, codec=wav, backend=gemini, model=${result.model}${idFragment}).${note}`,
			},
		],
		details: {
			bytes: result.bytes.length,
			voiceId: result.voiceLabel,
			codec: "wav",
			backend: "gemini",
			model: result.model,
			...(result.interactionId ? { interactionId: result.interactionId } : {}),
		},
	};
}

export const ttsTool: CustomTool<typeof ttsSchema, TtsToolDetails> = {
	name: "tts",
	label: "Speech Generation",
	strict: false,
	approval: "write",
	description:
		"Generate a speech audio file from text (or multi-speaker dialogue on Gemini) and write it to output_path. Four backends, selected by provider arg or providers.tts setting (auto|local|edge|gemini|xai): " +
		`local = on-device neural TTS (no network, output is always WAV/PCM16; Matcha-TTS 中文 (matcha-zh, ultra-fast CPU), Kokoro-82M v1.1 (kokoro-zh, Mandarin + English, 10 voices: ${KOKORO_ZH_VOICES.map(v => v.id).join(", ")}), Kokoro-82M v1.0 (English-first: ${KOKORO_VOICES.map(v => (v.id === DEFAULT_TTS_VOICE ? `${v.id} (default)` : v.id)).join(", ")}), or legacy melotts-zh; voice set by voice_id or tts.localVoice, speed by tts.rate); ` +
		`edge = free Microsoft Edge Neural TTS (no API key, MP3 output; curated voices include ${EDGE_TTS_VOICES.map(v => (v.id === DEFAULT_EDGE_TTS_VOICE ? `${v.id} (default)` : v.id)).join(", ")}); ` +
		`gemini = Gemini 3.8 Flash TTS cloud (${DEFAULT_GEMINI_TTS_MODEL} / gemini-3.8-flash-lite-tts; Free tier available; RIFF WAV output; preset voices include ${GEMINI_TTS_PRESET_VOICES.map(v => (v === DEFAULT_GEMINI_TTS_VOICE ? `${v} (default)` : v)).join(", ")}; supports style directions, inline vocal tags like <short pause>/<laugh>, and multi-speaker dialogue + speakers map); ` +
		`xai = xAI Grok Voice cloud (built-in voices: ${formatVoiceList()}; custom voice IDs accepted; MP3 or WAV). ` +
		"auto routes Gemini-specific requests (dialogue, style, or gemini-* model) to gemini when credentials exist, routes .mp3 to xAI when credentials exist, and otherwise uses local. " +
		`Max ${XAI_MAX_TEXT_LENGTH.toLocaleString("en-US")} characters for text.`,
	parameters: ttsSchema,
	async execute(
		_toolCallId: string,
		params: TtsSchemaType,
		_onUpdate,
		ctx: CustomToolContext,
		signal?: AbortSignal,
	): Promise<AgentToolResult<TtsToolDetails, TtsSchemaType>> {
		const cwd = ctx.sessionManager.getCwd();
		const outputPath = resolveToCwd(params.output_path, cwd);
		const approvalMode = resolveApprovalMode(ctx.settings ?? settings).mode;
		assertWritableUnder(
			outputPath,
			[cwd, ...ctx.sessionManager.getAdditionalDirectories()],
			approvalMode,
			sandboxModeForSettings(ctx.settings ?? settings, approvalMode),
		);
		const displayPath = formatPathRelativeToCwd(outputPath, cwd);
		const codec: TtsCodec = outputPath.toLowerCase().endsWith(".wav") ? "wav" : "mp3";

		const ctxSetting = (() => {
			try {
				const value = ctx.settings?.get?.("providers.tts");
				return typeof value === "string" ? value : undefined;
			} catch {
				return undefined;
			}
		})();
		const configuredPreference = ctxSetting ?? readStringSetting("providers.tts") ?? "auto";
		const preference = params.provider && params.provider !== "auto" ? params.provider : configuredPreference;
		const sessionId = ctx.sessionManager.getSessionId();
		const prefersGeminiFeatures = Boolean(
			params.dialogue?.length || params.style?.trim() || params.model?.trim().toLowerCase().startsWith("gemini-"),
		);

		const hasGeminiCreds =
			preference === "local" || preference === "edge" || preference === "xai"
				? false
				: preference === "gemini"
					? true
					: await hasGeminiVideoCredentials(ctx, sessionId);
		const hasXaiCreds =
			preference === "local" ||
			preference === "edge" ||
			preference === "gemini" ||
			(prefersGeminiFeatures && hasGeminiCreds)
				? false
				: (await resolveXAIHttpCredentials(ctx.modelRegistry)) !== null;
		const backend = resolveTtsBackend({
			preference,
			wantsMp3: codec === "mp3",
			hasXaiCreds,
			hasGeminiCreds,
			prefersGeminiFeatures,
		});

		if (backend === "gemini") return synthesizeGemini(params, ctx, cwd, outputPath, signal);

		const text = params.text ?? "";
		if (text.length < 1 || text.length > XAI_MAX_TEXT_LENGTH) {
			return {
				isError: true,
				content: [
					{
						type: "text",
						text: `text must be between 1 and ${XAI_MAX_TEXT_LENGTH.toLocaleString("en-US")} characters for the ${backend} TTS backend.`,
					},
				],
			};
		}

		if (backend === "edge") return synthesizeEdge(params, cwd, outputPath, signal);
		if (backend === "local") return synthesizeLocal(params, cwd, outputPath, signal);
		return synthesizeXai(params, ctx, outputPath, displayPath, codec, signal);
	},
};

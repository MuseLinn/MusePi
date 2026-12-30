import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings, settings } from "@musepi/pi-coding-agent/config/settings";
import { SpeechService } from "@musepi/pi-coding-agent/daemon/services/speech-service";
import type { CustomToolContext } from "@musepi/pi-coding-agent/extensibility/custom-tools";
import { GEMINI_INTERACTIONS_API_REVISION } from "@musepi/pi-coding-agent/tools/gemini-image-gen";
import {
	buildGeminiTtsInteractionRequest,
	DEFAULT_GEMINI_TTS_MODEL,
	synthesizeGeminiAudio,
	validateGeminiTtsParams,
} from "@musepi/pi-coding-agent/tools/gemini-tts";
import { resolveTtsBackend, ttsTool } from "@musepi/pi-coding-agent/tools/tts";
import { decodeWav, encodeWav } from "@musepi/pi-coding-agent/tts/wav";

const TEST_API_KEY = "AIzaSyTestGeminiTtsKey1234567890abcdef";
const FAKE_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
const FAKE_WAV_B64 = Buffer.from(FAKE_WAV).toString("base64");

let tempDir = "";
const origGeminiKey = Bun.env.GEMINI_API_KEY;
const origGoogleKey = Bun.env.GOOGLE_API_KEY;
const origBaseUrl = Bun.env.GOOGLE_GEMINI_BASE_URL;

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-gemini-tts-"));
	delete Bun.env.GEMINI_API_KEY;
	delete Bun.env.GOOGLE_API_KEY;
	delete Bun.env.GOOGLE_GEMINI_BASE_URL;
});

afterEach(async () => {
	if (origGeminiKey === undefined) delete Bun.env.GEMINI_API_KEY;
	else Bun.env.GEMINI_API_KEY = origGeminiKey;
	if (origGoogleKey === undefined) delete Bun.env.GOOGLE_API_KEY;
	else Bun.env.GOOGLE_API_KEY = origGoogleKey;
	if (origBaseUrl === undefined) delete Bun.env.GOOGLE_GEMINI_BASE_URL;
	else Bun.env.GOOGLE_GEMINI_BASE_URL = origBaseUrl;
	if (tempDir) {
		await fs.rm(tempDir, { recursive: true, force: true });
		tempDir = "";
	}
});

function createContext(overrides: {
	fetch?: typeof fetch;
	keys?: Record<string, string | undefined>;
	ttsSetting?: string;
	extraSettings?: Record<string, unknown>;
}): CustomToolContext {
	const keys = overrides.keys ?? { gemini: TEST_API_KEY };
	return {
		fetch: overrides.fetch,
		sessionManager: {
			getCwd: () => tempDir,
			getSessionId: () => "session-gemini-tts",
			getAdditionalDirectories: () => [],
		} as unknown as CustomToolContext["sessionManager"],
		modelRegistry: {
			getApiKeyForProvider: async (provider: string) => keys[provider],
			resolver: (provider: string) => async () => keys[provider],
		} as unknown as CustomToolContext["modelRegistry"],
		settings: {
			get: (key: string) => {
				if (overrides.extraSettings && key in overrides.extraSettings) return overrides.extraSettings[key];
				if (key === "providers.tts") return overrides.ttsSetting ?? "auto";
				if (key === "tools.approvalMode") return "review";
				return undefined;
			},
		} as unknown as CustomToolContext["settings"],
		model: undefined,
		isIdle: () => true,
		hasQueuedMessages: () => false,
		abort: () => {},
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("gemini-tts (Gemini 3.8 Flash TTS)", () => {
	it("routes single-speaker TTS with speech_metadata style annotation and writes RIFF WAV", async () => {
		let capturedUrl = "";
		let capturedHeaders: Headers | null = null;
		let capturedBody: Record<string, unknown> = {};

		const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = input.toString();
			capturedHeaders = new Headers(init?.headers);
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return jsonResponse({
				id: "v1_tts_1",
				steps: [
					{
						type: "model_output",
						content: [{ type: "audio", mime_type: "audio/wav", data: FAKE_WAV_B64 }],
					},
				],
			});
		}) as unknown as typeof fetch;

		const result = await ttsTool.execute(
			"call-tts-1",
			{
				text: "Have a wonderful day! <short pause> Enjoy the update.",
				voice_id: "Kore",
				style: "cheerful and friendly",
				provider: "gemini",
				language: "en",
				output_path: "greeting.wav",
			},
			undefined,
			createContext({ fetch: fetchMock }),
		);

		expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
		expect(capturedHeaders!.get("x-goog-api-key")).toBe(TEST_API_KEY);
		expect(capturedHeaders!.get("Api-Revision")).toBe(GEMINI_INTERACTIONS_API_REVISION);
		expect(capturedBody).toEqual({
			model: DEFAULT_GEMINI_TTS_MODEL,
			input: [
				{
					type: "user_input",
					content: [
						{
							type: "text",
							text: "Have a wonderful day! <short pause> Enjoy the update.",
							annotations: [{ type: "speech_metadata", style: "cheerful and friendly" }],
						},
					],
				},
			],
			response_format: { type: "audio", mime_type: "audio/wav" },
			generation_config: { speech_config: [{ voice: "Kore" }] },
		});

		expect(result.isError).toBeUndefined();
		expect(result.details).toEqual({
			bytes: FAKE_WAV.length,
			voiceId: "Kore",
			codec: "wav",
			backend: "gemini",
			model: DEFAULT_GEMINI_TTS_MODEL,
			interactionId: "v1_tts_1",
		});
		const written = new Uint8Array(await fs.readFile(path.join(tempDir, "greeting.wav")));
		expect(written).toEqual(FAKE_WAV);
	});

	it("builds multi-speaker dialogue payload with speaker annotations and deterministic preset fallbacks", () => {
		const built = buildGeminiTtsInteractionRequest({
			model: "gemini-3.8-flash-lite-tts",
			dialogue: [
				{ speaker: "Host", text: "Welcome back!", style: "energetic" },
				{ speaker: "Guest", text: "Thanks for having me." },
				{ speaker: "Host", text: "Let's dive in." },
			],
			speakers: { Host: "Aoede" },
		});

		expect(built.model).toBe("gemini-3.8-flash-lite-tts");
		expect(built.voiceLabel).toBe("Host:Aoede,Guest:Puck");
		expect(built.body).toEqual({
			model: "gemini-3.8-flash-lite-tts",
			input: [
				{
					type: "user_input",
					content: [
						{
							type: "text",
							text: "Welcome back!",
							annotations: [{ type: "speech_metadata", speaker: "Host", style: "energetic" }],
						},
						{
							type: "text",
							text: "Thanks for having me.",
							annotations: [{ type: "speech_metadata", speaker: "Guest" }],
						},
						{
							type: "text",
							text: "Let's dive in.",
							annotations: [{ type: "speech_metadata", speaker: "Host" }],
						},
					],
				},
			],
			response_format: { type: "audio", mime_type: "audio/wav" },
			generation_config: {
				speech_config: [
					{ speaker: "Host", voice: "Aoede" },
					{ speaker: "Guest", voice: "Puck" },
				],
			},
		});
	});

	it("substitutes .mp3 output path to sibling .wav with a clear note", async () => {
		const fetchMock = (async () =>
			jsonResponse({
				id: "v1_tts_mp3",
				steps: [{ type: "model_output", content: [{ type: "audio", mime_type: "audio/wav", data: FAKE_WAV_B64 }] }],
			})) as unknown as typeof fetch;

		const result = await ttsTool.execute(
			"call-tts-mp3",
			{
				text: "Hello there",
				style: "calm",
				language: "en",
				output_path: "speech.mp3",
			},
			undefined,
			createContext({ fetch: fetchMock }),
		);

		expect(result.details?.backend).toBe("gemini");
		expect(result.details?.codec).toBe("wav");
		const text = (result.content[0] as { text?: string })?.text ?? "";
		expect(text).toContain("speech.wav");
		expect(text).toContain("WAV was written");
		expect(await Bun.file(path.join(tempDir, "speech.wav")).exists()).toBe(true);
	});

	it("routes auto mode to gemini only when gemini features and credentials are present", () => {
		expect(
			resolveTtsBackend({
				preference: "auto",
				wantsMp3: false,
				hasXaiCreds: false,
				hasGeminiCreds: true,
				prefersGeminiFeatures: true,
			}),
		).toBe("gemini");

		expect(
			resolveTtsBackend({
				preference: "auto",
				wantsMp3: true,
				hasXaiCreds: true,
				hasGeminiCreds: true,
				prefersGeminiFeatures: false,
			}),
		).toBe("xai");

		expect(
			resolveTtsBackend({
				preference: "auto",
				wantsMp3: false,
				hasXaiCreds: false,
				hasGeminiCreds: true,
				prefersGeminiFeatures: false,
			}),
		).toBe("local");
	});

	it("returns actionable error when gemini credentials are missing without calling fetch", async () => {
		let called = false;
		const fetchMock = (async () => {
			called = true;
			return jsonResponse({});
		}) as unknown as typeof fetch;

		const result = await ttsTool.execute(
			"call-tts-missing",
			{ text: "hi", provider: "gemini", language: "en", output_path: "out.wav" },
			undefined,
			createContext({ fetch: fetchMock, keys: {} }),
		);

		expect(called).toBe(false);
		expect(result.isError).toBe(true);
		expect((result.content[0] as { text?: string })?.text).toContain("GEMINI_API_KEY");
		expect((result.content[0] as { text?: string })?.text).toContain("Free tier available");
	});

	it("validates empty input/dialogue and redacts API keys on HTTP errors", async () => {
		expect(validateGeminiTtsParams({})).toMatchObject({ ok: false });
		expect(validateGeminiTtsParams({ dialogue: [{ speaker: "", text: "hi" }] })).toMatchObject({ ok: false });
		expect(validateGeminiTtsParams({ dialogue: [{ speaker: "A", text: "   " }] })).toMatchObject({ ok: false });

		await expect(
			synthesizeGeminiAudio({
				apiKey: TEST_API_KEY,
				params: { text: "test" },
				fetchImpl: (async () =>
					jsonResponse({ error: { message: `invalid key ${TEST_API_KEY}` } }, 401)) as unknown as typeof fetch,
			}),
		).rejects.toThrow(/\[REDACTED_KEY\]/);
	});

	it("decodes encoded PCM16 WAV buffers cleanly and skips extra metadata chunks", () => {
		const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
		const encoded = encodeWav(samples, 24_000);
		const decoded = decodeWav(encoded);
		expect(decoded).not.toBeNull();
		expect(decoded!.sampleRate).toBe(24_000);
		expect(decoded!.pcm.length).toBe(samples.length);
		expect(decoded!.pcm[1]!).toBeCloseTo(0.5, 3);
		expect(decoded!.pcm[2]!).toBeCloseTo(-0.5, 3);

		// Inject a 6-byte JUNK chunk right after WAVE header to verify subchunk scanning.
		const junk = new Uint8Array([0x4a, 0x55, 0x4e, 0x4b, 0x02, 0x00, 0x00, 0x00, 0xaa, 0xbb]);
		const withJunk = new Uint8Array(encoded.length + junk.length);
		withJunk.set(encoded.subarray(0, 12), 0);
		withJunk.set(junk, 12);
		withJunk.set(encoded.subarray(12), 12 + junk.length);
		const decodedJunk = decodeWav(withJunk);
		expect(decodedJunk?.sampleRate).toBe(24_000);
		expect(decodedJunk?.pcm.length).toBe(samples.length);

		expect(decodeWav(new Uint8Array([1, 2, 3]))).toBeNull();
	});

	it("reads configured tts.geminiModel and tts.geminiVoice defaults in tts tool", async () => {
		let capturedBody: Record<string, unknown> = {};
		const fetchMock = (async (_input: string | URL | Request, init?: RequestInit) => {
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return jsonResponse({
				id: "v1_tts_cfg",
				steps: [{ type: "model_output", content: [{ type: "audio", mime_type: "audio/wav", data: FAKE_WAV_B64 }] }],
			});
		}) as unknown as typeof fetch;

		const result = await ttsTool.execute(
			"call-tts-cfg",
			{ text: "Using configured defaults", language: "en", output_path: "cfg.wav" },
			undefined,
			createContext({
				fetch: fetchMock,
				ttsSetting: "gemini",
				extraSettings: {
					"providers.tts": "gemini",
					"tts.geminiModel": "gemini-3.8-flash-lite-tts",
					"tts.geminiVoice": "Aoede",
				},
			}),
		);

		expect(result.isError).toBeUndefined();
		expect(capturedBody.model).toBe("gemini-3.8-flash-lite-tts");
		expect(capturedBody.generation_config).toEqual({ speech_config: [{ voice: "Aoede" }] });
		expect(result.details?.voiceId).toBe("Aoede");
	});

	it("routes SpeechService.ttsSynthesize to Gemini when providers.tts is gemini", async () => {
		const pcmSamples = new Float32Array([0, 0.25, -0.25, 0.5]);
		const wavB64 = Buffer.from(encodeWav(pcmSamples, 24_000)).toString("base64");
		await Settings.init({ inMemory: true, cwd: tempDir, agentDir: tempDir });
		const prevProvider = settings.get("providers.tts");
		const prevModel = settings.get("tts.geminiModel");
		const prevVoice = settings.get("tts.geminiVoice");
		const origFetch = globalThis.fetch;
		let capturedBody: Record<string, unknown> = {};

		settings.set("providers.tts", "gemini");
		settings.set("tts.geminiModel", "gemini-3.8-flash-lite-tts");
		settings.set("tts.geminiVoice", "Puck");
		Bun.env.GEMINI_API_KEY = TEST_API_KEY;
		globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return jsonResponse({
				id: "v1_tts_rpc",
				steps: [{ type: "model_output", content: [{ type: "audio", mime_type: "audio/wav", data: wavB64 }] }],
			});
		}) as unknown as typeof fetch;

		try {
			const service = new SpeechService({ get: () => undefined, broadcast: () => {} });
			// Legacy local voice id ("af_heart") must fall back safely to configured tts.geminiVoice.
			const res = (await service.ttsSynthesize({ text: "Hello desktop", voice: "af_heart" })) as {
				audioBase64?: string | null;
				encoding?: "pcm16le" | "mp3";
				rateApplied?: boolean;
				sampleRate: number;
				error?: string;
			};
			expect(res.error).toBeUndefined();
			expect(res.encoding).toBe("pcm16le");
			expect(res.rateApplied).toBe(false);
			expect(res.sampleRate).toBe(24_000);
			expect(typeof res.audioBase64).toBe("string");
			expect(Buffer.from(res.audioBase64!, "base64").byteLength).toBe(pcmSamples.length * 2);
			expect(capturedBody.model).toBe("gemini-3.8-flash-lite-tts");
			expect(capturedBody.generation_config).toEqual({ speech_config: [{ voice: "Puck" }] });
		} finally {
			globalThis.fetch = origFetch;
			settings.set("providers.tts", prevProvider);
			settings.set("tts.geminiModel", prevModel);
			settings.set("tts.geminiVoice", prevVoice);
		}
	});
});

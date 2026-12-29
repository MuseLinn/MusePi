import { describe, expect, test } from "bun:test";
import {
	buildCloudSttPrompt,
	buildCloudSttVocabulary,
	detectCloudSttEnvKey,
	encodeMonoWav16,
	GEMINI_INTERACTIONS_API_REVISION,
	isGeminiSttTarget,
	resolveCloudSttEndpoint,
	testCloudSttConnection,
	transcribeCloudAudio,
} from "../src/stt/cloud-stt";
import { normalizeSpeechLevel } from "../src/stt/silence-trim";

describe("cloud STT helpers", () => {
	test("encodeMonoWav16 writes a valid 16 kHz mono 16-bit PCM WAV header", () => {
		const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
		const wav = encodeMonoWav16(samples, 16_000);
		expect(wav.byteLength).toBe(44 + samples.length * 2);
		const view = new DataView(wav.buffer);
		const ascii = (start: number, len: number) => String.fromCharCode(...wav.subarray(start, start + len));
		expect(ascii(0, 4)).toBe("RIFF");
		expect(ascii(8, 4)).toBe("WAVE");
		expect(ascii(12, 4)).toBe("fmt ");
		expect(view.getUint16(20, true)).toBe(1); // PCM
		expect(view.getUint16(22, true)).toBe(1); // mono
		expect(view.getUint32(24, true)).toBe(16_000);
		expect(view.getUint16(34, true)).toBe(16);
		expect(ascii(36, 4)).toBe("data");
		expect(view.getUint32(40, true)).toBe(10);
		expect(view.getInt16(44, true)).toBe(0);
		expect(view.getInt16(46, true)).toBe(16_384);
		expect(view.getInt16(48, true)).toBe(-16_384);
	});

	test("buildCloudSttPrompt merges explicit vocabulary with word replacement targets", () => {
		const prompt = buildCloudSttPrompt(
			"MusePi, SenseVoice",
			"# comment\n缪斯派 => MusePi\n扣子聘 -> Cordis\n忽略无分隔符\n空的 => \n",
		);
		expect(prompt).toBe("MusePi, SenseVoice\nMusePi, Cordis");
	});

	test("resolveCloudSttEndpoint appends /audio/transcriptions cleanly", () => {
		expect(resolveCloudSttEndpoint("https://api.groq.com/openai/v1/")).toBe(
			"https://api.groq.com/openai/v1/audio/transcriptions",
		);
		expect(resolveCloudSttEndpoint("https://example.com/v1/audio/transcriptions")).toBe(
			"https://example.com/v1/audio/transcriptions",
		);
	});

	test("transcribeCloudAudio posts multipart WAV and returns trimmed text", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedModel = "";
		let capturedPrompt = "";
		let capturedLanguage = "";
		const mockFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			capturedUrl = String(input);
			capturedAuth = (init?.headers as Record<string, string>)?.Authorization ?? "";
			const form = init?.body as FormData;
			capturedModel = String(form.get("model") ?? "");
			capturedPrompt = String(form.get("prompt") ?? "");
			capturedLanguage = String(form.get("language") ?? "");
			return new Response(JSON.stringify({ text: "  Hello MusePi  " }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		const text = await transcribeCloudAudio(new Float32Array(1600).fill(0.1), {
			baseUrl: "https://api.example.com/v1",
			apiKey: "test-key",
			model: "gpt-4o-mini-transcribe",
			language: "zh-CN",
			prompt: "MusePi",
			fetchImpl: mockFetch,
		});

		expect(capturedUrl).toBe("https://api.example.com/v1/audio/transcriptions");
		expect(capturedAuth).toBe("Bearer test-key");
		expect(capturedModel).toBe("gpt-4o-mini-transcribe");
		expect(capturedLanguage).toBe("zh");
		expect(capturedPrompt).toBe("MusePi");
		expect(text).toBe("Hello MusePi");
	});

	test("testCloudSttConnection reports ok with latency on 200 and auth error on 401", async () => {
		const okFetch = (async () =>
			new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
		const okRes = await testCloudSttConnection({
			baseUrl: "https://api.example.com/v1",
			apiKey: "valid-key",
			fetchImpl: okFetch,
		});
		expect(okRes.ok).toBe(true);
		expect(okRes.latencyMs).toBeGreaterThanOrEqual(1);

		const authFailFetch = (async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch;
		const failRes = await testCloudSttConnection({
			baseUrl: "https://api.example.com/v1",
			apiKey: "bad-key",
			fetchImpl: authFailFetch,
		});
		expect(failRes.ok).toBe(false);
		expect(failRes.message).toContain("401");

		const envSource = detectCloudSttEnvKey("https://api.openai.com/v1");
		expect(envSource === null || typeof envSource === "string").toBe(true);
	});
});

describe("Gemini Transcribe 1 cloud STT", () => {
	test("detects Gemini targets, normalizes endpoint, and isolates env key lookup", () => {
		const origGemini = process.env.GEMINI_API_KEY;
		const origGoogle = process.env.GOOGLE_API_KEY;
		const origOpenAi = process.env.OPENAI_API_KEY;
		try {
			delete process.env.GEMINI_API_KEY;
			delete process.env.GOOGLE_API_KEY;
			process.env.OPENAI_API_KEY = "sk-openai-should-not-match";

			expect(isGeminiSttTarget("https://generativelanguage.googleapis.com/v1beta", undefined)).toBe(true);
			expect(isGeminiSttTarget(undefined, "gemini-transcribe-1")).toBe(true);
			expect(isGeminiSttTarget("https://api.openai.com/v1", "gpt-4o-mini-transcribe")).toBe(false);

			expect(resolveCloudSttEndpoint("https://generativelanguage.googleapis.com", "gemini-transcribe-1")).toBe(
				"https://generativelanguage.googleapis.com/v1beta/interactions",
			);
			expect(
				resolveCloudSttEndpoint("https://generativelanguage.googleapis.com/v1beta/", "gemini-transcribe-1"),
			).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
			expect(
				detectCloudSttEnvKey("https://generativelanguage.googleapis.com/v1beta", "gemini-transcribe-1"),
			).toBeNull();

			process.env.GEMINI_API_KEY = "AIzaTestKeyForDetection1234567890";
			expect(detectCloudSttEnvKey("https://generativelanguage.googleapis.com/v1beta", "gemini-transcribe-1")).toBe(
				"GEMINI_API_KEY",
			);
		} finally {
			if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
			else process.env.GEMINI_API_KEY = origGemini;
			if (origGoogle === undefined) delete process.env.GOOGLE_API_KEY;
			else process.env.GOOGLE_API_KEY = origGoogle;
			if (origOpenAi === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = origOpenAi;
		}
	});

	test("buildCloudSttVocabulary deduplicates prompt + replacement targets and respects the 1000-term cap", () => {
		const vocab = buildCloudSttVocabulary(
			"MusePi, Gemini，Cordis；Bun\nMusePi",
			"# comment\n缪斯派 => MusePi\n扣子 -> Cordis\n双子星 → Gemini Transcribe\n",
		);
		expect(vocab).toEqual(["MusePi", "Gemini", "Cordis", "Bun", "Gemini Transcribe"]);

		const many = Array.from({ length: 1050 }, (_, i) => `term-${i}`).join("\n");
		expect(buildCloudSttVocabulary(many)).toHaveLength(1000);
	});

	test("transcribeCloudAudio calls /v1beta/interactions with header auth, custom_vocabulary, and handles smart empty output", async () => {
		let capturedUrl = "";
		let capturedHeaders: Headers | null = null;
		let capturedBody: Record<string, unknown> = {};
		const apiKey = "AIzaSyGeminiSttSecretKey1234567890abcd";

		const okFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			capturedUrl = String(input);
			capturedHeaders = new Headers(init?.headers);
			capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response(
				JSON.stringify({
					steps: [
						{
							type: "model_output",
							content: [
								{ type: "text", text: "你好" },
								{ type: "text", text: "MusePi" },
							],
						},
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as unknown as typeof fetch;

		const text = await transcribeCloudAudio(new Float32Array(1600).fill(0.1), {
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			apiKey,
			model: "gemini-transcribe-1",
			language: "zh",
			customVocabulary: ["MusePi", "Cordis", "MusePi"],
			fetchImpl: okFetch,
		});

		expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
		expect(capturedUrl).not.toContain("key=");
		expect(capturedHeaders!.get("x-goog-api-key")).toBe(apiKey);
		expect(capturedHeaders!.get("Api-Revision")).toBe(GEMINI_INTERACTIONS_API_REVISION);
		expect(capturedBody.model).toBe("gemini-transcribe-1");
		expect(capturedBody.generation_config).toEqual({
			transcription_config: {
				mode: "smart",
				custom_vocabulary: ["MusePi", "Cordis"],
				language_codes: ["zh-CN"],
			},
		});
		const inputPart = (capturedBody.input as Array<Record<string, unknown>>)[0];
		expect(inputPart?.type).toBe("audio");
		expect(inputPart?.mime_type).toBe("audio/wav");
		expect(typeof inputPart?.data).toBe("string");
		expect(text).toBe("你好 MusePi");

		// Smart voice editing may clear all output text.
		const emptySmart = await transcribeCloudAudio(new Float32Array(800).fill(0.1), {
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			apiKey,
			model: "gemini-transcribe-1",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ steps: [{ type: "model_output", content: [] }] }), {
					status: 200,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof fetch,
		});
		expect(emptySmart).toBe("");

		// Error responses redact the API key.
		await expect(
			transcribeCloudAudio(new Float32Array(800).fill(0.1), {
				baseUrl: "https://generativelanguage.googleapis.com/v1beta",
				apiKey,
				model: "gemini-transcribe-1",
				fetchImpl: (async () => new Response(`bad key ${apiKey}`, { status: 401 })) as unknown as typeof fetch,
			}),
		).rejects.toThrow("Gemini STT HTTP 401: bad key [REDACTED]");
	});

	test("testCloudSttConnection probes Gemini model metadata with x-goog-api-key", async () => {
		let capturedUrl = "";
		let capturedKey = "";
		const okFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			capturedUrl = String(input);
			capturedKey = new Headers(init?.headers).get("x-goog-api-key") ?? "";
			return new Response(JSON.stringify({ name: "models/gemini-transcribe-1" }), { status: 200 });
		}) as unknown as typeof fetch;

		const okRes = await testCloudSttConnection({
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			apiKey: "AIzaValidGeminiKey1234567890",
			model: "gemini-transcribe-1",
			fetchImpl: okFetch,
		});
		expect(okRes.ok).toBe(true);
		expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-transcribe-1");
		expect(capturedKey).toBe("AIzaValidGeminiKey1234567890");

		const failRes = await testCloudSttConnection({
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			apiKey: "AIzaBadGeminiKey1234567890",
			model: "gemini-transcribe-1",
			fetchImpl: (async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch,
		});
		expect(failRes.ok).toBe(false);
		expect(failRes.message).toContain("401");
	});
});

describe("normalizeSpeechLevel (soft AGC)", () => {
	test("lifts quiet speech toward target RMS without clipping", () => {
		const quiet = new Float32Array(1600);
		for (let i = 0; i < quiet.length; i += 1) quiet[i] = Math.sin(i * 0.1) * 0.03;
		const boosted = normalizeSpeechLevel(quiet);
		let sumSq = 0;
		let peak = 0;
		for (const v of boosted) {
			sumSq += v * v;
			peak = Math.max(peak, Math.abs(v));
		}
		const outRms = Math.sqrt(sumSq / boosted.length);
		expect(outRms).toBeGreaterThan(0.09);
		expect(peak).toBeLessThanOrEqual(0.95);
	});

	test("leaves near-silence untouched so noise floor is not amplified", () => {
		const silence = new Float32Array(1600).fill(0.001);
		expect(normalizeSpeechLevel(silence)).toBe(silence);
	});

	test("leaves already-normal speech untouched", () => {
		const normal = new Float32Array(1600);
		for (let i = 0; i < normal.length; i += 1) normal[i] = Math.sin(i * 0.1) * 0.25;
		expect(normalizeSpeechLevel(normal)).toBe(normal);
	});
});

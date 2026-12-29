/**
 * SpeechService — local speech-to-text and text-to-speech over the daemon.
 *
 * Seam:
 * - Input: `stt.*` / `tts.*` routes, the session whose tiny/smol role rewrites
 *   spoken prose, and the global event channel every window listens on.
 * - Output: model rows with their on-disk state, transcription/synthesis
 *   results, and download progress plus both terminal outcomes as events.
 * - Lifecycle: in-flight downloads are process state. They live here so a
 *   second window (or a double-click race) reuses the running fetch instead of
 *   starting a parallel one into the same cache directory.
 */

import type {
	SttHistoryDraftEntry,
	SttHistoryListResponse,
	SttModelRow,
	SttModelStatusResponse,
	TtsModelRow,
	TtsModelStatusResponse,
	TtsRewriteResponse,
	TtsSynthesizeResponse,
} from "@musepi/pi-wire";
import type { ModelRegistry } from "../../config/model-registry";
import type { DaemonSessionHost } from "../session-host";
import type { DaemonService } from "./types";

export class SpeechService implements DaemonService {
	readonly key = "speech";
	readonly routes = {
		"stt.modelStatus": "sttModelStatus",
		"stt.modelDelete": "sttModelDelete",
		"stt.modelDownload": "sttModelDownload",
		"stt.transcribe": "sttTranscribe",
		"stt.cloudStatus": "sttCloudStatus",
		"stt.cloudTest": "sttCloudTest",
		"stt.historyAdd": "sttHistoryAdd",
		"stt.historyList": "sttHistoryList",
		"stt.historyDelete": "sttHistoryDelete",
		"stt.historyClear": "sttHistoryClear",
		"tts.rewrite": "ttsRewrite",
		"tts.synthesize": "ttsSynthesize",
		"tts.modelStatus": "ttsModelStatus",
		"tts.modelDelete": "ttsModelDelete",
		"tts.modelDownload": "ttsModelDownload",
		"voice.runtimeStatus": "voiceRuntimeStatus",
		"voice.runtimeRestart": "voiceRuntimeRestart",
	} as const;

	/** Speech-model downloads currently running (keyed by model tier key).
	 *  Guards against two windows (or a double-click race) starting parallel
	 *  fetches into the same cache directory. */
	readonly #sttDownloads = new Map<string, Promise<void>>();
	/** Local TTS model downloads, same guard contract as #sttDownloads. */
	readonly #ttsDownloads = new Map<string, Promise<void>>();

	constructor(
		private readonly host: Pick<DaemonSessionHost, "get"> & {
			broadcast(payload: Record<string, unknown>): void;
			ensureRegistry?: () => Promise<ModelRegistry | null | undefined>;
		},
	) {}

	async sttModelStatus(params: unknown): Promise<unknown> {
		// GUI voice page: which speech models are already on disk, so
		// the panel can show "ready" vs "needs download" per option.
		// `downloads` lists tiers mid-fetch so a freshly-mounted window
		// renders its progress row immediately, not after the next tick.
		const { isSttModelCached } = await import("../../stt/downloader");
		const { enabledSttModels, resolveEnabledSttModel } = await import("../../voice/engine-denylist");
		// `satisfies` (not `:`) — the wire contract in @musepi/pi-wire
		// is the single source of truth for both shells; if the shape
		// here drifts, typecheck fails instead of the UI breaking.
		// Engine components disabled from the plugin page are filtered
		// out of the catalog entirely (same list drives the settings
		// picker and this status route — one source, no drift).
		const models: SttModelRow[] = await Promise.all(
			enabledSttModels().map(async m => ({
				key: m.key,
				label: m.label,
				cached: await isSttModelCached(m.key),
			})),
		);
		// First-use guide: the tier a bare `stt.transcribe` loads
		// (settings `stt.modelName`, same resolution as the route) —
		// the client decides "guided install" vs "dictate now" from
		// this pair without duplicating settings access. Settings may
		// be uninitialized in bare harness contexts; fall back to the
		// built-in default tier (Whisper small) instead of throwing.
		// A selected tier whose engine component got disabled falls
		// back to the first enabled tier, same as the route.
		let defaultKey: string;
		try {
			const { settings: sttSettings } = await import("../../config/settings");
			defaultKey = resolveEnabledSttModel(sttSettings.get("stt.modelName") as string | undefined).key;
		} catch {
			defaultKey = resolveEnabledSttModel(undefined).key;
		}
		return {
			models,
			downloads: [...this.#sttDownloads.keys()],
			defaultKey,
			defaultCached: models.find(m => m.key === defaultKey)?.cached ?? false,
		} satisfies SttModelStatusResponse;
	}

	async sttModelDelete(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { modelKey?: string };
		if (!p.modelKey) throw new Error("modelKey required");
		const { isSttModelKey } = await import("../../stt/models");
		if (!isSttModelKey(p.modelKey)) throw new Error(`unknown speech model: ${p.modelKey}`);
		if (this.#sttDownloads.size > 0) throw new Error("stop the model download before deleting it");
		const { deleteSttModel } = await import("../../stt/downloader");
		await deleteSttModel(p.modelKey);
		return { ok: true };
	}

	async sttModelDownload(params: unknown): Promise<unknown> {
		// Kick off a speech-model download WITHOUT awaiting it: the
		// RPC client times out at 15s but Whisper tiers are GB-scale,
		// so the request must return immediately. Progress AND both
		// terminal outcomes (stt.downloadDone / stt.downloadError)
		// ride the global event stream — same channel as
		// extensions.changed — so every open window stays in sync.
		const p = (params ?? {}) as { modelKey?: string };
		if (!p.modelKey) throw new Error("modelKey required");
		const { isSttModelKey } = await import("../../stt/models");
		// Reject unknown keys explicitly: resolveSttModelSpec silently
		// falls back to the default tier, which would download a
		// GB-scale model the user never asked for.
		if (!isSttModelKey(p.modelKey)) throw new Error(`unknown speech model: ${p.modelKey}`);
		// Engine component disabled from the plugin page: the download
		// entry point closes too (status list no longer shows the tier).
		const { isVoiceEngineDisabled, sttEngineComponentId } = await import("../../voice/engine-denylist");
		if (isVoiceEngineDisabled("stt", sttEngineComponentId(p.modelKey))) {
			throw new Error(`speech engine disabled for model: ${p.modelKey}`);
		}
		const modelKey = p.modelKey;
		// Idempotent re-trigger: a second window (or a double-click
		// race) must reuse the running fetch, not start a parallel one
		// into the same cache directory. Reserve the slot SYNCHRONOUSLY
		// so a second RPC racing the dynamic import below can't slip
		// past the guard; it is replaced by the real promise right after.
		if (this.#sttDownloads.has(modelKey)) return { ok: true, alreadyRunning: true };
		this.#sttDownloads.set(modelKey, Promise.resolve());
		try {
			const { downloadSttModel } = await import("../../stt/downloader");
			const emitSttEvent = (payload: Record<string, unknown>): void => {
				this.host.broadcast(payload);
			};
			// Exactly one run per key lives in #sttDownloads at a time,
			// so the finally can drop it unconditionally.
			const run = (async (): Promise<void> => {
				try {
					await downloadSttModel(modelKey, progress => {
						emitSttEvent({
							type: "stt.downloadProgress",
							modelKey,
							percent: progress.percent,
							loaded: progress.loaded,
							total: progress.total,
							label: progress.label,
						});
					});
					emitSttEvent({ type: "stt.downloadDone", modelKey });
				} catch (err) {
					emitSttEvent({
						type: "stt.downloadError",
						modelKey,
						message: err instanceof Error ? err.message : String(err),
					});
				} finally {
					this.#sttDownloads.delete(modelKey);
				}
			})();
			this.#sttDownloads.set(modelKey, run);
		} catch (err) {
			// Setup failed (import/dispatch): release the reservation.
			this.#sttDownloads.delete(modelKey);
			throw err;
		}
		return { ok: true };
	}

	async #resolveGeminiStoredApiKey(): Promise<string | undefined> {
		const registry = await this.host.ensureRegistry?.().catch(() => undefined);
		if (!registry) return undefined;
		for (const provider of ["gemini", "google"] as const) {
			const key = await registry.getApiKeyForProvider(provider).catch(() => undefined);
			if (key?.trim()) return key.trim();
		}
		return undefined;
	}

	async sttTranscribe(params: unknown): Promise<unknown> {
		// TUI-parity speech-to-text: local sherpa-ONNX / transformers worker, or
		// optional OpenAI-compatible / Gemini cloud STT with automatic local fallback.
		const p = (params ?? {}) as { audio: number[]; modelKey?: string; language?: string };
		if (!Array.isArray(p.audio) || p.audio.length === 0) throw new Error("audio required (16kHz mono floats)");
		const { sttClient } = await import("../../stt/asr-client");
		const { resolveEnabledSttModel } = await import("../../voice/engine-denylist");
		const { settings: appSettings } = await import("../../config/settings");
		const samples = Float32Array.from(p.audio);

		if (appSettings.get("stt.provider") === "cloud") {
			const {
				buildCloudSttPrompt,
				buildCloudSttVocabulary,
				detectCloudSttEnvKey,
				isGeminiSttTarget,
				transcribeCloudAudio,
			} = await import("../../stt/cloud-stt");
			const { normalizeSpeechLevel, trimSilence } = await import("../../stt/silence-trim");
			const cleaned = normalizeSpeechLevel(trimSilence(samples));
			const fallbackLocal = appSettings.get("stt.cloudFallbackLocal") !== false;
			const cloudPrompt = appSettings.get("stt.cloudPrompt") as string | undefined;
			const wordReplacements = appSettings.get("stt.wordReplacements") as string | undefined;
			const baseUrl = appSettings.get("stt.cloudBaseUrl") as string | undefined;
			const model = appSettings.get("stt.cloudModel") as string | undefined;
			let apiKey = (appSettings.get("stt.cloudApiKey") as string | undefined)?.trim() || undefined;
			if (!apiKey && !detectCloudSttEnvKey(baseUrl, model) && isGeminiSttTarget(baseUrl, model)) {
				apiKey = await this.#resolveGeminiStoredApiKey();
			}
			try {
				const text = await transcribeCloudAudio(cleaned, {
					baseUrl,
					apiKey,
					model,
					language: p.language,
					prompt: buildCloudSttPrompt(cloudPrompt, wordReplacements),
					customVocabulary: buildCloudSttVocabulary(cloudPrompt, wordReplacements),
				});
				return { text };
			} catch (error) {
				if (!fallbackLocal) throw error;
			}
		}

		// Default follows the user's config (`stt.modelName`, TUI parity)
		// instead of a hardcoded tier — the GUI mic otherwise silently
		// uses a different model than the settings panel shows. Engine
		// components disabled from the plugin page fall back to the
		// first enabled tier (resolveEnabledSttModel), never a denied one.
		const modelKey = p.modelKey
			? resolveEnabledSttModel(p.modelKey).key
			: resolveEnabledSttModel(appSettings.get("stt.modelName") as string | undefined).key;
		const text = await sttClient.transcribe(modelKey, samples, {
			...(p.language ? { language: p.language } : {}),
		});
		return { text };
	}

	async sttCloudStatus(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { baseUrl?: string; model?: string };
		const { detectCloudSttEnvKey, isGeminiSttTarget, resolveCloudSttEndpoint } = await import("../../stt/cloud-stt");
		const { settings: appSettings } = await import("../../config/settings");
		const baseUrl = p.baseUrl ?? (appSettings.get("stt.cloudBaseUrl") as string | undefined);
		const model = p.model ?? (appSettings.get("stt.cloudModel") as string | undefined);
		const endpoint = resolveCloudSttEndpoint(baseUrl, model);
		let envKeySource: string | null = detectCloudSttEnvKey(baseUrl, model);
		if (!envKeySource && isGeminiSttTarget(baseUrl, model)) {
			const registry = await this.host.ensureRegistry?.().catch(() => undefined);
			if (registry?.authStorage.hasAuth("gemini") || registry?.authStorage.hasAuth("google")) {
				envKeySource = "Providers (Gemini)";
			}
		}
		return {
			endpoint,
			envKeySource,
		};
	}

	async sttCloudTest(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { baseUrl?: string; apiKey?: string; model?: string };
		const { detectCloudSttEnvKey, isGeminiSttTarget, testCloudSttConnection } = await import("../../stt/cloud-stt");
		const { settings: appSettings } = await import("../../config/settings");
		const baseUrl = p.baseUrl !== undefined ? p.baseUrl : (appSettings.get("stt.cloudBaseUrl") as string | undefined);
		const model = p.model !== undefined ? p.model : (appSettings.get("stt.cloudModel") as string | undefined);
		let apiKey = p.apiKey !== undefined ? p.apiKey : (appSettings.get("stt.cloudApiKey") as string | undefined);
		if (!apiKey?.trim() && !detectCloudSttEnvKey(baseUrl, model) && isGeminiSttTarget(baseUrl, model)) {
			apiKey = await this.#resolveGeminiStoredApiKey();
		}
		return await testCloudSttConnection({
			baseUrl,
			apiKey,
			model,
		});
	}

	/**
	 * Dictation history (`stt.historyEnabled` / `stt.historyRetentionDays`):
	 * finished runs land here from the composer and from global dictation.
	 * The store coerces malformed fields and assigns id/ts; this route
	 * only gates on the enabled setting and shapes the draft.
	 */
	async sttHistoryAdd(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { entry?: Partial<SttHistoryDraftEntry> };
		const entry = p.entry;
		if (!entry || typeof entry.finalText !== "string" || !entry.finalText.trim()) {
			return { ok: true, stored: false };
		}
		const { settings: appSettings } = await import("../../config/settings");
		if (appSettings.get("stt.historyEnabled") === false) return { ok: true, stored: false };
		const retentionDays = Number(appSettings.get("stt.historyRetentionDays") ?? 7);
		const { appendSttHistoryEntry, sttHistoryFilePath } = await import("../../stt/history-store");
		const stored = await appendSttHistoryEntry(
			sttHistoryFilePath(),
			{
				rawText: typeof entry.rawText === "string" ? entry.rawText : entry.finalText,
				finalText: entry.finalText,
				replacedCount: typeof entry.replacedCount === "number" ? entry.replacedCount : 0,
				cleaned: entry.cleaned === true,
				enhanced: entry.enhanced === true,
				processingMs: typeof entry.processingMs === "number" ? entry.processingMs : 0,
				audioSeconds: typeof entry.audioSeconds === "number" ? entry.audioSeconds : 0,
				modelKey: typeof entry.modelKey === "string" ? entry.modelKey : "",
				source: typeof entry.source === "string" ? entry.source : "composer",
			},
			Number.isFinite(retentionDays) ? retentionDays : 7,
		);
		return { ok: true, stored: stored !== null };
	}

	async sttHistoryList(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { query?: string; limit?: number };
		const { settings: appSettings } = await import("../../config/settings");
		const retentionDays = Number(appSettings.get("stt.historyRetentionDays") ?? 7);
		const { listSttHistoryEntries, sttHistoryFilePath } = await import("../../stt/history-store");
		const entries = await listSttHistoryEntries(sttHistoryFilePath(), {
			query: typeof p.query === "string" ? p.query : undefined,
			limit: typeof p.limit === "number" ? p.limit : undefined,
			retentionDays: Number.isFinite(retentionDays) ? retentionDays : 7,
		});
		return { entries } satisfies SttHistoryListResponse;
	}

	async sttHistoryDelete(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { id?: string };
		if (!p.id) throw new Error("id required");
		const { deleteSttHistoryEntry, sttHistoryFilePath } = await import("../../stt/history-store");
		return { ok: true, deleted: await deleteSttHistoryEntry(sttHistoryFilePath(), p.id) };
	}

	async sttHistoryClear(): Promise<unknown> {
		const { clearSttHistory, sttHistoryFilePath } = await import("../../stt/history-store");
		await clearSttHistory(sttHistoryFilePath());
		return { ok: true };
	}

	async ttsRewrite(params: unknown): Promise<unknown> {
		// Enhanced read-aloud (`tts.enhanced`): rewrite one markdown
		// block into spoken prose with the session's tiny/smol role.
		// The terminal vocalizer constructs SpeechEnhancer directly;
		// this route gives the desktop the SAME service through RPC so
		// both shells share one rewrite implementation. Returns null
		// on any failure — the caller keeps the sanitized text.
		const p = (params ?? {}) as { sessionId: string; text: string };
		if (typeof p.sessionId !== "string" || typeof p.text !== "string" || !p.text.trim()) {
			throw new Error("sessionId and text required");
		}
		const live = this.host.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const session = live.agentSession;
		if (!session.settings.get("tts.enhanced")) return { text: null } satisfies TtsRewriteResponse;
		const { SpeechEnhancer } = await import("../../tts/speech-enhancer");
		const enhancer = new SpeechEnhancer({
			settings: session.settings,
			registry: session.modelRegistry,
			sessionId: p.sessionId,
			metadataResolver: provider => session.agent.metadataForProvider(provider),
		});
		const text = await enhancer.rewrite(p.text);
		return { text } satisfies TtsRewriteResponse;
	}

	async ttsSynthesize(params: unknown): Promise<unknown> {
		// Speech synthesis: routes to Edge Neural TTS when `providers.tts` is
		// "edge", Gemini 3.8 Flash TTS when "gemini" (and no explicit local
		// `modelKey` is passed), otherwise uses Matcha-TTS / Kokoro-82M /
		// MeloTTS local models via the shared tts-client worker.
		const p = (params ?? {}) as { text: string; modelKey?: string; voice?: string; rate?: number };
		if (!p.text?.trim()) throw new Error("text required");
		const { settings: appSettings } = await import("../../config/settings");
		const { encodePcm16Base64 } = await import("../../tts/wav");
		const rawRate = typeof p.rate === "number" && Number.isFinite(p.rate) ? p.rate : appSettings.get("tts.rate");
		const rate = typeof rawRate === "number" && Number.isFinite(rawRate) ? Math.min(2, Math.max(0.5, rawRate)) : 1;
		const ttsProvider = appSettings.get("providers.tts") as string | undefined;

		if (ttsProvider === "edge" && !p.modelKey) {
			try {
				const { DEFAULT_EDGE_TTS_VOICE, isEdgeTtsVoiceId, synthesizeEdgeAudio } = await import(
					"../../tts/edge-tts"
				);
				const requestedVoice = p.voice?.trim();
				const configuredVoice = (appSettings.get("tts.edgeVoice") as string | undefined)?.trim();
				const voice = isEdgeTtsVoiceId(requestedVoice)
					? requestedVoice
					: isEdgeTtsVoiceId(configuredVoice)
						? configuredVoice
						: DEFAULT_EDGE_TTS_VOICE;
				const result = await synthesizeEdgeAudio({ text: p.text, voice, rate });
				return {
					audioBase64: Buffer.from(result.bytes).toString("base64"),
					encoding: "mp3",
					sampleRate: result.sampleRate,
					rateApplied: true,
				} satisfies TtsSynthesizeResponse;
			} catch (err) {
				return {
					audio: null,
					audioBase64: null,
					sampleRate: 0,
					error: err instanceof Error ? err.message : String(err),
				} satisfies TtsSynthesizeResponse;
			}
		}

		if (ttsProvider === "gemini" && !p.modelKey) {
			try {
				const {
					DEFAULT_GEMINI_TTS_MODEL,
					DEFAULT_GEMINI_TTS_VOICE,
					GEMINI_TTS_PRESET_VOICES,
					synthesizeGeminiAudio,
				} = await import("../../tools/gemini-tts");
				const { decodeWav } = await import("../../tts/wav");
				const registry = await this.host.ensureRegistry?.().catch(() => undefined);
				const storage = registry?.authStorage;
				const apiKey =
					storage?.hasAuth("gemini") && registry
						? registry.resolver("gemini")
						: storage?.hasAuth("google") && registry
							? registry.resolver("google")
							: Bun.env.GEMINI_API_KEY?.trim() || Bun.env.GOOGLE_API_KEY?.trim() || undefined;
				if (!apiKey) {
					return {
						audio: null,
						audioBase64: null,
						sampleRate: 0,
						error: "No Gemini API key configured (set GEMINI_API_KEY or configure Gemini in Providers)",
					} satisfies TtsSynthesizeResponse;
				}
				const model =
					(appSettings.get("tts.geminiModel") as string | undefined)?.trim() || DEFAULT_GEMINI_TTS_MODEL;
				const requestedVoice = p.voice?.trim();
				const voice =
					requestedVoice && (GEMINI_TTS_PRESET_VOICES as readonly string[]).includes(requestedVoice)
						? requestedVoice
						: (appSettings.get("tts.geminiVoice") as string | undefined)?.trim() || DEFAULT_GEMINI_TTS_VOICE;
				const result = await synthesizeGeminiAudio({
					apiKey,
					params: { model, voice, text: p.text },
					fetchImpl: fetch,
				});
				const decoded = decodeWav(result.bytes);
				if (!decoded) {
					return {
						audio: null,
						audioBase64: null,
						sampleRate: 0,
						error: "Invalid WAV audio returned by Gemini TTS",
					} satisfies TtsSynthesizeResponse;
				}
				return {
					audioBase64: encodePcm16Base64(decoded.pcm),
					encoding: "pcm16le",
					sampleRate: decoded.sampleRate,
					rateApplied: false,
				} satisfies TtsSynthesizeResponse;
			} catch (err) {
				return {
					audio: null,
					audioBase64: null,
					sampleRate: 0,
					error: err instanceof Error ? err.message : String(err),
				} satisfies TtsSynthesizeResponse;
			}
		}

		const { ttsClient } = await import("../../tts/tts-client");
		const { resolveEnabledTtsModel } = await import("../../voice/engine-denylist");
		// Default follows the user's config (`tts.localModel`, TUI
		// parity) instead of the hardcoded model key.
		const configured = appSettings.get("tts.localModel") as string | undefined;
		// Engine components disabled from the plugin page fall back to
		// the first enabled tier (resolveEnabledTtsModel) — same
		// resolution the modelStatus route reports as defaultKey.
		const modelKey = resolveEnabledTtsModel(p.modelKey ?? configured).key;
		// A failure resolves `audio: null` — without the worker's error
		// text the GUI cannot tell "模型未下载" from "合成失败", so the
		// client's onError hook captures it and the response carries it.
		let failure: string | undefined;
		const audio = await ttsClient.synthesize(modelKey as never, p.text, {
			...(p.voice ? { voice: p.voice } : {}),
			speed: rate,
			onError: message => {
				failure = message;
			},
		});
		if (!audio) {
			return {
				audio: null,
				audioBase64: null,
				sampleRate: 0,
				error: failure ?? "synthesis failed",
			} satisfies TtsSynthesizeResponse;
		}
		return {
			audioBase64: encodePcm16Base64(audio.pcm),
			encoding: "pcm16le",
			sampleRate: audio.sampleRate,
			rateApplied: true,
		} satisfies TtsSynthesizeResponse;
	}

	async ttsModelStatus(params: unknown): Promise<unknown> {
		// GUI voice page (stt.modelStatus parity): which local TTS tiers
		// are already on disk, so the 朗读模型 card can show "ready" vs
		// "needs download" per option. `downloads` lists model keys
		// mid-fetch so a freshly-mounted window renders its progress
		// row immediately, not after the next tick.
		const { isTtsModelCached } = await import("../../tts/downloader");
		const { enabledTtsModels, resolveEnabledTtsModel } = await import("../../voice/engine-denylist");
		// `satisfies` (not `:`) — the wire contract in @musepi/pi-wire
		// is the single source of truth for both shells; if the shape
		// here drifts, typecheck fails instead of the UI breaking.
		// Engine components disabled from the plugin page are filtered
		// out of the catalog entirely (settings picker reads the same
		// route — one source, no drift).
		const models: TtsModelRow[] = await Promise.all(
			enabledTtsModels().map(async m => ({
				key: m.key,
				label: m.label,
				cached: await isTtsModelCached(m.key),
				// The tier's voice catalog drives the picker's per-tier
				// voice radios (tts.localVoice): catalog order is the
				// sherpa sid order, so the GUI must never invent ids.
				voices: m.voices.map(voice => ({
					id: voice.id,
					label: voice.label,
					...(voice.gender ? { gender: voice.gender } : {}),
					...(voice.lang ? { lang: voice.lang } : {}),
				})),
			})),
		);
		// The card's radio seed follows the user's config (`tts.localModel`,
		// same resolution as tts.synthesize). Settings may be uninitialized
		// in bare harness contexts; fall back to the built-in default tier.
		// A selected tier whose engine component got disabled falls back
		// to the first enabled tier, same as the synthesis route.
		let defaultKey: string;
		try {
			const { settings: ttsSettings } = await import("../../config/settings");
			defaultKey = resolveEnabledTtsModel(ttsSettings.get("tts.localModel") as string | undefined).key;
		} catch {
			defaultKey = resolveEnabledTtsModel(undefined).key;
		}
		return { models, downloads: [...this.#ttsDownloads.keys()], defaultKey } satisfies TtsModelStatusResponse;
	}

	async ttsModelDelete(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { modelKey?: string };
		if (!p.modelKey) throw new Error("modelKey required");
		const { isTtsLocalModelKey } = await import("../../tts/models");
		if (!isTtsLocalModelKey(p.modelKey)) throw new Error(`unknown TTS model: ${p.modelKey}`);
		if (this.#ttsDownloads.size > 0) throw new Error("stop the model download before deleting it");
		const { deleteTtsModel } = await import("../../tts/downloader");
		await deleteTtsModel(p.modelKey);
		return { ok: true };
	}

	async ttsModelDownload(params: unknown): Promise<unknown> {
		// Kick off a local TTS model download WITHOUT awaiting it —
		// stt.modelDownload parity (the fetch outlives the RPC timeout).
		// Progress AND both terminal outcomes (tts.downloadDone /
		// tts.downloadError) ride the global event stream, so every
		// open window stays in sync.
		const p = (params ?? {}) as { modelKey?: string };
		if (!p.modelKey) throw new Error("modelKey required");
		const { isTtsLocalModelKey } = await import("../../tts/models");
		// Reject unknown keys explicitly: downloadTtsModel would silently
		// return false, leaving the GUI's progress row hanging forever.
		if (!isTtsLocalModelKey(p.modelKey)) throw new Error(`unknown TTS model: ${p.modelKey}`);
		// Engine component disabled from the plugin page: the download
		// entry point closes too (status list no longer shows the tier).
		const { isVoiceEngineDisabled } = await import("../../voice/engine-denylist");
		if (isVoiceEngineDisabled("tts", p.modelKey)) {
			throw new Error(`TTS engine disabled for model: ${p.modelKey}`);
		}
		const modelKey = p.modelKey;
		// Idempotent re-trigger: a second window (or a double-click
		// race) must reuse the running fetch, not start a parallel one
		// into the same cache directory. Reserve the slot SYNCHRONOUSLY
		// so a second RPC racing the dynamic import below can't slip
		// past the guard; it is replaced by the real promise right after.
		if (this.#ttsDownloads.has(modelKey)) return { ok: true, alreadyRunning: true };
		this.#ttsDownloads.set(modelKey, Promise.resolve());
		try {
			const { downloadTtsModel } = await import("../../tts/downloader");
			const emitTtsEvent = (payload: Record<string, unknown>): void => {
				this.host.broadcast(payload);
			};
			// Exactly one run per key lives in #ttsDownloads at a time,
			// so the finally can drop it unconditionally.
			const run = (async (): Promise<void> => {
				try {
					let downloadError: string | undefined;
					const ok = await downloadTtsModel(
						modelKey,
						progress => {
							emitTtsEvent({
								type: "tts.downloadProgress",
								modelKey,
								percent: progress.percent ?? 0,
								label: progress.stage,
								...(progress.loaded !== undefined ? { loaded: progress.loaded } : {}),
								...(progress.total !== undefined ? { total: progress.total } : {}),
							});
						},
						undefined,
						message => {
							downloadError = message;
						},
					);
					// Preserve the worker's actionable failure text; use the generic
					// message only when a false result has no diagnostic.
					if (!ok) throw new Error(downloadError ?? "TTS model download failed");
					emitTtsEvent({ type: "tts.downloadDone", modelKey });
				} catch (err) {
					emitTtsEvent({
						type: "tts.downloadError",
						modelKey,
						message: err instanceof Error ? err.message : String(err),
					});
				} finally {
					this.#ttsDownloads.delete(modelKey);
				}
			})();
			this.#ttsDownloads.set(modelKey, run);
		} catch (err) {
			// Setup failed (import/dispatch): release the reservation.
			this.#ttsDownloads.delete(modelKey);
			throw err;
		}
		return { ok: true };
	}

	async voiceRuntimeStatus(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { forceRefresh?: boolean };
		const { settings: appSettings } = await import("../../config/settings");
		const { probeVoiceRuntime } = await import("../../voice/runtime-probe");
		let geminiConfigured = Boolean(Bun.env.GEMINI_API_KEY?.trim() || Bun.env.GOOGLE_API_KEY?.trim());
		if (!geminiConfigured) {
			const registry = await this.host.ensureRegistry?.().catch(() => undefined);
			if (registry?.authStorage.hasAuth("gemini") || registry?.authStorage.hasAuth("google")) {
				geminiConfigured = true;
			}
		}
		return probeVoiceRuntime({
			forceRefresh: p.forceRefresh === true,
			hasGeminiCredentials: geminiConfigured,
			settings: {
				device: (appSettings.get("providers.tinyModelDevice") as string | undefined) ?? "default",
				cpuThreads: Number(appSettings.get("voice.cpuThreads") ?? 0),
				dmlDeviceId: Number(appSettings.get("voice.dmlDeviceId") ?? -1),
				sherpaRuntimeDir: (appSettings.get("voice.sherpaRuntimeDir") as string | undefined) ?? "",
			},
		});
	}

	async voiceRuntimeRestart(): Promise<unknown> {
		const { clearVoiceRuntimeProbeCache } = await import("../../voice/runtime-probe");
		const { ttsClient } = await import("../../tts/tts-client");
		const { sttClient } = await import("../../stt/asr-client");
		clearVoiceRuntimeProbeCache();
		await Promise.all([ttsClient.terminate(), sttClient.terminate()]);
		return { ok: true };
	}
}

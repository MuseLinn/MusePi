/**
 * Cross-platform native speech input/output bridge.
 *
 * Routes dictation (STT) and read-aloud (TTS) in strict shell-capability order:
 *   1. HarmonyOS `window.harmonyNative` (`@kit.CoreSpeechKit`)
 *   2. Android Capacitor `MuseNativeSpeech` (`NativeSpeechPlugin.java`)
 *   3. Web Speech API fallback (`SpeechRecognition` + `window.speechSynthesis`)
 */

import { t } from "../i18n/index.js";
import { isHarmonyShell } from "./capacitor";
import { getNativeSpeechPlugin } from "./capacitor-plugins";

export type NativeSpeechBackend = "harmony" | "android" | "web" | "none";
export type NativeDictationState = "idle" | "listening" | "processing";

export interface NativeSpeechVoice {
	id: string;
	name: string;
	locale: string;
	networkRequired?: boolean;
}

export interface NativeSpeechCapabilities {
	backend: NativeSpeechBackend;
	recognitionAvailable: boolean;
	synthesisAvailable: boolean;
	ttsStatus: "ready" | "initializing" | "unavailable";
	voices: NativeSpeechVoice[];
	locales: string[];
}

export interface StartNativeDictationOptions {
	/** BCP-47 locale tag such as `zh-CN` or `en-US`. */
	locale?: string;
	onPartial?: (text: string) => void;
	onFinal: (text: string) => void;
	onError?: (message: string) => void;
	onStateChange?: (state: NativeDictationState) => void;
}

export interface NativeDictationHandle {
	readonly backend: NativeSpeechBackend;
	stop: () => Promise<void>;
	abort: () => Promise<void>;
}

export interface SpeakNativeTextOptions {
	text: string;
	locale?: string;
	/** 0.5 – 2.0 speech rate multiplier. */
	rate?: number;
	/** 0.5 – 2.0 pitch multiplier. */
	pitch?: number;
	voiceId?: string;
	onEnd?: () => void;
	onError?: (message: string) => void;
}

export interface SpeakNativeResult {
	started: boolean;
	backend: NativeSpeechBackend;
	utteranceId?: string;
	error?: string;
}

interface HarmonySpeechBridge {
	getSpeechCapabilities?: () => unknown;
	startDictation?: (locale?: string) => unknown;
	stopDictation?: () => unknown;
	speakText?: (text: string, locale?: string, rate?: number, pitch?: number) => unknown;
	speak?: (text: string, locale?: string, rate?: number, pitch?: number) => unknown;
	stopSpeaking?: () => unknown;
}

interface PluginListenerHandle {
	remove: () => Promise<void> | void;
}

interface AndroidSpeechCapabilitiesRaw {
	recognitionAvailable?: boolean;
	synthesisAvailable?: boolean;
	ttsStatus?: string;
	voices?: Array<{ id?: string; name?: string; locale?: string; networkRequired?: boolean }>;
	locales?: string[];
}

interface AndroidSpeechPlugin {
	getCapabilities?: () => Promise<AndroidSpeechCapabilitiesRaw> | AndroidSpeechCapabilitiesRaw;
	startDictation?: (options?: { locale?: string }) => Promise<{ started?: boolean; locale?: string }>;
	stopDictation?: (options?: { abort?: boolean }) => Promise<{ stopped?: boolean }>;
	speak?: (options: {
		text: string;
		locale?: string;
		rate?: number;
		pitch?: number;
		voiceId?: string;
	}) => Promise<{ started?: boolean; utteranceId?: string }>;
	stopSpeaking?: () => Promise<{ stopped?: boolean }>;
	addListener?: (
		eventName: string,
		listener: (payload: Record<string, unknown>) => void,
	) => Promise<PluginListenerHandle> | PluginListenerHandle;
}

interface CapacitorSpeechWindow {
	isNativePlatform?: () => boolean;
	nativePromise?: <T = unknown>(
		pluginName: string,
		methodName: string,
		options?: Record<string, unknown>,
	) => Promise<T>;
	Plugins?: {
		MuseNativeSpeech?: AndroidSpeechPlugin;
	};
}

interface WebSpeechRecognitionAlternative {
	transcript: string;
}

interface WebSpeechRecognitionResult {
	isFinal: boolean;
	0: WebSpeechRecognitionAlternative;
}

interface WebSpeechRecognitionEvent {
	resultIndex: number;
	results: ArrayLike<WebSpeechRecognitionResult>;
}

interface WebSpeechRecognition {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	onresult: ((event: WebSpeechRecognitionEvent) => void) | null;
	onerror: ((event: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	stop: () => void;
	abort: () => void;
}

type WebSpeechRecognitionCtor = new () => WebSpeechRecognition;

interface HarmonyWindowSpeechCallbacks {
	__harmonySpeechPartial?: (text: string) => void;
	__harmonySpeechFinal?: (text: string) => void;
	__harmonySpeechError?: (message: string) => void;
	__harmonySpeechState?: (state: string) => void;
	__harmonySpeechTtsDone?: () => void;
	__harmonySpeechTtsError?: (message: string) => void;
}

let activeDictationStop: (() => Promise<void>) | null = null;
let activeTtsListenerCleanup: (() => void) | null = null;

function readHarmonySpeechBridge(): HarmonySpeechBridge | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { harmonyNative?: HarmonySpeechBridge }).harmonyNative;
}

function hasHarmonySpeechSurface(bridge: HarmonySpeechBridge | undefined): bridge is HarmonySpeechBridge {
	if (!bridge) return false;
	return (
		typeof bridge.getSpeechCapabilities === "function" ||
		typeof bridge.startDictation === "function" ||
		typeof bridge.speakText === "function" ||
		typeof bridge.speak === "function"
	);
}

function readCapacitorSpeechBridge(): CapacitorSpeechWindow | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { Capacitor?: CapacitorSpeechWindow }).Capacitor;
}

function readAndroidSpeechPlugin(): AndroidSpeechPlugin | null {
	const registered = getNativeSpeechPlugin() as AndroidSpeechPlugin | null;
	if (registered) return registered;
	const cap = readCapacitorSpeechBridge();
	if (!cap) return null;
	if (cap.isNativePlatform?.() === true && typeof cap.nativePromise === "function") {
		const nativePromise = cap.nativePromise.bind(cap);
		return {
			getCapabilities: () => nativePromise<AndroidSpeechCapabilitiesRaw>("MuseNativeSpeech", "getCapabilities", {}),
			startDictation: options => nativePromise("MuseNativeSpeech", "startDictation", options ?? {}),
			stopDictation: options => nativePromise("MuseNativeSpeech", "stopDictation", options ?? {}),
			speak: options => nativePromise("MuseNativeSpeech", "speak", options),
			stopSpeaking: () => nativePromise("MuseNativeSpeech", "stopSpeaking", {}),
		};
	}
	return null;
}

function readWebRecognitionCtor(): WebSpeechRecognitionCtor | null {
	if (typeof window === "undefined") return null;
	const win = window as unknown as {
		SpeechRecognition?: WebSpeechRecognitionCtor;
		webkitSpeechRecognition?: WebSpeechRecognitionCtor;
	};
	return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function defaultLocaleTag(): string {
	if (typeof navigator !== "undefined" && typeof navigator.language === "string" && navigator.language.trim() !== "") {
		return navigator.language.startsWith("zh") ? "zh-CN" : navigator.language;
	}
	return "en-US";
}

function clampMultiplier(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value)) return 1.0;
	return Math.max(0.5, Math.min(2.0, value));
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
	if (typeof raw === "object" && raw !== null) return raw as Record<string, unknown>;
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (trimmed === "") return null;
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
		} catch {
			return null;
		}
	}
	return null;
}

function normalizeVoices(raw: unknown): NativeSpeechVoice[] {
	if (!Array.isArray(raw)) return [];
	const out: NativeSpeechVoice[] = [];
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) continue;
		const record = entry as { id?: unknown; name?: unknown; locale?: unknown; networkRequired?: unknown };
		const id = typeof record.id === "string" && record.id !== "" ? record.id : String(record.name ?? "");
		const name = typeof record.name === "string" && record.name !== "" ? record.name : id;
		const locale = typeof record.locale === "string" ? record.locale : "";
		if (id === "" && name === "") continue;
		out.push({
			id,
			name,
			locale,
			...(typeof record.networkRequired === "boolean" ? { networkRequired: record.networkRequired } : {}),
		});
	}
	return out;
}

function normalizeLocales(raw: unknown, voices: readonly NativeSpeechVoice[]): string[] {
	const set = new Set<string>();
	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (typeof item === "string" && item.trim() !== "") set.add(item.trim());
		}
	}
	for (const voice of voices) {
		if (voice.locale !== "") set.add(voice.locale);
	}
	return [...set];
}

function readWebCapabilities(): NativeSpeechCapabilities {
	const recognitionAvailable = readWebRecognitionCtor() !== null;
	const hasSynthesis = typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";
	const voices: NativeSpeechVoice[] = [];
	if (hasSynthesis) {
		try {
			for (const voice of window.speechSynthesis.getVoices()) {
				voices.push({
					id: voice.voiceURI || voice.name,
					name: voice.name,
					locale: voice.lang,
					networkRequired: !voice.localService,
				});
			}
		} catch {
			// Ignore unavailable voice lists in constrained WebViews.
		}
	}
	const locales = normalizeLocales(undefined, voices);
	return {
		backend: recognitionAvailable || hasSynthesis ? "web" : "none",
		recognitionAvailable,
		synthesisAvailable: hasSynthesis,
		ttsStatus: hasSynthesis ? "ready" : "unavailable",
		voices,
		locales,
	};
}

/** Query speech recognition and synthesis capabilities in HarmonyOS → Android → Web order. */
export async function getNativeSpeechCapabilities(): Promise<NativeSpeechCapabilities> {
	if (isHarmonyShell()) {
		const harmony = readHarmonySpeechBridge();
		if (hasHarmonySpeechSurface(harmony)) {
			try {
				if (typeof harmony.getSpeechCapabilities === "function") {
					const raw = await Promise.resolve(harmony.getSpeechCapabilities());
					const parsed = parseJsonObject(raw);
					if (parsed) {
						const voices = normalizeVoices(parsed.voices);
						const recognitionAvailable = Boolean(parsed.recognitionAvailable ?? parsed.recognition);
						const synthesisAvailable = Boolean(parsed.synthesisAvailable ?? parsed.synthesis);
						const rawStatus = typeof parsed.ttsStatus === "string" ? parsed.ttsStatus : undefined;
						const ttsStatus =
							rawStatus === "ready" || rawStatus === "initializing" || rawStatus === "unavailable"
								? rawStatus
								: synthesisAvailable
									? "ready"
									: "unavailable";
						return {
							backend: "harmony",
							recognitionAvailable,
							synthesisAvailable,
							ttsStatus,
							voices,
							locales: normalizeLocales(parsed.locales, voices),
						};
					}
				}
				return {
					backend: "harmony",
					recognitionAvailable: typeof harmony.startDictation === "function",
					synthesisAvailable: typeof harmony.speakText === "function" || typeof harmony.speak === "function",
					ttsStatus:
						typeof harmony.speakText === "function" || typeof harmony.speak === "function"
							? "ready"
							: "unavailable",
					voices: [],
					locales: [defaultLocaleTag()],
				};
			} catch {
				// Fall through to Android / Web when Harmony bridge throws.
			}
		}
	}

	const android = readAndroidSpeechPlugin();
	if (android?.getCapabilities) {
		try {
			const raw = await Promise.resolve(android.getCapabilities());
			const voices = normalizeVoices(raw?.voices);
			const recognitionAvailable = Boolean(raw?.recognitionAvailable);
			const synthesisAvailable = Boolean(raw?.synthesisAvailable);
			const rawStatus = raw?.ttsStatus;
			const ttsStatus =
				rawStatus === "ready" || rawStatus === "initializing" || rawStatus === "unavailable"
					? rawStatus
					: synthesisAvailable
						? "ready"
						: "unavailable";
			return {
				backend: "android",
				recognitionAvailable,
				synthesisAvailable,
				ttsStatus,
				voices,
				locales: normalizeLocales(raw?.locales, voices),
			};
		} catch {
			// Fall through to Web Speech API.
		}
	}

	return readWebCapabilities();
}

/** Start speech dictation using HarmonyOS → Android `MuseNativeSpeech` → Web Speech API. */
export async function startNativeDictation(
	options: StartNativeDictationOptions,
): Promise<NativeDictationHandle | null> {
	const locale = options.locale?.trim() || defaultLocaleTag();
	if (activeDictationStop) {
		await activeDictationStop().catch(() => {});
		activeDictationStop = null;
	}

	// 1. HarmonyOS native bridge
	if (isHarmonyShell()) {
		const harmony = readHarmonySpeechBridge();
		if (typeof harmony?.startDictation === "function") {
			const win = window as unknown as HarmonyWindowSpeechCallbacks;
			let settled = false;
			const detach = (): void => {
				delete win.__harmonySpeechPartial;
				delete win.__harmonySpeechFinal;
				delete win.__harmonySpeechError;
				delete win.__harmonySpeechState;
			};
			win.__harmonySpeechPartial = (text: string) => {
				if (!settled && text.trim() !== "") options.onPartial?.(text.trim());
			};
			win.__harmonySpeechFinal = (text: string) => {
				if (settled) return;
				settled = true;
				detach();
				activeDictationStop = null;
				options.onStateChange?.("idle");
				options.onFinal(text.trim());
			};
			win.__harmonySpeechError = (message: string) => {
				if (settled) return;
				settled = true;
				detach();
				activeDictationStop = null;
				options.onStateChange?.("idle");
				options.onError?.(message);
			};
			win.__harmonySpeechState = (state: string) => {
				if (state === "listening" || state === "processing" || state === "idle") {
					options.onStateChange?.(state);
				}
			};
			try {
				const started = await Promise.resolve(harmony.startDictation(locale));
				if (started === false) {
					detach();
					options.onStateChange?.("idle");
					options.onError?.("speech recognition unavailable");
					return null;
				}
				options.onStateChange?.("listening");
				const stopFn = async (): Promise<void> => {
					settled = true;
					detach();
					activeDictationStop = null;
					await Promise.resolve(harmony.stopDictation?.()).catch(() => {});
					options.onStateChange?.("idle");
				};
				activeDictationStop = stopFn;
				return { backend: "harmony", stop: stopFn, abort: stopFn };
			} catch (err) {
				detach();
				options.onError?.(err instanceof Error ? err.message : String(err));
				return null;
			}
		}
	}

	// 2. Android Capacitor MuseNativeSpeech plugin
	const android = readAndroidSpeechPlugin();
	if (android?.startDictation) {
		const handles: PluginListenerHandle[] = [];
		let settled = false;
		const cleanupListeners = async (): Promise<void> => {
			const toRemove = handles.splice(0, handles.length);
			for (const handle of toRemove) {
				try {
					await Promise.resolve(handle.remove());
				} catch {
					// Ignore listener removal errors.
				}
			}
		};
		try {
			if (typeof android.addListener === "function") {
				handles.push(
					await Promise.resolve(
						android.addListener("speechPartial", payload => {
							if (settled) return;
							const text = typeof payload.text === "string" ? payload.text.trim() : "";
							if (text !== "") options.onPartial?.(text);
						}),
					),
				);
				handles.push(
					await Promise.resolve(
						android.addListener("speechFinal", payload => {
							if (settled) return;
							settled = true;
							activeDictationStop = null;
							void cleanupListeners();
							options.onStateChange?.("idle");
							const text = typeof payload.text === "string" ? payload.text.trim() : "";
							options.onFinal(text);
						}),
					),
				);
				handles.push(
					await Promise.resolve(
						android.addListener("speechError", payload => {
							if (settled) return;
							settled = true;
							activeDictationStop = null;
							void cleanupListeners();
							options.onStateChange?.("idle");
							const msg =
								typeof payload.message === "string" && payload.message !== ""
									? payload.message
									: typeof payload.code === "string"
										? payload.code
										: "speech recognition error";
							options.onError?.(msg);
						}),
					),
				);
				handles.push(
					await Promise.resolve(
						android.addListener("speechState", payload => {
							const state = payload.state;
							if (state === "listening" || state === "processing" || state === "idle") {
								options.onStateChange?.(state);
							}
						}),
					),
				);
			}

			await android.startDictation({ locale });
			options.onStateChange?.("listening");

			const stop = async (): Promise<void> => {
				activeDictationStop = null;
				await android.stopDictation?.({ abort: false }).catch(() => {});
			};
			const abort = async (): Promise<void> => {
				settled = true;
				activeDictationStop = null;
				await cleanupListeners();
				await android.stopDictation?.({ abort: true }).catch(() => {});
				options.onStateChange?.("idle");
			};
			activeDictationStop = abort;
			return { backend: "android", stop, abort };
		} catch (err) {
			await cleanupListeners();
			options.onError?.(err instanceof Error ? err.message : String(err));
			return null;
		}
	}

	// 3. Web Speech API fallback
	const Ctor = readWebRecognitionCtor();
	if (!Ctor) {
		options.onError?.("speech recognition unavailable");
		return null;
	}
	const recognition = new Ctor();
	recognition.lang = locale;
	recognition.continuous = false;
	recognition.interimResults = true;

	let finalTranscript = "";
	let latestInterim = "";
	let aborted = false;

	recognition.onresult = (event: WebSpeechRecognitionEvent) => {
		if (aborted) return;
		let interim = "";
		for (let i = event.resultIndex; i < event.results.length; i += 1) {
			const res = event.results[i];
			const text = res?.[0]?.transcript ?? "";
			if (res?.isFinal) finalTranscript += text;
			else interim += text;
		}
		const preview = `${finalTranscript}${interim}`.trim();
		if (preview !== "") {
			latestInterim = preview;
			options.onPartial?.(preview);
		}
	};
	recognition.onerror = (event: { error?: string }) => {
		if (aborted || event.error === "aborted") return;
		if (event.error !== "no-speech") {
			options.onError?.(event.error ? `speech error: ${event.error}` : "speech recognition error");
		}
	};
	recognition.onend = () => {
		activeDictationStop = null;
		if (aborted) return;
		options.onStateChange?.("idle");
		const resolved = (finalTranscript || latestInterim).trim();
		if (resolved !== "") options.onFinal(resolved);
		else options.onError?.("no speech detected");
	};

	try {
		recognition.start();
		options.onStateChange?.("listening");
	} catch (err) {
		options.onError?.(err instanceof Error ? err.message : String(err));
		return null;
	}

	const stop = async (): Promise<void> => {
		try {
			recognition.stop();
		} catch {
			// Already stopped.
		}
	};
	const abort = async (): Promise<void> => {
		aborted = true;
		activeDictationStop = null;
		try {
			recognition.abort();
		} catch {
			// Already stopped.
		}
		options.onStateChange?.("idle");
	};
	activeDictationStop = abort;
	return { backend: "web", stop, abort };
}

/** Stop any currently active native or web dictation session. */
export async function stopNativeDictation(): Promise<void> {
	if (activeDictationStop) {
		const stop = activeDictationStop;
		activeDictationStop = null;
		await stop();
		return;
	}
	if (isHarmonyShell()) {
		await Promise.resolve(readHarmonySpeechBridge()?.stopDictation?.()).catch(() => {});
		return;
	}
	const android = readAndroidSpeechPlugin();
	if (android?.stopDictation) {
		await android.stopDictation({ abort: false }).catch(() => {});
	}
}

/** Speak text via HarmonyOS → Android `MuseNativeSpeech` → Web SpeechSynthesis. */
export async function speakNativeText(options: SpeakNativeTextOptions): Promise<SpeakNativeResult> {
	const text = options.text.trim();
	if (text === "") {
		return { started: false, backend: "none", error: "Speech text must not be empty" };
	}
	const locale = options.locale?.trim() || defaultLocaleTag();
	const rate = clampMultiplier(options.rate);
	const pitch = clampMultiplier(options.pitch);

	if (activeTtsListenerCleanup) {
		activeTtsListenerCleanup();
		activeTtsListenerCleanup = null;
	}

	// 1. HarmonyOS native TTS
	if (isHarmonyShell()) {
		const harmony = readHarmonySpeechBridge();
		const speakFn = harmony?.speakText ?? harmony?.speak;
		if (typeof speakFn === "function") {
			const win = window as unknown as HarmonyWindowSpeechCallbacks;
			let settled = false;
			const cleanup = (): void => {
				delete win.__harmonySpeechTtsDone;
				delete win.__harmonySpeechTtsError;
			};
			win.__harmonySpeechTtsDone = () => {
				if (settled) return;
				settled = true;
				cleanup();
				if (activeTtsListenerCleanup === cleanup) activeTtsListenerCleanup = null;
				options.onEnd?.();
			};
			win.__harmonySpeechTtsError = (message: string) => {
				if (settled) return;
				settled = true;
				cleanup();
				if (activeTtsListenerCleanup === cleanup) activeTtsListenerCleanup = null;
				options.onError?.(message || "speech synthesis failed");
			};
			activeTtsListenerCleanup = cleanup;
			try {
				const started = await Promise.resolve(speakFn.call(harmony, text, locale, rate, pitch));
				if (started === false) {
					settled = true;
					cleanup();
					if (activeTtsListenerCleanup === cleanup) activeTtsListenerCleanup = null;
					const message = t("shell.nativeSpeechBackendNone");
					options.onError?.(message);
					return { started: false, backend: "harmony", error: message };
				}
				return { started: true, backend: "harmony" };
			} catch (err) {
				settled = true;
				cleanup();
				if (activeTtsListenerCleanup === cleanup) activeTtsListenerCleanup = null;
				const message = err instanceof Error ? err.message : String(err);
				options.onError?.(message);
				return { started: false, backend: "harmony", error: message };
			}
		}
	}

	// 2. Android Capacitor MuseNativeSpeech plugin
	const android = readAndroidSpeechPlugin();
	if (android?.speak) {
		let listenerHandle: PluginListenerHandle | null = null;
		let targetUtteranceId: string | undefined;
		const cleanup = (): void => {
			if (!listenerHandle) return;
			const toRemove = listenerHandle;
			listenerHandle = null;
			void Promise.resolve(toRemove.remove()).catch(() => {});
		};
		try {
			if (typeof android.addListener === "function") {
				listenerHandle = await Promise.resolve(
					android.addListener("speechTtsState", payload => {
						const utteranceId = typeof payload.utteranceId === "string" ? payload.utteranceId : undefined;
						if (targetUtteranceId && utteranceId && utteranceId !== targetUtteranceId) return;
						if (payload.state === "done") {
							cleanup();
							activeTtsListenerCleanup = null;
							options.onEnd?.();
						} else if (payload.state === "error") {
							cleanup();
							activeTtsListenerCleanup = null;
							options.onError?.(typeof payload.error === "string" ? payload.error : "speech synthesis failed");
						}
					}),
				);
				activeTtsListenerCleanup = cleanup;
			}
			const res = await android.speak({
				text,
				locale,
				rate,
				pitch,
				...(options.voiceId ? { voiceId: options.voiceId } : {}),
			});
			targetUtteranceId = res?.utteranceId;
			return {
				started: res?.started !== false,
				backend: "android",
				utteranceId: res?.utteranceId,
			};
		} catch (err) {
			cleanup();
			activeTtsListenerCleanup = null;
			const message = err instanceof Error ? err.message : String(err);
			options.onError?.(message);
			return { started: false, backend: "android", error: message };
		}
	}

	// 3. Web SpeechSynthesis fallback
	if (typeof window === "undefined" || typeof window.speechSynthesis === "undefined") {
		const message = t("shell.nativeSpeechBackendNone");
		options.onError?.(message);
		return { started: false, backend: "none", error: message };
	}

	try {
		window.speechSynthesis.cancel();
		const utterance = new SpeechSynthesisUtterance(text);
		utterance.lang = locale;
		utterance.rate = rate;
		utterance.pitch = pitch;
		const voices = window.speechSynthesis.getVoices();
		if (options.voiceId) {
			const exact = voices.find(v => v.voiceURI === options.voiceId || v.name === options.voiceId);
			if (exact) utterance.voice = exact;
		} else {
			const base = locale.split("-")[0] ?? "";
			const matched =
				voices.find(v => v.lang === locale) ??
				voices.find(v => v.lang.startsWith(base) && v.localService) ??
				voices.find(v => v.lang.startsWith(base));
			if (matched) utterance.voice = matched;
		}
		utterance.onend = () => options.onEnd?.();
		utterance.onerror = event => {
			if (event.error === "interrupted" || event.error === "canceled") return;
			options.onError?.(`speech synthesis error: ${event.error ?? "unknown"}`);
		};
		window.speechSynthesis.speak(utterance);
		return { started: true, backend: "web" };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		options.onError?.(message);
		return { started: false, backend: "web", error: message };
	}
}

/** Stop any active TTS playback across HarmonyOS, Android, and Web backends. */
export async function stopNativeSpeaking(): Promise<void> {
	if (activeTtsListenerCleanup) {
		activeTtsListenerCleanup();
		activeTtsListenerCleanup = null;
	}
	if (isHarmonyShell()) {
		const harmony = readHarmonySpeechBridge();
		if (typeof harmony?.stopSpeaking === "function") {
			await Promise.resolve(harmony.stopSpeaking()).catch(() => {});
			return;
		}
	}
	const android = readAndroidSpeechPlugin();
	if (android?.stopSpeaking) {
		await android.stopSpeaking().catch(() => {});
		return;
	}
	if (typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined") {
		try {
			window.speechSynthesis.cancel();
		} catch {
			// Ignore unavailable speechSynthesis teardown.
		}
	}
}

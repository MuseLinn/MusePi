import { speechRecognizer, textToSpeech } from '@kit.CoreSpeechKit';
import { TextReader } from '@kit.SpeechKit';
import { audio } from '@kit.AudioKit';
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const TAG: string = 'MuseSpeech';
const DOMAIN: number = 0x0000;

export type SpeechEngineState = 'idle' | 'initializing' | 'ready' | 'speaking' | 'unavailable' | 'error';
export type SpeechRecognizerState = 'idle' | 'probing' | 'ready' | 'listening' | 'unavailable' | 'error';
export type TextReaderState = 'idle' | 'playing' | 'unavailable' | 'error';

export const SPEECH_SPEED_MIN: number = 0.5;
export const SPEECH_SPEED_MAX: number = 2.0;
export const SPEECH_PITCH_MIN: number = 0.5;
export const SPEECH_PITCH_MAX: number = 2.0;

export interface SpeechVoiceParams {
	style: string;
	speed: number;
	pitch: number;
	volume: number;
}

export interface SpeechVoiceOption {
	person: number;
	language: string;
	gender: string;
	style: string;
	description: string;
	status: string;
	label: string;
}

export interface SpeechEngineSnapshot {
	state: SpeechEngineState;
	language: string;
	person: number;
	voiceCount: number;
	voices: SpeechVoiceOption[];
	lastError: string;
}

export interface SpeechRecognizerSnapshot {
	state: SpeechRecognizerState;
	supportedLanguages: string[];
	transcript: string;
	isFinal: boolean;
	lastError: string;
}

export interface TextReaderSnapshot {
	available: boolean;
	state: TextReaderState;
	lastError: string;
}

/** Clamp TTS speed to CoreSpeechKit's supported 0.5x–2.0x band (0.05 precision). */
export function clampSpeechSpeed(speed: number): number {
	const safe = Number.isFinite(speed) ? speed : 1.0;
	const clamped = Math.min(SPEECH_SPEED_MAX, Math.max(SPEECH_SPEED_MIN, safe));
	return Math.round(clamped * 100) / 100;
}

/** Clamp TTS pitch to CoreSpeechKit's supported 0.5x–2.0x band (0.05 precision). */
export function clampSpeechPitch(pitch: number): number {
	const safe = Number.isFinite(pitch) ? pitch : 1.0;
	const clamped = Math.min(SPEECH_PITCH_MAX, Math.max(SPEECH_PITCH_MIN, safe));
	return Math.round(clamped * 100) / 100;
}

/** Parse a stored speed/pitch preference string with safe clamping. */
export function parseSpeechRate(raw: string, fallback: number): number {
	if (raw.trim() === '') {
		return clampSpeechSpeed(fallback);
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed)) {
		return clampSpeechSpeed(fallback);
	}
	return clampSpeechSpeed(parsed);
}

/** Map MusePi's `voiceStyle` preference to tuned CoreSpeechKit TTS preset parameters. */
export function resolveSpeechVoiceParams(style: string): SpeechVoiceParams {
	switch (style) {
		case 'concise':
			return {
				style: 'concise',
				speed: 1.25,
				pitch: 1.05,
				volume: 1.2,
			};
		case 'warm':
			return {
				style: 'warm',
				speed: 0.92,
				pitch: 0.94,
				volume: 1.15,
			};
		case 'default':
		default:
			return {
				style: 'default',
				speed: 1.0,
				pitch: 1.0,
				volume: 1.2,
			};
	}
}

/** Combine style defaults with explicit user slider overrides for speed & pitch. */
export function resolveEffectiveSpeechParams(
	style: string,
	customSpeed?: number,
	customPitch?: number,
): SpeechVoiceParams {
	const base = resolveSpeechVoiceParams(style);
	return {
		style: base.style,
		speed: customSpeed !== undefined ? clampSpeechSpeed(customSpeed) : base.speed,
		pitch: customPitch !== undefined ? clampSpeechPitch(customPitch) : base.pitch,
		volume: base.volume,
	};
}

/** Resolve `voiceLocale` (`system` | `zh-CN` | `en-US`) against the active app locale. */
export function resolveSpeechLanguage(voiceLocale: string, appLocale: string): string {
	if (voiceLocale === 'zh-CN' || voiceLocale === 'en-US') {
		return voiceLocale;
	}
	return appLocale.startsWith('en') ? 'en-US' : 'zh-CN';
}

/**
 * Resolve the system `speechRecognizer` language against the device's
 * supported list (`listLanguages()`), cleanly falling back to `'zh-CN'`
 * (HarmonyOS CoreSpeechKit's guaranteed system locale) without throwing
 * offline-model errors when the user's UI or voice locale is `'en-US'`.
 */
export function resolveRecognizerLanguage(
	voiceLocale: string,
	appLocale: string,
	supportedLanguages?: string[],
): string {
	const preferred = resolveSpeechLanguage(voiceLocale, appLocale);
	if (supportedLanguages !== undefined && supportedLanguages.length > 0) {
		if (supportedLanguages.indexOf(preferred) >= 0) {
			return preferred;
		}
		if (supportedLanguages.indexOf('zh-CN') >= 0) {
			return 'zh-CN';
		}
		return supportedLanguages[0]!;
	}
	// CoreSpeechKit speechRecognizer API 11-26 ships 'zh-CN' as the primary
	// system recognizer locale; avoid passing unsupported 'en-US' to createEngine.
	return 'zh-CN';
}

/**
 * Error codes from `@kit.CoreSpeechKit` `speechRecognizer` that reflect a
 * transient engine busy/teardown/uninitialized conflict rather than a missing
 * system recognition model.
 */
export function isSpeechRecognizerRetryableError(code: number): boolean {
	return code === 1002200002 ||
		code === 1002200006 ||
		code === 1002200007 ||
		code === 1002200008 ||
		code === 1002200009;
}

export type SpeechRecognizerErrorKind = 'mic_denied' | 'busy' | 'unavailable' | 'runtime';

/** Classify a `speechRecognizer` failure so transient conflicts never masquerade as missing offline models. */
export function classifyRecognizerError(code: number, message: string): SpeechRecognizerErrorKind {
	const normalized = message.trim().toLowerCase();
	if (normalized === 'mic_denied') {
		return 'mic_denied';
	}
	if (code === 1002200006 || code === 1002200007 || code === 1002200008 || code === 1002200009) {
		return 'busy';
	}
	if (code === 1002200001 || normalized === 'syscap_unavailable') {
		return 'unavailable';
	}
	return 'runtime';
}

/** Default CoreSpeechKit offline timbre id per language (per `@kit.CoreSpeechKit` SDK docs). */
export function resolveSpeechPerson(language: string): number {
	return language === 'en-US' ? 8 : 13;
}

/** Build a friendly display label for a discovered `textToSpeech.VoiceInfo` entry. */
export function formatSpeechSpeakerLabel(
	person: number,
	language: string,
	gender: string,
	description: string,
): string {
	if (person === 13 || person === 0) {
		return '聆小珊 · 中文女声';
	}
	if (person === 21) {
		return '聆飞哲 · 中文男声';
	}
	if (person === 8) {
		return 'Laura · English';
	}
	const trimmedDesc = description.trim();
	if (trimmedDesc !== '') {
		return trimmedDesc.length > 24 ? `${trimmedDesc.slice(0, 24)}…` : trimmedDesc;
	}
	const genderTag = gender !== '' ? ` · ${gender}` : '';
	return `#${person} (${language}${genderTag})`;
}

/** Normalize raw `VoiceInfo` records into deduplicated selectable speaker options. */
export function normalizeDiscoveredVoices(rawList: Array<textToSpeech.VoiceInfo>): SpeechVoiceOption[] {
	const out: SpeechVoiceOption[] = [];
	const seen: Set<string> = new Set<string>();
	for (const info of rawList) {
		const lang = info.language ?? 'zh-CN';
		const person = info.person;
		const key = `${lang}:${person}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		const status = info.status ?? 'INSTALLED';
		if (status === 'EOM') {
			continue;
		}
		out.push({
			person: person,
			language: lang,
			gender: info.gender ?? '',
			style: info.style ?? 'interaction-broadcast',
			description: info.description ?? '',
			status: status,
			label: formatSpeechSpeakerLabel(person, lang, info.gender ?? '', info.description ?? ''),
		});
	}
	return out;
}

/** Localized preview utterance reflecting both language and selected style. */
export function buildSpeechPreviewText(language: string, style: string): string {
	if (language === 'en-US') {
		if (style === 'concise') {
			return 'MusePi ready. Build passed and tests are green.';
		}
		if (style === 'warm') {
			return 'Hi there! MusePi is connected and ready whenever you want to continue your work.';
		}
		return 'Hello from MusePi on HarmonyOS. Core Speech Kit voice playback is active.';
	}
	if (style === 'concise') {
		return 'MusePi 已就绪，构建与测试全部通过。';
	}
	if (style === 'warm') {
		return '你好，MusePi 已为你连接工作台，随时可以继续刚才的对话与代码任务。';
	}
	return '你好，这是 MusePi 鸿蒙原生语音播报试听，当前由系统基础语音服务驱动。';
}

/**
 * Manages a real HarmonyOS `@kit.CoreSpeechKit` `TextToSpeechEngine` lifecycle,
 * including `listVoices()` timbre discovery, custom speed/pitch, and safe fallback.
 */
export class MuseSpeechEngine {
	private engine: textToSpeech.TextToSpeechEngine | null = null;
	private activeLanguage: string = '';
	private activePerson: number = 13;
	private state: SpeechEngineState = 'idle';
	private voices: SpeechVoiceOption[] = [];
	private lastError: string = '';
	private requestCounter: number = 0;
	private onUpdate: ((snap: SpeechEngineSnapshot) => void) | null = null;
	private activeSpeakRequestId: string = '';
	private onSpeakEnd: ((ok: boolean, error: string) => void) | null = null;

	getSnapshot(): SpeechEngineSnapshot {
		return {
			state: this.state,
			language: this.activeLanguage !== '' ? this.activeLanguage : 'zh-CN',
			person: this.activePerson,
			voiceCount: this.voices.length,
			voices: this.voices,
			lastError: this.lastError,
		};
	}

	private emit(nextState: SpeechEngineState, errorMsg: string = ''): void {
		this.state = nextState;
		this.lastError = errorMsg;
		if (this.onUpdate !== null) {
			this.onUpdate(this.getSnapshot());
		}
	}

	private createEngineAttempt(language: string, person: number): Promise<textToSpeech.TextToSpeechEngine> {
		const extraParams: Record<string, Object> = {
			'style': 'interaction-broadcast',
			'locate': 'CN',
			'name': 'MusePiSpeechPreview',
		};
		const initParams: textToSpeech.CreateEngineParams = {
			language: language,
			person: person,
			online: 1,
			extraParams: extraParams,
		};
		return textToSpeech.createEngine(initParams);
	}

	private attachListener(engine: textToSpeech.TextToSpeechEngine): void {
		const listener: textToSpeech.SpeakListener = {
			onStart: (_requestId: string, _response: textToSpeech.StartResponse): void => {
				this.emit('speaking');
			},
			onComplete: (requestId: string, response: textToSpeech.CompleteResponse): void => {
				if (response.type === 1) {
					this.emit('ready');
					if (this.activeSpeakRequestId !== '' && requestId === this.activeSpeakRequestId) {
						const cb = this.onSpeakEnd;
						this.activeSpeakRequestId = '';
						this.onSpeakEnd = null;
						if (cb !== null) {
							cb(true, '');
						}
					}
				}
			},
			onStop: (requestId: string, _response: textToSpeech.StopResponse): void => {
				this.emit('ready');
				if (this.activeSpeakRequestId !== '' && requestId === this.activeSpeakRequestId) {
					const cb = this.onSpeakEnd;
					this.activeSpeakRequestId = '';
					this.onSpeakEnd = null;
					if (cb !== null) {
						cb(true, '');
					}
				}
			},
			onError: (requestId: string, errorCode: number, errorMessage: string): void => {
				hilog.warn(DOMAIN, TAG, 'TTS error %{public}d: %{public}s', errorCode, errorMessage);
				this.emit('error', `${errorCode}: ${errorMessage}`);
				if (this.activeSpeakRequestId !== '' && requestId === this.activeSpeakRequestId) {
					const cb = this.onSpeakEnd;
					this.activeSpeakRequestId = '';
					this.onSpeakEnd = null;
					if (cb !== null) {
						cb(false, `${errorCode}: ${errorMessage}`);
					}
				}
			},
		};
		engine.setListener(listener);
	}

	private async ensureEngine(language: string, preferredPerson?: number): Promise<boolean> {
		const targetPerson = preferredPerson !== undefined && preferredPerson >= 0
			? preferredPerson
			: resolveSpeechPerson(language);
		if (this.engine !== null && this.activeLanguage === language && this.activePerson === targetPerson) {
			return true;
		}
		this.releaseEngine();
		this.emit('initializing');

		try {
			const created = await this.createEngineAttempt(language, targetPerson);
			this.engine = created;
			this.activeLanguage = language;
			this.activePerson = targetPerson;
			this.attachListener(created);
			await this.refreshVoices(created);
			this.emit('ready');
			return true;
		} catch (primaryErr) {
			const primaryCode = (primaryErr as BusinessError).code ?? 0;
			const primaryMsg = (primaryErr as BusinessError).message ?? String(primaryErr);
			hilog.warn(DOMAIN, TAG, 'primary TTS create failed (%{public}s/%{public}d): %{public}d %{public}s',
				language, targetPerson, primaryCode, primaryMsg);
			try {
				const fallback = await this.createEngineAttempt('zh-CN', 0);
				this.engine = fallback;
				this.activeLanguage = 'zh-CN';
				this.activePerson = 0;
				this.attachListener(fallback);
				await this.refreshVoices(fallback);
				this.emit('ready');
				return true;
			} catch (fallbackErr) {
				const code = (fallbackErr as BusinessError).code ?? primaryCode;
				const msg = (fallbackErr as BusinessError).message ?? primaryMsg;
				hilog.warn(DOMAIN, TAG, 'fallback TTS unavailable: %{public}d %{public}s', code, msg);
				this.emit('unavailable', `${code}`);
				return false;
			}
		}
	}

	private async refreshVoices(engine: textToSpeech.TextToSpeechEngine): Promise<void> {
		try {
			const query: textToSpeech.VoiceQuery = {
				requestId: `musepi_voices_${++this.requestCounter}`,
				online: 1,
			};
			const list: Array<textToSpeech.VoiceInfo> = await engine.listVoices(query);
			this.voices = normalizeDiscoveredVoices(list);
		} catch (_e) {
			try {
				const topQuery: textToSpeech.VoiceQuery = {
					requestId: `musepi_voices_top_${++this.requestCounter}`,
					online: 1,
				};
				const topList: Array<textToSpeech.VoiceInfo> = await textToSpeech.listVoices(topQuery);
				this.voices = normalizeDiscoveredVoices(topList);
			} catch (_e2) {
				this.voices = [];
			}
		}
	}

	/** Probe CoreSpeechKit engine readiness & discover speakers without speaking. */
	async probeAvailability(
		voiceLocale: string,
		appLocale: string,
		onUpdate?: (snap: SpeechEngineSnapshot) => void,
		preferredPerson?: number,
	): Promise<SpeechEngineSnapshot> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const targetLang = resolveSpeechLanguage(voiceLocale, appLocale);
		await this.ensureEngine(targetLang, preferredPerson);
		return this.getSnapshot();
	}

	/** Synthesize and play a live preview with active speaker, speed, and pitch. */
	async speakPreview(
		voiceStyle: string,
		voiceLocale: string,
		appLocale: string,
		onUpdate?: (snap: SpeechEngineSnapshot) => void,
		customSpeed?: number,
		customPitch?: number,
		preferredPerson?: number,
	): Promise<boolean> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const targetLang = resolveSpeechLanguage(voiceLocale, appLocale);
		const ready = await this.ensureEngine(targetLang, preferredPerson);
		if (!ready || this.engine === null) {
			return false;
		}
		try {
			if (this.engine.isBusy()) {
				this.engine.stop();
			}
		} catch (_e) {
			// ignore stop race
		}
		const voiceParams = resolveEffectiveSpeechParams(voiceStyle, customSpeed, customPitch);
		const speakLang = this.activeLanguage !== '' ? this.activeLanguage : targetLang;
		const text = buildSpeechPreviewText(speakLang, voiceParams.style);
		const extraParams: Record<string, Object> = {
			'speed': voiceParams.speed,
			'volume': voiceParams.volume,
			'pitch': voiceParams.pitch,
			'languageContext': speakLang,
			'audioType': 'pcm',
			'playType': 1,
			'soundChannel': 3,
			'queueMode': 1,
		};
		const speakParams: textToSpeech.SpeakParams = {
			requestId: `musepi_preview_${Date.now()}_${++this.requestCounter}`,
			extraParams: extraParams,
		};
		try {
			this.emit('speaking');
			this.engine.speak(text, speakParams);
			return true;
		} catch (e) {
			const msg = (e as BusinessError).message ?? String(e);
			hilog.warn(DOMAIN, TAG, 'TTS speak failed: %{public}s', msg);
			this.emit('error', msg);
			return false;
		}
	}

	/** Synthesize and play arbitrary text (used by the WebView speech bridge). */
	async speakText(
		text: string,
		voiceLocale: string,
		appLocale: string,
		customSpeed?: number,
		customPitch?: number,
		preferredPerson?: number,
		onEnd?: (ok: boolean, error: string) => void,
	): Promise<boolean> {
		const trimmed = text.trim();
		if (trimmed === '') {
			return false;
		}
		const targetLang = resolveSpeechLanguage(voiceLocale, appLocale);
		const ready = await this.ensureEngine(targetLang, preferredPerson);
		if (!ready || this.engine === null) {
			return false;
		}
		try {
			if (this.engine.isBusy()) {
				this.engine.stop();
			}
		} catch (_e) {
			// ignore stop race
		}
		const speakLang = this.activeLanguage !== '' ? this.activeLanguage : targetLang;
		const speed = customSpeed !== undefined ? clampSpeechSpeed(customSpeed) : 1.0;
		const pitch = customPitch !== undefined ? clampSpeechPitch(customPitch) : 1.0;
		const reqId = `musepi_tts_${Date.now()}_${++this.requestCounter}`;
		this.activeSpeakRequestId = reqId;
		this.onSpeakEnd = onEnd !== undefined ? onEnd : null;
		const extraParams: Record<string, Object> = {
			'speed': speed,
			'volume': 1.2,
			'pitch': pitch,
			'languageContext': speakLang,
			'audioType': 'pcm',
			'playType': 1,
			'soundChannel': 3,
			'queueMode': 1,
		};
		const speakParams: textToSpeech.SpeakParams = {
			requestId: reqId,
			extraParams: extraParams,
		};
		try {
			this.emit('speaking');
			this.engine.speak(trimmed, speakParams);
			return true;
		} catch (e) {
			const msg = (e as BusinessError).message ?? String(e);
			hilog.warn(DOMAIN, TAG, 'TTS speakText failed: %{public}s', msg);
			this.activeSpeakRequestId = '';
			this.onSpeakEnd = null;
			this.emit('error', msg);
			return false;
		}
	}

	stop(): void {
		this.activeSpeakRequestId = '';
		this.onSpeakEnd = null;
		if (this.engine === null) {
			return;
		}
		try {
			this.engine.stop();
		} catch (_e) {
			// ignore
		}
		if (this.state === 'speaking') {
			this.emit('ready');
		}
	}

	private releaseEngine(): void {
		if (this.engine !== null) {
			try {
				this.engine.stop();
			} catch (_e) {
				// ignore
			}
			try {
				this.engine.shutdown();
			} catch (_e) {
				// ignore
			}
			this.engine = null;
			this.activeLanguage = '';
		}
	}

	shutdown(): void {
		this.releaseEngine();
		this.onUpdate = null;
		this.state = 'idle';
	}
}

/**
 * Manages HarmonyOS `@kit.SpeechKit` `TextReader` native AI read-aloud panel.
 *
 * SDK API 26 ships `@kit.SpeechKit` (`SystemCapability.AI.Component.TextReader`),
 * requiring `ohos.permission.KEEP_BACKGROUND_RUNNING` (declared in `module.json5`).
 * Gracefully reports `'unavailable'` when the runtime system HSP is absent.
 */
export class MuseTextReaderController {
	private initialized: boolean = false;
	private state: TextReaderState = 'idle';
	private lastError: string = '';

	isCapabilityAvailable(): boolean {
		try {
			return canIUse('SystemCapability.AI.Component.TextReader');
		} catch (_e) {
			return false;
		}
	}

	getSnapshot(): TextReaderSnapshot {
		const avail = this.isCapabilityAvailable();
		return {
			available: avail,
			state: avail ? this.state : 'unavailable',
			lastError: this.lastError,
		};
	}

	async launchPreview(
		context: common.BaseContext,
		language: string,
		style: string,
	): Promise<TextReaderSnapshot> {
		if (!this.isCapabilityAvailable()) {
			this.state = 'unavailable';
			this.lastError = 'TextReader capability unavailable';
			return this.getSnapshot();
		}
		try {
			if (!this.initialized) {
				const readerParam: TextReader.ReaderParam = {
					isVoiceBrandVisible: true,
					businessBrandInfo: {
						panelName: 'MusePi',
					},
					keepBackgroundRunning: false,
					online: 1,
					isMinibarNeeded: true,
				};
				await TextReader.init(context, readerParam);
				this.initialized = true;
			}
			const previewText = buildSpeechPreviewText(language, style);
			const readInfo: TextReader.ReadInfo = {
				id: 'musepi_voice_preview',
				title: {
					text: language === 'en-US' ? 'MusePi Voice Read-Aloud' : 'MusePi 语音朗读试听',
					isClickable: false,
				},
				author: {
					text: 'MusePi · HarmonyOS',
					isClickable: false,
				},
				bodyInfo: previewText,
			};
			await TextReader.start([readInfo], readInfo.id);
			this.state = 'playing';
			this.lastError = '';
			return this.getSnapshot();
		} catch (e) {
			const err = e as BusinessError;
			const code = err.code ?? -1;
			const msg = err.message ?? String(e);
			hilog.warn(DOMAIN, TAG, 'TextReader launch failed: %{public}d %{public}s', code, msg);
			this.state = 'unavailable';
			this.lastError = `${code}`;
			return this.getSnapshot();
		}
	}

	async stop(): Promise<void> {
		if (!this.initialized) {
			return;
		}
		try {
			await TextReader.stop();
		} catch (_e) {
			// ignore
		}
		this.state = 'idle';
	}

	async release(): Promise<void> {
		if (!this.initialized) {
			return;
		}
		try {
			await TextReader.stop();
		} catch (_e) {
			// ignore
		}
		try {
			await TextReader.release();
		} catch (_e) {
			// ignore
		}
		this.initialized = false;
		this.state = 'idle';
	}
}

/**
 * Manages HarmonyOS `@kit.CoreSpeechKit` `speechRecognizer` availability probe
 * and live microphone PCM dictation testing via `@kit.AudioKit`.
 *
 * All engine lifecycle operations (`createEngine`, `startListening`, `finish`,
 * `cancel`, `shutdown`, and `AudioCapturer` stop/release) are serialized behind
 * an async lock + generation counter so concurrent probes and rapid test taps
 * never trigger `1002200006` (engine busy) or `1002200008` (being destroyed).
 */
export class MuseSpeechRecognizer {
	private engine: speechRecognizer.SpeechRecognitionEngine | null = null;
	private capturer: audio.AudioCapturer | null = null;
	private state: SpeechRecognizerState = 'idle';
	private supportedLanguages: string[] = [];
	private activeEngineLanguage: string = '';
	private transcript: string = '';
	private isFinal: boolean = false;
	private lastError: string = '';
	private activeSessionId: string = '';
	private sessionReadyId: string = '';
	private sessionCounter: number = 0;
	private lifecycleGen: number = 0;
	private engineDirty: boolean = false;
	private lifecycleChain: Promise<void> = Promise.resolve();
	private onUpdate: ((snap: SpeechRecognizerSnapshot) => void) | null = null;

	isCapabilityAvailable(): boolean {
		try {
			return canIUse('SystemCapability.AI.SpeechRecognizer');
		} catch (_e) {
			return false;
		}
	}

	getSnapshot(): SpeechRecognizerSnapshot {
		return {
			state: this.state,
			supportedLanguages: this.supportedLanguages,
			transcript: this.transcript,
			isFinal: this.isFinal,
			lastError: this.lastError,
		};
	}

	private emit(nextState: SpeechRecognizerState, errorMsg: string = ''): void {
		this.state = nextState;
		this.lastError = errorMsg;
		if (this.onUpdate !== null) {
			this.onUpdate(this.getSnapshot());
		}
	}

	private delayMs(ms: number): Promise<void> {
		return new Promise<void>((resolve: () => void): void => {
			setTimeout((): void => {
				resolve();
			}, ms);
		});
	}

	/** Serialize every mutating engine/capturer lifecycle step to prevent CoreSpeechKit busy conflicts. */
	private enqueueLifecycle<T>(task: () => Promise<T>): Promise<T> {
		const next: Promise<T> = this.lifecycleChain.then(task, task);
		this.lifecycleChain = next.then((): void => {}, (): void => {});
		return next;
	}

	private attachListener(engine: speechRecognizer.SpeechRecognitionEngine, engineGen: number): void {
		const listener: speechRecognizer.RecognitionListener = {
			onStart: (sessionId: string, _eventMessage: string): void => {
				if (engineGen !== this.lifecycleGen) {
					return;
				}
				if (this.activeSessionId !== '' && sessionId !== '' && sessionId !== this.activeSessionId) {
					return;
				}
				this.sessionReadyId = this.activeSessionId !== '' ? this.activeSessionId : sessionId;
				this.emit('listening');
			},
			onEvent: (_sessionId: string, _eventCode: number, _eventMessage: string): void => {
				// VAD start/end event
			},
			onResult: (sessionId: string, result: speechRecognizer.SpeechRecognitionResult): void => {
				if (engineGen !== this.lifecycleGen) {
					return;
				}
				if (this.activeSessionId !== '' && sessionId !== '' && sessionId !== this.activeSessionId) {
					return;
				}
				if (typeof result.result === 'string' && result.result.trim() !== '') {
					this.transcript = result.result;
					this.isFinal = result.isFinal;
					this.emit(this.state);
				}
			},
			onComplete: (sessionId: string, _eventMessage: string): void => {
				if (engineGen !== this.lifecycleGen) {
					return;
				}
				if (this.activeSessionId !== '' && sessionId !== '' && sessionId !== this.activeSessionId) {
					return;
				}
				this.activeSessionId = '';
				this.sessionReadyId = '';
				void this.stopCapturerLocked();
				this.emit('ready');
			},
			onError: (sessionId: string, errorCode: number, errorMessage: string): void => {
				if (engineGen !== this.lifecycleGen) {
					return;
				}
				if (this.activeSessionId !== '' && sessionId !== '' && sessionId !== this.activeSessionId) {
					return;
				}
				hilog.warn(DOMAIN, TAG, 'ASR error %{public}d: %{public}s', errorCode, errorMessage);
				this.activeSessionId = '';
				this.sessionReadyId = '';
				void this.stopCapturerLocked();
				if (isSpeechRecognizerRetryableError(errorCode)) {
					this.engineDirty = true;
				}
				const kind = classifyRecognizerError(errorCode, errorMessage);
				if (kind === 'unavailable') {
					this.emit('unavailable', `${errorCode}`);
				} else {
					this.emit('error', `${kind}:${errorCode}`);
				}
			},
		};
		engine.setListener(listener);
	}

	private async stopCapturerLocked(): Promise<void> {
		if (this.capturer === null) {
			return;
		}
		const cap = this.capturer;
		this.capturer = null;
		try {
			cap.off('readData');
		} catch (_e) {
			// ignore listener detach race
		}
		try {
			await cap.stop();
		} catch (_e) {
			// ignore if already stopped
		}
		try {
			await cap.release();
		} catch (_e) {
			// ignore if already released
		}
	}

	private async stopActiveSessionLocked(cancelSession: boolean): Promise<void> {
		await this.stopCapturerLocked();
		if (this.engine !== null && this.activeSessionId !== '') {
			const sid = this.activeSessionId;
			this.activeSessionId = '';
			this.sessionReadyId = '';
			try {
				if (cancelSession) {
					this.engine.cancel(sid);
				} else {
					this.engine.finish(sid);
				}
			} catch (_e) {
				try {
					this.engine.cancel(sid);
				} catch (_e2) {
					// ignore if session already ended
				}
			}
			// Give CoreSpeechKit a brief tick to settle before starting a new session.
			await this.delayMs(60);
		}
	}

	private async releaseEngineLocked(): Promise<void> {
		await this.stopActiveSessionLocked(true);
		if (this.engine !== null) {
			const oldEngine = this.engine;
			this.engine = null;
			this.activeEngineLanguage = '';
			this.engineDirty = false;
			try {
				oldEngine.shutdown();
			} catch (_e) {
				// ignore shutdown race
			}
			// Allow native CoreSpeechKit service to complete teardown before next createEngine().
			await this.delayMs(120);
		}
	}

	private async createSystemEngineOnce(language: string, engineGen: number): Promise<speechRecognizer.SpeechRecognitionEngine> {
		const params: speechRecognizer.CreateEngineParams = {
			language: language,
			online: 1,
			extraParams: {
				'locate': 'CN',
				'recognizerMode': 'short',
			},
		};
		const created = await speechRecognizer.createEngine(params);
		this.engine = created;
		this.activeEngineLanguage = language;
		this.engineDirty = false;
		this.attachListener(created, engineGen);
		try {
			const langs = await created.listLanguages({
				sessionId: `musepi_asr_lang_${++this.sessionCounter}`,
				extraParams: { 'online': 1 },
			});
			this.supportedLanguages = langs.length > 0 ? langs : ['zh-CN'];
		} catch (_e) {
			this.supportedLanguages = ['zh-CN'];
		}
		return created;
	}

	private async ensureEngineLocked(
		voiceLocale: string = 'system',
		appLocale: string = 'zh-CN',
		forceRecreate: boolean = false,
	): Promise<boolean> {
		if (!this.isCapabilityAvailable()) {
			this.supportedLanguages = [];
			this.emit('unavailable', 'syscap_unavailable');
			return false;
		}
		const targetLanguage = resolveRecognizerLanguage(voiceLocale, appLocale, this.supportedLanguages);

		if (this.engine !== null && !forceRecreate && !this.engineDirty && this.activeEngineLanguage === targetLanguage) {
			try {
				const busy = this.engine.isBusy();
				if (!busy || this.activeSessionId !== '') {
					if (this.state !== 'listening' && this.state !== 'ready') {
						this.emit('ready');
					}
					return true;
				}
				// Engine reports busy with no active MusePi session: recreate cleanly.
				hilog.warn(DOMAIN, TAG, 'ASR engine stuck busy without active session; recreating');
			} catch (_e) {
				// e.g. 1002200007 not initialized -> recreate cleanly below
			}
		}

		if (this.engine !== null) {
			await this.releaseEngineLocked();
		}

		this.emit('probing');
		const engineGen = ++this.lifecycleGen;
		for (let attempt = 0; attempt < 2; attempt++) {
			const langForAttempt = attempt === 0 ? targetLanguage : 'zh-CN';
			try {
				await this.createSystemEngineOnce(langForAttempt, engineGen);
				if (engineGen !== this.lifecycleGen) {
					return false;
				}
				this.emit('ready');
				return true;
			} catch (e) {
				const err = e as BusinessError;
				const code = err.code ?? -1;
				const msg = err.message ?? String(e);
				hilog.warn(DOMAIN, TAG, 'ASR createEngine attempt %{public}d (%{public}s) failed: %{public}d %{public}s',
					attempt + 1, langForAttempt, code, msg);
				await this.releaseEngineLocked();
				if (attempt === 0 && (isSpeechRecognizerRetryableError(code) || langForAttempt !== 'zh-CN')) {
					await this.delayMs(180);
					continue;
				}
				this.supportedLanguages = [];
				const kind = classifyRecognizerError(code, msg);
				if (kind === 'unavailable') {
					this.emit('unavailable', `${code}`);
				} else {
					this.emit('error', `${kind}:${code}`);
				}
				return false;
			}
		}
		return false;
	}

	/** Probe CoreSpeechKit system speechRecognizer readiness and supported languages cleanly. */
	probeAvailability(
		onUpdate?: (snap: SpeechRecognizerSnapshot) => void,
		voiceLocale: string = 'system',
		appLocale: string = 'zh-CN',
	): Promise<SpeechRecognizerSnapshot> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		return this.enqueueLifecycle<SpeechRecognizerSnapshot>(async (): Promise<SpeechRecognizerSnapshot> => {
			await this.ensureEngineLocked(voiceLocale, appLocale, false);
			return this.getSnapshot();
		});
	}

	private async ensureMicPermission(ctx: common.Context): Promise<boolean> {
		try {
			const atManager = abilityAccessCtrl.createAtManager();
			const status = atManager.checkAccessTokenSync(ctx.applicationInfo.accessTokenId, 'ohos.permission.MICROPHONE');
			if (status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
				return true;
			}
			const res = await atManager.requestPermissionsFromUser(ctx, ['ohos.permission.MICROPHONE']);
			return res.authResults.length > 0 && res.authResults[0] === 0;
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'mic permission check failed: %{public}s', JSON.stringify(e));
			return false;
		}
	}

	/** Start a deterministic live microphone dictation session streaming 16kHz mono PCM to system speechRecognizer. */
	async startDictation(
		ctx: common.Context,
		onUpdate?: (snap: SpeechRecognizerSnapshot) => void,
		voiceLocale: string = 'system',
		appLocale: string = 'zh-CN',
	): Promise<boolean> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const micOk = await this.ensureMicPermission(ctx);
		if (!micOk) {
			this.emit('error', 'mic_denied');
			return false;
		}
		return this.enqueueLifecycle<boolean>(async (): Promise<boolean> => {
			await this.stopActiveSessionLocked(true);
			const ready = await this.ensureEngineLocked(voiceLocale, appLocale, false);
			if (!ready || this.engine === null) {
				return false;
			}

			for (let attempt = 0; attempt < 2; attempt++) {
				if (this.engine === null) {
					return false;
				}
				const sessionId = `musepi_asr_${Date.now()}_${++this.sessionCounter}`;
				this.activeSessionId = sessionId;
				this.sessionReadyId = '';
				this.transcript = '';
				this.isFinal = false;

				const audioInfo: speechRecognizer.AudioInfo = {
					audioType: 'pcm',
					sampleRate: 16000,
					soundChannel: 1,
					sampleBit: 16,
				};
				const startParams: speechRecognizer.StartParams = {
					sessionId: sessionId,
					audioInfo: audioInfo,
					extraParams: {
						'recognitionMode': 1,
					},
				};
				try {
					this.engine.startListening(startParams);
					// CoreSpeechKit initializes the ASR session asynchronously;
					// never push PCM frames before `onStart` fires (avoids 1002200010).
					for (let wait = 0; wait < 30; wait++) {
						if (this.sessionReadyId === sessionId || this.activeSessionId !== sessionId) {
							break;
						}
						await this.delayMs(50);
					}
					if (this.activeSessionId !== sessionId || this.engine === null) {
						return false;
					}
					const capturerOptions: audio.AudioCapturerOptions = {
						streamInfo: {
							samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
							channels: audio.AudioChannel.CHANNEL_1,
							sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
							encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
						},
						capturerInfo: {
							source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION,
							capturerFlags: 0,
						},
					};
					const cap = await audio.createAudioCapturer(capturerOptions);
					if (this.activeSessionId !== sessionId || this.engine === null) {
						try {
							await cap.release();
						} catch (_e) {
							// ignore
						}
						return false;
					}
					this.capturer = cap;
					cap.on('readData', (buffer: ArrayBuffer): void => {
						if (
							this.engine === null ||
							this.activeSessionId !== sessionId ||
							this.sessionReadyId !== sessionId
						) {
							return;
						}
						const bytes = new Uint8Array(buffer);
						const chunkSize = 1280;
						let offset = 0;
						while (offset < bytes.length) {
							const end = Math.min(offset + chunkSize, bytes.length);
							const slice = bytes.slice(offset, end);
							if (slice.length === 1280 || slice.length === 640) {
								try {
									this.engine.writeAudio(sessionId, slice);
								} catch (_e) {
									// ignore write race after stop
								}
							}
							offset = end;
						}
					});
					await cap.start();
					if (this.activeSessionId !== sessionId || this.capturer !== cap || this.engine === null) {
						try {
							cap.off('readData');
						} catch (_e) {
							// ignore listener detach race
						}
						try {
							await cap.stop();
						} catch (_e) {
							// ignore stop race
						}
						try {
							await cap.release();
						} catch (_e) {
							// ignore release race
						}
						if (this.capturer === cap) {
							this.capturer = null;
						}
						return false;
					}
					this.emit('listening');
					return true;
				} catch (e) {
					const err = e as BusinessError;
					const code = err.code ?? -1;
					const msg = err.message ?? String(e);
					hilog.warn(DOMAIN, TAG, 'ASR startDictation attempt %{public}d failed: %{public}d %{public}s',
						attempt + 1, code, msg);
					await this.stopActiveSessionLocked(true);
					if (attempt === 0 && isSpeechRecognizerRetryableError(code)) {
						const recreated = await this.ensureEngineLocked(voiceLocale, appLocale, true);
						if (recreated) {
							continue;
						}
					}
					const kind = classifyRecognizerError(code, msg);
					if (kind === 'unavailable') {
						this.emit('unavailable', `${code}`);
					} else {
						this.emit('error', `${kind}:${code}`);
					}
					return false;
				}
			}
			return false;
		});
	}

	stopDictation(): void {
		void this.enqueueLifecycle<void>(async (): Promise<void> => {
			await this.stopActiveSessionLocked(false);
			if (this.state === 'listening') {
				this.emit('ready');
			}
		});
	}

	shutdown(): void {
		this.lifecycleGen++;
		this.onUpdate = null;
		this.state = 'idle';
		void this.enqueueLifecycle<void>(async (): Promise<void> => {
			await this.releaseEngineLocked();
		});
	}
}

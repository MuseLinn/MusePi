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
			onComplete: (_requestId: string, response: textToSpeech.CompleteResponse): void => {
				if (response.type === 1) {
					this.emit('ready');
				}
			},
			onStop: (_requestId: string, _response: textToSpeech.StopResponse): void => {
				this.emit('ready');
			},
			onError: (_requestId: string, errorCode: number, errorMessage: string): void => {
				hilog.warn(DOMAIN, TAG, 'TTS error %{public}d: %{public}s', errorCode, errorMessage);
				this.emit('error', `${errorCode}: ${errorMessage}`);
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

	stop(): void {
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
 */
export class MuseSpeechRecognizer {
	private engine: speechRecognizer.SpeechRecognitionEngine | null = null;
	private capturer: audio.AudioCapturer | null = null;
	private state: SpeechRecognizerState = 'idle';
	private supportedLanguages: string[] = [];
	private transcript: string = '';
	private isFinal: boolean = false;
	private lastError: string = '';
	private activeSessionId: string = '';
	private sessionCounter: number = 0;
	private onUpdate: ((snap: SpeechRecognizerSnapshot) => void) | null = null;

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

	private attachListener(engine: speechRecognizer.SpeechRecognitionEngine): void {
		const listener: speechRecognizer.RecognitionListener = {
			onStart: (_sessionId: string, _eventMessage: string): void => {
				this.emit('listening');
			},
			onEvent: (_sessionId: string, _eventCode: number, _eventMessage: string): void => {
				// VAD start/end event
			},
			onResult: (_sessionId: string, result: speechRecognizer.SpeechRecognitionResult): void => {
				if (typeof result.result === 'string' && result.result.trim() !== '') {
					this.transcript = result.result;
					this.isFinal = result.isFinal;
					this.emit(this.state);
				}
			},
			onComplete: (_sessionId: string, _eventMessage: string): void => {
				this.stopCapturerOnly();
				this.emit('ready');
			},
			onError: (_sessionId: string, errorCode: number, errorMessage: string): void => {
				hilog.warn(DOMAIN, TAG, 'ASR error %{public}d: %{public}s', errorCode, errorMessage);
				this.stopCapturerOnly();
				this.emit('error', `${errorCode}: ${errorMessage}`);
			},
		};
		engine.setListener(listener);
	}

	private async ensureEngine(): Promise<boolean> {
		if (this.engine !== null) {
			return true;
		}
		this.emit('probing');
		try {
			const params: speechRecognizer.CreateEngineParams = {
				language: 'zh-CN',
				online: 1,
				extraParams: {
					'locate': 'CN',
					'recognizerMode': 'short',
				},
			};
			const created = await speechRecognizer.createEngine(params);
			this.engine = created;
			this.attachListener(created);
			try {
				const langs = await created.listLanguages({
					sessionId: `musepi_asr_lang_${++this.sessionCounter}`,
					extraParams: { 'online': 1 },
				});
				this.supportedLanguages = langs.length > 0 ? langs : ['zh-CN'];
			} catch (_e) {
				this.supportedLanguages = ['zh-CN'];
			}
			this.emit('ready');
			return true;
		} catch (e) {
			const err = e as BusinessError;
			const code = err.code ?? -1;
			hilog.warn(DOMAIN, TAG, 'ASR engine unavailable: %{public}d %{public}s', code, err.message ?? String(e));
			this.supportedLanguages = [];
			this.emit('unavailable', `${code}`);
			return false;
		}
	}

	/** Probe CoreSpeechKit speechRecognizer readiness and supported offline languages. */
	async probeAvailability(onUpdate?: (snap: SpeechRecognizerSnapshot) => void): Promise<SpeechRecognizerSnapshot> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		await this.ensureEngine();
		return this.getSnapshot();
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

	/** Start a live microphone dictation test streaming 16kHz mono PCM to speechRecognizer. */
	async startDictation(
		ctx: common.Context,
		onUpdate?: (snap: SpeechRecognizerSnapshot) => void,
	): Promise<boolean> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const micOk = await this.ensureMicPermission(ctx);
		if (!micOk) {
			this.emit('error', 'mic_denied');
			return false;
		}
		const ready = await this.ensureEngine();
		if (!ready || this.engine === null) {
			return false;
		}
		this.stopDictation();

		const sessionId = `musepi_asr_${Date.now()}_${++this.sessionCounter}`;
		this.activeSessionId = sessionId;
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
				'recognitionMode': 0,
				'vadBegin': 2500,
				'vadEnd': 3000,
				'maxAudioDuration': 20000,
			},
		};
		try {
			this.engine.startListening(startParams);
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
			this.capturer = cap;
			cap.on('readData', (buffer: ArrayBuffer): void => {
				if (this.engine === null || this.activeSessionId !== sessionId) {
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
			this.emit('listening');
			return true;
		} catch (e) {
			const err = e as BusinessError;
			hilog.warn(DOMAIN, TAG, 'ASR startDictation failed: %{public}d %{public}s',
				err.code ?? -1, err.message ?? String(e));
			this.stopCapturerOnly();
			this.emit('error', `${err.code ?? -1}`);
			return false;
		}
	}

	private stopCapturerOnly(): void {
		if (this.capturer !== null) {
			const cap = this.capturer;
			this.capturer = null;
			try {
				cap.off('readData');
			} catch (_e) {
				// ignore
			}
			cap.stop()
				.catch(() => {})
				.finally(() => {
					cap.release().catch(() => {});
				});
		}
	}

	stopDictation(): void {
		this.stopCapturerOnly();
		if (this.engine !== null && this.activeSessionId !== '') {
			const sid = this.activeSessionId;
			this.activeSessionId = '';
			try {
				this.engine.finish(sid);
			} catch (_e) {
				try {
					this.engine.cancel(sid);
				} catch (_e2) {
					// ignore
				}
			}
		}
		if (this.state === 'listening') {
			this.emit('ready');
		}
	}

	shutdown(): void {
		this.stopDictation();
		if (this.engine !== null) {
			try {
				this.engine.shutdown();
			} catch (_e) {
				// ignore
			}
			this.engine = null;
		}
		this.onUpdate = null;
		this.state = 'idle';
	}
}

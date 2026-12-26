import { textToSpeech } from '@kit.CoreSpeechKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const TAG: string = 'MuseSpeech';
const DOMAIN: number = 0x0000;

export type SpeechEngineState = 'idle' | 'initializing' | 'ready' | 'speaking' | 'unavailable' | 'error';

export interface SpeechVoiceParams {
	style: string;
	speed: number;
	pitch: number;
	volume: number;
}

export interface SpeechEngineSnapshot {
	state: SpeechEngineState;
	language: string;
	person: number;
	voiceCount: number;
	lastError: string;
}

/** Map MusePi's `voiceStyle` preference to real CoreSpeechKit TTS synthesis parameters. */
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
 * Manages a real HarmonyOS `@kit.CoreSpeechKit` `TextToSpeechEngine` lifecycle.
 *
 * Gracefully degrades to `'unavailable'` on devices/emulators that do not have
 * an offline TTS voice pack installed, so the Settings screen always reports
 * truthful engine status without crashing.
 */
export class MuseSpeechEngine {
	private engine: textToSpeech.TextToSpeechEngine | null = null;
	private activeLanguage: string = '';
	private activePerson: number = 13;
	private state: SpeechEngineState = 'idle';
	private voiceCount: number = 0;
	private lastError: string = '';
	private requestCounter: number = 0;
	private onUpdate: ((snap: SpeechEngineSnapshot) => void) | null = null;

	getSnapshot(): SpeechEngineSnapshot {
		return {
			state: this.state,
			language: this.activeLanguage !== '' ? this.activeLanguage : 'zh-CN',
			person: this.activePerson,
			voiceCount: this.voiceCount,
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

	private async ensureEngine(language: string): Promise<boolean> {
		if (this.engine !== null && this.activeLanguage === language) {
			return true;
		}
		this.releaseEngine();
		this.emit('initializing');

		const primaryPerson = resolveSpeechPerson(language);
		try {
			const created = await this.createEngineAttempt(language, primaryPerson);
			this.engine = created;
			this.activeLanguage = language;
			this.activePerson = primaryPerson;
			this.attachListener(created);
			await this.refreshVoiceCount(created);
			this.emit('ready');
			return true;
		} catch (primaryErr) {
			// Fallback to zh-CN person 0 (widest built-in offline pack) before reporting unavailable.
			const primaryCode = (primaryErr as BusinessError).code ?? 0;
			const primaryMsg = (primaryErr as BusinessError).message ?? String(primaryErr);
			hilog.warn(DOMAIN, TAG, 'primary TTS create failed (%{public}s/%{public}d): %{public}d %{public}s',
				language, primaryPerson, primaryCode, primaryMsg);
			try {
				const fallback = await this.createEngineAttempt('zh-CN', 0);
				this.engine = fallback;
				this.activeLanguage = 'zh-CN';
				this.activePerson = 0;
				this.attachListener(fallback);
				await this.refreshVoiceCount(fallback);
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

	private async refreshVoiceCount(engine: textToSpeech.TextToSpeechEngine): Promise<void> {
		try {
			const query: textToSpeech.VoiceQuery = {
				requestId: `musepi_voices_${++this.requestCounter}`,
				online: 1,
			};
			const list: Array<textToSpeech.VoiceInfo> = await engine.listVoices(query);
			this.voiceCount = list.length;
		} catch (_e) {
			this.voiceCount = 0;
		}
	}

	/** Probe CoreSpeechKit engine readiness for the current locale without speaking. */
	async probeAvailability(
		voiceLocale: string,
		appLocale: string,
		onUpdate?: (snap: SpeechEngineSnapshot) => void,
	): Promise<SpeechEngineSnapshot> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const targetLang = resolveSpeechLanguage(voiceLocale, appLocale);
		await this.ensureEngine(targetLang);
		return this.getSnapshot();
	}

	/** Synthesize and play a short preview using the selected style and language. */
	async speakPreview(
		voiceStyle: string,
		voiceLocale: string,
		appLocale: string,
		onUpdate?: (snap: SpeechEngineSnapshot) => void,
	): Promise<boolean> {
		if (onUpdate !== undefined) {
			this.onUpdate = onUpdate;
		}
		const targetLang = resolveSpeechLanguage(voiceLocale, appLocale);
		const ready = await this.ensureEngine(targetLang);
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
		const voiceParams = resolveSpeechVoiceParams(voiceStyle);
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

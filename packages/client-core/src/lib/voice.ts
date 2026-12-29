import { isVoiceFrontendStreamEvent, type VoiceGateState } from "@musepi/pi-wire";
import { getLocaleSnapshot, t } from "../i18n/index.js";
import type { RpcClient } from "./rpc";

/**
 * Voice input for the mobile composer (design frames 「语音入口/录音中/转写回填」).
 *
 * The heavy lifting is host-side: the daemon exposes `stt.transcribe` (the same
 * sherpa-ONNX stack the TUI uses), so the client only captures microphone audio
 * as 16 kHz mono floats and ships them over the existing RPC channel. No on-device
 * model, no network beyond the session transport.
 *
 * Capture notes:
 * - `AudioContext({ sampleRate: 16000 })` is honored by Chromium/WebKit on the
 *   platforms the peer client targets; when a engine ignores it we resample
 *   linearly from the context's actual rate before returning.
 * - ScriptProcessor is deprecated but universally supported and sufficient for a
 *   push-to-talk capture; AudioWorklet would need a separate module asset.
 * - collab-direct peers have no `stt.*` RPC — the caller maps the rejected
 *   promise to the guide state instead of spinning forever.
 */

/** 16 kHz mono — the format `stt.transcribe` expects. */
const TARGET_RATE = 16_000;

export type VoicePhase = "idle" | "recording" | "transcribing";

/** A live microphone capture. `stop()` resolves the recorded floats; `abort()` discards. */
export interface VoiceCapture {
	stop(): Promise<Float32Array>;
	abort(): void;
}

/** Open the mic and start buffering 16 kHz mono samples. Throws on denied/missing mic. */
export async function startVoiceCapture(): Promise<VoiceCapture> {
	if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
		throw new Error("microphone unavailable in this context");
	}
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
	});
	const Ctor = window.AudioContext;
	const ctx = new Ctor({ sampleRate: TARGET_RATE });
	const source = ctx.createMediaStreamSource(stream);
	const chunks: Float32Array[] = [];
	const processor = ctx.createScriptProcessor(4096, 1, 1);
	processor.onaudioprocess = e => {
		chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
	};
	// The processor only pulls when connected to a destination; a zero-gain node
	// keeps the graph alive without feeding audio back to the speaker.
	const sink = ctx.createGain();
	sink.gain.value = 0;
	source.connect(processor);
	processor.connect(sink);
	sink.connect(ctx.destination);
	await ctx.resume();

	const teardown = (): void => {
		processor.onaudioprocess = null;
		source.disconnect();
		processor.disconnect();
		sink.disconnect();
		for (const track of stream.getTracks()) track.stop();
		void ctx.close();
	};

	return {
		async stop(): Promise<Float32Array> {
			teardown();
			return Promise.resolve(resample(concat(chunks), ctx.sampleRate));
		},
		abort(): void {
			teardown();
		},
	};
}

/** Transcribe recorded floats through the daemon's local ASR stack.
 *  `language` (BCP 47 hint) rides through to the worker like the desktop's
 *  startDictationOpts; undefined lets the daemon auto-detect.
 *
 *  Payload is quantised exactly like the desktop's `quantiseForWire` (#23 C):
 *  float JSON prints ~20 bytes/sample, so a raw minute of 16 kHz audio would
 *  be ~115 MB — 5 decimals (~8 bytes/sample, inaudible for 16-bit ASR) keeps
 *  long recordings comfortably inside the daemon's 16 MiB request cap. */
export async function transcribeAudio(
	client: { rpc<T>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T> },
	audio: Float32Array,
	language?: string,
): Promise<string> {
	// 3 min cap: first use downloads/loads the GB-scale local model inside
	// this call — the default 15s request cap turned exactly that into a
	// timeout before a single utterance ever came back.
	const res = await client.rpc<{ text: string }>(
		"stt.transcribe",
		{
			audio: Array.from(audio, v => Math.round(v * 1e5) / 1e5),
			...(language ? { language } : {}),
		},
		{ timeoutMs: 180_000 },
	);
	return res?.text ?? "";
}

function concat(chunks: Float32Array[]): Float32Array {
	const total = chunks.reduce((n, c) => n + c.length, 0);
	const out = new Float32Array(total);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.length;
	}
	return out;
}

/** Linear-interpolation downsample to {@link TARGET_RATE}; no-op when already 16 kHz. */
function resample(input: Float32Array, fromRate: number): Float32Array {
	if (fromRate === TARGET_RATE || input.length === 0) return input;
	const ratio = fromRate / TARGET_RATE;
	const outLen = Math.floor(input.length / ratio);
	const out = new Float32Array(outLen);
	for (let i = 0; i < outLen; i++) {
		const pos = i * ratio;
		const left = Math.floor(pos);
		const right = Math.min(left + 1, input.length - 1);
		const frac = pos - left;
		out[i] = input[left]! * (1 - frac) + input[right]! * frac;
	}
	return out;
}

/* ── Desktop dictation frontend (merged from apps/desktop lib/voice) ── */

/* ── 类型（沿用） ─────────────────────────────────────────────── */

/** RPC cap for stt.transcribe / tts.synthesize: first use downloads and loads
 *  a GB-scale local model inside the call (Whisper small q8 ≈ 190 MB), and
 *  CPU inference of a full 15 s window is itself slow — the default 15 s
 *  request cap turned exactly that into "request timeout: stt.transcribe". */
const SPEECH_RPC_TIMEOUT_MS = 180_000;
/** Preheat RPC returns immediately (progress rides the event stream). */
const PREHEAT_RPC_TIMEOUT_MS = 15_000;
/** Runaway guard for a streaming dictation (segments commit while it runs). */
const STREAMING_MAX_SECONDS = 600;

export type VoiceActivity =
	| { phase: "recording"; seconds: number; level: number }
	| { phase: "transcribing" }
	| { phase: "speaking" }
	| { phase: "done" }
	| { phase: "stopped" }
	| { phase: "error"; message: string };

export interface DictateOptions {
	rpc: RpcClient | null;
	/** 透传给 stt.transcribe(language) */
	language?: string;
	/** 设备 id（来自 enumerateMicDevices） */
	deviceId?: string;
	/** VAD 静音判停（毫秒）；缺省则读设置 `stt.vadEndMs`，设置也不可用时用 15s 上限 */
	vadEndMs?: number;
	/** 打断已播放 TTS：duck(降到 25%) 或 pause */
	bargeIn?: "duck" | "pause";
	streaming?: boolean;
	onPartial?(text: string): void;
	onSegment?(text: string, state: VoiceGateState): void;
	onReview?(text: string): void;
	onEmpty?(): void;
	onFinal(text: string): void;
	onError(message: string): void;
	onState?(activity: VoiceActivity): void;
}

export interface SpeakOptions {
	/** Explicit local TTS model key (e.g. kokoro-zh / kokoro / melotts-zh) for tier-scoped auditions. */
	modelKey?: string;
	/** Kokoro / local voice id，如 zf_001 / af_heart（打通 voice 参数） */
	voice?: string;
	/** 语速 0.5–2.0 */
	rate?: number;
	/** 朗读内容模式 */
	mode?: "raw" | "sanitize" | "summarize";
	/** `tts.enhanced`: rewrite blocks through the tiny/smol role before synthesis. */
	enhanced?: boolean;
	/** Session whose model registry/credentials the rewrite runs under. */
	sessionId?: string;
}

/** Compact or legacy `tts.synthesize` wire payload. */
export interface TtsAudioPayload {
	audioBase64?: string | null;
	encoding?: "pcm16le" | "mp3";
	audio?: number[] | null;
	sampleRate: number;
	rateApplied?: boolean;
	error?: string;
}

/** Whether a `tts.synthesize` payload carries playable audio (PCM16, MP3, or legacy float array). */
export function hasTtsAudioPayload(res: TtsAudioPayload | null | undefined): boolean {
	if (!res) return false;
	if (typeof res.audioBase64 === "string" && res.audioBase64.length > 0) return true;
	return Array.isArray(res.audio) && res.audio.length > 0;
}

/** Decode either base64 PCM16LE (compact wire) or legacy float arrays into Float32 PCM. */
export function decodeTtsAudioSamples(res: {
	audioBase64?: string | null;
	audio?: number[] | null;
	encoding?: "pcm16le" | "mp3";
}): Float32Array | null {
	if (res.encoding === "mp3") return null;
	if (typeof res.audioBase64 === "string" && res.audioBase64.length > 0) {
		const binary = atob(res.audioBase64);
		const len = binary.length;
		const sampleCount = len >> 1;
		if (sampleCount === 0) return null;
		const bytes = new Uint8Array(len);
		for (let i = 0; i < len; i += 1) bytes[i] = binary.charCodeAt(i);
		const view = new DataView(bytes.buffer);
		const pcm = new Float32Array(sampleCount);
		for (let i = 0; i < sampleCount; i += 1) pcm[i] = view.getInt16(i * 2, true) / 32_768;
		return pcm;
	}
	if (Array.isArray(res.audio) && res.audio.length > 0) {
		return Float32Array.from(res.audio);
	}
	return null;
}

/** Decode any `tts.synthesize` payload (PCM16LE, MP3, or legacy float array) into a Web Audio `AudioBuffer`. */
export async function decodeTtsAudioBuffer(ctx: AudioContext, res: TtsAudioPayload): Promise<AudioBuffer | null> {
	if (res.encoding === "mp3" && typeof res.audioBase64 === "string" && res.audioBase64.length > 0) {
		const binary = atob(res.audioBase64);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
		return await ctx.decodeAudioData(bytes.buffer as ArrayBuffer);
	}
	const pcm = decodeTtsAudioSamples(res);
	if (!pcm || pcm.length === 0) return null;
	return await pcmToAudioBuffer(ctx, pcm, res.sampleRate || 24_000);
}

async function pcmToAudioBuffer(ctx: AudioContext, pcm: Float32Array, sampleRate: number): Promise<AudioBuffer> {
	if (typeof ctx.createBuffer === "function") {
		const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
		if (typeof buffer.copyToChannel === "function") {
			buffer.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0);
		} else {
			buffer.getChannelData(0).set(pcm);
		}
		return buffer;
	}
	const wav = pcmToWav(pcm, sampleRate);
	return await ctx.decodeAudioData(wav.buffer as ArrayBuffer);
}

/* ── 设备枚举 ─────────────────────────────────────────────────── */
export interface MicDevice {
	deviceId: string;
	label: string;
	kind: string;
}
export async function enumerateMicDevices(): Promise<MicDevice[]> {
	try {
		// 触发一次权限，否则 label 为空。权限流只用于解锁设备名，
		// 枚举前必须停止，不能留下一条无人持有的麦克风轨道。
		const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
		permissionStream?.getTracks().forEach(track => track.stop());
		const d = await navigator.mediaDevices.enumerateDevices();
		return d
			.filter(x => x.kind === "audioinput")
			.map((x, i) => ({
				deviceId: x.deviceId,
				label: x.label || `麦克风 ${i + 1}`,
				kind: x.kind,
			}));
	} catch {
		return [];
	}
}

/* ── 录音（16kHz mono float PCM + 能量端点 VAD） ───────────────── */
// #9: recordPcm used to return the moment the mic opened, handing the
// caller a snapshot of an EMPTY chunk list — dictation transcribed
// nothing, and vadEndMs "did nothing" because nobody ever waited for the
// VAD/timer/stop path. The contract now: `done` resolves once recording
// actually FINISHES (VAD end, max-seconds timer, or an external stop)
// with the FULL buffer; `stop` lets a cancel button finish it early.
//
// #23: the desktop capture ran at the AudioContext's default rate (48 kHz on
// Windows) and shipped the raw floats, so Parakeet — which the daemon worker
// feeds at a hardcoded 16 kHz — heard 3× speed and usually returned an empty
// transcript, and a 15 s buffer blew the daemon's request cap (4 MiB at the
// time). Capture at 16 kHz like peer-client does, resample when the engine
// ignores the request, and quantise the payload so long recordings stay small.

/** 16 kHz mono — the format `stt.transcribe` expects (peer-client parity). */
export const TARGET_SAMPLE_RATE = 16_000;

/** Linear-interpolation resample to {@link TARGET_SAMPLE_RATE}; no-op when the
 *  capture already ran at 16 kHz (peer-client parity). */
export function resampleToTargetRate(input: Float32Array, fromRate: number): Float32Array {
	if (fromRate === TARGET_SAMPLE_RATE || input.length === 0) return input;
	const ratio = fromRate / TARGET_SAMPLE_RATE;
	const outLen = Math.floor(input.length / ratio);
	const out = new Float32Array(outLen);
	for (let i = 0; i < outLen; i++) {
		const pos = i * ratio;
		const left = Math.floor(pos);
		const right = Math.min(left + 1, input.length - 1);
		const frac = pos - left;
		out[i] = input[left]! * (1 - frac) + input[right]! * frac;
	}
	return out;
}

/** Wire-size guard for #23 C: `stt.transcribe` takes float JSON. The daemon
 *  cap is 16 MiB (2026-09-18), but float JSON prints ~20 bytes/sample — a
 *  minute of 16 kHz audio would be ~115 MB raw. 5 decimals keeps ~13 bits of
 *  mantissa (well inside what 16-bit ASR audio carries) at ~8 bytes/sample,
 *  so long recordings stay well inside the cap. */
export function quantiseForWire(pcm: Float32Array): number[] {
	return Array.from(pcm, v => Math.round(v * 1e5) / 1e5);
}

export function recordPcm(opts: {
	maxSeconds?: number;
	deviceId?: string;
	vadEndMs?: number;
	onLevel?: (rms: number) => void;
	onChunk?: (samples: Float32Array) => void;
	/** Polled after the mic opens and on every audio frame: a cancel that
	 *  raced ahead of getUserMedia still closes the stream immediately. */
	isCancelled?: () => boolean;
}): { done: Promise<{ pcm: Float32Array } | null>; stop(): void } {
	let requestStop: (() => void) | null = null;
	const done = (async (): Promise<{ pcm: Float32Array } | null> => {
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: opts.deviceId ? { deviceId: { exact: opts.deviceId } } : true,
			});
			// #23 B: ask for 16 kHz explicitly (Chromium honours it); engines that
			// ignore the request fall back to the default rate and are resampled
			// on finish, so the PCM that reaches the daemon is always 16 kHz.
			const Ctor = window.AudioContext;
			let ctx: AudioContext;
			try {
				ctx = new Ctor({ sampleRate: TARGET_SAMPLE_RATE });
			} catch {
				ctx = new AudioContext();
			}
			const source = ctx.createMediaStreamSource(stream);
			const node = ctx.createScriptProcessor(4096, 1, 1);
			const chunks: Float32Array[] = [];
			// VAD：自适应噪声底 + 静音计数器
			let noiseFloor = 0.02;
			let silenceMs = 0;
			let lastVoiceAt = Date.now();
			// #23 A: the VAD path had never actually run (no caller passed
			// vadEndMs before), so its first real users would have hit this:
			// `silenceMs` accumulates from the very first frame, so a user who
			// takes a second to start talking got cut off before saying a word.
			// Silence may only END a recording once some speech was heard;
			// before that, the 15 s cap stays the only stop condition.
			let hasVoice = false;
			let finished = false;
			let resolve!: (value: { pcm: Float32Array }) => void;
			const finishedPromise = new Promise<{ pcm: Float32Array }>(res => {
				resolve = res;
			});

			const assemble = (): Float32Array => {
				const total = chunks.reduce((n, c) => n + c.length, 0);
				const out = new Float32Array(total);
				let off = 0;
				for (const c of chunks) {
					out.set(c, off);
					off += c.length;
				}
				// #23 B: whatever rate the engine actually ran at, hand the daemon 16 kHz.
				return resampleToTargetRate(out, ctx.sampleRate);
			};
			const finish = (): void => {
				if (finished) return;
				finished = true;
				node.onaudioprocess = null;
				node.disconnect();
				source.disconnect();
				sink.disconnect();
				stream.getTracks().forEach(t => t.stop());
				void ctx.close();
				requestStop = null;
				resolve({ pcm: assemble() });
			};

			node.onaudioprocess = e => {
				if (finished) return;
				if (opts.isCancelled?.()) {
					finish();
					return;
				}
				const data = e.inputBuffer.getChannelData(0);
				const chunk = new Float32Array(data);
				chunks.push(chunk);
				opts.onChunk?.(resampleToTargetRate(chunk, ctx.sampleRate));
				let sum = 0;
				for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
				const rms = Math.min(1, Math.sqrt(sum / data.length) * 4);
				if (opts.onLevel) opts.onLevel(rms);
				const vadEndMs = opts.vadEndMs ?? 0;
				if (vadEndMs > 0) {
					// 短时能量低 → 视为静音；累计超过 vadEndMs 则自动结束
					if (rms < noiseFloor * 1.15) {
						silenceMs += (data.length / ctx.sampleRate) * 1000;
						if (hasVoice && silenceMs >= vadEndMs && Date.now() - lastVoiceAt >= 300) {
							finish();
							return;
						}
					} else {
						hasVoice = true;
						silenceMs = 0;
						lastVoiceAt = Date.now();
						// 缓慢抬升噪声底（背景缓慢变吵）
						noiseFloor = Math.max(0.01, Math.min(0.3, noiseFloor * 0.999 + rms * 0.001));
					}
				}
			};
			// #23 E: the processor only pulls while something consumes its output,
			// but `node.connect(ctx.destination)` played the mic straight back out
			// of the speakers — feedback that raises the noise floor and makes the
			// VAD's silence detection harder. Route through a zero-gain sink
			// (peer-client parity): the graph stays alive, nothing is audible.
			const sink = ctx.createGain();
			sink.gain.value = 0;
			source.connect(node);
			node.connect(sink);
			sink.connect(ctx.destination);
			void ctx.resume().catch(() => {});
			requestStop = finish;
			setTimeout(finish, (opts.maxSeconds ?? 15) * 1000);
			return await finishedPromise;
		} catch {
			return null;
		}
	})();
	return { done, stop: () => requestStop?.() };
}

/* ── 打断：记录当前活跃 TTS，口述时 duck / pause ───────────────── */
let activeTts: { duck(): void; pause(): void; resume(): void } | null = null;

/* ── 口述 ─────────────────────────────────────────────────────── */
export function startDictation(
	onFinal: (text: string) => void,
	onError: (message: string) => void,
	rpc: RpcClient | null,
	onState?: (activity: VoiceActivity) => void,
): (() => void) | null {
	// Pick up the microphone chosen in Settings → 语音 for EVERY dictation entry
	// point (composer, welcome composer, settings test): the plumbing accepted
	// `deviceId` from the start, but nothing ever supplied it, so the picker had
	// no effect. Callers that pass their own opts still win.
	return startDictationOpts({ rpc, onFinal, onError, onState, deviceId: getVoiceInputDevice() ?? undefined });
}

/** Chosen microphone (deviceId). localStorage, not a schema setting: the value
 *  is machine-local (a device id is meaningless on another host) and the
 *  picker lives next to the live mic test. */
const VOICE_INPUT_DEVICE_KEY = "musepi-voice-input-device";

export function getVoiceInputDevice(): string | null {
	try {
		return localStorage.getItem(VOICE_INPUT_DEVICE_KEY);
	} catch {
		return null;
	}
}

export function setVoiceInputDevice(deviceId: string | null): void {
	try {
		if (deviceId) localStorage.setItem(VOICE_INPUT_DEVICE_KEY, deviceId);
		else localStorage.removeItem(VOICE_INPUT_DEVICE_KEY);
	} catch {
		// storage unavailable — the default device stays in use
	}
}

export interface FrontendDictationOptions {
	rpc: RpcClient;
	modelKey: string;
	language?: string;
	vadEndMs?: number;
	speakerMode: "off" | "prefer" | "strict";
	enhanceAudio: boolean;
	onPartial(text: string): void;
	onSegment(text: string, state: VoiceGateState): void;
	onFinal(text: string): void;
	onReview(text: string): void;
	onEmpty(): void;
	onError(message: string): void;
}

export interface FrontendDictationHandle {
	pushAudio(samples: Float32Array): void;
	stop(): Promise<void>;
	cancel(): void;
}

export async function openFrontendDictation(opts: FrontendDictationOptions): Promise<FrontendDictationHandle> {
	const { rpc } = opts;
	const { sessionId } = await rpc.request<{ sessionId: string }>("voice.frontendStreamStart", {
		modelKey: opts.modelKey,
		language: opts.language,
		vadEndMs: opts.vadEndMs,
		speakerMode: opts.speakerMode,
		enhanceAudio: opts.enhanceAudio,
	});
	let active = true;
	let queue = Promise.resolve();
	let stopPromise: Promise<void> | null = null;
	const segments = new Map<number, { text: string; state: VoiceGateState }>();
	const off = rpc.addEventListener(event => {
		if (!active || !isVoiceFrontendStreamEvent(event.payload) || event.payload.sessionId !== sessionId) return;
		const incoming = event.payload;
		if (incoming.type === "voice.frontendPartial") {
			opts.onPartial(incoming.text);
			return;
		}
		if (incoming.state === "reject") return;
		segments.set(incoming.segmentId, { text: incoming.text, state: incoming.state });
		opts.onSegment(incoming.text, incoming.state);
	});
	return {
		pushAudio(samples) {
			if (!active) return;
			const audio = quantiseForWire(samples);
			queue = queue.then(() => rpc.request("voice.frontendStreamAudio", { sessionId, audio })).then(() => undefined);
			void queue.catch(error => {
				if (!active) return;
				active = false;
				off();
				opts.onError(error instanceof Error ? error.message : String(error));
			});
		},
		stop() {
			stopPromise ??= (async () => {
				if (!active) return;
				await queue;
				if (!active) return;
				const response = await rpc.request<{ results: { text: string; state: VoiceGateState }[]; text?: string }>(
					"voice.frontendStreamStop",
					{ sessionId },
				);
				if (!active) return;
				active = false;
				off();
				for (const [segmentId, result] of response.results.entries()) {
					if (!segments.has(segmentId) && result.text && result.state !== "reject")
						segments.set(segmentId, { text: result.text, state: result.state });
				}
				const ordered = [...segments.entries()].sort(([a], [b]) => a - b).map(([, segment]) => segment);
				const text =
					response.text?.trim() ||
					ordered
						.map(segment => segment.text.trim())
						.filter(Boolean)
						.join(" ");
				if (!text) {
					opts.onEmpty();
					return;
				}
				if (ordered.some(segment => segment.state === "uncertain")) opts.onReview(text);
				else opts.onFinal(text);
			})().catch(error => {
				active = false;
				off();
				opts.onError(error instanceof Error ? error.message : String(error));
			});
			return stopPromise;
		},
		cancel() {
			if (!active) return;
			active = false;
			off();
			void rpc.request("voice.frontendStreamCancel", { sessionId }).catch(() => {});
		},
	};
}

export function startDictationOpts(opts: DictateOptions): (() => void) | null {
	const { rpc, onFinal, onError, onState } = opts;
	if (!rpc) return webSpeechFallback(onFinal, onError, opts.language);

	let cancelled = false;
	let rec: { stop(): void } | null = null;
	let frontend: FrontendDictationHandle | null = null;
	const startedAt = Date.now();
	let lastTick = 0;
	// Esc-to-cancel support: the module-level cancelActiveDictation() needs a
	// handle on the live session's flag + recorder.
	const session = {
		cancel(): void {
			cancelled = true;
			frontend?.cancel();
			rec?.stop();
			activeDictation = null;
			onState?.({ phase: "stopped" });
		},
	};
	activeDictation = session;

	// barge-in：起口述前先 weak 掉 TTS
	if (opts.bargeIn) {
		if (opts.bargeIn === "duck") activeTts?.duck();
		else activeTts?.pause();
	}

	void (async () => {
		// #23 A: `stt.vadEndMs` was a dead setting — every entry point goes
		// through startDictation(), which only ever passed `deviceId`, so
		// recordPcm never saw a positive vadEndMs, the VAD auto-stop never
		// engaged and dictation always rode the full 15 s cap (the 0.4.30
		// changelog only held for callers that already passed a value). Resolve
		// it here — one place, every entry point — unless the caller overrode it.
		let vadEndMs = opts.vadEndMs;
		let configuredLanguage: string | undefined;
		let configuredModel: string | undefined;
		let sttProvider: "local" | "cloud" = "local";
		let speakerMode: "off" | "prefer" | "strict" = "off";
		let enhanceAudio = false;
		try {
			const v = await rpc.request<Record<string, unknown> | null>("settings.get", {
				keys: [
					"stt.vadEndMs",
					"stt.language",
					"stt.modelName",
					"stt.provider",
					"stt.speakerMode",
					"stt.enhanceAudio",
				],
			});
			const parsed = Number(v?.["stt.vadEndMs"]);
			if (Number.isFinite(parsed) && parsed > 0) vadEndMs = parsed;
			const lang = typeof v?.["stt.language"] === "string" ? (v["stt.language"] as string).trim() : "";
			// "auto" (explicit) means let Whisper auto-detect; unset falls back to
			// the UI language. Forcing the old "en" default turned Chinese speech
			// into English mush, and pure auto-detect is unreliable on short
			// non-English utterances — so a zh UI seeds "zh" instead.
			if (lang && lang.toLowerCase() !== "auto") {
				configuredLanguage = lang;
			} else if (!lang && getLocaleSnapshot().toLowerCase().startsWith("zh")) {
				configuredLanguage = "zh";
			}
			configuredModel = typeof v?.["stt.modelName"] === "string" ? (v["stt.modelName"] as string) : undefined;
			if (v?.["stt.provider"] === "cloud") sttProvider = "cloud";
			if (v?.["stt.speakerMode"] === "prefer" || v?.["stt.speakerMode"] === "strict")
				speakerMode = v["stt.speakerMode"];
			enhanceAudio = v?.["stt.enhanceAudio"] === true;
		} catch {
			// settings unavailable — keep the 15 s cap behaviour
		}
		if (cancelled) return;
		// Preheat local model only in local mode so cloud-STT users do not
		// trigger an unnecessary multi-hundred-MB local model download.
		const preheatKey = configuredModel?.trim() || "balanced";
		if (sttProvider !== "cloud") {
			void rpc
				.request("stt.modelDownload", { modelKey: preheatKey }, { timeoutMs: PREHEAT_RPC_TIMEOUT_MS })
				.catch(() => {
					/* preheat is best-effort: the transcribe path reports real failures */
				});
		}
		const language = opts.language ?? configuredLanguage;
		if (opts.streaming) {
			try {
				frontend = await openFrontendDictation({
					rpc,
					modelKey: preheatKey,
					language,
					vadEndMs,
					speakerMode,
					enhanceAudio,
					onPartial: text => opts.onPartial?.(text),
					onSegment: (text, state) => opts.onSegment?.(text, state),
					onFinal,
					onReview: text => opts.onReview?.(text),
					onEmpty: () => {
						if (cancelled) return;
						opts.onEmpty?.();
						onState?.({ phase: "done" });
					},
					onError: message => {
						if (cancelled) return;
						onError(message);
						onState?.({ phase: "error", message });
					},
				});
			} catch (error) {
				if (cancelled) return;
				const message = friendlyDictationError(error instanceof Error ? error.message : String(error));
				onError(message);
				onState?.({ phase: "error", message });
				return;
			}
		}
		if (cancelled) {
			frontend?.cancel();
			return;
		}
		// #9: `done` resolves when the recording FINISHES (VAD end / 15s cap /
		// stop button) — the transcribe call below now receives the full
		// buffer, and settings' vadEndMs actually gates the auto-stop.
		const recording = recordPcm({
			// The 15 s cap exists because the one-shot path sends the whole buffer in
			// a single RPC. Streaming commits as it goes, so keeping that cap cut a
			// long dictation off mid-sentence; only the silence VAD or the user's own
			// stop should end it (10 min is a runaway guard, not a length limit).
			maxSeconds: opts.streaming && frontend ? STREAMING_MAX_SECONDS : 15,
			deviceId: opts.deviceId,
			vadEndMs,
			isCancelled: () => cancelled,
			onChunk: samples => frontend?.pushAudio(samples),
			onLevel: level => {
				if (cancelled) return;
				const now = Date.now();
				if (now - lastTick < 100) return;
				lastTick = now;
				onState?.({ phase: "recording", seconds: Math.round((now - startedAt) / 1000), level });
			},
		});
		// Register the cancel handle BEFORE awaiting: the composer's stop
		// button must be able to finish the recording while it runs.
		rec = recording;
		const recorded = await recording.done;
		if (cancelled) return;
		if (!recorded) {
			frontend?.cancel();
			const message = friendlyDictationError("microphone unavailable");
			onState?.({ phase: "error", message });
			if (frontend) {
				onError(message);
				return;
			}
			const stop = webSpeechFallback(onFinal, onError, language);
			if (stop) rec = { stop };
			return;
		}
		onState?.({ phase: "transcribing" });
		if (frontend) {
			await frontend.stop();
			return;
		}
		try {
			const res = await rpc.request<{ text: string }>(
				"stt.transcribe",
				{
					audio: quantiseForWire(recorded.pcm),
					...(language ? { language } : {}),
				},
				{ timeoutMs: SPEECH_RPC_TIMEOUT_MS },
			);
			if (cancelled) return;
			if (res?.text) onFinal(res.text);
			else {
				const message = friendlyDictationError("empty transcript");
				onError(message);
				onState?.({ phase: "error", message });
			}
		} catch (err) {
			if (cancelled) return;
			const message = friendlyDictationError(err instanceof Error ? err.message : String(err));
			onError(message);
			onState?.({ phase: "error", message });
		}
	})();

	return () => {
		// #23 D: a second mic press used to set `cancelled` before stopping, so
		// the whole buffer was discarded and nothing was transcribed — a user
		// who stopped early lost everything they had said. `stop` already
		// resolves `done` with the full buffer (the #9 contract), so finish
		// early and let it transcribe. Only a stop racing ahead of the
		// recording start has nothing to submit and stays a cancel.
		if (rec) rec.stop();
		else cancelled = true;
	};
}

/* ── 取消当前口述（Esc）──────────────────────────────────────────
 * `stop`（点麦克风 / 再按一次）是"说完提前收工"：保留缓冲并转写。
 * Esc 语义是"丢弃"：置 cancelled 后停麦，转写路径看到 cancelled 直接退出。
 * 模块级单例与 activeTts 同一假设：同一时刻只有一场口述。 */
let activeDictation: { cancel(): void } | null = null;

/** Discard the in-flight dictation (Esc parity). Returns false when idle. */
export function cancelActiveDictation(): boolean {
	if (!activeDictation) return false;
	const session = activeDictation;
	activeDictation = null;
	session.cancel();
	return true;
}

/* ── 错误文案 ───────────────────────────────────────────────────
 * 原始错误串（"request timeout: stt.transcribe"）进全局「工具错误」toast
 * 既吓人又没用：已知失败源翻成可行动的一句话，未知原样透出。 */
function friendlyDictationError(message: string): string {
	const m = message ?? "";
	if (/request timeout|RPC timeout/i.test(m)) return t("settings.voiceErrorTimeout");
	if (/empty transcript/i.test(m)) return t("settings.voiceErrorEmpty");
	if (/microphone|NotAllowedError|PermissionDenied/i.test(m)) return t("settings.voiceErrorMic");
	if (/not connected|connection closed|disconnect/i.test(m)) return t("settings.voiceErrorDisconnected");
	return message;
}

/* ── 朗读 ─────────────────────────────────────────────────────── */
/**
 * Daemon-path read-aloud is SENTENCE-STREAMED, not one-shot: the sanitized
 * text is cut into sentence-sized segments (Chinese-aware — full-width 。！？
 * enders abut the next sentence with no whitespace), each segment is
 * synthesized with one `tts.synthesize` RPC, and playback starts the moment
 * the FIRST segment's PCM lands — segment N+1 synthesizes while segment N
 * plays. The old one-shot shape paid the whole-text synthesis cost up front
 * (a 600-char Chinese reply ≈ many seconds of MeloTTS CPU time) before any
 * sound, which was the reported "点击播放到出声很慢".
 *
 * Playback runs on one shared AudioContext: every segment decodes to an
 * AudioBuffer and schedules back-to-back on a single gain node with a tiny
 * click-guard gap (the sentence-final pause already lives inside each
 * segment's audio — MeloTTS renders 。！？ prosody — so no extra silence is
 * inserted). `rate` is a playbackRate on each source; duck lowers the shared
 * gain; barge-in "pause" suspends the context.
 */

/** Guard gap between scheduled segments (seconds); prevents click artifacts. */
const SEGMENT_GAP_SEC = 0.04;
/** Boundaries closer than this to the segment start are skipped (stub merge). */
const SEGMENT_MIN_CHARS = 4;
/** A segment never exceeds this; longer sentences split at clause punctuation. */
const SEGMENT_MAX_CHARS = 180;

/** "https://github.com/foo/bar?x#y" → "github.com" (daemon speakable parity). */
function speakableHost(url: string): string {
	return url
		.replace(/^[a-z][\w+.-]*:\/\//i, "")
		.replace(/^www\./i, "")
		.replace(/[/?#].*$/, "");
}

/** Chinese closing brackets that may trail a sentence ender. */
const ZH_CLOSER_RE = /[」』》”’）]/;
/** ASCII closers that may trail an ASCII sentence ender. */
const ASCII_CLOSER_RE = /[)\]"'»”’]/;
/** Abbreviations whose trailing dot must not end a segment (daemon parity). */
const ABBREVIATION_TAIL_RE = /(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|St|No)\.$/i;
/** Clause punctuation for the oversize-segment fallback split. */
const CLAUSE_CHAR_RE = /[,，、;；:：]/;
const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const FIRST_CLAUSE_MIN_CHARS = 16;
const FIRST_SEGMENT_SOFT_MAX_ZH = 60;
const FIRST_SEGMENT_SOFT_MAX_EN = 80;

/**
 * Cut sanitized text into synthesis-sized segments. Contract: every sentence
 * ender (full-width 。！？ without whitespace, ASCII .!?… with whitespace or
 * end) stays ATTACHED to its segment — MeloTTS derives the sentence-final
 * pause from that punctuation, so a segment cut before the ender would sound
 * like a comma-stop. Decimals ("3.14"), "…" runs, mid-word dots
 * ("example.com") and abbreviations ("e.g.") never split. Segments longer
 * than {@link SEGMENT_MAX_CHARS} split at the last clause punctuation before
 * the cap. Pure, exported for contract tests.
 */
/** Track fenced-code-block (` ``` ` / `~~~`) ranges so sentence splitters never cut inside code. */
function fencedCodeRanges(text: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	let fence: "`" | "~" | null = null;
	let start = 0;
	let offset = 0;
	for (const line of text.split("\n")) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
		if (marker === "`" || marker === "~") {
			if (fence === null) {
				fence = marker;
				start = offset;
			} else if (fence === marker) {
				ranges.push([start, offset + line.length]);
				fence = null;
			}
		}
		offset += line.length + 1;
	}
	if (fence !== null) ranges.push([start, text.length]);
	return ranges;
}

function insideRanges(index: number, ranges: readonly (readonly [number, number])[]): boolean {
	for (const [start, end] of ranges) {
		if (index >= start && index < end) return true;
	}
	return false;
}

export function splitSpeakableSentences(text: string): string[] {
	const segments: string[] = [];
	const n = text.length;
	const codeRanges = fencedCodeRanges(text);
	let start = 0;
	let i = 0;
	while (i < n) {
		if (insideRanges(i, codeRanges)) {
			i += 1;
			continue;
		}
		const ch = text[i]!;
		let end = -1;
		if (ch === "。" || ch === "！" || ch === "？") {
			// Full-width enders abut the next sentence — no whitespace needed.
			end = i + 1;
			while (end < n && ZH_CLOSER_RE.test(text[end]!)) end += 1;
		} else if (ch === "." || ch === "!" || ch === "?") {
			// ASCII enders require trailing whitespace (or end of text) so
			// decimals and mid-word dots do not split; "…"/"..." runs only
			// end at their last dot.
			const prev = i > 0 ? text[i - 1]! : "";
			const next = i + 1 < n ? text[i + 1]! : "";
			if (ch !== "." || !/\d/.test(prev) || !/\d/.test(next)) {
				const head = text.slice(start, i + 1);
				let e = i + 1;
				while (e < n && ASCII_CLOSER_RE.test(text[e]!)) e += 1;
				if (!ABBREVIATION_TAIL_RE.test(head) && (e >= n || /\s/.test(text[e]!))) end = e;
			}
		} else if (ch === "…") {
			// An ellipsis run only ends a segment at end-of-text or before
			// whitespace ("他说……然后走了" keeps the sentence whole).
			let e = i + 1;
			while (e < n && text[e] === "…") e += 1;
			if (e >= n || /\s/.test(text[e]!)) end = e;
		}
		if (end !== -1 && end - start >= SEGMENT_MIN_CHARS) {
			segments.push(text.slice(start, end));
			start = end;
			i = end;
			continue;
		}
		i += 1;
	}
	if (start < n) segments.push(text.slice(start));
	// Oversize fallback: split at the last clause punctuation before the cap,
	// avoiding cuts inside fenced code blocks.
	const out: string[] = [];
	for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
		let rest = segments[segIdx]!.trim();
		const segHasFence = rest.includes("```") || rest.includes("~~~");
		// Fast time-to-first-audio: when the very first sentence is long, peel off
		// its opening clause so playback starts quickly without waiting on the whole sentence.
		if (segIdx === 0 && !segHasFence) {
			const softCap = CJK_CHAR_RE.test(rest) ? FIRST_SEGMENT_SOFT_MAX_ZH : FIRST_SEGMENT_SOFT_MAX_EN;
			if (rest.length > softCap) {
				let firstClause = -1;
				for (let j = FIRST_CLAUSE_MIN_CHARS; j < softCap && j < rest.length; j += 1) {
					if (CLAUSE_CHAR_RE.test(rest[j]!)) {
						firstClause = j + 1;
						break;
					}
				}
				if (firstClause > 0) {
					out.push(rest.slice(0, firstClause).trimEnd());
					rest = rest.slice(firstClause).trimStart();
				}
			}
		}
		while (!segHasFence && rest.length > SEGMENT_MAX_CHARS) {
			const window = rest.slice(0, SEGMENT_MAX_CHARS + 1);
			let cut = -1;
			for (let j = window.length - 1; j > 0; j--) {
				if (CLAUSE_CHAR_RE.test(window[j]!)) {
					cut = j + 1;
					break;
				}
			}
			if (cut <= 0) cut = SEGMENT_MAX_CHARS;
			out.push(rest.slice(0, cut).trimEnd());
			rest = rest.slice(cut).trimStart();
		}
		if (rest) out.push(rest);
	}
	return out.filter(segment => /[\p{L}\p{N}]/u.test(segment));
}

/** Shared playback graph — one AudioContext for the app's whole read-aloud. */
let speakCtx: AudioContext | null = null;
let speakGain: GainNode | null = null;
let speakCtxCtor: typeof AudioContext | null = null;

function speakGraph(): { ctx: AudioContext; gain: GainNode } {
	if (!speakCtx || !speakGain || speakCtxCtor !== AudioContext) {
		speakCtx = new AudioContext();
		speakGain = speakCtx.createGain();
		speakGain.connect(speakCtx.destination);
		speakCtxCtor = AudioContext;
	}
	return { ctx: speakCtx, gain: speakGain };
}

/** Map a synthesis failure onto an actionable, localized one-liner. */
function friendlySpeakError(raw: string | undefined): string {
	const message = raw ?? "";
	if (/request timeout|RPC timeout/i.test(message)) return t("settings.voiceErrorTimeout");
	if (!message) return t("settings.voiceErrorTtsSynthesis");
	// Worker text is already actionable ("Failed to download model.onnx …");
	// pass it through so e.g. a missing model names the real failure.
	return message;
}

/** `tts.rewrite` runs a bounded LLM completion (6 s daemon-side timeout);
 *  leave headroom for the RPC round trip without inheriting the 180 s
 *  synthesis cap, which would hang read-aloud on a dead session. */
const REWRITE_RPC_TIMEOUT_MS = 10_000;
/** SpeechEnhancer caps in-flight rewrites; match it so one long reply cannot
 *  fan out into a burst of tiny-model requests. */
const REWRITE_MAX_CONCURRENCY = 2;
const REWRITE_MAX_BLOCKS = 20;

/**
 * Split markdown into blank-line-delimited blocks without splitting a fenced
 * code block. The rewrite prompt needs the WHOLE fence (it replaces code with
 * one spoken clause), so a fence always stays inside one block. Pure and
 * exported for contract tests.
 */
export function splitRewriteBlocks(text: string): string[] {
	const blocks: string[] = [];
	let current: string[] = [];
	let fence: "`" | "~" | null = null;
	for (const line of text.split("\n")) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
		if (marker === "`" || marker === "~") {
			if (fence === null) fence = marker;
			else if (fence === marker) fence = null;
		}
		if (line.trim() === "" && fence === null) {
			if (current.length > 0) blocks.push(current.join("\n").trim());
			current = [];
			continue;
		}
		current.push(line);
	}
	if (current.length > 0) blocks.push(current.join("\n").trim());
	return blocks.filter(Boolean);
}

/** One tts.rewrite call. `null` = no model, timeout or transport failure;
 *  `""` = the model judged the block unspeakable. */
async function rewriteBlock(rpc: RpcClient, sessionId: string, block: string): Promise<string | null> {
	try {
		const res = await rpc.request<{ text: string | null }>(
			"tts.rewrite",
			{ sessionId, text: block },
			{ timeoutMs: REWRITE_RPC_TIMEOUT_MS },
		);
		return res?.text ?? null;
	} catch {
		return null;
	}
}

/** Build a bounded-concurrency ordered stream of rewritten blocks so block 0
 *  starts synthesizing while later blocks are still rewriting. */
function startBlockRewriteStream(
	raw: string,
	rpc: RpcClient,
	sessionId: string,
	isStopped: () => boolean,
	mode: "raw" | "sanitize" | "summarize" = "sanitize",
): { count: number; read: (index: number) => Promise<string | null> } {
	const blocks = splitRewriteBlocks(raw);
	if (blocks.length === 0) {
		const single = sanitizeForSpeech(raw, mode);
		return { count: single ? 1 : 0, read: async () => single || null };
	}
	const head = blocks.slice(0, REWRITE_MAX_BLOCKS);
	const tail = blocks.slice(REWRITE_MAX_BLOCKS).map(block => sanitizeForSpeech(block, mode));
	const promises: Array<Promise<string | null>> = new Array(head.length);
	const resolvers: Array<(value: string | null) => void> = new Array(head.length);
	for (let i = 0; i < head.length; i += 1) {
		const { promise, resolve } = Promise.withResolvers<string | null>();
		promises[i] = promise;
		resolvers[i] = resolve;
	}
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < head.length && !isStopped()) {
			const i = next++;
			const block = head[i]!;
			const rewritten = await rewriteBlock(rpc, sessionId, block);
			if (rewritten === "") resolvers[i]!(null);
			else {
				const text = rewritten ? rewritten.trim() : sanitizeForSpeech(block, mode);
				resolvers[i]!(text ? sanitizeForSpeech(text, mode === "summarize" ? "sanitize" : mode) : null);
			}
		}
		while (next < head.length) {
			const i = next++;
			resolvers[i]!(null);
		}
	};
	for (let w = 0; w < Math.min(REWRITE_MAX_CONCURRENCY, head.length); w += 1) void worker();
	return {
		count: head.length + tail.length,
		read: async index => {
			if (index < head.length) return await promises[index]!;
			return tail[index - head.length] || null;
		},
	};
}

export function speak(
	text: string,
	rpc: RpcClient | null,
	options?: SpeakOptions,
	onState?: (activity: VoiceActivity) => void,
): () => void {
	const mode = options?.mode ?? "sanitize";
	const clean = sanitizeForSpeech(text, mode);
	if (rpc) {
		let stopped = false;
		let graph: { ctx: AudioContext; gain: GainNode } | null = null;
		let cursor = 0;
		const liveSources = new Set<AudioBufferSourceNode>();
		const rate = options?.rate && options.rate > 0 ? options.rate : 1;
		const synthesize = (segmentText: string): Promise<TtsAudioPayload> =>
			rpc
				.request<TtsAudioPayload>(
					"tts.synthesize",
					{
						text: segmentText,
						...(options?.modelKey ? { modelKey: options.modelKey } : {}),
						...(options?.voice ? { voice: options.voice } : {}),
						...(options?.rate && options.rate > 0 ? { rate: options.rate } : {}),
					},
					// First use warms the model inside the call — same class as stt.transcribe.
					{ timeoutMs: SPEECH_RPC_TIMEOUT_MS },
				)
				.catch((err: unknown) => ({
					audio: null,
					audioBase64: null,
					sampleRate: 0,
					error: err instanceof Error ? err.message : String(err),
				}));
		const playSegment = async (res: TtsAudioPayload): Promise<boolean> => {
			if (!hasTtsAudioPayload(res)) {
				onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
				return false;
			}
			if (!graph) {
				graph = speakGraph();
				cursor = graph.ctx.currentTime;
				void graph.ctx.resume().catch(() => {});
				onState?.({ phase: "speaking" });
				activeTts = {
					duck: () => {
						if (speakGain) speakGain.gain.value = 0.25;
					},
					pause: () => {
						void speakCtx?.suspend().catch(() => {});
					},
					resume: () => {
						if (speakGain) speakGain.gain.value = 1;
						void speakCtx?.resume().catch(() => {});
					},
				};
			}
			const buffer = await decodeTtsAudioBuffer(graph.ctx, res);
			if (!buffer) {
				onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
				return false;
			}
			if (stopped) return false;
			const source = graph.ctx.createBufferSource();
			source.buffer = buffer;
			const playbackRate = rate !== 1 && res.rateApplied !== true ? rate : 1;
			if (playbackRate !== 1) source.playbackRate.value = playbackRate;
			source.connect(graph.gain);
			source.onended = () => liveSources.delete(source);
			liveSources.add(source);
			const startAt = Math.max(cursor, graph.ctx.currentTime + SEGMENT_GAP_SEC);
			source.start(startAt);
			cursor = startAt + buffer.duration / playbackRate;
			return true;
		};
		void (async (): Promise<void> => {
			try {
				const segments: string[] = [];
				let rewriteFailedOut = false;
				const playQueue = async (list: string[]): Promise<boolean> => {
					if (list.length === 0) return true;
					let pending = synthesize(list[0]!);
					for (let i = 0; i < list.length; i += 1) {
						const res = await pending;
						if (stopped) return false;
						if (!hasTtsAudioPayload(res)) {
							onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
							rewriteFailedOut = true;
							return false;
						}
						// Segment N+1 synthesizes while segment N plays.
						if (i + 1 < list.length) pending = synthesize(list[i + 1]!);
						if (!(await playSegment(res))) {
							rewriteFailedOut = true;
							return false;
						}
					}
					return true;
				};
				if (options?.enhanced && options.sessionId) {
					const stream = startBlockRewriteStream(text, rpc, options.sessionId, () => stopped, mode);
					let emittedSentences = 0;
					let pendingSynth: Promise<TtsAudioPayload> | null = null;
					for (let b = 0; b < stream.count && !stopped; b += 1) {
						const rewritten = await stream.read(b);
						if (stopped) return;
						if (!rewritten) continue;
						let blockSegments = splitSpeakableSentences(rewritten);
						if (mode === "summarize") {
							const remaining = Math.max(0, 2 - emittedSentences);
							if (remaining === 0) break;
							blockSegments = blockSegments.slice(0, remaining);
						}
						if (blockSegments.length === 0) continue;
						emittedSentences += blockSegments.length;
						segments.push(...blockSegments);
						for (let i = 0; i < blockSegments.length; i += 1) {
							const synthPromise = pendingSynth ?? synthesize(blockSegments[i]!);
							pendingSynth = i + 1 < blockSegments.length ? synthesize(blockSegments[i + 1]!) : null;
							const res = await synthPromise;
							if (stopped) return;
							if (!(await playSegment(res))) {
								rewriteFailedOut = true;
								return;
							}
						}
						if (mode === "summarize" && emittedSentences >= 2) break;
					}
					if (rewriteFailedOut) return;
					if (segments.length === 0) return;
				} else {
					const list = splitSpeakableSentences(clean);
					if (list.length === 0) {
						onState?.({ phase: "error", message: t("settings.voiceErrorTtsEmpty") });
						return;
					}
					if (!(await playQueue(list))) return;
				}
				// Drain: wait until the last scheduled sample has played out.
				const played = graph as { ctx: AudioContext; gain: GainNode } | null;
				if (played) {
					const drainMs = Math.max(0, (cursor - played.ctx.currentTime) * 1000) + 80;
					await new Promise<void>(resolve => setTimeout(resolve, drainMs));
				}
				if (!stopped) {
					activeTts = null;
					onState?.({ phase: "done" });
				}
			} catch (err) {
				if (!stopped) {
					activeTts = null;
					onState?.({
						phase: "error",
						message: friendlySpeakError(err instanceof Error ? err.message : String(err)),
					});
				}
			}
		})();
		return () => {
			stopped = true;
			for (const source of liveSources) {
				try {
					source.stop();
				} catch {
					// Already ended.
				}
			}
			liveSources.clear();
			activeTts = null;
			onState?.({ phase: "stopped" });
		};
	}
	try {
		const u = new SpeechSynthesisUtterance(clean);
		u.lang = (options?.voice ?? "").startsWith("am") || (options?.voice ?? "").startsWith("bm") ? "en-US" : "en-US";
		if (options?.rate) u.rate = options.rate;
		u.onend = () => onState?.({ phase: "done" });
		u.onerror = () => onState?.({ phase: "error", message: "speech synthesis failed" });
		speechSynthesis.cancel();
		onState?.({ phase: "speaking" });
		speechSynthesis.speak(u);
		return () => {
			speechSynthesis.cancel();
			onState?.({ phase: "stopped" });
		};
	} catch (err) {
		onState?.({ phase: "error", message: String(err) });
		return () => {};
	}
}

/**
 * Read-aloud that keeps pace with a STREAMING reply (terminal vocalizer
 * parity). `feed` receives the CURRENT FULL text of the reply on every
 * snapshot update; only newly completed sentences are synthesized, so the
 * first sentence plays while the model is still writing the next one.
 */
export interface IncrementalSpeaker {
	feed(fullText: string): void;
	/** Flush the trailing fragment at turn end. */
	finish(): void;
	/** Stop playback and drop queued segments. */
	stop(): void;
}

/** Only one streaming read-aloud may own the shared audio graph. */
let activeIncremental: IncrementalSpeaker | null = null;
/** A segment is complete only when its tail is sentence-final punctuation. */
const SENTENCE_END_RE = /[。！？.!?…][」』》”’）)\]"']*\s*$/u;
/** Delta mode rewrites per sentence; bound the LLM calls for one reply. */
const REWRITE_SENTENCE_BUDGET = 12;

/** Character offset of the LAST fence that is still open, or null. A half
 *  code block must never be cut into sentences (or sent to the rewriter)
 *  mid-stream; text BEFORE the fence can still be spoken immediately.
 *  Same marker scan as splitRewriteBlocks, which needs per-line state. */
function unclosedFenceStart(text: string): number | null {
	let fence: "`" | "~" | null = null;
	let start = 0;
	let offset = 0;
	for (const line of text.split("\n")) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
		if (marker === "`" || marker === "~") {
			if (fence === null) {
				fence = marker;
				start = offset;
			} else if (fence === marker) fence = null;
		}
		offset += line.length + 1;
	}
	return fence !== null ? start : null;
}

export function createIncrementalSpeaker(
	rpc: RpcClient,
	options: SpeakOptions,
	onState?: (activity: VoiceActivity) => void,
): IncrementalSpeaker {
	activeIncremental?.stop();
	let seen = "";
	let carry = "";
	let stopped = false;
	let finished = false;
	let doneReported = false;
	let draining = false;
	let started = false;
	let errored = false;
	let ownsActive = false;
	let rewriteCount = 0;
	const queue: string[] = [];
	let graph: { ctx: AudioContext; gain: GainNode } | null = null;
	let cursor = 0;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	const liveSources = new Set<AudioBufferSourceNode>();
	const clearIdleTimer = (): void => {
		if (idleTimer !== null) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
	};
	const rate = options.rate && options.rate > 0 ? options.rate : 1;

	const reportDone = (): void => {
		if (stopped || !finished || draining || queue.length > 0 || carry || doneReported) return;
		doneReported = true;
		if (ownsActive) activeTts = null;
		onState?.({ phase: "done" });
	};

	const prepare = async (segment: string): Promise<string> => {
		const mode = options.mode ?? "sanitize";
		const fallback = sanitizeForSpeech(segment, mode);
		if (!options.enhanced || !options.sessionId || rewriteCount >= REWRITE_SENTENCE_BUDGET) return fallback;
		rewriteCount += 1;
		const rewritten = await rewriteBlock(rpc, options.sessionId, segment);
		if (rewritten === null) return fallback;
		// Keep the content-mode setting effective after the rewrite.
		return sanitizeForSpeech(rewritten, mode);
	};

	const requestSynth = async (text: string): Promise<TtsAudioPayload> => {
		try {
			return await rpc.request<TtsAudioPayload>(
				"tts.synthesize",
				{
					text,
					...(options.modelKey ? { modelKey: options.modelKey } : {}),
					...(options.voice ? { voice: options.voice } : {}),
					...(options.rate && options.rate > 0 ? { rate: options.rate } : {}),
				},
				{ timeoutMs: SPEECH_RPC_TIMEOUT_MS },
			);
		} catch (err) {
			return {
				audio: null,
				audioBase64: null,
				sampleRate: 0,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	};

	const scheduleAudio = async (res: TtsAudioPayload): Promise<boolean> => {
		if (stopped) return false;
		if (!hasTtsAudioPayload(res)) {
			// A dead backend must not emit one error toast per remaining sentence.
			if (!errored) {
				errored = true;
				onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
			}
			return false;
		}
		if (!graph) {
			graph = speakGraph();
			cursor = graph.ctx.currentTime;
			void graph.ctx.resume().catch(() => {});
			activeTts = {
				duck: () => {
					if (speakGain) speakGain.gain.value = 0.25;
				},
				pause: () => {
					void speakCtx?.suspend().catch(() => {});
				},
				resume: () => {
					if (speakGain) speakGain.gain.value = 1;
					void speakCtx?.resume().catch(() => {});
				},
			};
			ownsActive = true;
		}
		const buffer = await decodeTtsAudioBuffer(graph.ctx, res);
		if (!buffer) {
			if (!errored) {
				errored = true;
				onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
			}
			return false;
		}
		if (stopped) return false;
		const source = graph.ctx.createBufferSource();
		source.buffer = buffer;
		const playbackRate = rate !== 1 && res.rateApplied !== true ? rate : 1;
		if (playbackRate !== 1) source.playbackRate.value = playbackRate;
		source.connect(graph.gain);
		source.onended = () => liveSources.delete(source);
		liveSources.add(source);
		const startAt = Math.max(cursor, graph.ctx.currentTime + SEGMENT_GAP_SEC);
		source.start(startAt);
		cursor = startAt + buffer.duration / playbackRate;
		if (!started) {
			started = true;
			onState?.({ phase: "speaking" });
		}
		return true;
	};

	const prepareAndSynth = async (segment: string): Promise<TtsAudioPayload | null> => {
		const text = await prepare(segment);
		if (stopped || !text.trim()) return null;
		return await requestSynth(text);
	};

	const drain = (): void => {
		if (draining) return;
		draining = true;
		void (async (): Promise<void> => {
			try {
				let pending: Promise<TtsAudioPayload | null> | null = null;
				while (!stopped && (pending !== null || queue.length > 0)) {
					const currentPromise = pending ?? prepareAndSynth(queue.shift()!);
					pending = null;
					let res: TtsAudioPayload | null;
					try {
						res = await currentPromise;
					} catch (err) {
						if (!errored) {
							errored = true;
							onState?.({
								phase: "error",
								message: friendlySpeakError(err instanceof Error ? err.message : String(err)),
							});
						}
						return;
					}
					if (stopped) return;
					if (res === null) continue;
					if (!hasTtsAudioPayload(res)) {
						// A failed synthesis means the backend is gone; stop
						// queueing RPCs for the rest of the reply.
						if (!errored) {
							errored = true;
							onState?.({ phase: "error", message: friendlySpeakError(res?.error) });
						}
						return;
					}
					// Prefetch segment N+1 only AFTER segment N succeeds so a dead
					// backend stops after one failed synthesis request.
					if (queue.length > 0 && !stopped) pending = prepareAndSynth(queue.shift()!);
					try {
						if (!(await scheduleAudio(res))) return;
					} catch (err) {
						if (!errored) {
							errored = true;
							onState?.({
								phase: "error",
								message: friendlySpeakError(err instanceof Error ? err.message : String(err)),
							});
						}
						return;
					}
				}
			} finally {
				draining = false;
				reportDone();
			}
		})();
	};
	const enqueue = (segment: string): void => {
		queue.push(segment);
		drain();
	};
	const armIdleFlush = (): void => {
		clearIdleTimer();
		idleTimer = setTimeout(() => {
			idleTimer = null;
			if (stopped || finished || !carry.trim()) return;
			if (unclosedFenceStart(carry) !== null) return;
			const trimmed = carry.trim();
			if (CLAUSE_CHAR_RE.test(trimmed) || trimmed.length >= 24) {
				carry = "";
				enqueue(trimmed);
			}
		}, 1_200);
	};

	const controller: IncrementalSpeaker = {
		feed(fullText) {
			if (stopped || finished) return;
			clearIdleTimer();
			// Prefix check tolerates a snapshot that re-sends the same text; a
			// changed prefix means the caller handed us a different reply and
			// the ChatView key guard should have rebuilt the controller.
			const fresh = fullText.startsWith(seen) ? fullText.slice(seen.length) : fullText;
			seen = fullText;
			if (!fresh) return;
			const pending = carry + fresh;
			// A fence that is still open means the model is mid-code-block.
			// Speak everything BEFORE it now, hold the fence (and any trailing
			// text) until it closes — half a code block must never be cut into
			// sentences or sent to the rewriter. Preserve trailing newlines in
			// `before` so the opening fence stays at line start across chunks.
			const fenceStart = unclosedFenceStart(pending);
			const rawBefore = fenceStart === null ? pending : pending.slice(0, fenceStart);
			const before =
				options.enhanced && options.sessionId ? rawBefore : replaceFencedBlocksForSpeech(rawBefore, false);
			const segments = splitSpeakableSentences(before);
			const ended = SENTENCE_END_RE.test(before);
			const complete = ended ? segments : segments.slice(0, -1);
			const trailingWs = fenceStart !== null ? (/\s*$/.exec(before)?.[0] ?? "") : "";
			carry =
				(ended ? "" : `${segments.at(-1) ?? ""}${trailingWs}`) +
				(fenceStart === null ? "" : pending.slice(fenceStart));
			for (const segment of complete) enqueue(segment);
			if (carry.trim()) armIdleFlush();
		},
		finish() {
			if (stopped || finished) return;
			clearIdleTimer();
			finished = true;
			if (carry.trim()) {
				const tail = carry;
				carry = "";
				enqueue(tail);
			}
			reportDone();
		},
		stop() {
			if (stopped) return;
			clearIdleTimer();
			stopped = true;
			finished = true;
			queue.length = 0;
			carry = "";
			for (const source of liveSources) {
				try {
					source.stop();
				} catch {
					// Already ended.
				}
			}
			liveSources.clear();
			if (activeIncremental === controller) activeIncremental = null;
			if (ownsActive) activeTts = null;
			onState?.({ phase: "stopped" });
		},
	};
	activeIncremental = controller;
	return controller;
}

export function voiceAvailable(): boolean {
	const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
	return !!w.SpeechRecognition || !!w.webkitSpeechRecognition || typeof speechSynthesis !== "undefined";
}

export function stopAllTtsAndResume(): void {
	activeTts?.resume();
	activeTts = null;
}

/* ── 口述提交判定（TUI stt.submitTrigger parity）────────────────
 * Renderer-side copy of packages/coding-agent/src/stt/submit-trigger.ts —
 * the GUI cannot import from @musepi/coding-agent (no dependency edge),
 * so keep this in lockstep with the daemon original when changing it. */
export const STT_SUBMIT_TRIGGERS = ["never", "release", "release-complete", "say-submit"] as const;
export type SttSubmitTrigger = (typeof STT_SUBMIT_TRIGGERS)[number];

const CJK_WORD_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

function countSpokenWords(trimmed: string): number {
	const cjk = trimmed.match(CJK_WORD_RE)?.length ?? 0;
	const nonCjk = trimmed.replace(CJK_WORD_RE, " ").split(/\s+/).filter(Boolean).length;
	return cjk + nonCjk;
}

export function evaluateSubmitTrigger(
	utterance: string,
	trigger: SttSubmitTrigger,
): { submit: boolean; trimTrailing: number } {
	const trimmed = utterance.trim();
	if (!trimmed || trigger === "never") return { submit: false, trimTrailing: 0 };
	if (trigger === "release") {
		return { submit: countSpokenWords(trimmed) >= 2, trimTrailing: 0 };
	}
	if (trigger === "release-complete") {
		return { submit: /[.?!…。？！]\s*$/.test(trimmed), trimTrailing: 0 };
	}
	// say-submit: a trailing word containing "submit" is stripped before sending.
	const match = utterance.match(/(?:^|\s+)(\S*submit\S*)[.?!…。？！]*\s*$/i);
	if (match && match.index !== undefined) {
		return { submit: true, trimTrailing: utterance.length - match.index };
	}
	return { submit: false, trimTrailing: 0 };
}

/* ── 净化（朗读前的 markdown → 自然语言文本） ─────────────────────
 * 行级结构逐行处理（标题/列表/引用/表格分隔行/分隔线），行内结构正则
 * 替换（链接读 label、URL 读域名、行内代码去反引号留内容、强调记号
 * 成对剥掉——snake_case 的中间下划线不再被误删）。代码块整体替换为
 * 本地化占位词（"代码块"），与 daemon speakable 流的"跳过代码"语义
 * 对齐但保留一个口语路标，听者不会困惑句子为什么跳了一段。 */

/** Mirrors `UI_BLOCK_LANGUAGES` in `../ui-blocks/render.ts` without pulling
 *  DOM/markdown helpers into the pure speech module. */
const UI_BLOCK_FENCE_LANGS = new Set(["ui", "musepi-ui", "openui", "openui-lang"]);
const DIAGRAM_FENCE_LANGS = new Set(["mermaid", "mmd"]);

function fencedBlockPlaceholder(langRaw: string | undefined): string {
	const lang = (langRaw ?? "").trim().toLowerCase();
	if (UI_BLOCK_FENCE_LANGS.has(lang)) return t("settings.speechPlaceholderUiBlock");
	if (DIAGRAM_FENCE_LANGS.has(lang)) return t("settings.speechPlaceholderDiagram");
	if (lang === "carousel") return t("settings.speechPlaceholderCarousel");
	return t("settings.speechPlaceholderCodeBlock");
}

/** Replace fenced code, declarative UI blocks (`ui`/`openui`), diagrams
 *  (`mermaid`), and carousels with concise localized spoken cues. */
function replaceFencedBlocksForSpeech(text: string, includeUnclosed = true): string {
	const backtickRe = includeUnclosed
		? /```([^\r\n`]*)(?:\r?\n)?[\s\S]*?(?:```|$)/g
		: /```([^\r\n`]*)(?:\r?\n)?[\s\S]*?```/g;
	const tildeRe = includeUnclosed
		? /~~~([^\r\n~]*)(?:\r?\n)?[\s\S]*?(?:~~~|$)/g
		: /~~~([^\r\n~]*)(?:\r?\n)?[\s\S]*?~~~/g;
	return text
		.replace(backtickRe, (_match, lang: string) => ` ${fencedBlockPlaceholder(lang)} `)
		.replace(tildeRe, (_match, lang: string) => ` ${fencedBlockPlaceholder(lang)} `);
}

/** Convert prose em-dashes, en-dashes, horizontal bars, and spaced hyphens
 *  into spoken pauses (`，`) so TTS engines never read `"—"` as `"减"` (minus),
 *  while leaving math (`3 - 2`), ranges (`10–20`), and hyphenated words intact. */
function normalizeSpokenDashes(text: string): string {
	return text
		.replace(/\s*[—―]+\s*/g, "，")
		.replace(/(?<!\d)\s*–+\s*(?!\d)/g, "，")
		.replace(/(?<!\d)\s+-{1,2}\s+(?!\d)/g, "，")
		.replace(/，\s*，+/g, "，")
		.replace(/([。！？；、：])\s*，/g, "$1")
		.replace(/，\s*([。！？；、：])/g, "$1")
		.replace(/^，\s*|\s*，$/g, "");
}

/**
 * Prepare assistant markdown for speech. `sanitize` strips markdown structure
 * (headings, list markers, blockquotes, tables, emphasis) and rewrites code,
 * generative UI blocks, diagrams, carousels, dashes, and links into spoken
 * form; `raw` keeps the text while replacing fenced blocks and prose dashes;
 * `summarize` keeps the first two sentences (Chinese enders included). Pure,
 * exported for contract tests.
 */
export function sanitizeForSpeech(text: string, mode: "raw" | "sanitize" | "summarize"): string {
	let s = replaceFencedBlocksForSpeech(text, true);
	if (mode === "raw") return normalizeSpokenDashes(s.replace(/\s+/g, " ").trim()).slice(0, 20_000);
	s = s
		.split("\n")
		.map(line => {
			// Table separator rows and horizontal rules carry no spoken content.
			if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes("|")) return " ";
			if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return " ";
			let l = line;
			l = l.replace(/^\s{0,3}#{1,6}\s+/, ""); // heading marker
			l = l.replace(/^\s*>\s?/, ""); // blockquote marker
			l = l.replace(/^\s*[-*+]\s+/, ""); // bullet marker
			l = l.replace(/^\s*(\d{1,3})[.)]\s+/, "$1, "); // numbered: "1. " → "1, "
			if (/^\s*\|/.test(l)) {
				// Table row: read the cells, joined (separator rows dropped above).
				const cells = l
					.split("|")
					.map(cell => cell.trim())
					.filter(Boolean);
				return cells.join("，");
			}
			return l;
		})
		.join("\n")
		.replace(/!\[([^\]]*)\]\([^()]*\)/g, "$1") // image → its alt
		.replace(/\[([^\]]+)\]\([^()]*\)/g, "$1") // link → its label
		.replace(/<((?:https?:\/\/|www\.)[^\s>。！？，、；：]+)>/g, (_match, url: string) => speakableHost(url))
		.replace(
			/\bhttps?:\/\/[^\s<>()"'\]。！？，、；：]+|\bwww\.[\w-]+(?:\.[\w-]+)+[^\s<>()"'\]。！？，、；：]*/g,
			match => speakableHost(match),
		)
		.replace(/`+([^`]+)`+/g, "$1") // inline code: keep the identifier, drop ticks
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/~~([^~]+)~~/g, "$1")
		.replace(/<\/?[a-zA-Z][^<>]*>/g, " ") // HTML tags
		.replace(/(^|[\s("'`])((?:~|\.{1,2})?\/?[\w.@+-]+(?:\/[\w.@+-]+){2,}\/?)/g, (_m, lead: string, p: string) => {
			// "packages/coding-agent/src/tts/vocalizer.ts" → "vocalizer.ts"
			const parts = p.split("/").filter(part => part.length > 0);
			return lead + (parts[parts.length - 1] ?? p);
		})
		// Stray markdown residue never carries meaning in prose (unlike _, #, []).
		.replace(/[*~|]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	s = normalizeSpokenDashes(s);
	if (mode === "summarize") {
		// 轻量蒸馏：保留前两句（中英文句末都算）
		const sentences = s.match(/[^。！？.!?]+[。！？.!?]?/g) ?? [s];
		s = sentences.slice(0, 2).join("") + (sentences.length > 2 ? "…" : "");
	}
	return s.slice(0, 20_000);
}

/* ── Web Speech 兜底 ──────────────────────────────────────────── */
interface SpeechRecognitionLike {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
	onerror: ((e: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
	abort(): void;
}
type SRCtor = new () => SpeechRecognitionLike;
function recognitionCtor(): SRCtor | null {
	const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
function webSpeechFallback(
	onFinal: (text: string) => void,
	onError: (m: string) => void,
	lang?: string,
): (() => void) | null {
	const Ctor = recognitionCtor();
	if (!Ctor) {
		onError("speech recognition unavailable");
		return null;
	}
	const rec = new Ctor();
	rec.lang = lang ?? (navigator.language.startsWith("zh") ? "zh-CN" : "en-US");
	rec.continuous = false;
	rec.interimResults = false;
	rec.onresult = e => {
		const last = e.results[e.results.length - 1];
		if (last?.[0]?.transcript) onFinal(last[0].transcript);
	};
	rec.onerror = e => onError(e.error ?? "speech error");
	try {
		rec.start();
	} catch {
		onError("could not start recognition");
		return null;
	}
	return () => {
		try {
			rec.stop();
		} catch {
			/* already stopped */
		}
	};
}

/* ── PCM → WAV ────────────────────────────────────────────────── */
function pcmToWav(pcm: ArrayLike<number>, sampleRate: number): Uint8Array {
	const n = pcm.length;
	const buf = new ArrayBuffer(44 + n * 2);
	const view = new DataView(buf);
	const ws = (o: number, s: string): void => {
		for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
	};
	ws(0, "RIFF");
	view.setUint32(4, 36 + n * 2, true);
	ws(8, "WAVE");
	ws(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	ws(36, "data");
	view.setUint32(40, n * 2, true);
	let off = 44;
	for (let i = 0; i < n; i++) {
		const s = Math.max(-1, Math.min(1, pcm[i]));
		view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
		off += 2;
	}
	return new Uint8Array(buf);
}

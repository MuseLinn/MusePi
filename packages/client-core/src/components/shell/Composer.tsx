import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { SearchField, useScrollShadow, useSeasonalTouches } from "@musepi/client-ui-primitives/client";
import { type ImageContent, isSttDownloadEvent, type SttModelStatusResponse } from "@musepi/pi-wire";
import {
	Brain,
	Camera,
	Check,
	ChevronDown,
	FileText,
	GitCompareArrows,
	Images,
	Mic,
	MicOff,
	Paperclip,
	Plus,
	RotateCcw,
	SendHorizontal,
	Square,
	Volume2,
	X,
} from "lucide-react";
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import type { JobsRpc } from "../../lib/async-jobs";
import { attachmentReferenceLine, composePromptWithAttachments, uploadAttachment } from "../../lib/attachment-upload";
import { useBackLayer } from "../../lib/back-stack";
import { openBtwFloating } from "../../lib/btw-store";
import type { SessionClient } from "../../lib/client";
import { composerPlaceholder } from "../../lib/composer-placeholder";
import { draftKey, readDraft, writeDraft } from "../../lib/drafts";
import { onGitStatusChanged, readGitStatusCached } from "../../lib/git-status-cache";
import { haptic } from "../../lib/haptics";
import { isUpdateRestartPendingError } from "../../lib/host-client";
import type { PendingAttachment } from "../../lib/image";
import { processImageFile, restoreImageAttachment, revokePreviews, toImageContent } from "../../lib/image";
import { type NativeRecognition, nativeVoiceSupport, startNativeRecognition } from "../../lib/native-voice";
import {
	clearPromptSuggestion,
	getPromptSuggestion,
	subscribePromptSuggestions,
	visiblePromptSuggestion,
} from "../../lib/prompt-suggestion";
import { useShellLayout } from "../../lib/responsive-shell";
import { useMorphTarget } from "../../lib/scene-morph";
import {
	consumePendingShare,
	mergeSharedTextIntoDraft,
	SHARE_RECEIVED_EVENT,
	sharedImageToFile,
} from "../../lib/share-target";
import { isMobileSurface } from "../../lib/surface";
import type { TtsSnapshot } from "../../lib/tts";
import { readSttLangPref, useTts, useTtsSnapshot } from "../../lib/tts";
import { usePeerSelector } from "../../lib/use-peer";
import type { VoiceCapture } from "../../lib/voice";
import { startVoiceCapture, transcribeAudio } from "../../lib/voice";
import { createVoiceCancelTracker } from "../../lib/voice-cancel-gesture";
import type { ComposerEditorHandle } from "../composer/composer-editor-types";
import { ComposerEditor } from "../composer/ComposerEditor";
import { ComposerFrostCorners, ComposerSnowCap } from "../ComposerSnowOverlay";
import { shouldShowChatLoading } from "../transcript/render-units";
import { AsyncJobBar } from "./AsyncJobBar";
import { ContextRing } from "./ContextRing";
import { MatrixLoader } from "./MatrixLoader";
import { MessageQueueSheet, useMessageQueue } from "./MessageQueueSheet";
import { SuggestionChips } from "./SuggestionChips";
import { isThinkingLadder, THINKING_KEY, THINKING_LADDER, type ThinkingLadder } from "./thinking-level";

/** The shell's composer bridge, when this shell has one. */
function harmonyComposerBridge(): {
	setComposerState?: (json: string) => void;
} | null {
	const w = window as unknown as {
		harmonyNative?: {
			setComposerState?: (json: string) => void;
		};
	};
	return w.harmonyNative ?? null;
}

/**
 * Whether this shell paints the composer itself.
 *
 * A CAPABILITY test, not a setting: if the bridge exposes the composer RPCs,
 * the shell is one that has a native composer, and this component must stop
 * painting so the two never both render. There is no user-facing switch —
 * which renderer owns the input is a property of the shell, and a phone that
 * ships a native composer should never be able to drift into the WebView one.
 */
function nativeComposerEnabled(): boolean {
	const bridge = harmonyComposerBridge();
	return typeof bridge?.setComposerState === "function";
}

export interface ComposerProps {
	client: SessionClient;
	/** Connection identity (the collab link or host address) — drafts are keyed
	 *  by it so two computers never share a half-typed prompt. Absent on the
	 *  compat shell, which has exactly one host. */
	draftScope?: string;
	/** Optional callback triggered by the composer diff-stat pill (`+N -M`). */
	onOpenChanges?(): void;
}

export type ComposerSendMode = "steer" | "followUp";

export interface ComposerTrigger {
	kind: "@" | "/";
	query: string;
	start: number;
	end: number;
}

export interface StagedQuote {
	text: string;
	messageId?: string;
	source?: string;
}

interface OutboxEntry {
	text: string;
	at: number;
}

interface ModelDetailMeta {
	id: string;
	name: string;
	provider: string;
	providerLabel?: string;
	contextWindow?: number | null;
	reasoning?: boolean;
	efforts?: readonly string[];
	defaultLevel?: string | null;
}

const OUTBOX_PREFIX = "musepi.outbox.";
const LONG_PRESS_MODE_MS = 450;

function outboxKey(scope: string, sessionId: string | null): string {
	return `${OUTBOX_PREFIX}${scope}::${sessionId ?? "__new__"}`;
}

function readOutbox(key: string): OutboxEntry | null {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { text?: unknown; at?: unknown };
		if (typeof parsed?.text !== "string" || !parsed.text.trim()) return null;
		return { text: parsed.text, at: typeof parsed.at === "number" ? parsed.at : Date.now() };
	} catch {
		return null;
	}
}

function writeOutbox(key: string, entry: OutboxEntry | null): void {
	try {
		if (!entry?.text.trim()) {
			localStorage.removeItem(key);
			return;
		}
		localStorage.setItem(key, JSON.stringify(entry));
	} catch {
		// Private browsing / storage quota.
	}
}

/** Detect an active `@mention` or leading `/command` token right before the caret. */
export function detectComposerTrigger(text: string, caret: number): ComposerTrigger | null {
	const safeCaret = Math.max(0, Math.min(caret, text.length));
	const before = text.slice(0, safeCaret);
	const slashMatch = /^\/([^\s]*)$/.exec(before);
	if (slashMatch) {
		return { kind: "/", query: slashMatch[1] ?? "", start: 0, end: safeCaret };
	}
	const mentionMatch = /(?:^|\s)(@([^\s@]*))$/.exec(before);
	if (mentionMatch) {
		const token = mentionMatch[1] ?? "";
		return { kind: "@", query: mentionMatch[2] ?? "", start: safeCaret - token.length, end: safeCaret };
	}
	return null;
}

/**
 * Derive the thinking rungs offered for a model strictly from its declared
 * `efforts` ladder. Falls back to the full `THINKING_LADDER` only when the host
 * did not supply model metadata (legacy hosts).
 */
export function deriveThinkingRungs(meta?: Pick<ModelDetailMeta, "efforts" | "reasoning"> | null): ThinkingLadder[] {
	if (!meta || !Array.isArray(meta.efforts)) return [...THINKING_LADDER];
	const valid = meta.efforts.filter((effort): effort is ThinkingLadder => isThinkingLadder(effort));
	if (valid.length === 0) {
		return meta.reasoning === false ? [] : ["off"];
	}
	// Preserve canonical ladder ordering and deduplicate.
	const set = new Set(valid);
	return THINKING_LADDER.filter(level => set.has(level));
}

function isDisconnectError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return /disconnect|closed|socket|timeout|timed out|network|offline|not connected|econnreset|broken pipe/i.test(
		message,
	);
}

function isUnsupportedMethodError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return /unknown method|not found|unsupported|unavailable|forbidden|method not allowed|rpc failed/i.test(message);
}

interface SlashCommandItem {
	command: string;
	descriptionKey: Parameters<typeof t>[0];
}

const SLASH_COMMANDS: ReadonlyArray<SlashCommandItem> = [
	{ command: "/btw", descriptionKey: "tools.composerSlashBtw" },
	{ command: "/compact", descriptionKey: "tools.composerSlashCompact" },
	{ command: "/clear", descriptionKey: "tools.composerSlashClear" },
	{ command: "/rewind", descriptionKey: "tools.composerSlashRewind" },
	{ command: "/new", descriptionKey: "tools.composerSlashNew" },
];

/**
 * One non-image chip. Bytes upload as soon as the file is picked; send waits
 * for every chip to settle so a prompt never carries a reference whose blob
 * never landed.
 */
interface PendingFile {
	id: string;
	name: string;
	status: "uploading" | "ready" | "error";
	url?: string;
	error?: string;
}

let pendingFileSeq = 0;

/** Textarea metrics: line-height 22px + 6px vertical padding × 2 (kept in sync with shell.css). */
const LINE_PX = 22;
const PAD_Y = 12;
const MAX_ROWS = 8;

function autosize(el: HTMLTextAreaElement | ComposerEditorHandle | null, singleLine = false): void {
	if (!el) return;
	if ("autosize" in el) {
		el.autosize();
		return;
	}
	if (singleLine) {
		el.style.height = `${LINE_PX + PAD_Y}px`;
		el.style.overflowY = "hidden";
		return;
	}
	el.style.height = "0px";
	const max = MAX_ROWS * LINE_PX + PAD_Y;
	el.style.height = `${Math.max(LINE_PX + PAD_Y, Math.min(el.scrollHeight, max))}px`;
	el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
}

/**
 * Decides whether an Enter keydown should commit the composer. Returns `false` while an IME
 * composition is active so the keystroke confirms the composition instead of submitting.
 * `nativeEvent.isComposing` covers most browsers; `composing` bridges WebKit, which fires the
 * confirming Enter keydown *after* `compositionend`.
 */
interface EnterKeyEvent {
	key: string;
	shiftKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	keyCode?: number;
	isComposing?: boolean;
	nativeEvent?: { isComposing?: boolean };
}

export function shouldSubmitOnEnter(e: EnterKeyEvent, composing: boolean): boolean {
	if (e.key !== "Enter" || e.shiftKey) return false;
	return !((e.nativeEvent?.isComposing ?? e.isComposing) || composing);
}

/**
 * Tracks IME composition state via a ref the keydown handler reads synchronously. The
 * `compositionend` reset is deferred a tick because WebKit dispatches the confirming Enter
 * keydown after `compositionend`, when `nativeEvent.isComposing` is already `false`.
 */
function useCompositionGuard(): {
	composingRef: RefObject<boolean>;
	onCompositionStart(): void;
	onCompositionEnd(): void;
} {
	const composingRef = useRef(false);
	const onCompositionStart = useCallback((): void => {
		composingRef.current = true;
	}, []);
	const onCompositionEnd = useCallback((): void => {
		setTimeout(() => {
			composingRef.current = false;
		}, 0);
	}, []);
	return { composingRef, onCompositionStart, onCompositionEnd };
}

// ── Voice input (daemon `stt.transcribe`; design frames 「录音中/转写回填/引导态」) ──

/** Voice-input UI state. `guide` = collab-direct host without `stt.*` RPCs.
 *  `native` marks an on-device Web Speech capture (fallback path).
 *  `setup` = first use with the recognition model still uncached — the
 *  guided-install card (A3 peer/mobile parity of the desktop gate). */
type VoiceUi =
	| { kind: "idle" }
	| { kind: "recording"; seconds: number; native?: boolean }
	| { kind: "transcribing" }
	| { kind: "error"; message: string }
	| { kind: "guide" }
	| {
			kind: "setup";
			modelKey: string;
			label: string;
			size: string;
			phase: "prompt" | "downloading" | "error";
			percent: number;
			loaded: number;
			total: number;
			error: string | null;
	  };

const VOICE_WAVE_BARS = 13;
/** The collab host is expected to answer (or reject) every RPC; the timeout
 * only covers a host that silently drops unknown methods. */
const STT_TIMEOUT_MS = 20_000;

/** Sticky per page-load: once the daemon transport proved to have no
 * `stt.*`, later mic taps go straight to the device's own recognizer. */
let preferNativeStt = false;

/** Sticky per page-load mirror: once the stt.modelStatus probe proved the
 *  default model is cached (or the host cannot answer status at all), later
 *  mic taps skip the round-trip and capture straight away.
 *  Size hints mirror stt/models.ts `sizeHint` — keep in sync with
 *  settings voice TIER_META and desktop-app voice-setup SIZE_HINTS. */
let sttModelCached = false;
const STT_SIZE_HINTS: Record<string, string> = {
	fast: "~60 MB",
	balanced: "~190 MB",
	turbo: "~600 MB",
	parakeet: "~680 MB",
	sensevoice: "~239 MB",
	"qwen3-0.6b": "~940 MB",
	"qwen3-1.7b": "~2.3 GB",
};

function withTimeout<T>(promise: Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("stt timeout")), STT_TIMEOUT_MS);
		promise.then(
			value => {
				clearTimeout(timer);
				resolve(value);
			},
			err => {
				clearTimeout(timer);
				reject(err);
			},
		);
	});
}

/**
 * Composer voice input state machine: mic capture → daemon transcription →
 * text insertion. Every settle path bumps an epoch so a late `stt.transcribe`
 * round-trip can never insert text after the user cancelled or discarded.
 * `onInterrupt` fires when capture actually starts — TTS barge-in ("口述打断").
 */
function useVoiceInput(
	client: SessionClient,
	onText: (text: string) => void,
	onInterrupt?: () => void,
): {
	voice: VoiceUi;
	start(): void;
	stop(): void;
	cancel(): void;
	discard(): void;
	dismiss(): void;
	/** Guide-card escape hatch: switch to the device's own recognizer. */
	retryNative(): void;
	/** First-use gate (A3): kick the guided model install for `modelKey`. */
	installModel(modelKey: string): void;
} {
	const [voice, setVoice] = useState<VoiceUi>({ kind: "idle" });
	const captureRef = useRef<VoiceCapture | null>(null);
	/** Live Web Speech recognition (native fallback capture). */
	const nativeRef = useRef<NativeRecognition | null>(null);
	const epochRef = useRef(0);
	const onTextRef = useRef(onText);
	onTextRef.current = onText;
	const onInterruptRef = useRef(onInterrupt);
	onInterruptRef.current = onInterrupt;

	// ── First-use gate (A3 mobile parity) ──────────────────────────────
	// Sticky per page-load mirrors preferNativeStt: once the status probe
	// proved the default model is cached, later mic taps skip the round-trip.
	// (Backing store lives at module level — a render-local `let` would reset
	//  on every re-render and re-probe forever.)

	/** Open the mic for real — shared by the plain path and the setup card's
	 *  "download done → honor the original tap" auto-start. */
	const beginCapture = useCallback((): void => {
		const epoch = ++epochRef.current;
		startVoiceCapture()
			.then(capture => {
				if (epoch !== epochRef.current) {
					capture.abort();
					return;
				}
				captureRef.current = capture;
				onInterruptRef.current?.();
				setVoice({ kind: "recording", seconds: 0 });
				haptic(15);
			})
			.catch((err: unknown) => {
				const reason = err instanceof Error ? err.message : String(err);
				setVoice({ kind: "error", message: t("composer.voiceFailedWithReason", { reason }) });
				haptic(30);
			});
	}, []);

	/** Guided install: fire-and-forget download kick + local progress via the
	 *  daemon's global stt.download* events (subscribed in the effect below). */
	const installModel = useCallback(
		(modelKey: string): void => {
			setVoice(prev => (prev.kind === "setup" ? { ...prev, phase: "downloading", percent: 0, error: null } : prev));
			void client.rpc("stt.modelDownload", { modelKey }).catch((err: unknown) => {
				setVoice(prev =>
					prev.kind === "setup"
						? {
								...prev,
								phase: "error",
								error: err instanceof Error ? err.message : String(err),
							}
						: prev,
				);
			});
		},
		[client],
	);

	// Global download events: while the setup card is open, progress advances
	// its bar; done closes the card and starts the capture the user originally
	// asked for; error flips the card to retry. Same event channel as the
	// settings voice page — first subscriber issues events.subscribe.
	useEffect(() => {
		return client.onDaemonEvent(payload => {
			if (!isSttDownloadEvent(payload)) return;
			setVoice(prev => {
				if (prev.kind !== "setup" || payload.modelKey !== prev.modelKey) return prev;
				if (payload.type === "stt.downloadProgress") {
					return {
						...prev,
						phase: "downloading",
						percent: payload.percent,
						loaded: payload.loaded ?? 0,
						total: payload.total ?? 0,
					};
				}
				if (payload.type === "stt.downloadDone") {
					// Paint 100% briefly, then honor the tap that opened the card.
					window.setTimeout(() => {
						setVoice({ kind: "idle" });
						beginCapture();
					}, 450);
					return { ...prev, phase: "downloading", percent: 100, loaded: prev.total, total: prev.total };
				}
				return { ...prev, phase: "error", error: payload.message ?? t("settings.voiceSetupDownloadFailed") };
			});
		});
	}, [client, beginCapture]);

	/** Device-native capture (Web Speech API): the recognizer owns the mic
	 *  and reports its transcript through callbacks. Declared before `start`
	 *  because `start`'s dependency array references it. */
	const nativeStart = useCallback((): boolean => {
		if (!nativeVoiceSupport().recognition) return false;
		const epoch = ++epochRef.current;
		const rec = startNativeRecognition({
			lang: readSttLangPref() || undefined,
			onFinal: text => {
				nativeRef.current = null;
				if (epoch !== epochRef.current) return;
				onTextRef.current(text);
				setVoice({ kind: "idle" });
				haptic(8);
			},
			onError: message => {
				nativeRef.current = null;
				if (epoch !== epochRef.current) return;
				setVoice({ kind: "error", message: t("composer.voiceFailedWithReason", { reason: message }) });
				haptic(30);
			},
		});
		if (!rec) return false;
		nativeRef.current = rec;
		captureRef.current = null;
		onInterruptRef.current?.();
		setVoice({ kind: "recording", seconds: 0, native: true });
		haptic(15);
		return true;
	}, []);

	const start = useCallback((): void => {
		if (captureRef.current || nativeRef.current) return;
		if (preferNativeStt && nativeStart()) return;
		// First-use gate: the daemon may answer stt.modelStatus (daemon hosts)
		// or reject it (collab-direct). Cached ⇒ capture straight away; missing
		// ⇒ setup card. An unreadable status (older daemon) falls through to
		// capture so transcribe's own error mapping keeps owning that case.
		if (!sttModelCached) {
			const epoch = epochRef.current;
			void withTimeout(client.rpc<SttModelStatusResponse>("stt.modelStatus", {}))
				.then(status => {
					if (epoch !== epochRef.current) return;
					sttModelCached = true;
					const defaultKey = status.defaultKey ?? status.models[0]?.key;
					const row = status.models.find(m => m.key === defaultKey);
					const cached = row?.cached ?? status.defaultCached ?? false;
					if (cached || !defaultKey) {
						beginCapture();
						return;
					}
					setVoice({
						kind: "setup",
						modelKey: defaultKey,
						label: row?.label ?? defaultKey,
						size: STT_SIZE_HINTS[defaultKey] ?? "",
						phase: status.downloads?.includes(defaultKey) ? "downloading" : "prompt",
						percent: 0,
						loaded: 0,
						total: 0,
						error: null,
					});
				})
				.catch(() => {
					if (epoch !== epochRef.current) return;
					sttModelCached = true; // don't re-probe every tap on a rejecting host
					beginCapture();
				});
			return;
		}
		beginCapture();
	}, [client, nativeStart, beginCapture]);

	// Recording timer (0:07 style, mono tabular).
	useEffect(() => {
		if (voice.kind !== "recording") return;
		const startedAt = Date.now();
		const timer = window.setInterval(() => {
			setVoice(v =>
				v.kind === "recording"
					? { kind: "recording", seconds: Math.floor((Date.now() - startedAt) / 1000), native: v.native }
					: v,
			);
		}, 500);
		return () => window.clearInterval(timer);
	}, [voice.kind]);

	const stop = useCallback((): void => {
		// Native capture: `stop()` asks the recognizer to finish; its
		// transcript arrives via onFinal/onError (mapped to transcribing UI).
		const native = nativeRef.current;
		if (native) {
			setVoice({ kind: "transcribing" });
			native.stop();
			return;
		}
		const capture = captureRef.current;
		if (!capture) return;
		const epoch = epochRef.current;
		setVoice({ kind: "transcribing" });
		capture
			.stop()
			.then(audio => withTimeout(transcribeAudio(client, audio, readSttLangPref() || undefined)))
			.then(text => {
				captureRef.current = null;
				if (epoch !== epochRef.current) return;
				if (text.trim()) {
					onTextRef.current(text.trim());
					haptic(8);
				}
				setVoice({ kind: "idle" });
			})
			.catch((err: unknown) => {
				captureRef.current = null;
				if (epoch !== epochRef.current) return;
				const msg = err instanceof Error ? err.message : String(err);
				// `stt.*` is daemon-transport only — a collab-direct host rejects
				// with the generic "rpc failed" (or our own timeout fires). Real
				// daemon errors (model not ready, …) carry a readable message:
				// show it instead of the generic guide.
				if (msg === "rpc failed" || msg === "stt timeout") {
					setVoice({ kind: "guide" });
				} else {
					setVoice({ kind: "error", message: t("composer.voiceFailedWithReason", { reason: msg }) });
				}
				haptic(30);
			});
	}, [client]);

	const cancel = useCallback((): void => {
		epochRef.current++;
		captureRef.current?.abort();
		captureRef.current = null;
		nativeRef.current?.abort();
		nativeRef.current = null;
		setVoice({ kind: "idle" });
		haptic(8);
	}, []);

	/** Abandon an in-flight transcription — the late result is dropped. */
	const discard = useCallback((): void => {
		epochRef.current++;
		captureRef.current?.abort();
		captureRef.current = null;
		nativeRef.current?.abort();
		nativeRef.current = null;
		setVoice({ kind: "idle" });
	}, []);

	const dismiss = useCallback((): void => {
		epochRef.current++;
		setVoice({ kind: "idle" });
	}, []);

	/** Guide-card escape hatch: switch to the device's own recognizer
	 * and stick to it for the rest of the page load. */
	const retryNative = useCallback((): void => {
		if (nativeStart()) {
			preferNativeStt = true;
			dismiss();
		}
	}, [nativeStart, dismiss]);

	// Unmount safety: never leave the mic open (either capture path).
	useEffect(
		() => () => {
			captureRef.current?.abort();
			nativeRef.current?.abort();
		},
		[],
	);

	return { voice, start, stop, cancel, discard, dismiss, retryNative, installModel };
}

/** Recording / transcribing / error bar — replaces the textarea in the composer card. */
function VoiceBar({
	voice,
	onStop,
	onCancel,
	onDiscard,
}: {
	voice: VoiceUi;
	onStop(): void;
	onCancel(): void;
	onDiscard(): void;
}): ReactNode {
	const cancelTrackerRef = useRef<ReturnType<typeof createVoiceCancelTracker> | null>(null);
	if (cancelTrackerRef.current === null) {
		cancelTrackerRef.current = createVoiceCancelTracker();
	}
	const activePointerRef = useRef<number | null>(null);
	const [cancelProgress, setCancelProgress] = useState(0);
	const [cancelArmed, setCancelArmed] = useState(false);

	const resetCancelVisual = useCallback(() => {
		activePointerRef.current = null;
		setCancelProgress(0);
		setCancelArmed(false);
	}, []);

	useEffect(() => {
		if (voice.kind !== "recording") {
			cancelTrackerRef.current?.cancel();
			resetCancelVisual();
		}
	}, [voice.kind, resetCancelVisual]);

	const handleTouchDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.pointerType !== "touch") return;
		if ((e.target as HTMLElement | null)?.closest("button")) return;
		activePointerRef.current = e.pointerId;
		cancelTrackerRef.current?.start(e.clientY);
		setCancelProgress(0);
		setCancelArmed(false);
		e.currentTarget.setPointerCapture?.(e.pointerId);
	}, []);

	const handleTouchMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
		if (activePointerRef.current !== e.pointerId) return;
		const next = cancelTrackerRef.current?.move(e.clientY);
		if (!next) return;
		setCancelProgress(next.progress);
		setCancelArmed(next.armed);
	}, []);

	const handleTouchUp = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>) => {
			if (activePointerRef.current !== e.pointerId) return;
			const result = cancelTrackerRef.current?.end();
			resetCancelVisual();
			e.currentTarget.releasePointerCapture?.(e.pointerId);
			if (result?.shouldCancel) {
				onCancel();
			}
		},
		[onCancel, resetCancelVisual],
	);

	const handleTouchCancel = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>) => {
			if (activePointerRef.current !== e.pointerId) return;
			cancelTrackerRef.current?.cancel();
			resetCancelVisual();
		},
		[resetCancelVisual],
	);

	if (voice.kind === "recording") {
		const mm = Math.floor(voice.seconds / 60);
		const ss = String(voice.seconds % 60).padStart(2, "0");
		const voiceStyle = { "--voice-cancel-p": cancelProgress } as CSSProperties;
		return (
			<div
				className="sh-voice sh-voice--recording"
				role="status"
				aria-label={t("settings.recording")}
				data-cancel-armed={cancelArmed ? "true" : undefined}
				style={voiceStyle}
				onPointerDown={handleTouchDown}
				onPointerMove={handleTouchMove}
				onPointerUp={handleTouchUp}
				onPointerCancel={handleTouchCancel}
			>
				<span className="sh-voice-pulse sh-voice-orb" aria-hidden>
					<Mic size={14} />
				</span>
				<span className="sh-voice-wave" aria-hidden>
					{Array.from({ length: VOICE_WAVE_BARS }, (_, i) => (
						<span
							key={i}
							style={{ animationDelay: `${(i % 5) * 0.12}s`, animationDuration: `${0.9 + (i % 3) * 0.18}s` }}
						/>
					))}
				</span>
				<span className="sh-voice-timer">
					{mm}:{ss}
				</span>
				{voice.native && <span className="sh-voice-native">{t("settings.voiceNativeBadge")}</span>}
				<span className="sh-voice-flex" aria-hidden />
				<button
					type="button"
					className="sh-voice-btn sh-voice-btn--danger"
					onClick={onCancel}
					title={t("composer.voiceDiscard")}
					aria-label={t("composer.voiceDiscard")}
				>
					<X size={13} />
				</button>
				<button type="button" className="sh-voice-stop" onClick={onStop} title={t("settings.voiceRecordingStop")}>
					<Square size={9} /> <span>{t("composer.voiceDone")}</span>
				</button>
			</div>
		);
	}
	if (voice.kind === "transcribing") {
		return (
			<div className="sh-voice sh-voice--transcribing" role="status">
				<span className="sh-voice-spinner" aria-hidden />
				<span className="sh-voice-label">{t("settings.voiceTranscribing")}</span>
				<span className="sh-voice-flex" aria-hidden />
				<button
					type="button"
					className="sh-voice-btn sh-voice-btn--muted"
					onClick={onDiscard}
					title={t("composer.voiceDiscard")}
					aria-label={t("composer.voiceDiscard")}
				>
					<X size={13} />
				</button>
			</div>
		);
	}
	if (voice.kind === "error") {
		return (
			<div className="sh-voice sh-voice--error" role="alert">
				<span className="sh-voice-label sh-voice-err">{voice.message}</span>
				<span className="sh-voice-flex" aria-hidden />
				<button
					type="button"
					className="sh-voice-btn sh-voice-btn--muted"
					onClick={onCancel}
					title={t("settings.close")}
					aria-label={t("settings.close")}
				>
					<X size={13} />
				</button>
			</div>
		);
	}
	return null;
}

/** collab-direct guide card (design frame 「引导态」): no fake mic, explain the daemon requirement.
 *  `onRetry` — offered when the device has its own speech recognizer: skips
 *  the daemon entirely (openchamber Web Speech parity). */
function VoiceGuide({ onDismiss, onRetry }: { onDismiss(): void; onRetry?: () => void }): ReactNode {
	return (
		<div className="sh-voice-guide" role="alertdialog" aria-label={t("composer.voiceNeedsDaemonBackend")}>
			<MicOff size={20} aria-hidden />
			<p className="sh-voice-guide-title">{t("composer.voiceNeedsDaemonBackend")}</p>
			<p className="sh-voice-guide-sub">{t("composer.voiceNeedsDaemonBody")}</p>
			<div className="sh-voice-guide-actions">
				{onRetry && (
					<button type="button" className="sh-voice-guide-btn" onClick={onRetry}>
						{t("settings.voiceGuideNativeRetry")}
					</button>
				)}
				<button type="button" className="sh-voice-guide-btn" onClick={onDismiss}>
					{t("composer.voiceGuideOk")}
				</button>
			</div>
		</div>
	);
}

/** First-use install card (A3): the daemon hosts the recognition model, so
 *  the first mic tap with an uncached default model opens this card instead
 *  of dead-ending in a bare `stt.transcribe` error. Liquid-glass sibling of
 *  the desktop dialog (same wire flow: modelStatus → modelDownload →
 *  stt.download* events → auto-start the capture the tap asked for). */
function VoiceSetupCard({
	state,
	onInstall,
	onRetry,
	onDismiss,
	onNative,
}: {
	state: Extract<VoiceUi, { kind: "setup" }>;
	onInstall(): void;
	onRetry(): void;
	onDismiss(): void;
	onNative?(): void;
}): ReactNode {
	const modelTag = state.size ? `${state.label} (${state.size})` : state.label;
	return (
		<div className="sh-voice-guide sh-voice-setup" role="alertdialog" aria-label={t("settings.voiceSetupTitle")}>
			<p className="sh-voice-guide-title">{t("settings.voiceSetupTitle")}</p>
			{state.phase === "prompt" && (
				<>
					<p className="sh-voice-guide-sub">
						{t("settings.voiceSetupDesc", { model: state.label, size: state.size || "—" })}
					</p>
					<p className="sh-voice-setup-note">{t("settings.voiceSetupNote")}</p>
				</>
			)}
			{state.phase === "downloading" && (
				<>
					<div
						className="sh-voice-setup-bar"
						role="progressbar"
						aria-valuenow={state.percent}
						aria-valuemin={0}
						aria-valuemax={100}
					>
						<div className="sh-voice-setup-bar-fill" style={{ width: `${state.percent}%` }} />
					</div>
					<p className="sh-voice-setup-note">
						{modelTag} · {state.percent > 0 ? `${state.percent}%` : t("settings.voiceSetupPreparing")}
					</p>
				</>
			)}
			{state.phase === "error" && <p className="sh-voice-guide-sub sh-voice-err">{state.error}</p>}
			<div className="sh-voice-guide-actions">
				<button type="button" className="sh-voice-guide-btn" onClick={onDismiss}>
					{t("settings.later")}
				</button>
				{state.phase === "prompt" && (
					<button type="button" className="sh-voice-guide-btn sh-voice-guide-btn--primary" onClick={onInstall}>
						{t("settings.voiceSetupInstall")}
					</button>
				)}
				{state.phase === "error" && (
					<button type="button" className="sh-voice-guide-btn sh-voice-guide-btn--primary" onClick={onRetry}>
						{t("settings.retry")}
					</button>
				)}
			</div>
			{state.phase === "prompt" && onNative && (
				<button type="button" className="sh-voice-setup-native" onClick={onNative}>
					{t("settings.voiceGuideNativeRetry")}
				</button>
			)}
		</div>
	);
}

/**
 * Voice-output strip above the composer (design frames 「迷你播放器/合成中/打断降级」):
 * loading spinner → playing mini-player (progress + elapsed + stop) → guide /
 * error states. Shares the TtsController with the transcript's speak buttons,
 * so a stop here and a highlight there are always the same truth.
 */
function TtsBar({ snap, tts }: { snap: TtsSnapshot; tts: ReturnType<typeof useTts> }): ReactNode {
	if (snap.guide) {
		return (
			<div className="sh-tts sh-tts--guide" role="status">
				<MicOff size={14} aria-hidden />
				<span className="sh-tts-label sh-tts-label--muted">{t("composer.ttsNeedsDaemonBackend")}</span>
				<span className="sh-voice-flex" aria-hidden />
				<button type="button" className="sh-voice-guide-btn" onClick={() => tts.dismissGuide()}>
					{t("composer.voiceGuideOk")}
				</button>
			</div>
		);
	}
	if (snap.error !== null) {
		return (
			<div className="sh-tts sh-tts--error" role="alert">
				<span className="sh-voice-label sh-voice-err">
					{t("settings.voiceOutputUnavailable")} — {snap.error}
				</span>
				<span className="sh-voice-flex" aria-hidden />
				<button
					type="button"
					className="sh-voice-btn sh-voice-btn--muted"
					onClick={() => tts.dismissError()}
					title={t("settings.close")}
					aria-label={t("settings.close")}
				>
					<X size={13} />
				</button>
			</div>
		);
	}
	if (snap.phase === "loading") {
		return (
			<div className="sh-tts" role="status">
				<span className="sh-voice-spinner" aria-hidden />
				<span className="sh-tts-label">{t("settings.voiceOutputTesting")}</span>
				<span className="sh-voice-flex" aria-hidden />
				<button
					type="button"
					className="sh-voice-btn sh-voice-btn--muted"
					onClick={() => tts.stop()}
					title={t("settings.readAloudStop")}
					aria-label={t("settings.readAloudStop")}
				>
					<X size={13} />
				</button>
			</div>
		);
	}
	if (snap.phase === "playing") {
		const mm = Math.floor(snap.elapsedSec / 60);
		const ss = String(snap.elapsedSec % 60).padStart(2, "0");
		return (
			<div className="sh-tts sh-tts--playing" role="status" aria-label={t("settings.readAloud")}>
				<span className="sh-tts-chip sh-tts-chip--pulse" aria-hidden>
					<Volume2 size={14} />
				</span>
				{/* Native playback reports no duration — elapsed-only, no track. */}
				{snap.totalSec > 0 && (
					<span className="sh-tts-track" aria-hidden>
						<span className="sh-tts-fill" style={{ width: `${Math.round(snap.progress * 100)}%` }} />
					</span>
				)}
				<span className="sh-tts-time">
					{mm}:{ss}
				</span>
				<button
					type="button"
					className="sh-tts-btn-stop"
					onClick={() => tts.stop()}
					title={t("settings.readAloudStop")}
					aria-label={t("settings.readAloudStop")}
				>
					<Square size={9} />
				</button>
			</div>
		);
	}
	return null;
}

interface AskEditorProps {
	prefill: string | undefined;
	onSubmit(value: string): void;
}

/**
 * Editor ask input. Rendered with `key={reqId}` so a new request remounts it with a fresh
 * draft seeded from `prefill`, while re-sends of the same request never clobber a half-typed
 * draft. Submits verbatim — whitespace-only responses are intentional.
 */
function AskEditor({ prefill, onSubmit }: AskEditorProps): ReactNode {
	const [draft, setDraft] = useState(prefill ?? "");
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const { composingRef, onCompositionStart, onCompositionEnd } = useCompositionGuard();

	useLayoutEffect(() => {
		autosize(taRef.current);
	}, []);

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
		if (shouldSubmitOnEnter(e, composingRef.current)) {
			e.preventDefault();
			onSubmit(draft);
		}
	};

	return (
		<div className="sh-composer-inner" data-expanded="true">
			<div className="sh-composer-editor">
				<textarea
					ref={taRef}
					className="sh-composer-input"
					value={draft}
					onChange={e => {
						setDraft(e.target.value);
						autosize(e.currentTarget);
					}}
					onKeyDown={onKeyDown}
					onCompositionStart={onCompositionStart}
					onCompositionEnd={onCompositionEnd}
					placeholder={t("composer.typeYourResponse")}
					rows={1}
					spellCheck={false}
				/>
			</div>
			<div className="sh-composer-end">
				<button
					type="button"
					className="sh-btn sh-btn-primary"
					onClick={() => onSubmit(draft)}
					title={t("composer.submitResponse")}
				>
					<SendHorizontal size={12} /> <span className="sh-btn-label">{t("settings.submit")}</span>
				</button>
			</div>
		</div>
	);
}

export function Composer({ client, draftScope = "", onOpenChanges }: ComposerProps): ReactNode {
	const layout = useShellLayout();
	const [engaged, setEngaged] = useState(false);
	// Draft text belongs to ONE conversation: it loads from storage when the
	// focused session changes and is written back as the user types (see
	// lib/drafts). Component state alone leaked the draft into whichever
	// session the user opened next and lost it on an Android process kill.
	const focusedSessionId = usePeerSelector(client, s => s.focusedSessionId);
	const activeDraftKey = draftKey(draftScope, focusedSessionId);
	const activeOutboxKey = outboxKey(draftScope, focusedSessionId);
	const [text, setText] = useState(() => readDraft(activeDraftKey));
	const textRef = useRef(text);
	textRef.current = text;
	const draftKeyRef = useRef(activeDraftKey);
	const [sending, setSending] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);
	const sendingRef = useRef(false);
	const [sendMode, setSendMode] = useState<ComposerSendMode>("steer");
	const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const longPressFiredRef = useRef(false);
	const [quote, setQuote] = useState<StagedQuote | null>(null);
	const [outbox, setOutbox] = useState<OutboxEntry | null>(() => readOutbox(activeOutboxKey));
	const [diffStat, setDiffStat] = useState<{ added: number; deleted: number } | null>(null);
	const [caret, setCaret] = useState(0);
	const [triggerDismissedAt, setTriggerDismissedAt] = useState<string | null>(null);
	const [groupMembers, setGroupMembers] = useState<Array<{ id: string; name: string }>>([]);
	const [botChoices, setBotChoices] = useState<Array<{ id: string; name: string }>>([]);
	const [fileHits, setFileHits] = useState<Array<{ path: string; snippet?: string }>>([]);
	const fileSearchSeqRef = useRef(0);
	// Shared-element morph target (M1.10 §3.3 批次 B): the textarea and the
	// send button fly in from the connect screen's input/button on connect.
	// Same ref object the autosize/focus logic already uses.
	const taRef = useRef<ComposerEditorHandle | null>(null);
	const morphRef = useMorphTarget<HTMLElement>("composer-input");
	const sendMorphRef = useMorphTarget<HTMLButtonElement>("composer-send");
	// Next-input candidate for this session: the daemon predicts it after a
	// completed turn, and it is offered only while the composer is empty.
	// Accepting fills the draft and leaves the candidate in place, so clearing
	// the text again brings the same prediction back.
	const promptSuggestion = useSyncExternalStore(
		subscribePromptSuggestions,
		() => (focusedSessionId ? getPromptSuggestion(focusedSessionId) : null),
		// Server render (tests, static export) has no daemon prediction yet.
		() => null,
	);
	const acceptPromptSuggestion = useCallback(
		(value: string): void => {
			setText(value);
			requestAnimationFrame(() => {
				const el = taRef.current;
				if (!el) return;
				el.focus();
				el.setSelectionRange(value.length, value.length);
			});
		},
		[taRef],
	);
	// 横向边缘羽化:图片附件 chip 排横向滚动时左右羽化。
	const attachChipsRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(attachChipsRef);
	const { composingRef, onCompositionStart, onCompositionEnd } = useCompositionGuard();

	// Pending image attachments (protocol `prompt.images` — host-side
	// #handlePrompt already consumes them). Previews are object URLs; every
	// exit path (send / remove / unmount) revokes them.
	const [pending, setPending] = useState<PendingAttachment[]>([]);
	// Non-image chips. Bytes go through the daemon's attachment RPCs as soon as
	// the file is picked; the chip tracks whether its `blob://` reference exists
	// yet, and send refuses while any upload is in flight.
	const [files, setFiles] = useState<PendingFile[]>([]);
	const [dragging, setDragging] = useState(false);
	const [attachOpen, setAttachOpen] = useState(false);
	// model/thinking capsule (design 二期 F1/F2): model is read-only (the host
	// session owns it); thinking selection goes out as a `config` frame and
	// the UI updates only when the state broadcast round-trips.
	const [modelSheetOpen, setModelSheetOpen] = useState(false);
	const galleryRef = useRef<HTMLInputElement | null>(null);
	const cameraRef = useRef<HTMLInputElement | null>(null);
	const fileRef = useRef<HTMLInputElement | null>(null);
	const pendingRef = useRef<PendingAttachment[]>([]);
	useEffect(() => {
		pendingRef.current = pending;
	}, [pending]);
	useEffect(() => () => revokePreviews(pendingRef.current), []);

	// Session switch: flush the outgoing draft, drop its attachment chips,
	// restore the incoming session's own draft. Attachment previews and daemon
	// blob references were produced for the previous session's prompt — moving
	// them across would attach a file the user never picked here.
	useEffect(() => {
		if (draftKeyRef.current === activeDraftKey) return;
		writeDraft(draftKeyRef.current, textRef.current);
		draftKeyRef.current = activeDraftKey;
		revokePreviews(pendingRef.current);
		pendingRef.current = [];
		setPending([]);
		setFiles([]);
		setAttachOpen(false);
		setSendError(null);
		setQuote(null);
		setTriggerDismissedAt(null);
		setText(readDraft(activeDraftKey));
		setOutbox(readOutbox(activeOutboxKey));
	}, [activeDraftKey, activeOutboxKey]);

	// Listen for structured quote requests from Transcript (`SwipeReplyRow` / Quote button) and HTML widgets.
	useEffect(() => {
		const onQuoteAppend = (event: Event): void => {
			const detail = (event as CustomEvent<{ text?: unknown; messageId?: unknown; source?: unknown }>).detail;
			const rawText = typeof detail?.text === "string" ? detail.text.trim() : "";
			if (!rawText) return;
			setQuote({
				text: rawText,
				...(typeof detail?.messageId === "string" ? { messageId: detail.messageId } : {}),
				...(typeof detail?.source === "string" ? { source: detail.source } : {}),
			});
			requestAnimationFrame(() => taRef.current?.focus());
		};
		window.addEventListener("musepi-gui-quote-append", onQuoteAppend);
		return () => window.removeEventListener("musepi-gui-quote-append", onQuoteAppend);
	}, []);

	// Debounced persistence: one write per typing pause, plus a final flush on
	// unmount (Android may freeze the page without another render).
	useEffect(() => {
		const timer = setTimeout(() => writeDraft(draftKeyRef.current, text), 400);
		return () => clearTimeout(timer);
	}, [text]);
	useEffect(() => () => writeDraft(draftKeyRef.current, textRef.current), []);
	useEffect(
		() => () => {
			if (longPressTimerRef.current !== null) {
				clearTimeout(longPressTimerRef.current);
				longPressTimerRef.current = null;
			}
		},
		[],
	);

	// Field-level subscriptions: input state and turn liveness only — never
	// re-rendered on transcript or notice frames.
	const live = usePeerSelector(client, s => s.phase) === "live";
	const draftSession = usePeerSelector(client, s => s.workspace !== null && s.focusedSessionId === null);
	const readOnly = usePeerSelector(client, s => s.readOnly);
	const uiRequest = usePeerSelector(client, s => s.uiRequest);
	// True while a multi-select (checkbox) answer awaits the host's re-issue
	// after an option toggle — the dialog stays mounted but options are
	// disabled until the follow-up frame replaces it (no double-submit).
	const uiRequestPending = usePeerSelector(client, s => s.uiRequestPending);
	const busy = usePeerSelector(client, s => s.working);
	/** Design doc §B (M1.2): the animated "settings.working" pill is a MODEL-liveness
	 *  signal — while a blocking card owns the wait (host tool approval,
	 *  pending `ask` question, auto-compaction, goal verifier), it must not
	 *  also claim progress. Each flag is snapshot state; the combination is
	 *  the unit-tested shouldShowChatLoading truth table. */
	const approvalPending = usePeerSelector(client, s => s.approvalRequest !== null);
	const askPending = usePeerSelector(client, s => s.uiRequest !== null);
	const compacting = usePeerSelector(client, s => s.compacting);
	const showWorking = shouldShowChatLoading({ working: busy, approvalPending, askPending, compacting });
	const sessionOwner = usePeerSelector(
		client,
		s => s.header?.owner ?? s.workspace?.find(row => row.id === s.focusedSessionId)?.owner ?? null,
	);
	const sessionCwd = usePeerSelector(client, s => s.state?.cwd ?? s.header?.cwd ?? null);
	const isGroupSession = sessionOwner?.kind === "group";
	const isBotOrGroup = sessionOwner?.kind === "bot" || sessionOwner?.kind === "group";
	const queue = useMessageQueue(client);
	// Circuit-breaker wrapper for `AsyncJobBar`: stops/backs off polling when a
	// host does not support `session.jobs` or errors repeatedly.
	const jobsGuardRef = useRef<{ failures: number; disabled: boolean; retryAt: number }>({
		failures: 0,
		disabled: false,
		retryAt: 0,
	});
	useEffect(() => {
		jobsGuardRef.current = { failures: 0, disabled: false, retryAt: 0 };
	}, [client, focusedSessionId]);
	const jobsRpc = useMemo<JobsRpc>(
		() => ({
			request: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
				if (method === "session.jobs") {
					const guard = jobsGuardRef.current;
					if (guard.disabled || (guard.retryAt > 0 && Date.now() < guard.retryAt)) {
						return { running: [], recent: [] } as T;
					}
				}
				try {
					const res = await client.rpc<T>(method, params);
					if (method === "session.jobs") {
						jobsGuardRef.current = { failures: 0, disabled: false, retryAt: 0 };
					}
					return res;
				} catch (err) {
					if (method === "session.jobs") {
						const guard = jobsGuardRef.current;
						guard.failures += 1;
						if (isUnsupportedMethodError(err) || guard.failures >= 2) {
							guard.disabled = isUnsupportedMethodError(err);
							guard.retryAt = Date.now() + 60_000;
						}
						return { running: [], recent: [] } as T;
					}
					throw err;
				}
			},
		}),
		[client],
	);
	const [queueOpen, setQueueOpen] = useState(false);
	// Empty-state draft suggestions: show only while the
	// session is live, editable and has nothing to show yet.
	// Empty-state draft suggestions: only a session that is live AND has nothing
	// to show yet. The `live` part matters — while a session is hydrating (or a
	// link is re-establishing) the transcript is also empty, and offering "try
	// one of these" over a conversation that is about to appear is a lie.
	const empty = usePeerSelector(
		client,
		s =>
			s.entries.length === 0 &&
			s.stream === null &&
			!s.working &&
			// "Live" or the new-session draft — both are genuinely empty and
			// ready for input. A hydrating session is NOT: it is empty only
			// because its snapshot has not landed yet.
			(s.phase === "live" || (s.workspace !== null && s.focusedSessionId === null)),
	);
	const model = usePeerSelector(client, s => s.state?.model ?? null);
	const thinking = usePeerSelector(client, s => s.state?.thinkingLevel ?? null);
	const seasonal = useSeasonalTouches();
	const canPrompt = (live || draftSession) && !readOnly;
	// Voice input (daemon `stt.transcribe`; design 「语音四帧」): recognized
	// text lands in the textarea draft, editable before sending. The voice
	// slot replaces the textarea while recording/transcribing.
	const tts = useTts(client);
	const ttsSnap = useTtsSnapshot(tts);
	const onVoiceText = useCallback((recognized: string): void => {
		setText(prev => (prev ? `${prev} ${recognized}` : recognized));
		taRef.current?.focus();
	}, []);
	// 撤回回填(mobile/web 与 Kimi 桌面端对齐):会话页把被撤回的原文通过
	// 这个事件交回输入框。不自动发送——用户仍可修改或撤销撤回。
	useEffect(() => {
		const onRestore = (event: Event): void => {
			const detail = (event as CustomEvent<{ text?: unknown; images?: unknown; mode?: unknown }>).detail;
			const restored = typeof detail?.text === "string" ? detail.text : "";
			const restoredImages = Array.isArray(detail?.images)
				? detail.images.flatMap((image, index) => {
						const candidate = image as { type?: unknown; data?: unknown; mimeType?: unknown };
						return candidate.type === "image" &&
							typeof candidate.data === "string" &&
							typeof candidate.mimeType === "string"
							? [restoreImageAttachment(candidate as ImageContent, `image-${index + 1}`)]
							: [];
					})
				: [];
			if (restored.length === 0 && restoredImages.length === 0) return;
			// Modes (TUI parity): "replace" (编辑并重发 — explicit intent) always
			// lands; "prepend" (stop/dropped recovery) puts the recovered text
			// before the current draft; the default (撤回 / tree moves) lands
			// only in an EMPTY draft so typed text is never clobbered.
			const mode = detail?.mode === "replace" || detail?.mode === "prepend" ? detail.mode : undefined;
			let applied = false;
			setText(prev => {
				if (mode === "prepend") {
					applied = true;
					return restored.length === 0 ? prev : prev.trim().length > 0 ? `${restored}\n\n${prev}` : restored;
				}
				if (mode === "replace" || prev.trim().length === 0) {
					applied = true;
					return restored;
				}
				return prev;
			});
			if (!applied) return;
			if (restoredImages.length > 0) setPending(prev => [...prev, ...restoredImages]);
			requestAnimationFrame(() => {
				const el = taRef.current;
				if (!el) return;
				el.focus();
				el.setSelectionRange(restored.length, restored.length);
				autosize(el);
			});
		};
		window.addEventListener("musepi-gui-restore-prompt", onRestore);
		return () => window.removeEventListener("musepi-gui-restore-prompt", onRestore);
	}, [taRef]);
	// Barge-in ("口述打断"): speaking the mic command stops playback first.
	const voiceCtl = useVoiceInput(client, onVoiceText, () => tts.stop());
	// Latest-ref for the native-bar intent handler below: it registers on
	// [nativeComposer, client, send], so a captured `voiceCtl` can go stale
	// between registrations and toggle against the wrong capture state.
	const voiceCtlRef = useRef(voiceCtl);
	voiceCtlRef.current = voiceCtl;
	const voice = voiceCtl.voice;
	const voiceBusy = voice.kind === "recording" || voice.kind === "transcribing";
	// The candidate stands in for the placeholder of an empty, writable,
	// idle composer — the same condition under which accepting it is safe.
	const shownSuggestion = visiblePromptSuggestion(promptSuggestion, {
		draftEmpty: text.length === 0,
		writable: canPrompt,
		busy: voiceBusy,
		blocked: uiRequest !== null,
	});
	// The thinking level's word is hidden at phone widths (the model name needs
	// that line); the icon's accessible name still carries the level.
	const thinkingLabel = t(THINKING_KEY[isThinkingLadder(thinking) ? thinking : "auto"]);
	// editor-draft mode keeps submit enabled even for whitespace-only prefill;
	// image/file-only prompts (no caption) are also submittable. Voice capture
	// owns the input slot while active — sending mid-recording would be
	// surprising. An upload still in flight disables send outright: the prompt
	// would otherwise carry no reference for that chip.
	const uploadingFiles = files.some(f => f.status === "uploading");
	const canSend =
		canPrompt &&
		!sending &&
		!uploadingFiles &&
		voice.kind === "idle" &&
		(text.trim().length > 0 || pending.length > 0 || files.length > 0 || uiRequest?.kind === "editor");
	const mobileSurface = isMobileSurface();
	const collapsible = layout === "compact" || mobileSurface;
	const expanded =
		!collapsible ||
		engaged ||
		attachOpen ||
		modelSheetOpen ||
		pending.length > 0 ||
		files.length > 0 ||
		voice.kind !== "idle" ||
		text.includes("\n");

	useLayoutEffect(() => {
		autosize(taRef.current, !expanded);
	}, [expanded, text]);

	const send = useCallback(
		async (overrideText?: string, overrideMode?: ComposerSendMode): Promise<void> => {
			const effectiveText = typeof overrideText === "string" ? overrideText : text;
			const trimmed = effectiveText.trim();
			if (!canPrompt || sendingRef.current) return;
			if (!trimmed && pending.length === 0 && files.length === 0) return;

			// Handle `/btw <question>` directly in the mobile floating side-question store.
			if (trimmed.startsWith("/btw") && pending.length === 0 && files.length === 0 && focusedSessionId) {
				const question = trimmed.slice(4).trim();
				if (question.length > 0) {
					openBtwFloating(focusedSessionId, question);
					setText("");
					writeDraft(draftKeyRef.current, "");
					haptic(8);
					return;
				}
			}

			// The first send from the draft screen creates and focuses a session
			// while the request is in flight — the draft key changes underneath us,
			// so remember the key the text actually belongs to and clear THAT one.
			const sendKey = draftKeyRef.current;
			const sendOutboxKey = activeOutboxKey;
			if (files.some(f => f.status === "uploading")) {
				setSendError(t("general.attachmentUploadPending"));
				return;
			}
			const failed = files.find(f => f.status === "error" || !f.url);
			if (failed) {
				setSendError(t("general.attachmentUploadFailedNamed", { name: failed.name }));
				return;
			}
			const quotedPrefix = quote?.text.trim() ? `> ${quote.text.trim().split("\n").join("\n> ")}\n\n` : "";
			const bodyWithQuote = quotedPrefix ? `${quotedPrefix}${trimmed}` : trimmed;
			const references = files.map(f => attachmentReferenceLine(f.url ?? "", f.name));
			const payloadText = composePromptWithAttachments(bodyWithQuote, references);
			const images = toImageContent(pending);
			const mode = overrideMode ?? sendMode;

			if (!live && !draftSession) {
				const entry: OutboxEntry = { text: payloadText, at: Date.now() };
				writeOutbox(sendOutboxKey, entry);
				setOutbox(entry);
				setSendError(t("tools.bannerConnectionFailed"));
				return;
			}

			sendingRef.current = true;
			setSending(true);
			setSendError(null);
			try {
				if (busy && !isGroupSession && focusedSessionId && !draftSession) {
					try {
						await client.rpc("session.send", {
							sessionId: focusedSessionId,
							text: payloadText,
							deliverAs: mode,
							images: images && images.length > 0 ? images : undefined,
						});
					} catch (rpcErr) {
						if (isUnsupportedMethodError(rpcErr)) {
							await client.sendPrompt(payloadText, images);
						} else {
							throw rpcErr;
						}
					}
				} else {
					await client.sendPrompt(payloadText, images);
				}
				revokePreviews(pending);
				setPending([]);
				setFiles([]);
				setQuote(null);
				setText("");
				writeDraft(sendKey, "");
				writeDraft(draftKeyRef.current, "");
				writeOutbox(sendOutboxKey, null);
				setOutbox(null);
				// The candidate described the turn that just ended, not the one this
				// message starts: keeping it would offer a reply to a stale context.
				clearPromptSuggestion(focusedSessionId ?? "");
				haptic(8);
			} catch (error) {
				if (isUpdateRestartPendingError(error)) {
					// Update restart admission refused the prompt: it was NOT
					// sent and never queued. The draft stays in the composer
					// (the clear above only ran on success); say so once via
					// the toast deck instead of the raw daemon error.
					pushActionToast({
						kind: "error",
						message: t("general.updateRestartPending"),
						dedupeKey: "update-restart-pending",
					});
				} else {
					if (isDisconnectError(error)) {
						const entry: OutboxEntry = { text: payloadText, at: Date.now() };
						writeOutbox(sendOutboxKey, entry);
						setOutbox(entry);
					}
					setSendError(error instanceof Error ? error.message : String(error));
				}
			} finally {
				sendingRef.current = false;
				setSending(false);
			}
		},
		[
			client,
			canPrompt,
			text,
			pending,
			files,
			focusedSessionId,
			quote,
			activeOutboxKey,
			sendMode,
			live,
			draftSession,
			busy,
			isGroupSession,
		],
	);

	// Lightweight git diff-stat pill (`+N -M`) synced with git-status-cache.
	useEffect(() => {
		if (!live || draftSession || !sessionCwd) {
			setDiffStat(null);
			return;
		}
		let alive = true;
		let unsupported = false;
		const rpcAdapter = {
			request: <T,>(method: string, params?: unknown) => client.rpc<T>(method, params),
		};
		const refresh = (force = false): void => {
			if (unsupported) return;
			void readGitStatusCached(rpcAdapter, sessionCwd, { force })
				.then(res => {
					if (!alive) return;
					if (!res || res.error) {
						setDiffStat(null);
						return;
					}
					const added = typeof res.added === "number" ? res.added : 0;
					const deleted = typeof res.deleted === "number" ? res.deleted : 0;
					setDiffStat(added > 0 || deleted > 0 ? { added, deleted } : null);
				})
				.catch(err => {
					if (!alive) return;
					if (isUnsupportedMethodError(err)) unsupported = true;
					setDiffStat(null);
				});
		};
		refresh(false);
		const off = onGitStatusChanged(changedRoot => {
			if (!changedRoot || changedRoot === sessionCwd) refresh(true);
		});
		return () => {
			alive = false;
			off();
		};
	}, [client, live, draftSession, sessionCwd]);

	// Detect `@mention` / `/` slash command trigger near caret.
	const activeTrigger = useMemo(() => {
		if (!canPrompt || uiRequest !== null || voice.kind !== "idle") return null;
		const detected = detectComposerTrigger(text, caret);
		if (!detected) return null;
		const sig = `${detected.kind}:${detected.start}:${detected.query}`;
		if (triggerDismissedAt === sig) return null;
		return detected;
	}, [canPrompt, uiRequest, voice.kind, text, caret, triggerDismissedAt]);

	// Load room members & bots lazily when an `@` trigger opens in a bot/group chat.
	useEffect(() => {
		if (activeTrigger?.kind !== "@" || !isBotOrGroup) return;
		let alive = true;
		if (sessionOwner?.kind === "group") {
			void client
				.rpc<{ members?: Array<{ id?: unknown; name?: unknown }> }>("group.get", { id: sessionOwner.id })
				.then(room => {
					if (!alive || !Array.isArray(room?.members)) return;
					setGroupMembers(
						room.members
							.filter(m => typeof m?.id === "string" && typeof m?.name === "string")
							.map(m => ({ id: m.id as string, name: m.name as string })),
					);
				})
				.catch(() => {});
		}
		void client
			.rpc<Array<{ id?: unknown; name?: unknown }>>("bot.list")
			.then(list => {
				if (!alive || !Array.isArray(list)) return;
				setBotChoices(
					list
						.filter(b => typeof b?.id === "string" && typeof b?.name === "string")
						.map(b => ({ id: b.id as string, name: b.name as string })),
				);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [activeTrigger?.kind, client, isBotOrGroup, sessionOwner?.kind, sessionOwner?.id]);

	// Query workspace files via `index.search` for `@file` in workbench chats.
	useEffect(() => {
		if (activeTrigger?.kind !== "@" || isBotOrGroup) {
			setFileHits([]);
			return;
		}
		const query = activeTrigger.query.trim();
		const seq = ++fileSearchSeqRef.current;
		const timer = setTimeout(() => {
			void client
				.rpc<unknown>("index.search", { query, limit: 12 })
				.then(res => {
					if (seq !== fileSearchSeqRef.current) return;
					const rows = Array.isArray(res)
						? res
						: res && typeof res === "object"
							? ((res as { results?: unknown; hits?: unknown; files?: unknown }).results ??
								(res as { hits?: unknown }).hits ??
								(res as { files?: unknown }).files ??
								[])
							: [];
					const parsed: Array<{ path: string; snippet?: string }> = [];
					for (const item of Array.isArray(rows) ? rows : []) {
						if (typeof item === "string") parsed.push({ path: item });
						else if (item && typeof item === "object") {
							const row = item as { path?: unknown; file?: unknown; snippet?: unknown };
							const path =
								typeof row.path === "string" ? row.path : typeof row.file === "string" ? row.file : "";
							if (path) {
								parsed.push({
									path,
									...(typeof row.snippet === "string" ? { snippet: row.snippet } : {}),
								});
							}
						}
					}
					setFileHits(parsed);
				})
				.catch(() => {
					if (seq === fileSearchSeqRef.current) setFileHits([]);
				});
		}, 180);
		return () => clearTimeout(timer);
	}, [activeTrigger?.kind, activeTrigger?.query, client, isBotOrGroup]);

	const triggerItems = useMemo(() => {
		if (!activeTrigger) return [] as Array<{ id: string; label: string; detail?: string; insert: string }>;
		const q = activeTrigger.query.toLowerCase();
		if (activeTrigger.kind === "/") {
			return SLASH_COMMANDS.filter(cmd => !q || cmd.command.slice(1).toLowerCase().includes(q)).map(cmd => ({
				id: cmd.command,
				label: cmd.command,
				detail: t(cmd.descriptionKey),
				insert: `${cmd.command} `,
			}));
		}
		if (isBotOrGroup) {
			const seen = new Set<string>();
			const rows: Array<{ id: string; label: string; detail?: string; insert: string }> = [];
			if (isGroupSession && (!q || "everyone".includes(q))) {
				rows.push({
					id: "everyone",
					label: "@everyone",
					detail: t("tools.composerMentionEveryone"),
					insert: "@everyone ",
				});
				seen.add("everyone");
			}
			for (const member of [...groupMembers, ...botChoices]) {
				if (seen.has(member.name)) continue;
				if (q && !member.name.toLowerCase().includes(q) && !member.id.toLowerCase().includes(q)) continue;
				seen.add(member.name);
				rows.push({ id: member.id, label: `@${member.name}`, insert: `@${member.name} ` });
			}
			return rows.slice(0, 12);
		}
		return fileHits.map(hit => ({
			id: hit.path,
			label: `@${hit.path}`,
			detail: hit.snippet,
			insert: `@${hit.path} `,
		}));
	}, [activeTrigger, botChoices, fileHits, groupMembers, isBotOrGroup, isGroupSession]);

	const applyTriggerItem = useCallback(
		(insert: string): void => {
			if (!activeTrigger) return;
			const next = `${text.slice(0, activeTrigger.start)}${insert}${text.slice(activeTrigger.end)}`;
			const nextCaret = activeTrigger.start + insert.length;
			setText(next);
			setCaret(nextCaret);
			setTriggerDismissedAt(null);
			requestAnimationFrame(() => {
				const el = taRef.current;
				if (!el) return;
				el.focus();
				el.setSelectionRange(nextCaret, nextCaret);
			});
			haptic(6);
		},
		[activeTrigger, text],
	);

	const openChanges = useCallback((): void => {
		if (onOpenChanges) {
			onOpenChanges();
			return;
		}
		window.dispatchEvent(new CustomEvent("musepi:open-panel", { detail: { panel: "changes" } }));
	}, [onOpenChanges]);

	/**
	 * Native composer bridge.
	 *
	 * The shell can render this composer itself (ArkUI), which is the only way
	 * the input can share a row with the native tab bar. When it does, this
	 * component stops painting and becomes the *session* half: it keeps owning
	 * the draft and the send path, pushes what the bar must show, and executes
	 * the intents the bar reports.
	 *
	 * Both halves are needed. The bar cannot read `SessionClient`, and this
	 * cannot lay out against native chrome — so each side keeps what only it
	 * can know, and the contract between them is one JSON push and one intent
	 * call.
	 */
	const nativeComposer = nativeComposerEnabled();
	const reactiveHostModels = usePeerSelector(client, s => s.hostModels);
	const hostModels = reactiveHostModels ?? client.hostModels;
	const hostModelsKey = useMemo(() => hostModels.map(option => `${option.id}:${option.name}`).join("|"), [hostModels]);
	const currentModelId = model === null || !model.provider || !model.id ? "" : `${model.provider}/${model.id}`;
	const currentThinking: ThinkingLadder = isThinkingLadder(thinking) ? thinking : "auto";
	useEffect(() => {
		if (!nativeComposer) return;
		harmonyComposerBridge()?.setComposerState?.(
			JSON.stringify({
				// `live` tells the bar whether there is anywhere to type into.
				// Requires an active (`phase === "live"`) connection plus a
				// focused session or welcome draft — a stale focusedSessionId or
				// workspace left over while disconnected must report `false` so
				// HarmonyOS shows its native welcome/disconnected stage instead
				// of a blank WebView.
				live: live && (focusedSessionId !== null || draftSession),
				draft: text,
				// Same resolver the WebView input uses, so the bar's hint says
				// the same thing at the same moment instead of a second copy
				// that drifts.
				placeholder: composerPlaceholder({
					surface: draftSession ? "welcome" : "session",
					compact: isMobileSurface(),
					readOnly,
					waiting: !canPrompt && !readOnly,
					working: busy,
					attachmentCount: pending.length + files.length,
				}),
				canSend,
				streaming: busy,
				askActive: askPending,
				approvalActive: approvalPending,
				attachCount: pending.length + files.length,
				modelId: currentModelId,
				modelLabel: model?.name ?? "",
				modelProvider: model?.provider ?? "",
				contextWindow: model?.contextWindow ?? 0,
				thinkingLevel: currentThinking,
				models: hostModels.map(option => ({
					id: option.id,
					name: option.name,
					provider: option.provider,
				})),
				// The native bar's mic button paints from this: recording
				// (tap again to stop) vs idle. `setup`/`transcribing`/`error`
				// disable it shell-side — those surfaces are the web
				// composer's, which the native bar replaces on this shell.
				voice: voice.kind,
			}),
		);
	}, [
		nativeComposer,
		live,
		text,
		canSend,
		busy,
		askPending,
		approvalPending,
		readOnly,
		canPrompt,
		draftSession,
		focusedSessionId,
		pending.length,
		files.length,
		voice.kind,
		currentModelId,
		model?.name,
		model?.provider,
		model?.contextWindow,
		currentThinking,
		hostModelsKey,
		hostModels,
	]);
	// Unmount must tell the shell there is nowhere to type. Without this the
	// shell's `cLive` mirror stays true after the session goes away (leave,
	// or the Connect destination unmounting Session), and every shell-side
	// "is a session live" answer — the native composer row, the bound-device
	// disconnected layer — keeps believing in a session that is gone. Kept
	// out of the push effect above on purpose: that effect re-runs per
	// keystroke, and its cleanup would push `live: false` constantly.
	// Draft/placeholder are omitted so the shell keeps the last text for a
	// remount; the next full push overwrites everything anyway.
	useEffect(() => {
		if (!nativeComposer) return;
		return () => {
			harmonyComposerBridge()?.setComposerState?.(
				JSON.stringify({ live: false, canSend: false, streaming: false, attachCount: 0, voice: "idle" }),
			);
		};
	}, [nativeComposer]);
	useEffect(() => {
		if (!nativeComposer) return;
		const w = window as unknown as { __musepiComposer?: (payload: unknown) => void };
		w.__musepiComposer = (payload: unknown): void => {
			const intent = payload as { type?: string; text?: string } | null;
			if (!intent) return;
			if (intent.type === "draft") {
				setText(intent.text ?? "");
				return;
			}
			if (intent.type === "stop") {
				client.sendAbort();
				return;
			}
			if (intent.type === "voice") {
				// The native bar's mic toggle. Recording stops; idle (or a
				// dismissed error) starts. Transcribing/setup have their own
				// web surfaces and the bar disables the button for them.
				const ctl = voiceCtlRef.current;
				if (ctl.voice.kind === "recording") ctl.stop();
				else if (ctl.voice.kind === "idle" || ctl.voice.kind === "error") ctl.start();
				return;
			}
			if (intent.type === "model") {
				const modelId = typeof intent.text === "string" ? intent.text.trim() : "";
				if (modelId !== "") client.sendModel(modelId);
				return;
			}
			if (intent.type === "thinking") {
				const level = typeof intent.text === "string" ? intent.text.trim() : "";
				if (isThinkingLadder(level)) client.sendThinkingLevel(level);
				return;
			}
			if (intent.type === "send") {
				// The bar mirrors the draft, so it may be ahead of the last
				// React commit by one keystroke; pass its text directly so
				// send() never reads a stale closure value.
				const nextText = typeof intent.text === "string" ? intent.text : undefined;
				if (nextText !== undefined) setText(nextText);
				void send(nextText);
			}
		};
		return () => {
			delete w.__musepiComposer;
		};
	}, [nativeComposer, client, send]);

	/** Uploads one non-image file and keeps its chip in step with the RPC.
	 *  Uploads run one at a time: the daemon keeps at most four uncommitted
	 *  chunked sessions and evicts the oldest on the fifth, so parallel large
	 *  picks could otherwise cancel each other. */
	const uploadQueue = useRef<Promise<void>>(Promise.resolve());
	const uploadFile = useCallback(
		(file: File): void => {
			const id = `file-${Date.now()}-${pendingFileSeq++}`;
			setFiles(current => [...current, { id, name: file.name || "attachment", status: "uploading" }]);
			uploadQueue.current = uploadQueue.current
				.then(() => uploadAttachment(client, file))
				.then(result => {
					setFiles(current =>
						current.map(chip => (chip.id === id ? { ...chip, status: "ready", url: result.url } : chip)),
					);
				})
				.catch((error: unknown) => {
					const message = error instanceof Error ? error.message : String(error);
					setFiles(current =>
						current.map(chip => (chip.id === id ? { ...chip, status: "error", error: message } : chip)),
					);
					haptic(30);
				});
		},
		[client],
	);

	/** Splits a pick/paste/drop batch: images keep the existing `prompt.images`
	 *  channel, everything else uploads through the attachment RPCs. */
	const addFiles = useCallback(
		async (picked: FileList | readonly File[] | null): Promise<void> => {
			if (!picked) return;
			const batch = Array.from(picked);
			if (batch.length === 0) return;
			for (const file of batch) {
				if (!file.type.startsWith("image/")) uploadFile(file);
			}
			const images = batch.filter(f => f.type.startsWith("image/"));
			if (images.length === 0) return;
			const encoded: PendingAttachment[] = [];
			for (const file of images) {
				try {
					encoded.push(await processImageFile(file));
				} catch {
					// Undecodable image — skip it rather than failing the batch.
				}
			}
			if (encoded.length === 0) return;
			setPending(current => [...current, ...encoded]);
			haptic(8);
		},
		[uploadFile],
	);

	const onPaste = useCallback(
		(event: { clipboardData: DataTransfer | null; preventDefault(): void }): void => {
			const picked = [...(event.clipboardData?.items ?? [])]
				.filter(item => item.kind === "file")
				.map(item => item.getAsFile())
				.filter((file): file is File => file !== null);
			if (picked.length === 0) return;
			event.preventDefault();
			void addFiles(picked);
		},
		[addFiles],
	);

	const onDragOver = useCallback(
		(event: { dataTransfer: DataTransfer | null; preventDefault(): void }): void => {
			if (!canPrompt || !event.dataTransfer?.types.includes("Files")) return;
			event.preventDefault();
			setDragging(true);
		},
		[canPrompt],
	);

	const onDragLeave = useCallback((): void => {
		setDragging(false);
	}, []);

	const onDrop = useCallback(
		(event: { dataTransfer: DataTransfer | null; preventDefault(): void }): void => {
			setDragging(false);
			if (!canPrompt) return;
			const picked = [...(event.dataTransfer?.files ?? [])];
			if (picked.length === 0) return;
			event.preventDefault();
			void addFiles(picked);
		},
		[canPrompt, addFiles],
	);

	// Native attach push (HarmonyOS): the shell presents the system picker
	// itself and pushes base64 files here — ArkWeb only surfaces a file
	// input's selector for a trusted tap, which a JS-side click dispatched
	// from a native intent is not (verified on device, W312: the synthetic
	// click opened nothing). Decoded files re-enter the normal addFiles
	// chain (image previews, uploads, count badge).
	useEffect(() => {
		if (!nativeComposer) return;
		const w = window as unknown as { __musepiAttachFiles?: (payload: unknown) => void };
		w.__musepiAttachFiles = (payload: unknown): void => {
			if (!Array.isArray(payload)) return;
			const picked: File[] = [];
			for (const raw of payload as Array<{ name?: string; type?: string; data?: string }>) {
				try {
					const bin = atob(raw.data ?? "");
					const bytes = new Uint8Array(bin.length);
					for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
					picked.push(
						new File([bytes], raw.name || "attachment", { type: raw.type || "application/octet-stream" }),
					);
				} catch (error) {
					console.warn("[musepi] attach decode failed:", raw?.name, error);
				}
			}
			if (picked.length > 0) void addFiles(picked);
		};
		return () => {
			delete w.__musepiAttachFiles;
		};
	}, [nativeComposer, addFiles]);

	// Consume general Android ACTION_SEND shares (text, logs, URLs, images)
	// once this session composer is live and writable.
	useEffect(() => {
		if (!canPrompt) return;
		const applyPendingShares = (): void => {
			const items = consumePendingShare();
			if (items.length === 0) return;
			const images: File[] = [];
			let mergedText = textRef.current;
			let textChanged = false;
			for (const item of items) {
				const next = mergeSharedTextIntoDraft(mergedText, item);
				if (next !== mergedText) {
					mergedText = next;
					textChanged = true;
				}
				for (const image of item.images ?? []) {
					try {
						images.push(sharedImageToFile(image));
					} catch {
						// Ignore malformed base64 image payloads.
					}
				}
			}
			if (textChanged) {
				writeDraft(draftKeyRef.current, mergedText);
				setText(mergedText);
			}
			if (images.length > 0) void addFiles(images);
			requestAnimationFrame(() => {
				const el = taRef.current;
				if (!el) return;
				if (textChanged) autosize(el);
			});
		};
		applyPendingShares();
		window.addEventListener(SHARE_RECEIVED_EVENT, applyPendingShares);
		return () => window.removeEventListener(SHARE_RECEIVED_EVENT, applyPendingShares);
	}, [canPrompt, addFiles, taRef]);

	const removePending = useCallback((id: string): void => {
		setPending(current => {
			const target = current.find(p => p.id === id);
			if (target) URL.revokeObjectURL(target.previewUrl);
			return current.filter(p => p.id !== id);
		});
		haptic(8);
	}, []);

	const removeFile = useCallback((id: string): void => {
		setFiles(current => current.filter(chip => chip.id !== id));
		haptic(8);
	}, []);

	const onKeyDown = (e: globalThis.KeyboardEvent): void => {
		if (activeTrigger && e.key === "Escape") {
			e.preventDefault();
			setTriggerDismissedAt(`${activeTrigger.kind}:${activeTrigger.start}:${activeTrigger.query}`);
			return;
		}
		// Accept the next-input candidate. Tab is the primary key (the hint in
		// the composer says so); ArrowRight keeps the gesture for keyboards
		// where Tab moves focus.
		if (
			shownSuggestion !== null &&
			!composingRef.current &&
			!e.shiftKey &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey &&
			(e.key === "Tab" || e.key === "ArrowRight")
		) {
			e.preventDefault();
			acceptPromptSuggestion(shownSuggestion);
			return;
		}
		if (shouldSubmitOnEnter(e, composingRef.current)) {
			e.preventDefault();
			void send();
		}
	};

	if (uiRequest && canPrompt) {
		// Multi-select (checkbox) questions: the host runs a toggle loop and
		// re-issues the request after each option tap. While the re-issue is
		// in flight (uiRequestPending) the options lock so a double-tap can't
		// send the same label twice.
		const multi = uiRequest.kind === "select" && uiRequest.selectionMarker === "checkbox";
		return (
			<div className="sh-composer sh-composer-ask">
				<div className="sh-ask-title">{uiRequest.title}</div>
				{uiRequest.kind === "select" ? (
					<div className="sh-ask-options">
						{uiRequest.options.map((option, index) => {
							const label = typeof option === "string" ? option : option.label;
							const checked = uiRequest.checkedIndices?.includes(index) ?? false;
							const locked = multi && uiRequestPending;
							return (
								<button
									key={`${uiRequest.reqId}-${index}-${label}`}
									type="button"
									className={`sh-ask-option${checked ? " sh-ask-option-checked" : ""}`}
									disabled={locked}
									onClick={() => client.sendUiResponse(uiRequest.reqId, label)}
								>
									<span className="sh-ask-option-marker">
										{multi ? (checked ? "☑" : "☐") : checked ? "◉" : "○"}
									</span>
									<span className="sh-ask-option-copy">
										<span className="sh-ask-option-label">{label}</span>
										{typeof option !== "string" && option.description && (
											<span className="sh-ask-option-description">{option.description}</span>
										)}
									</span>
								</button>
							);
						})}
						{multi && uiRequest.helpText && (
							<p className="sh-ask-hint" role="status">
								{t("composer.selectMultipleChoose.info")}
							</p>
						)}
					</div>
				) : (
					<AskEditor
						key={uiRequest.reqId}
						prefill={uiRequest.prefill}
						onSubmit={value => client.sendUiResponse(uiRequest.reqId, value)}
					/>
				)}
				<div className="sh-composer-actions sh-ask-actions">
					{multi ? (
						<button
							type="button"
							className="sh-btn sh-btn-primary"
							disabled={uiRequestPending}
							onClick={() => client.sendUiResponse(uiRequest.reqId, "Next →")}
						>
							{t("composer.next")}
						</button>
					) : null}
					<button type="button" className="sh-btn" onClick={() => client.sendUiResponse(uiRequest.reqId)}>
						{t("composer.cancelAsk")}
					</button>
					{busy && (
						<button
							type="button"
							className="sh-btn sh-btn-stop"
							onClick={() => {
								client.sendAbort();
								haptic(15);
							}}
							disabled={!live}
							title={t("composer.stopCurrentTurn")}
						>
							<Square size={11} /> <span className="sh-btn-label">{t("settings.stop2")}</span>
						</button>
					)}
				</div>
			</div>
		);
	}

	const auxOverlays = (
		<>
			{sendError && (
				<p className="sh-composer-error" role="alert">
					<span>{sendError}</span>
					<button
						type="button"
						className="sh-btn-icon"
						aria-label={t("settings.clear")}
						onClick={() => setSendError(null)}
					>
						×
					</button>
				</p>
			)}
			{outbox && live && (
				<div
					className="sh-composer-outbox"
					data-composer-outbox=""
					role="status"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						padding: "6px 10px",
						marginBottom: 6,
						borderRadius: "var(--radius-lg)",
						background: "var(--bg-raised)",
						border: "1px solid var(--border)",
						fontSize: 12.5,
					}}
				>
					<span
						style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
					>
						{outbox.text}
					</span>
					<button
						type="button"
						className="sh-btn sh-btn-primary"
						style={{ minHeight: 32, padding: "0 10px", fontSize: 12 }}
						onClick={() => void send(outbox.text)}
					>
						<RotateCcw size={12} aria-hidden />
						<span>{t("settings.retry")}</span>
					</button>
					<button
						type="button"
						className="sh-btn-icon"
						style={{ minWidth: 28, minHeight: 28 }}
						aria-label={t("settings.close")}
						onClick={() => {
							writeOutbox(activeOutboxKey, null);
							setOutbox(null);
						}}
					>
						<X size={12} aria-hidden />
					</button>
				</div>
			)}
			{quote && (
				<div
					className="sh-composer-quote"
					data-composer-quote=""
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						padding: "6px 10px",
						marginBottom: 6,
						borderRadius: "var(--radius-lg)",
						borderLeft: "3px solid var(--color-accent)",
						background: "var(--bg-raised)",
						fontSize: 12.5,
					}}
				>
					<span
						style={{
							flex: 1,
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
							color: "var(--fg-muted)",
						}}
					>
						{quote.text}
					</span>
					<button
						type="button"
						className="sh-btn-icon"
						style={{ minWidth: 28, minHeight: 28 }}
						aria-label={t("general.removeQuote")}
						title={t("general.removeQuote")}
						onClick={() => setQuote(null)}
					>
						<X size={12} aria-hidden />
					</button>
				</div>
			)}
			{diffStat && (
				<div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
					<button
						type="button"
						className="sh-btn"
						data-composer-diff-stat=""
						onPointerDown={event => {
							if (collapsible) event.preventDefault();
						}}
						onClick={openChanges}
						style={{ minHeight: 28, padding: "0 10px", fontSize: 12, gap: 5 }}
					>
						<GitCompareArrows size={12} aria-hidden />
						<span className="sh-diff-add">+{diffStat.added}</span>
						<span className="sh-diff-del">−{diffStat.deleted}</span>
					</button>
				</div>
			)}
			{canPrompt && (pending.length > 0 || files.length > 0) && (
				<div ref={attachChipsRef} className="sh-attach-chips" role="list" aria-label={t("general.attachments")}>
					{pending.map(p => (
						<div key={p.id} className="sh-attach-chip" role="listitem">
							<img src={p.previewUrl} alt={p.name} className="sh-attach-thumb" />
							<button
								type="button"
								className="sh-attach-remove"
								onClick={() => removePending(p.id)}
								title={t("composer.removeAttachment")}
								aria-label={`${t("composer.removeAttachment")}: ${p.name}`}
							>
								<X size={9} />
							</button>
						</div>
					))}
					{files.map(f => (
						<div
							key={f.id}
							className="sh-attach-file"
							data-status={f.status}
							role="listitem"
							title={f.status === "error" ? f.error : f.name}
						>
							<FileText size={14} aria-hidden />
							<span className="sh-attach-file-name">{f.name}</span>
							{f.status === "uploading" && (
								<span className="sh-attach-file-state">{t("general.attachmentUploading")}</span>
							)}
							{f.status === "error" && (
								<span className="sh-attach-file-state sh-attach-file-state--error">
									{t("general.attachmentUploadFailed")}
								</span>
							)}
							<button
								type="button"
								className="sh-attach-remove"
								onClick={() => removeFile(f.id)}
								title={t("composer.removeAttachment")}
								aria-label={`${t("composer.removeAttachment")}: ${f.name}`}
							>
								<X size={9} />
							</button>
						</div>
					))}
				</div>
			)}
			{(ttsSnap.phase !== "idle" || ttsSnap.guide || ttsSnap.error !== null) && <TtsBar snap={ttsSnap} tts={tts} />}
			<AsyncJobBar client={jobsRpc} sessionId={focusedSessionId} />
		</>
	);

	return (
		<>
			{nativeComposer ? (
				<div className="sh-composer-native-aux" data-composer-native-aux="">
					{auxOverlays}
				</div>
			) : null}
			<div
				// In native mode the shell draws the bar, so this element stays
				// MOUNTED (it owns the draft and the send path) but paints nothing.
				// `display: none` rather than unmounting: the hooks must keep
				// running, and the bar's pushes depend on their effects.
				className={`sh-composer${dragging ? " sh-composer--drop" : ""}${nativeComposer ? " sh-composer--native" : ""}`}
				onDragOver={onDragOver}
				onDragLeave={onDragLeave}
				onDrop={onDrop}
			>
				{dragging && (
					<div className="sh-composer-drop" aria-hidden>
						{t("general.dropFilesToAttach")}
					</div>
				)}
				{!nativeComposer ? auxOverlays : null}
				{canPrompt && empty && (
					<div className="sh-composer-suggest">
						<SuggestionChips
							compact={draftSession}
							onPick={prompt => {
								setText(prompt);
								taRef.current?.focus();
								haptic(8);
							}}
						/>
					</div>
				)}
				{activeTrigger && (
					<div
						className="sh-composer-popover"
						data-composer-popover={activeTrigger.kind}
						role="listbox"
						aria-label={activeTrigger.kind === "/" ? t("composer.placeholderSessionCoach") : "@"}
						style={{
							maxHeight: 220,
							overflowY: "auto",
							overflowX: "clip",
							marginBottom: 6,
							borderRadius: "var(--radius-xl)",
							border: "1px solid var(--border)",
							background: "var(--bg-raised)",
							padding: 4,
						}}
					>
						{triggerItems.length === 0 ? (
							<p className="sh-panel-muted" style={{ margin: "6px 10px", fontSize: 12.5 }}>
								{t("tools.composerNoMatches")}
							</p>
						) : (
							triggerItems.map(item => (
								<button
									key={item.id}
									type="button"
									role="option"
									aria-selected="false"
									data-composer-option={item.id}
									onPointerDown={event => event.preventDefault()}
									onClick={() => applyTriggerItem(item.insert)}
									style={{
										width: "100%",
										minHeight: 44,
										padding: "6px 10px",
										border: 0,
										borderRadius: "var(--radius-lg)",
										background: "transparent",
										color: "var(--fg)",
										display: "flex",
										flexDirection: "column",
										alignItems: "flex-start",
										justifyContent: "center",
										textAlign: "left",
										cursor: "pointer",
									}}
								>
									<span style={{ fontSize: 13.5, fontWeight: 600 }}>{item.label}</span>
									{item.detail ? (
										<span style={{ fontSize: 11.5, color: "var(--fg-muted)" }}>{item.detail}</span>
									) : null}
								</button>
							))
						)}
					</div>
				)}
				<div
					className="sh-composer-inner"
					data-layout={layout}
					data-collapsible={collapsible ? "true" : undefined}
					data-expanded={expanded}
					data-season={seasonal.enabled ? seasonal.activeSeason : undefined}
				>
					{seasonal.enabled && (layout !== "compact" || expanded) && (
						<ComposerSnowCap season={seasonal.activeSeason} />
					)}
					{seasonal.enabled && <ComposerFrostCorners textLength={text.length} season={seasonal.activeSeason} />}
					{layout !== "compact" && (
						<MultiPetStage
							working={showWorking}
							petSize={layout === "wide" ? 44 : 36}
							seasonOverride={seasonal.enabled ? seasonal.activeSeason : null}
						/>
					)}
					<div className="sh-composer-editor">
						{voice.kind === "guide" ? (
							<VoiceGuide
								onDismiss={voiceCtl.dismiss}
								onRetry={nativeVoiceSupport().recognition ? voiceCtl.retryNative : undefined}
							/>
						) : voice.kind === "setup" ? (
							<VoiceSetupCard
								state={voice}
								onInstall={() => voiceCtl.installModel(voice.modelKey)}
								onRetry={() => voiceCtl.installModel(voice.modelKey)}
								onDismiss={voiceCtl.dismiss}
								onNative={nativeVoiceSupport().recognition ? voiceCtl.retryNative : undefined}
							/>
						) : voiceBusy || voice.kind === "error" ? (
							<VoiceBar
								voice={voice}
								onStop={voiceCtl.stop}
								onCancel={voiceCtl.cancel}
								onDiscard={voiceCtl.discard}
							/>
						) : (
							<ComposerEditor
								ref={el => {
									taRef.current = el;
									morphRef.current = el?.dom ?? null;
								}}
								value={text}
								onChange={value => {
									setText(value);
									const el = taRef.current;
									setCaret(typeof el?.selectionStart === "number" ? el.selectionStart : value.length);
								}}
								variant="compact"
								className="sh-composer-editor"
								morphId="composer-input"
								onPaste={onPaste}
								onDragOver={onDragOver}
								onDragLeave={onDragLeave}
								onDrop={onDrop}
								onFocus={() => setEngaged(true)}
								onBlur={() => setEngaged(false)}
								onKeyDown={onKeyDown}
								onCompositionStart={onCompositionStart}
								onCompositionEnd={onCompositionEnd}
								placeholder={
									shownSuggestion !== null
										? ""
										: composerPlaceholder({
												surface: draftSession ? "welcome" : "session",
												compact: isMobileSurface(),
												readOnly,
												waiting: !canPrompt && !readOnly,
												working: busy,
												attachmentCount: pending.length + files.length,
												hasConversation: !empty,
											})
								}
								spellCheck={false}
								editable={canPrompt}
							/>
						)}
						{shownSuggestion !== null && (
							<span className="sh-composer-suggestion" aria-hidden>
								<span className="sh-composer-suggestion-text">{shownSuggestion}</span>
								<kbd className="sh-composer-suggestion-key">{t("composer.promptSuggestionAccept")}</kbd>
							</span>
						)}
					</div>
					<div className="sh-composer-leading">
						{canPrompt && (
							<button
								type="button"
								className="sh-btn sh-attach-btn"
								onPointerDown={event => {
									if (collapsible) event.preventDefault();
								}}
								onClick={() => setAttachOpen(true)}
								title={t("general.attachments")}
								aria-label={t("general.attachments")}
							>
								<Plus size={18} />
							</button>
						)}
					</div>
					<div className="sh-composer-actions">
						{canPrompt && (
							<button
								type="button"
								className={`sh-btn sh-attach-btn${ttsSnap.autoRead ? " sh-tts-toggle--on" : ""}`}
								onPointerDown={event => {
									if (collapsible) event.preventDefault();
								}}
								onClick={() => tts.toggleAutoRead()}
								aria-pressed={ttsSnap.autoRead}
								title={t("settings.voiceOutputAutoRead")}
								aria-label={t("settings.voiceOutputAutoRead")}
							>
								<Volume2 size={16} />
							</button>
						)}
						{canPrompt && (model || thinking) && (
							<div className="sh-mt-capsule" role="group" aria-label={t("composer.modelThinking")}>
								{model && (
									<button
										type="button"
										className="sh-mt-seg"
										onPointerDown={event => {
											if (collapsible) event.preventDefault();
										}}
										onClick={() => {
											setModelSheetOpen(true);
											haptic(8);
										}}
										title={model.name}
									>
										<span className="sh-mt-model">{model.name}</span>
										<ChevronDown size={11} className="sh-mt-caret" aria-hidden />
									</button>
								)}
								{model && thinking ? <span className="sh-mt-sep" aria-hidden /> : null}
								<button
									type="button"
									className="sh-mt-seg"
									onPointerDown={event => {
										if (collapsible) event.preventDefault();
									}}
									onClick={() => {
										setModelSheetOpen(true);
										haptic(8);
									}}
									title={t("transcript.thinkingLevel")}
									aria-label={`${t("transcript.thinkingLevel")}: ${thinkingLabel}`}
								>
									<Brain size={13} aria-hidden />
									<span>{thinkingLabel}</span>
								</button>
							</div>
						)}
						<div
							onPointerDown={event => {
								if (collapsible) event.preventDefault();
							}}
						>
							<ContextRing client={client} />
						</div>
						{queue.snapshot && queue.snapshot.count > 0 && (
							<button
								type="button"
								className="sh-queued"
								onPointerDown={event => {
									if (collapsible) event.preventDefault();
								}}
								onClick={() => {
									setQueueOpen(true);
									haptic(8);
								}}
								title={t("general.queuedMessages")}
								aria-label={t("general.queuedMessages")}
							>
								<span className="sh-queued-label">{t("settings.queued")} </span>×{queue.snapshot.count}
							</button>
						)}
					</div>
					<div className="sh-composer-end" style={{ gap: 6 }}>
						{canPrompt &&
							voice.kind === "idle" &&
							!busy &&
							!sending &&
							(!collapsible || (expanded && layout !== "compact") || (!canSend && files.length === 0)) && (
								<button
									type="button"
									className="sh-btn sh-attach-btn sh-composer-mic"
									onPointerDown={event => {
										if (collapsible) event.preventDefault();
									}}
									onClick={voiceCtl.start}
									title={t("settings.voiceInput")}
									aria-label={t("settings.voiceInput")}
								>
									<Mic size={17} />
								</button>
							)}
						{busy && !readOnly ? (
							<>
								<button
									type="button"
									className={showWorking ? "sh-btn sh-btn-send-work" : "sh-btn sh-btn-send-wait"}
									data-composer-stop=""
									onPointerDown={event => {
										if (collapsible) event.preventDefault();
									}}
									onClick={() => {
										client.sendAbort();
										haptic(15);
									}}
									disabled={!live}
									title={t("composer.stopCurrentTurn")}
									aria-label={t("composer.stopCurrentTurn")}
								>
									{showWorking ? (
										<span className="sh-send-work">
											<MatrixLoader className="sh-send-matrix" />
											<span className="sh-send-label">{t("settings.stop2")}</span>
										</span>
									) : (
										<Square size={12} />
									)}
								</button>
								{canSend ? (
									<>
										<button
											type="button"
											className="sh-btn"
											data-composer-mode-toggle=""
											onPointerDown={event => {
												if (collapsible) event.preventDefault();
											}}
											onClick={() => {
												setSendMode(m => (m === "steer" ? "followUp" : "steer"));
												haptic(6);
											}}
											style={{ minHeight: 36, padding: "0 8px", fontSize: 11.5 }}
										>
											{sendMode === "steer" ? t("tools.composerSteer") : t("tools.composerFollowUp")}
										</button>
										<button
											type="button"
											ref={sendMorphRef}
											className="sh-btn sh-btn-primary sh-composer-send"
											data-morph-id="composer-send"
											data-send-mode={sendMode}
											onPointerDown={event => {
												if (collapsible) event.preventDefault();
												longPressFiredRef.current = false;
												if (longPressTimerRef.current !== null) clearTimeout(longPressTimerRef.current);
												longPressTimerRef.current = setTimeout(() => {
													longPressFiredRef.current = true;
													setSendMode(m => (m === "steer" ? "followUp" : "steer"));
													haptic(10);
												}, LONG_PRESS_MODE_MS);
											}}
											onPointerUp={() => {
												if (longPressTimerRef.current !== null) {
													clearTimeout(longPressTimerRef.current);
													longPressTimerRef.current = null;
												}
											}}
											onPointerCancel={() => {
												if (longPressTimerRef.current !== null) {
													clearTimeout(longPressTimerRef.current);
													longPressTimerRef.current = null;
												}
											}}
											onClick={() => {
												if (longPressFiredRef.current) {
													longPressFiredRef.current = false;
													return;
												}
												void send(undefined, sendMode);
											}}
											title={sendMode === "steer" ? t("tools.composerSteer") : t("tools.composerFollowUp")}
											aria-label={
												sendMode === "steer" ? t("tools.composerSteer") : t("tools.composerFollowUp")
											}
										>
											<SendHorizontal size={15} />
										</button>
									</>
								) : null}
							</>
						) : !collapsible || (expanded && layout !== "compact") || canSend || sending || files.length > 0 ? (
							<button
								type="button"
								ref={sendMorphRef}
								className="sh-btn sh-btn-primary sh-composer-send"
								data-morph-id="composer-send"
								onPointerDown={event => {
									if (collapsible) event.preventDefault();
								}}
								onClick={() => void send()}
								disabled={!canSend}
								aria-busy={sending || undefined}
								title={uploadingFiles ? t("general.attachmentUploadPending") : t("composer.send")}
								aria-label={t("composer.send")}
							>
								{sending ? <MatrixLoader className="sh-send-matrix" /> : <SendHorizontal size={15} />}{" "}
								<span className="sh-btn-label">{t("settings.send")}</span>
							</button>
						) : null}
					</div>
				</div>
				{/* Hidden pickers: refs stay mounted at the composer root so the
				 * attach sheet can trigger them and unmount freely. */}
				<input
					ref={galleryRef}
					type="file"
					accept="image/*"
					multiple
					hidden
					onChange={e => {
						void addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<input
					ref={cameraRef}
					type="file"
					accept="image/*"
					capture="environment"
					hidden
					onChange={e => {
						void addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<input
					ref={fileRef}
					type="file"
					multiple
					hidden
					onChange={e => {
						void addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<AttachSheet
					open={attachOpen}
					onClose={() => setAttachOpen(false)}
					onCamera={() => cameraRef.current?.click()}
					onLibrary={() => galleryRef.current?.click()}
					onFile={() => fileRef.current?.click()}
				/>
				<MessageQueueSheet
					open={queueOpen}
					readOnly={readOnly}
					queue={queue}
					onClose={() => setQueueOpen(false)}
					onRestore={restored => {
						if (restored.text) {
							setText(previous => (previous.trim() ? `${previous.trim()}\n${restored.text}` : restored.text));
						}
						if (restored.images?.length) {
							const attachments = restored.images.map((image, index) =>
								restoreImageAttachment(image, `queue-image-${Date.now()}-${index + 1}`),
							);
							setPending(previous => [...previous, ...attachments]);
						}
						requestAnimationFrame(() => taRef.current?.focus());
					}}
				/>
				<ModelThinkingSheet client={client} open={modelSheetOpen} onClose={() => setModelSheetOpen(false)} />
			</div>
		</>
	);
}

/**
 * Bottom action sheet choosing an attachment source (design frame
 * 「Session 附件流」): camera capture, library picker, or any file. Reuses the
 * sessions-sheet visual language (`ss-*` frosted floating card + grabber).
 * The sheet itself never touches files — it just triggers the hidden inputs
 * owned by the composer, so selection state survives sheet unmount.
 */
function AttachSheet({
	open,
	onClose,
	onCamera,
	onLibrary,
	onFile,
}: {
	open: boolean;
	onClose(): void;
	onCamera(): void;
	onLibrary(): void;
	onFile(): void;
}): ReactNode {
	// Always mounted; the visible/closing stage drives the CSS animations so
	// a close never pops the card off screen (SessionsSheet convention).
	const [stage, setStage] = useState<"hidden" | "settings.open" | "closing">(open ? "settings.open" : "hidden");
	useEffect(() => {
		setStage(prev => (open ? "settings.open" : prev === "settings.open" ? "closing" : "hidden"));
	}, [open]);
	useEffect(() => {
		if (!open) return;
		// DOM KeyboardEvent (React's type is shadowed by the react import
		// above, so the listener callback relies on inference instead).
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);
	// Android back key closes the sheet (below the sessions sheet's 90).
	useBackLayer(
		85,
		open,
		useCallback(() => {
			onClose();
			return true;
		}, [onClose]),
	);
	useEffect(() => {
		if (stage !== "closing") return;
		// ss-card exit is ~280ms; timer fallback covers swallowed animationend.
		const timer = setTimeout(() => setStage("hidden"), 280);
		return () => clearTimeout(timer);
	}, [stage]);

	if (stage === "hidden") return null;
	const closing = stage === "closing";

	return (
		<div className={`ss-backdrop${closing ? " ss-closing" : ""}`} role="presentation" onClick={onClose}>
			<div
				className={`ss-card sh-attach-card${closing ? " ss-closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={t("general.attachments")}
				onClick={e => e.stopPropagation()}
				onAnimationEnd={() => {
					if (closing) setStage("hidden");
				}}
			>
				<div className="ss-grabber" aria-hidden />
				<div className="ss-card-head">
					<h2 className="ss-card-title">{t("general.attachments")}</h2>
					<button type="button" className="ss-close" onClick={onClose} title={t("settings.close")}>
						<X size={16} />
					</button>
				</div>
				<div className="sh-attach-options">
					<button
						type="button"
						className="sh-attach-option"
						onClick={() => {
							onClose();
							onCamera();
						}}
					>
						<Camera size={18} />
						<span>{t("composer.takePhoto")}</span>
					</button>
					<button
						type="button"
						className="sh-attach-option"
						onClick={() => {
							onClose();
							onLibrary();
						}}
					>
						<Images size={18} />
						<span>{t("composer.chooseLibrary")}</span>
					</button>
					<button
						type="button"
						className="sh-attach-option"
						onClick={() => {
							onClose();
							onFile();
						}}
					>
						<Paperclip size={18} />
						<span>{t("general.addAttachments")}</span>
					</button>
				</div>
				<p className="sh-attach-hint">{t("composer.attachImagesHint")}</p>
			</div>
		</div>
	);
}

/**
 * Model info + thinking-level picker sheet (design frames 「Model·思考 Sheet」).
 * The model row is display-only — the host session owns model selection —
 * while the thinking ladder writes out via `client.sendThinkingLevel`; the
 * capsule re-renders from the state broadcast once the host applies it.
 * Reuses the sessions-sheet visual language (`ss-*`).
 */
function ModelThinkingSheet({
	client,
	open,
	onClose,
}: {
	client: SessionClient;
	open: boolean;
	onClose(): void;
}): ReactNode {
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const [searchQuery, setSearchQuery] = useState("");
	const [catalogMeta, setCatalogMeta] = useState<ModelDetailMeta[]>([]);
	const model = usePeerSelector(client, s => s.state?.model ?? null);
	const thinking = usePeerSelector(client, s => s.state?.thinkingLevel ?? null);
	const reactiveHostModels = usePeerSelector(client, s => s.hostModels);
	const hostModels = reactiveHostModels ?? client.hostModels;
	// The live model as `provider/id`, matching what the option list carries.
	const currentModelId = model === null || !model.provider || !model.id ? null : `${model.provider}/${model.id}`;
	const current: ThinkingLadder = isThinkingLadder(thinking) ? thinking : "auto";

	useEffect(() => {
		setStage(prev => (open ? "open" : prev === "open" ? "closing" : "hidden"));
		if (open) setSearchQuery("");
	}, [open]);

	useEffect(() => {
		if (!open) return;
		let alive = true;
		void client
			.rpc<Array<Record<string, unknown>>>("models.listAvailable", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				const parsed: ModelDetailMeta[] = rows
					.filter(row => typeof row?.id === "string" && row.id !== "" && typeof row?.provider === "string")
					.map(row => ({
						id: `${row.provider as string}/${row.id as string}`,
						name: typeof row.name === "string" && row.name ? row.name : (row.id as string),
						provider: row.provider as string,
						providerLabel:
							typeof row.providerLabel === "string" && row.providerLabel
								? row.providerLabel
								: (row.provider as string),
						contextWindow: typeof row.contextWindow === "number" ? row.contextWindow : null,
						reasoning: row.reasoning === true,
						efforts: Array.isArray(row.efforts)
							? row.efforts.filter((item): item is string => typeof item === "string")
							: undefined,
						defaultLevel: typeof row.defaultLevel === "string" ? row.defaultLevel : null,
					}));
				setCatalogMeta(parsed);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [client, open]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);
	useBackLayer(
		84,
		open,
		useCallback(() => {
			onClose();
			return true;
		}, [onClose]),
	);
	useEffect(() => {
		if (stage !== "closing") return;
		const timer = setTimeout(() => setStage("hidden"), 280);
		return () => clearTimeout(timer);
	}, [stage]);

	const metaById = useMemo(() => {
		const map = new Map<string, ModelDetailMeta>();
		for (const item of catalogMeta) map.set(item.id, item);
		return map;
	}, [catalogMeta]);

	const mergedModels = useMemo<ModelDetailMeta[]>(() => {
		if (catalogMeta.length > 0) return catalogMeta;
		return hostModels.map(opt => ({
			id: opt.id,
			name: opt.name,
			provider: opt.provider,
			providerLabel: opt.provider,
		}));
	}, [catalogMeta, hostModels]);

	const groupedModels = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		const filtered = mergedModels.filter(
			option =>
				!q ||
				option.name.toLowerCase().includes(q) ||
				option.id.toLowerCase().includes(q) ||
				(option.providerLabel ?? option.provider).toLowerCase().includes(q),
		);
		const groups = new Map<string, ModelDetailMeta[]>();
		for (const option of filtered) {
			const groupKey = option.providerLabel || option.provider || "other";
			const list = groups.get(groupKey) ?? [];
			list.push(option);
			groups.set(groupKey, list);
		}
		return [...groups.entries()];
	}, [mergedModels, searchQuery]);

	const selectedMeta = currentModelId ? (metaById.get(currentModelId) ?? null) : null;
	const supportedRungs = useMemo(() => deriveThinkingRungs(selectedMeta), [selectedMeta]);

	const modelMeta = model
		? `${model.provider}${model.contextWindow ? ` · ${Math.round(model.contextWindow / 1000)}K` : ""}`
		: "";
	if (stage === "hidden") return null;
	const closing = stage === "closing";

	return (
		<div className={`ss-backdrop${closing ? " ss-closing" : ""}`} role="presentation" onClick={onClose}>
			<div
				className={`ss-card sh-mt-card${closing ? " ss-closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={t("composer.modelThinking")}
				onClick={e => e.stopPropagation()}
				onAnimationEnd={() => {
					if (closing) setStage("hidden");
				}}
			>
				<div className="ss-grabber" aria-hidden />
				<div className="ss-card-head">
					<h2 className="ss-card-title">{t("composer.modelThinking")}</h2>
					<button type="button" className="ss-close" onClick={onClose} title={t("settings.close")}>
						<X size={16} />
					</button>
				</div>
				<div className="sh-mt-body">
					{model && (
						<div className="sh-mt-info">
							<span className="sh-mt-info-name">{model.name}</span>
							<span className="sh-mt-info-meta">{modelMeta}</span>
						</div>
					)}
					{mergedModels.length > 0 ? (
						<>
							<p className="sh-mt-divider">{t("composer.switchModel")}</p>
							<div style={{ marginBottom: 8 }}>
								<SearchField
									size="touch"
									value={searchQuery}
									onChange={setSearchQuery}
									placeholder={t("agents.botsModelSearch")}
									ariaLabel={t("agents.botsModelSearch")}
								/>
							</div>
							<div className="sh-mt-list" role="listbox" aria-label={t("composer.switchModel")}>
								{groupedModels.length === 0 ? (
									<p className="sh-panel-muted" style={{ padding: "8px 12px" }}>
										{t("agents.botsModelEmpty")}
									</p>
								) : (
									groupedModels.map(([providerLabel, options]) => (
										<div key={providerLabel} data-model-provider-group={providerLabel}>
											<p
												className="sh-mt-divider"
												style={{ fontSize: 11, margin: "6px 0 4px", opacity: 0.7 }}
											>
												{providerLabel}
											</p>
											{options.map(option => {
												const active = option.id === currentModelId;
												return (
													<button
														key={option.id}
														type="button"
														role="option"
														aria-selected={active}
														data-model-option={option.id}
														className={`sh-mt-row sh-mt-model-row${active ? " sh-mt-row--active" : ""}`}
														onClick={() => {
															if (active) {
																onClose();
																return;
															}
															client.sendModel(option.id);
															onClose();
															haptic(12);
														}}
													>
														<span className="sh-mt-model-copy">
															<span className="sh-mt-model-name">{option.name}</span>
															<span className="sh-mt-model-provider">{option.provider}</span>
														</span>
														{active ? <Check size={14} aria-hidden /> : null}
													</button>
												);
											})}
										</div>
									))
								)}
							</div>
						</>
					) : null}
					{supportedRungs.length > 0 ? (
						<>
							<div className="sh-mt-think-head">
								<p className="sh-mt-divider sh-mt-think-label">{t("transcript.thinkingLevel")}</p>
								<span className="sh-mt-think-badge">{t(THINKING_KEY[current])}</span>
							</div>
							<div className="sh-mt-think-panel">
								<div className="sh-mt-energy" aria-hidden="true">
									<span
										className="sh-mt-energy-fill"
										style={{
											width: `${
												current === "auto"
													? 62
													: current === "off"
														? 6
														: Math.round(
																((Math.max(0, supportedRungs.indexOf(current)) + 1) /
																	Math.max(1, supportedRungs.length)) *
																	100,
															)
											}%`,
										}}
									/>
								</div>
								<div className="sh-mt-think-grid" role="listbox" aria-label={t("transcript.thinkingLevel")}>
									{supportedRungs.map(level => {
										const active = level === current;
										return (
											<button
												key={level}
												type="button"
												role="option"
												aria-selected={active}
												data-thinking-option={level}
												className={`sh-mt-think-chip${active ? " sh-mt-think-chip--active" : ""}`}
												onClick={() => {
													client.sendThinkingLevel(level);
													onClose();
													haptic(12);
												}}
											>
												<span>{t(THINKING_KEY[level])}</span>
											</button>
										);
									})}
								</div>
							</div>
						</>
					) : null}
				</div>
			</div>
		</div>
	);
}

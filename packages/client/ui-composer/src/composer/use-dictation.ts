import type { RpcClient } from "@musepi/client-core";
import { applyDictationPostprocess, shouldSkipEnhance } from "@musepi/client-core/src/lib/dictation-postprocess";
import { registerGlobalDictationTarget } from "@musepi/client-core/src/lib/global-dictation-target";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import {
	cancelActiveDictation,
	evaluateSubmitTrigger,
	getVoiceInputDevice,
	type SttSubmitTrigger,
	startDictationOpts,
} from "@musepi/client-core/src/lib/voice";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

/**
 * Dictation lifecycle: idle → recording → transcribing → (insert | error).
 *
 * ONE phase state owns the whole flow. It replaces the old
 * `dictating` + `transcribing` boolean pair, which desynced at exactly the
 * spot users noticed: pressing the mic to stop the recording cleared BOTH
 * flags while the transcribe RPC was only just starting, so the entire
 * transcription wait rendered as an idle composer and the transcript popped
 * in seconds later with no feedback in between. With the phase model the
 * same press lands in "transcribing" and the composer shows the live strip
 * until the text actually arrives.
 *
 * Phase semantics (mic press = keep & transcribe, Esc = discard):
 * - recording → mic press → transcribing (buffer is kept, voice.ts contract)
 * - transcribing → mic press / Esc → idle + CANCELLED (the old code here
 *   only cleared the UI and let the transcript still land later — a state
 *   machine leak this hook closes)
 * - unmount while active → cancelled, so a session switch can never have a
 *   finished transcript land in a dead composer's draft
 */
export type DictationPhase = "idle" | "recording" | "transcribing";

/** What the deterministic+Enhance pipeline did to one finished dictation. */
export interface DictationRunInfo {
	/** Transcript as recognized, before any post-processing. */
	rawText: string;
	/** Text that landed in the editor (cleanup → replacements → Enhance). */
	finalText: string;
	replacedCount: number;
	cleaned: boolean;
	enhanced: boolean;
	processingMs: number;
	audioSeconds: number;
	modelKey: string;
}

/** Output-pipeline settings (`stt.wordReplacements` / `stt.cleanupFillers` / `stt.autoEnhance`). */
export interface DictationPostSettings {
	replacements: string;
	cleanup: boolean;
	autoEnhance: boolean;
	modelKey?: string;
}

export interface DictationController {
	phase: DictationPhase;
	/** Recording clock (seconds) as a live ref — the strip reads it in its
	 *  own rAF loop so per-tick updates never re-render the composer. */
	secondsRef: RefObject<number>;
	/** Mic RMS level (0..1) as a live ref, same anti-rerender contract. */
	levelRef: RefObject<number>;
	/** Live in-progress transcript (committed + hypothesis) shown inside the
	 *  floating voice capsule while listening/transcribing. */
	liveText: string;
	/** Last dictation failure (friendly copy); auto-dismisses after 6 s. */
	error: string | null;
	/** Most recent finished run (raw vs final + what the pipeline changed). */
	lastRun: DictationRunInfo | null;
	/** The finished run shown as the transient source line; clears after a few seconds. */
	notice: DictationRunInfo | null;
	toggle(): void;
	dismissError(): void;
}

export function useDictation(opts: {
	rpc: RpcClient | null;
	sttSubmitTrigger: SttSubmitTrigger;
	/** stt.enabled daemon gate (TUI parity): false blocks starting a NEW
	 *  dictation; in-flight phases still settle/cancel normally. */
	enabled?: boolean;
	/** The composer editor. Dictation writes its text THROUGH this handle so the
	 *  preview and each committed segment share one region: a preview painted at
	 *  the caret while commits were appended to the draft's end scattered the
	 *  words of a continuous utterance. */
	editor?: {
		current: {
			readonly dom?: HTMLElement;
			focus?(): void;
			writeDictation(committed: string, hypothesis: string, restart: boolean): void;
			commitDictation(): void;
			cancelDictation(): void;
		} | null;
	};
	/** Transcript matched the submit trigger — auto-send path (sliced).
	 *  The draft itself is written through `editor`, never appended here: a
	 *  second writer is what scattered a continuous utterance. */
	onSubmit(text: string): void;
	/** Deterministic pipeline settings; absent = raw transcript lands as-is. */
	postprocess?: DictationPostSettings;
	/** LLM rewrite for the auto-Enhance stage (session-bound by the caller).
	 *  Absent or rejecting = the deterministic result stands. */
	enhanceFinal?: (text: string) => Promise<string>;
	/** Fires once per finished run (history recording hook). */
	onRunComplete?: (info: DictationRunInfo) => void;
}): DictationController {
	const { rpc } = opts;
	// Latest-ref: the toggle closure below starts the dictation once and its
	// callbacks must always read the caller's CURRENT callbacks and trigger
	// setting, without re-arming the session on every render.
	const optsRef = useRef(opts);
	useEffect(() => {
		optsRef.current = opts;
	});
	const [phase, setPhase] = useState<DictationPhase>("idle");
	// Mirror for handlers that must not depend on `phase` (unmount cleanup,
	// the toggle closure itself) — event-time state, not render-time.
	const phaseRef = useRef(phase);
	/** Live clock/level mirrors read by the strip's rAF loops (no re-render). */
	const secondsRef = useRef(0);
	const levelRef = useRef(0);
	useEffect(() => {
		phaseRef.current = phase;
	}, [phase]);
	const [error, setError] = useState<string | null>(null);
	const errorTimer = useRef<number | null>(null);
	const stopRef = useRef<(() => void) | null>(null);
	const [liveText, setLiveText] = useState("");
	const [lastRun, setLastRun] = useState<DictationRunInfo | null>(null);
	const [notice, setNotice] = useState<DictationRunInfo | null>(null);
	const noticeTimer = useRef<number | null>(null);
	// Bumped on every start and every discard: an async Enhance resolution
	// from a withdrawn run must never repaint a later draft.
	const runSeqRef = useRef(0);

	const showError = useCallback((message: string): void => {
		setError(message);
		if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
		errorTimer.current = window.setTimeout(() => setError(null), 4500);
	}, []);

	// After clicking the mic button to start or stop dictation, focus stays on
	// that <button> — pressing Enter to send the dictated sentence re-triggers
	// dictation instead. Return focus to the composer editor when the button
	// (or body) still holds focus, never stealing focus from another panel.
	const restoreComposerFocus = useCallback((): void => {
		if (typeof document === "undefined" || typeof window === "undefined") return;
		const active = document.activeElement;
		const isMicButton = active instanceof HTMLElement && active.matches(".gui-composer-ico[data-state]");
		const editor = optsRef.current.editor?.current;
		if (!editor) return;
		if (!isMicButton && active !== document.body && active !== null) return;
		window.requestAnimationFrame(() => {
			const current = optsRef.current.editor?.current;
			if (!current) return;
			if (current.focus) current.focus();
			else current.dom?.focus();
		});
	}, []);

	// Settle: drop the live handle and return to idle (idempotent — voice.ts
	// may report both onError and an error onState for the same failure).
	// The words stay: dictation wrote them into the draft, and both the finished
	// and the failed paths keep whatever was actually recognized.
	const settle = useCallback((): void => {
		stopRef.current = null;
		setLiveText("");
		setPhase("idle");
		restoreComposerFocus();
	}, [restoreComposerFocus]);

	// Discard: the user withdrew the utterance, so the draft must go back to
	// what it was before dictation wrote anything.
	const discard = useCallback((): void => {
		if (phaseRef.current !== "idle") sfxFor("dictation-stop");
		runSeqRef.current++;
		stopRef.current = null;
		optsRef.current.editor?.current?.cancelDictation();
		setLiveText("");
		setPhase("idle");
		restoreComposerFocus();
	}, [restoreComposerFocus]);

	const toggle = useCallback((): void => {
		// stt.enabled gate (TUI parity): a disabled setting never starts a
		// session — but an in-flight dictation may still be stopped/cancelled.
		if (optsRef.current.enabled === false && phaseRef.current === "idle") return;
		if (phaseRef.current === "recording") {
			// Mic press while recording = finish early and transcribe (voice.ts
			// keeps the buffer). Optimistically show the transcribing phase;
			// the onState callback confirms it when the recorder resolves.
			stopRef.current?.();
			setPhase("transcribing");
			return;
		}
		if (phaseRef.current === "transcribing") {
			// Mic pressed again while transcribing = withdraw this utterance.
			cancelActiveDictation();
			discard();
			return;
		}
		secondsRef.current = 0;
		levelRef.current = 0;
		setLiveText("");
		setNotice(null);
		const myRun = ++runSeqRef.current;
		// The anchored region this dictation owns: committed words plus the run
		// still being recognized. Kept here (not in the editor) because the editor
		// only needs "write this composed text", while the split between committed
		// and provisional is a transcription concept.
		const spoken: { committed: string; hypothesis: string } = { committed: "", hypothesis: "" };
		// One region, rewritten in place. `restart` is true only for the first
		// write of a dictation: later writes must keep the origin it frozen, or
		// the region would slide and a phrase could land inside other text.
		let started = false;
		const write = (): void => {
			optsRef.current.editor?.current?.writeDictation(spoken.committed, spoken.hypothesis, !started);
			started = true;
		};
		// The dictation's ending. `transcript` joins the finalized sentences and
		// replaces the whole dictation region, including the last live preview.
		// Output pipeline: deterministic cleanup → word replacements land
		// immediately; the optional auto-Enhance stage then repaints the same
		// region in place (phase stays "transcribing" until it settles, and a
		// discarded run's late resolution is dropped by the run sequence).
		const finish = (transcript: string, maySubmit: boolean): void => {
			const startedAt = performance.now();
			const rawText = transcript.trim();
			const settings = optsRef.current.postprocess;
			const processed = applyDictationPostprocess(rawText, {
				replacements: settings?.replacements ?? "",
				cleanup: settings?.cleanup ?? false,
			});
			const complete = (finalText: string, enhanced: boolean): void => {
				sfxFor("dictation-stop");
				if (finalText) {
					spoken.committed = finalText;
					spoken.hypothesis = "";
					write();
				}
				optsRef.current.editor?.current?.commitDictation();
				const info: DictationRunInfo = {
					rawText,
					finalText: spoken.committed.trim() || finalText,
					replacedCount: processed.replacedCount,
					cleaned: processed.cleaned,
					enhanced,
					processingMs: Math.max(0, Math.round(performance.now() - startedAt)),
					audioSeconds: secondsRef.current,
					modelKey: settings?.modelKey ?? "",
				};
				setLastRun(info);
				setNotice(info.finalText ? info : null);
				if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
				noticeTimer.current = window.setTimeout(() => setNotice(null), 1600);
				optsRef.current.onRunComplete?.(info);
				if (maySubmit) {
					const utterance = spoken.committed.trim() || finalText;
					const { submit, trimTrailing } = evaluateSubmitTrigger(utterance, optsRef.current.sttSubmitTrigger);
					if (submit && utterance) {
						optsRef.current.onSubmit(utterance.slice(0, utterance.length - trimTrailing));
					}
				}
				settle();
			};
			const enhanceFinal = optsRef.current.enhanceFinal;
			if (
				maySubmit &&
				settings?.autoEnhance &&
				enhanceFinal &&
				processed.text &&
				!shouldSkipEnhance(processed.text)
			) {
				if (processed.text) {
					spoken.committed = processed.text;
					spoken.hypothesis = "";
					setLiveText(processed.text);
				}
				setPhase("transcribing");
				void enhanceFinal(processed.text)
					.then(enhanced => {
						if (runSeqRef.current !== myRun) return;
						const out = enhanced?.trim() ? enhanced.trim() : processed.text;
						complete(out, out !== processed.text);
					})
					.catch(() => {
						if (runSeqRef.current === myRun) complete(processed.text, false);
					});
				return;
			}
			complete(processed.text, false);
		};
		const stop = startDictationOpts({
			rpc,
			deviceId: getVoiceInputDevice() ?? undefined,
			streaming: true,
			onPartial: text => {
				// Keep the composer draft clean while speaking: live captions
				// stay in the floating capsule and commit atomically at finish.
				spoken.hypothesis = text;
				setLiveText(`${spoken.committed}${spoken.hypothesis}`);
			},
			onSegment: text => {
				spoken.committed = `${spoken.committed}${text}`;
				spoken.hypothesis = "";
				setLiveText(spoken.committed);
			},
			onReview: transcript => {
				// Uncertain speaker match: keep it as a plain draft, no auto-send.
				finish(transcript, false);
			},
			onFinal: transcript => {
				// The whole utterance is what was spoken — not just this last
				// transcript — so the submit decision and the sent text both use it.
				finish(transcript, true);
			},
			onEmpty: settle,
			onError: message => {
				settle();
				showError(message);
			},
			onState: activity => {
				if (activity.phase === "recording") {
					setPhase("recording");
					secondsRef.current = activity.seconds;
					levelRef.current = activity.level;
				} else if (activity.phase === "transcribing") {
					setPhase("transcribing");
				} else if (activity.phase === "stopped") {
					// cancelActiveDictation() path (Esc / mic-during-transcribe / unmount).
					discard();
				} else if (activity.phase === "error") {
					settle();
					showError(activity.message);
				}
			},
		});
		stopRef.current = stop ?? null;
		if (stop) {
			setPhase("recording");
			sfxFor("dictation-start");
		}
	}, [rpc, settle, showError]);

	useEffect(() => {
		const dom = optsRef.current.editor?.current?.dom;
		if (!dom) return;
		return registerGlobalDictationTarget(dom, toggle, () => phaseRef.current !== "idle");
	}, [toggle, phase]);

	// Esc discards an in-flight dictation at ANY phase — the recording buffer
	// or the already-submitted transcribe RPC alike (capture phase, so the
	// composer behind never sees it).
	useEffect(() => {
		if (phase === "idle") return;
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			sfxFor("dictation-stop");
			cancelActiveDictation();
			runSeqRef.current++;
			stopRef.current = null;
			optsRef.current.editor?.current?.cancelDictation();
			setLiveText("");
			setPhase("idle");
			restoreComposerFocus();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [phase, restoreComposerFocus]);

	// Switching scenes unmounts the composer mid-dictation: drop the session
	// so a finished transcript can never land in a dead component's draft.
	// phaseRef guards against cancelling another composer's live session.
	useEffect(
		() => () => {
			runSeqRef.current++;
			if (phaseRef.current !== "idle") cancelActiveDictation();
			if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
			if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
		},
		[],
	);

	const dismissError = useCallback((): void => {
		if (errorTimer.current !== null) window.clearTimeout(errorTimer.current);
		setError(null);
	}, []);

	return { phase, secondsRef, levelRef, liveText, error, lastRun, notice, toggle, dismissError };
}

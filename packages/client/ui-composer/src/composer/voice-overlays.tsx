import { t, tLoose } from "@musepi/client-core";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { DictationRunNotice, VoiceStatusStrip } from "./action-buttons";
import type { DictationRunInfo } from "./use-dictation";

/** The voice surfaces both composer skins float inside the card.
 *
 * Dictation is input state, not scene state, so the live strip, the done
 * source line, the error row and the setup dialog render the same way in
 * the welcome card and in session. `showHint` is the one real difference:
 * only the in-session composer advertises the Esc-cancel affordance.
 */
export interface VoiceOverlaysProps {
	dictation: {
		phase: "idle" | "recording" | "transcribing";
		secondsRef?: RefObject<number>;
		levelRef?: RefObject<number>;
		liveText?: string;
		error: string | null;
		notice?: DictationRunInfo | null;
		lastRun?: DictationRunInfo | null;
	};
	/** Recognition model key shown in the strip's trailing meta slot. */
	modelKey?: string;
	/** The voice setup dialog's node, when the host mounts one. */
	dialog?: ReactNode;
	showHint?: boolean;
}

const EXIT_DURATION_MS = 160;

interface SurfaceSnapshot {
	phase: "idle" | "recording" | "transcribing";
	liveText?: string;
	notice?: DictationRunInfo | null;
	error: string | null;
}

export function VoiceOverlays({ dictation, modelKey, dialog, showHint = false }: VoiceOverlaysProps): ReactNode {
	const [copied, setCopied] = useState(false);
	const copyTimer = useRef<number | null>(null);
	const rawText = dictation.lastRun?.rawText ?? "";

	// Floating dock sits above the composer shell via absolute positioning,
	// so it must not wrap in HeightMorph (whose transient overflow:hidden
	// clips the capsule's soft outer shadow into a visible rectangular box).
	// Instead, keep the last active surface mounted for EXIT_DURATION_MS so
	// Esc-cancel and notice auto-dismiss slide/fade out cleanly instead of snapping.
	const hasSurface = dictation.phase !== "idle" || Boolean(dictation.notice) || Boolean(dictation.error);
	const [exiting, setExiting] = useState(false);
	const [snapshot, setSnapshot] = useState<SurfaceSnapshot | null>(null);
	const exitTimer = useRef<number | null>(null);

	useEffect(() => {
		if (hasSurface) {
			if (exitTimer.current !== null) {
				window.clearTimeout(exitTimer.current);
				exitTimer.current = null;
			}
			setExiting(false);
			setSnapshot({
				phase: dictation.phase,
				liveText: dictation.liveText,
				notice: dictation.notice,
				error: dictation.error,
			});
			return;
		}
		if (!snapshot) return;
		setExiting(true);
		if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
		exitTimer.current = window.setTimeout(() => {
			exitTimer.current = null;
			setExiting(false);
			setSnapshot(null);
		}, EXIT_DURATION_MS);
	}, [hasSurface, dictation.phase, dictation.liveText, dictation.notice, dictation.error]);

	useEffect(
		() => () => {
			if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
			if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
		},
		[],
	);

	const copyRaw = (): void => {
		if (!rawText) return;
		void navigator.clipboard
			?.writeText(rawText)
			.then(() => {
				setCopied(true);
				if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
				copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
			})
			.catch(() => {});
	};

	const active = hasSurface
		? {
				phase: dictation.phase,
				liveText: dictation.liveText,
				notice: dictation.notice,
				error: dictation.error,
			}
		: snapshot;

	return (
		<>
			{active && (
				<div
					className="gui-voice-dock"
					data-phase={active.phase}
					data-exiting={exiting ? "true" : undefined}
				>
					{active.phase !== "idle" ? (
						<VoiceStatusStrip
							phase={active.phase}
							secondsRef={dictation.secondsRef}
							levelRef={dictation.levelRef}
							liveText={active.liveText}
							meta={modelKey || null}
						/>
					) : active.notice ? (
						<DictationRunNotice info={active.notice} />
					) : null}
					{active.error && (
						<div className="gui-voice-error" role="status" aria-live="polite">
							<span className="gui-voice-error-dot" aria-hidden />
							<span className="min-w-0 flex-1">{active.error}</span>
							{rawText && (
								<button type="button" className="gui-voice-error-copy" onClick={copyRaw}>
									{copied ? tLoose("Copied") : tLoose("Copy raw text")}
								</button>
							)}
							{showHint && <span className="gui-voice-error-hint">{t("settings.voiceEscCancel")}</span>}
						</div>
					)}
				</div>
			)}
			{dialog}
		</>
	);
}

import { t, tLoose } from "@musepi/client-core";
import { HeightMorph } from "@musepi/client-ui-primitives";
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

export function VoiceOverlays({ dictation, modelKey, dialog, showHint = false }: VoiceOverlaysProps): ReactNode {
	const [copied, setCopied] = useState(false);
	const copyTimer = useRef<number | null>(null);
	const rawText = dictation.lastRun?.rawText ?? "";

	useEffect(
		() => () => {
			if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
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

	// The overlays region stays mounted inside HeightMorph so strip /
	// notice / error rows grow and shrink the composer with the shared
	// spring morph instead of snapping its height (the composer frame
	// itself has no height transition). fade stays off: the strip's own
	// TextMorph already carries the phase change.
	const morphKey = `${dictation.phase}|${dictation.error ? "error" : ""}|${dictation.notice ? "notice" : ""}`;
	return (
		<>
			<HeightMorph morphKey={morphKey} fade={false}>
				{dictation.phase !== "idle" ? (
					<VoiceStatusStrip
						phase={dictation.phase}
						secondsRef={dictation.secondsRef}
						levelRef={dictation.levelRef}
						meta={modelKey || null}
					/>
				) : dictation.notice ? (
					<DictationRunNotice info={dictation.notice} />
				) : null}
				{dictation.error && (
					<div className="gui-voice-error" role="status" aria-live="polite">
						<span className="gui-voice-error-dot" aria-hidden />
						<span className="min-w-0 flex-1">{dictation.error}</span>
						{rawText && (
							<button type="button" className="gui-voice-error-copy" onClick={copyRaw}>
								{copied ? tLoose("Copied") : tLoose("Copy raw text")}
							</button>
						)}
						{showHint && <span className="gui-voice-error-hint">{t("settings.voiceEscCancel")}</span>}
					</div>
				)}
			</HeightMorph>
			{dialog}
		</>
	);
}

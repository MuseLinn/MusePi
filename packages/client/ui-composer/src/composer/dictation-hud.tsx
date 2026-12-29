import { setLocale, t, tLoose } from "@musepi/client-core";
import { formatDictationRunMeta } from "@musepi/client-core/src/lib/dictation-postprocess";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import { DotLevelMeter } from "@musepi/client-ui-composer/src/composer/DotLevelMeter";
import { TextMorph } from "@musepi/client-ui-composer/src/composer/TextMorph";
import { VoiceOrb } from "@musepi/client-ui-composer/src/composer/VoiceOrb";
import { HeightMorph } from "@musepi/client-ui-primitives";
import { useEffect, useRef, useState } from "react";

export type DictationPhase = "hidden" | "recording" | "downloading" | "transcribing" | "inserting" | "done" | "error";

export interface DictationState {
	phase: DictationPhase;
	level?: number;
	seconds?: number;
	percent?: number;
	message?: string;
	partialText?: string;
	copy?: boolean;
	settings?: boolean;
	locale?: string;
	modelKey?: string;
	trigger?: "toggle" | "hold" | "doubleTap" | "holdOrDoubleTap";
	/** Pipeline source line for the done state (model · ms · effects). */
	meta?: {
		modelKey?: string;
		processingMs?: number;
		replacedCount?: number;
		cleaned?: boolean;
		enhanced?: boolean;
	};
}

interface HudBridge {
	onState(cb: (state: DictationState) => void): () => void;
	action(type: "cancel" | "copy" | "close" | "settings"): void;
}

const bridge = (window as unknown as { electronAPI?: { dictationHud?: HudBridge } }).electronAPI?.dictationHud;
const MESSAGES: Record<string, string> = {
	"globalDictation.tooShort": "settings.globalDictationTooShort",
	"globalDictation.empty": "settings.globalDictationEmpty",
	"globalDictation.pasteFailed": "settings.globalDictationPasteFailed",
	"globalDictation.copied": "settings.globalDictationCopied",
	"globalDictation.failed": "settings.globalDictationFailed",
	"globalDictation.micFailed": "settings.globalDictationMicFailed",
	"globalDictation.noDaemon": "settings.globalDictationNoDaemon",
	"globalDictation.shortcutUnavailable": "settings.globalDictationShortcutUnavailable",
	"globalDictation.disabled": "settings.globalDictationDisabled",
};

export function DictationHudView({ state }: { state: DictationState }): React.ReactNode {
	const visible = state.phase !== "hidden";
	const lastVisibleRef = useRef<DictationState>(state);
	if (visible) lastVisibleRef.current = state;
	const shown = visible ? state : lastVisibleRef.current;

	const message = shown.message ? t((MESSAGES[shown.message] ?? "settings.globalDictationFailed") as never) : "";
	const title =
		shown.phase === "recording"
			? t("settings.globalDictationListening")
			: shown.phase === "downloading"
				? t("settings.globalDictationDownloading", { percent: String(shown.percent ?? 0) })
				: shown.phase === "transcribing"
					? t("settings.globalDictationTranscribing")
					: shown.phase === "inserting"
						? t("settings.globalDictationInserting")
						: shown.phase === "done"
							? message || t("settings.globalDictationDone")
							: shown.phase === "error"
								? message || t("settings.globalDictationFailed")
								: "";
	const detail =
		shown.phase === "recording" && !shown.partialText
			? shown.trigger === "hold"
				? t("settings.globalDictationHoldHint")
				: t("settings.globalDictationListeningHint")
			: (shown.partialText ?? "");
	const metaLine =
		shown.phase === "done" && shown.meta ? formatDictationRunMeta(shown.meta, key => tLoose(key as never)) : "";
	const level = Math.min(1, Math.max(0, shown.level ?? 0));
	const showActions = shown.phase === "recording" || shown.phase === "error" || shown.phase === "done";
	const transcriptRef = useRef<HTMLSpanElement | null>(null);
	useEffect(() => {
		const el = transcriptRef.current;
		if (el && shown.partialText) el.scrollTop = el.scrollHeight;
	}, [shown.partialText]);
	return (
		<HeightMorph morphKey={shown.phase} className="hud" fade={false}>
			<div className="hud-inner" data-phase={shown.phase} data-visible={visible ? "true" : "false"}>
				<div className="hud-glyph">
					<VoiceOrb
						phase={shown.phase === "hidden" ? "idle" : shown.phase}
						level={level}
						size={40}
						paused={!visible}
						className="hud-orb"
					/>
				</div>
				<div className="hud-copy">
					<div className="hud-head">
						<TextMorph text={title} className="hud-title" />
						{shown.phase === "recording" && <span className="hud-time">{shown.seconds ?? 0}s</span>}
						{shown.modelKey && (shown.phase === "recording" || shown.phase === "transcribing") && (
							<span className="hud-model">{shown.modelKey}</span>
						)}
						{(shown.phase === "recording" || shown.phase === "transcribing" || shown.phase === "inserting") && (
							<div className="hud-meter">
								{shown.phase === "recording" ? (
									<DotLevelMeter level={level} small />
								) : (
									<span className="hud-spinner" aria-hidden="true" />
								)}
							</div>
						)}
					</div>
					{detail &&
						(shown.partialText ? (
							<span className="hud-sub hud-sub--transcript" role="text" ref={transcriptRef}>
								{detail}
							</span>
						) : (
							<TextMorph text={detail} className="hud-sub" stepMs={14} durationMs={180} />
						))}
					{metaLine && (
						<span className="hud-sub hud-meta" role="text">
							{metaLine}
						</span>
					)}
					{shown.phase === "downloading" && (
						<div className="hud-progress">
							<i style={{ width: `${shown.percent ?? 0}%` }} />
						</div>
					)}
				</div>
				{showActions && (
					<div className="hud-actions">
						{shown.phase === "recording" && (
							<button type="button" className="hud-btn" onClick={() => bridge?.action("cancel")}>
								{t("settings.globalDictationCancel")}
							</button>
						)}
						{shown.phase === "error" && shown.settings && (
							<button type="button" className="hud-btn" onClick={() => bridge?.action("settings")}>
								{t("settings.globalDictationOpenSettings")}
							</button>
						)}
						{shown.phase === "error" && shown.copy && (
							<button type="button" className="hud-btn hud-btn--primary" onClick={() => bridge?.action("copy")}>
								{t("settings.globalDictationCopy")}
							</button>
						)}
						{shown.phase !== "recording" && (
							<button type="button" className="hud-btn" onClick={() => bridge?.action("close")}>
								{t("settings.globalDictationClose")}
							</button>
						)}
					</div>
				)}
			</div>
		</HeightMorph>
	);
}

let subscribed = false;
export function Hud(): React.ReactNode {
	const [state, setState] = useState<DictationState>({ phase: "hidden" });
	if (bridge && !subscribed) {
		subscribed = true;
		bridge.onState(next => {
			if (next.locale) setLocale(next.locale);
			setState(next);
		});
	}
	// Rise/fall cues on phase entry, mirroring the in-composer strip sounds.
	// Best-effort in this no-focus window (autoplay failures are silent).
	const phase = state.phase;
	useEffect(() => {
		if (phase === "recording") sfxFor("dictation-start");
		else if (phase === "done") sfxFor("dictation-stop");
	}, [phase]);
	return <DictationHudView state={state} />;
}

import { setLocale, t, tLoose } from "@musepi/client-core";
import { formatDictationRunMeta } from "@musepi/client-core/src/lib/dictation-postprocess";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import { DotLevelMeter } from "@musepi/client-ui-composer/src/composer/DotLevelMeter";
import { TextMorph } from "@musepi/client-ui-composer/src/composer/TextMorph";
import { HeightMorph } from "@musepi/client-ui-primitives";
import {
	TriangleAlert as AlertIcon,
	Check as CheckIcon,
	Download as DownloadIcon,
	LoaderCircle,
	Mic as MicIcon,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { useEffect, useState } from "react";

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
const PHASE_ICON = {
	recording: MicIcon,
	downloading: DownloadIcon,
	transcribing: LoaderCircle,
	inserting: LoaderCircle,
	done: CheckIcon,
	error: AlertIcon,
	hidden: MicIcon,
} as const;

export function DictationHudView({ state }: { state: DictationState }): React.ReactNode {
	const message = state.message ? t((MESSAGES[state.message] ?? "settings.globalDictationFailed") as never) : "";
	const title =
		state.phase === "recording"
			? `${t("settings.globalDictationListening")} ${state.seconds ?? 0}s`
			: state.phase === "downloading"
				? t("settings.globalDictationDownloading", { percent: String(state.percent ?? 0) })
				: state.phase === "transcribing"
					? t("settings.globalDictationTranscribing")
					: state.phase === "inserting"
						? t("settings.globalDictationInserting")
						: state.phase === "done"
							? message || t("settings.globalDictationDone")
							: state.phase === "error"
								? message || t("settings.globalDictationFailed")
								: "";
	const detail =
		state.phase === "recording" && !state.partialText
			? t("settings.globalDictationListeningHint")
			: (state.partialText ?? "");
	const metaLine =
		state.phase === "done" && state.meta ? formatDictationRunMeta(state.meta, key => tLoose(key as never)) : "";
	const level = Math.min(1, Math.max(0, state.level ?? 0));
	const showActions = state.phase === "recording" || state.phase === "error" || state.phase === "done";
	return (
		<HeightMorph morphKey={state.phase} className="hud" fade={false}>
			<div className="hud-inner" data-phase={state.phase}>
				<div className="hud-glyph">
					{state.phase === "recording" ? (
						<DotLevelMeter level={level} small className="hud-dotlevel" />
					) : (
						<MorphIcon
							icon={PHASE_ICON[state.phase] ?? MicIcon}
							size={16}
							spring="snappy"
							className={`hud-icon${state.phase === "transcribing" || state.phase === "inserting" ? " hud-icon--spin" : ""}`}
						/>
					)}
				</div>
				<div className="hud-copy">
					<TextMorph text={title} className="hud-title" />
					{detail &&
						(state.partialText ? (
							<span className="hud-sub hud-sub--transcript" role="text">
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
					{state.phase === "downloading" && (
						<div className="hud-progress">
							<i style={{ width: `${state.percent ?? 0}%` }} />
						</div>
					)}
				</div>
				{showActions && (
					<div className="hud-actions">
						{state.phase === "recording" && (
							<button type="button" className="hud-btn" onClick={() => bridge?.action("cancel")}>
								{t("settings.globalDictationCancel")}
							</button>
						)}
						{state.phase === "error" && state.settings && (
							<button type="button" className="hud-btn" onClick={() => bridge?.action("settings")}>
								{t("settings.globalDictationOpenSettings")}
							</button>
						)}
						{state.phase === "error" && state.copy && (
							<button type="button" className="hud-btn hud-btn--primary" onClick={() => bridge?.action("copy")}>
								{t("settings.globalDictationCopy")}
							</button>
						)}
						{state.phase !== "recording" && (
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

/**
 * Floating live voice call overlay anchored above the composer (Workbench + Bot).
 *
 * Mirrors the two-layer Talker + Executor mental model: users see a live
 * top-fading transcript and compact audio status right above the composer
 * while the main conversation keeps streaming tool calls and artifacts.
 */
import { t } from "@musepi/client-core/src/i18n/index.js";
import type { VoiceCallPhase, VoiceCallStateSnapshot } from "@musepi/pi-wire";
import {
	ChevronDown as ChevronDownData,
	ChevronUp as ChevronUpData,
	Mic as MicData,
	MicOff as MicOffData,
	Volume2 as Volume2Data,
	VolumeX as VolumeXData,
} from "lucide";
import { SlidersHorizontal, X } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useRef } from "react";

export interface VoiceCallPanelProps {
	call: VoiceCallStateSnapshot;
	collapsed: boolean;
	onToggleCollapse(): void;
	onToggleMute(): void;
	onToggleSpeakerMute(): void;
	onOpenSettings?(): void;
	onEnd(): void;
}

function phaseLabel(phase: VoiceCallPhase): string {
	switch (phase) {
		case "connecting":
			return t("voiceCall.connecting");
		case "thinking":
			return t("voiceCall.thinking");
		case "working":
			return t("voiceCall.working");
		case "speaking":
			return t("voiceCall.speaking");
		case "muted":
			return t("voiceCall.muted");
		case "error":
			return t("voiceCall.error");
		default:
			return t("voiceCall.listening");
	}
}

export function VoiceCallPanel({
	call,
	collapsed,
	onToggleCollapse,
	onToggleMute,
	onToggleSpeakerMute,
	onOpenSettings,
	onEnd,
}: VoiceCallPanelProps): ReactNode {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const lineCount = call.lines.length;
	const lastText = call.lines.at(-1)?.text ?? "";

	useEffect(() => {
		if (collapsed) return;
		const el = scrollRef.current;
		if (el && (lineCount > 0 || lastText)) {
			el.scrollTop = el.scrollHeight;
		}
	}, [collapsed, lineCount, lastText]);

	const statusText = phaseLabel(call.phase);
	const isActiveWave = call.phase === "listening" || call.phase === "speaking" || call.phase === "working";

	return (
		<section
			className={`gui-vcall-panel${collapsed ? " gui-vcall-panel--collapsed" : ""}`}
			data-phase={call.phase}
			data-mode={call.mode}
			data-surface={call.surface}
			role="status"
			aria-live="polite"
			aria-label={call.title}
		>
			<header className="gui-vcall-head">
				<span className={`gui-vcall-dots${isActiveWave ? " is-live" : ""}`} aria-hidden="true">
					<i />
					<i />
					<i />
				</span>
				<span className="gui-vcall-title">{call.title}</span>
				{call.mode === "realtime" ? <span className="gui-vcall-badge">{t("voiceCall.realtimeBadge")}</span> : null}
				<span className="gui-vcall-status">{statusText}</span>
				<div className="gui-vcall-actions">
					<button
						type="button"
						className={`gui-vcall-btn${call.muted ? " is-muted" : ""}`}
						onClick={onToggleMute}
						aria-pressed={call.muted}
						title={call.muted ? t("voiceCall.unmuteMic") : t("voiceCall.muteMic")}
						aria-label={call.muted ? t("voiceCall.unmuteMic") : t("voiceCall.muteMic")}
					>
						<MorphIcon icon={call.muted ? MicOffData : MicData} size={14} spring="snappy" reducedMotion="user" />
					</button>
					<button
						type="button"
						className={`gui-vcall-btn${call.speakerMuted ? " is-muted" : ""}`}
						onClick={onToggleSpeakerMute}
						aria-pressed={call.speakerMuted}
						title={call.speakerMuted ? t("voiceCall.unmuteSpeaker") : t("voiceCall.muteSpeaker")}
						aria-label={call.speakerMuted ? t("voiceCall.unmuteSpeaker") : t("voiceCall.muteSpeaker")}
					>
						<MorphIcon
							icon={call.speakerMuted ? VolumeXData : Volume2Data}
							size={14}
							spring="snappy"
							reducedMotion="user"
						/>
					</button>
					{onOpenSettings ? (
						<button
							type="button"
							className="gui-vcall-btn"
							onClick={onOpenSettings}
							title={t("settings.voice")}
							aria-label={t("settings.voice")}
						>
							<SlidersHorizontal size={13} aria-hidden />
						</button>
					) : null}
					<button
						type="button"
						className="gui-vcall-btn"
						onClick={onToggleCollapse}
						aria-expanded={!collapsed}
						title={collapsed ? t("voiceCall.expand") : t("voiceCall.collapse")}
						aria-label={collapsed ? t("voiceCall.expand") : t("voiceCall.collapse")}
					>
						<MorphIcon
							icon={collapsed ? ChevronUpData : ChevronDownData}
							size={14}
							spring="snappy"
							reducedMotion="user"
						/>
					</button>
					<button
						type="button"
						className="gui-vcall-end"
						onClick={onEnd}
						title={t("voiceCall.endCall")}
						aria-label={t("voiceCall.endCall")}
					>
						<X size={14} aria-hidden />
					</button>
				</div>
			</header>
			<div className={`gui-vcall-body-wrap${collapsed ? " is-collapsed" : ""}`} aria-hidden={collapsed}>
				<div className="gui-vcall-body-inner">
					<div className="gui-vcall-transcript" ref={scrollRef}>
						{call.lines.length === 0 ? (
							<p className="gui-vcall-empty">{t("voiceCall.emptyTranscript")}</p>
						) : (
							call.lines.map(line => (
								<p
									key={line.id}
									className={`gui-vcall-line gui-vcall-line--${line.role}${line.final ? "" : " is-streaming"}`}
								>
									{line.text}
								</p>
							))
						)}
					</div>
					{call.phase === "working" ? (
						<div className="gui-vcall-delegation">
							<span className="gui-vcall-wave" aria-hidden="true">
								<i />
								<i />
								<i />
								<i />
							</span>
							<span>{call.activeDelegationText || t("voiceCall.delegating")}</span>
						</div>
					) : call.error ? (
						<div className="gui-vcall-error">{call.error}</div>
					) : null}
				</div>
			</div>
		</section>
	);
}

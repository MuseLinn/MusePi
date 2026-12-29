import { playRipple, tLoose } from "@musepi/client-core";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { formatDictationRunMeta } from "@musepi/client-core/src/lib/dictation-postprocess";
import { Icon } from "@musepi/client-ui-primitives";
import { Check as CheckIconData, WandSparkles as WandSparklesIconData } from "lucide";
import { AudioLines, ListPlus, SendHorizontal, Square, WandSparkles } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { DotLevelMeter } from "./DotLevelMeter";
import { TextMorph } from "./TextMorph";
import type { DictationRunInfo } from "./use-dictation";
import { VoiceOrb } from "./VoiceOrb";

/** Prompt-enhancement lifecycle (aicss AI Agent Input parity). */
export type EnhanceState = "idle" | "enhancing" | "enhanced";

/** Prompt-enhancement pill (aicss AI Agent Input parity): rewrites the
 *  draft via the session's model; the "enhanced" state decays back to
 *  idle once the user edits the prompt. */
export function EnhanceButton({ state, onToggle }: { state: EnhanceState; onToggle(): void }): ReactNode {
	return (
		<button
			type="button"
			className={`gui-composer-pill${state === "enhanced" ? " gui-composer-pill--done" : ""}`}
			onClick={onToggle}
		>
			{state === "enhancing" ? (
				<WandSparkles size={11} className="gui-spin" />
			) : (
				<MorphIcon
					icon={state === "enhanced" ? CheckIconData : WandSparklesIconData}
					size={11}
					spring="snappy"
					className="gui-composer-morph"
				/>
			)}
			<span>
				{state === "enhancing"
					? t("transcript.enhancing")
					: state === "enhanced"
						? t("settings.enhanced")
						: t("settings.enhance")}
			</span>
		</button>
	);
}

/** Voice input toggle (startDictation from ../lib/voice).
 *
 *  Motion-only, and the motion is a STATE, not a loop: the icon tints while
 *  recording and turns into a spinner while transcribing — it never pulses.
 *  A control that breathes forever competes with the level meter beside it and
 *  makes a resting composer feel busy.
 *
 *  The clock, the level and the phase all live in {@link VoiceStatusStrip}:
 *  the same act read in one place. An earlier pass moved the clock and the
 *  meter INTO this button as an expanding capsule; that was reverted by
 *  direction, and the reference clients agree — KiroCrew keeps a plain icon
 *  while its status bar carries the meter, and OpenMausBot's mic is a single
 *  pulsing-while-recording button with no counters at all. */
export function VoiceButton({
	state,
	disabled,
	onToggle,
}: {
	state: "idle" | "recording" | "transcribing";
	/** stt.enabled gate (TUI parity): renders inert while speech input is off. */
	disabled?: boolean;
	onToggle(): void;
}): ReactNode {
	const label =
		state === "recording"
			? t("settings.voiceRecordingStop")
			: state === "transcribing"
				? t("settings.voiceTranscribing")
				: t("settings.voiceInput");
	return (
		<button
			type="button"
			className={`gui-composer-ico${state !== "idle" ? " gui-composer-ico--dictating" : ""}`}
			onClick={onToggle}
			disabled={disabled}
			title={label}
			aria-label={label}
			data-state={state}
		>
			{state === "recording" || state === "transcribing" ? (
				<VoiceOrb phase={state} size={20} className="gui-voice-btn-orb" />
			) : (
				<Icon name="mic" className="h-3.5 w-3.5" />
			)}
		</button>
	);
}

/** Voice conversation toggle (bot lane): the filled waveform circle the
 *  reference clients put beside the mic — on, dictation sends each utterance
 *  and replies are read aloud; off, the composer is plain text again. It is a
 *  mode, not a moment, so it tints and stays tinted rather than flashing. */
export function VoiceModeButton({ on, onToggle }: { on: boolean; onToggle(): void }): ReactNode {
	const label = t("agents.voiceMode");
	return (
		<button
			type="button"
			className={`gui-composer-ico${on ? " gui-composer-ico--voice-on" : ""}`}
			onClick={onToggle}
			aria-pressed={on}
			title={label}
			aria-label={label}
			data-voice-mode={on ? "on" : undefined}
		>
			<AudioLines size={15} aria-hidden />
		</button>
	);
}

/** Voice-call strip (bot lane): the live call state above the composer —
 *  animated bars while listening, a speaking label while the reply plays,
 *  and the one-tap end. Without it, an open call reads as dictation quietly
 *  typing into the session. */
export function VoiceCallBar({ state, onEnd }: { state: "listening" | "speaking"; onEnd(): void }): ReactNode {
	return (
		<div className="gui-voice-call-bar" data-state={state} role="status">
			<span className="gui-voice-call-bars" aria-hidden="true">
				<i />
				<i />
				<i />
				<i />
			</span>
			<span className="gui-voice-call-label">
				{state === "listening" ? t("agents.voiceCallListening") : t("agents.voiceCallSpeaking")}
			</span>
			<button type="button" className="gui-btn gui-btn--sm gui-voice-call-end" onClick={onEnd}>
				{t("agents.voiceCallEnd")}
			</button>
		</div>
	);
}

/** In-input dictation strip.
 *
 *  One neutral band across the composer, sharing its visual language with
 *  the global dictation HUD (a dot-matrix level meter, a morphing phase
 *  word, a tabular clock) instead of the old danger-tinted wash +
 *  horizontal meter: capture state is carried by the dots themselves, so
 *  there is exactly one level drawing. The band is the single place the
 *  act is described, so the mic button stays a plain state icon (see
 *  {@link VoiceButton}).
 *
 *  Earlier passes drew the phase twice (a second pulsing mic orb with two
 *  RMS rings beside a 13-bar RMS wave) and then moved the clock and meter
 *  into the button as a capsule — both reverted by direction. This keeps
 *  the strip as the one home, with the dot meter as the one level read.
 *  Level and clock arrive as refs read by rAF loops, so ~12 audio ticks
 *  a second never re-render the composer tree.
 *
 *  Transcribing keeps the band (the request is still in flight and Esc
 *  still cancels) but swaps the meter for a spinner: nothing is being
 *  captured any more, and a moving level would claim otherwise. A
 *  trailing meta slot names the recognition model while the act runs. */
export function VoiceStatusStrip({
	phase,
	seconds = 0,
	level = 0,
	secondsRef,
	levelRef,
	liveText,
	meta,
}: {
	phase: "recording" | "transcribing";
	seconds?: number;
	/** Mic RMS in [0, 1] for surfaces without a live ref (tests, previews). */
	level?: number;
	/** Live clock/level refs (the real composer path): read by rAF loops
	 *  that write DOM directly, so per-tick audio events never re-render
	 *  the composer tree. */
	secondsRef?: RefObject<number>;
	levelRef?: RefObject<number>;
	/** Live partial transcript rendered inside the floating capsule. */
	liveText?: string;
	/** Recognition model label shown trailing the phase (source line). */
	meta?: string | null;
}): ReactNode {
	const recording = phase === "recording";
	const secondsSpanRef = useRef<HTMLSpanElement | null>(null);
	const textScrollRef = useRef<HTMLDivElement | null>(null);
	const trimmedLive = liveText?.trim() ?? "";

	// Seconds text via rAF + ref (only the changed integer writes move).
	useEffect(() => {
		if (!secondsRef || !recording) return;
		let raf = 0;
		let shown = -1;
		const loop = (): void => {
			const current = Math.floor(secondsRef.current ?? 0);
			if (current !== shown && secondsSpanRef.current) {
				shown = current;
				secondsSpanRef.current.textContent = `${current}s`;
			}
			raf = requestAnimationFrame(loop);
		};
		raf = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(raf);
	}, [secondsRef, recording]);

	useEffect(() => {
		const el = textScrollRef.current;
		if (el && trimmedLive) el.scrollTop = el.scrollHeight;
	}, [trimmedLive]);

	return (
		<div
			className={`gui-voice-strip${recording ? "" : " gui-voice-strip--transcribing"}${trimmedLive ? " gui-voice-strip--has-text" : ""}`}
			data-phase={phase}
			role="status"
			aria-live="polite"
		>
			<VoiceOrb phase={phase} level={level} levelRef={levelRef} size={44} className="gui-voice-strip-orb" />
			<div className="gui-voice-strip-body">
				<div className="gui-voice-strip-head">
					<TextMorph
						text={recording ? t("settings.voiceListening") : t("settings.voiceTranscribing")}
						className="gui-voice-strip-label"
					/>
					{recording &&
						(secondsRef ? (
							<span className="gui-voice-strip-time" ref={secondsSpanRef}>
								{Math.floor(secondsRef.current ?? 0)}s
							</span>
						) : (
							<span className="gui-voice-strip-time">{seconds}s</span>
						))}
					{meta && <span className="gui-voice-strip-meta">{meta}</span>}
					<div className="gui-voice-strip-meter">
						{recording ? (
							<DotLevelMeter level={level} levelRef={levelRef} small />
						) : (
							<span className="gui-voice-spinner" aria-hidden />
						)}
					</div>
				</div>
				<div
					className={`gui-voice-strip-text${trimmedLive ? "" : " gui-voice-strip-text--empty"}`}
					ref={textScrollRef}
				>
					{trimmedLive || (recording ? t("settings.voiceInputTestDescription") : t("settings.voiceTranscribing"))}
				</div>
			</div>
			<span className="gui-voice-strip-hint">
				<kbd>{t("settings.voiceEscKey")}</kbd>
				<span>{t("settings.cancel")}</span>
			</span>
		</div>
	);
}

/** Transient done-state line: what the pipeline did to the finished run
 *  (`balanced · 180 ms · Cleaned · 2 replacements applied`). Rendered for
 *  a few seconds after commit, then unmounted by the hook's notice timer. */
export function DictationRunNotice({ info }: { info: DictationRunInfo }): ReactNode {
	const meta = formatDictationRunMeta(info, key => tLoose(key as never));
	if (!meta) return null;
	return (
		<div className="gui-voice-strip gui-voice-strip--done" role="status" aria-live="polite">
			<MorphIcon icon={CheckIconData} size={13} spring="snappy" className="gui-voice-done-icon" />
			<span className="gui-voice-strip-meta gui-voice-strip-meta--done">{meta}</span>
		</div>
	);
}

/** Stop the current turn (session.abort). */
export function StopButton({ onPress }: { onPress(): void }): ReactNode {
	return (
		<button
			type="button"
			className="gui-composer-ico"
			onClick={onPress}
			title={t("composer.stopCurrentTurn")}
			aria-label={t("composer.stopCurrentTurn")}
		>
			<Square size={11} />
		</button>
	);
}

/** Retry the last failed turn (TUI /retry parity). */
export function RetryButton({ busy, none, onPress }: { busy: boolean; none: boolean; onPress(): void }): ReactNode {
	return (
		<button
			type="button"
			className={`gui-composer-ico${none ? " gui-composer-ico--danger" : ""}`}
			onClick={onPress}
			disabled={busy}
			title={none ? t("composer.nothingRetry") : t("composer.retryLastTurn")}
			aria-label={t("composer.retryLastTurn")}
		>
			<Icon name="arrow-go-back" className="h-3.5 w-3.5" />
		</button>
	);
}

/** Send button (working → steer semantics in the title/label). */
export function SendButton({
	canSend,
	busy,
	working,
	onPress,
}: {
	canSend: boolean;
	busy: boolean;
	working: boolean;
	onPress(): void;
}): ReactNode {
	return (
		<button
			type="button"
			className="gui-composer-send"
			onClick={
				canSend && !busy
					? event => {
							playRipple(event.currentTarget, { durationMs: 360 });
							onPress();
						}
					: undefined
			}
			disabled={!canSend || busy}
			title={working ? t("general.steerMessage") : t("settings.sendMessage")}
			aria-label={working ? t("general.steerMessage") : t("settings.sendMessage")}
		>
			<SendHorizontal size={14} />
		</button>
	);
}

/** Opencode opendesign's 5×5 dot-matrix "cross expand" glyph (peer-client parity).
 *  Self-contained inline SVG with SMIL opacity animation — no dangerouslySetInnerHTML.
 *  Uses currentColor so it adapts to the button's accent tint. */
function MatrixLoader({ className }: { className?: string }): ReactNode {
	return (
		<svg className={className} viewBox="0 0 92 92" width="18" height="18" aria-hidden="true" focusable="false">
			<defs>
				<filter id="od-matrix-bloom" x="-100%" y="-100%" width="300%" height="300%">
					<feComponentTransfer in="SourceGraphic" result="bright">
						<feFuncR type="linear" slope={3.9} intercept={-3.51} />
						<feFuncG type="linear" slope={3.9} intercept={-3.51} />
						<feFuncB type="linear" slope={3.9} intercept={-3.51} />
					</feComponentTransfer>
					<feGaussianBlur in="bright" stdDeviation={9.5} result="bloomSmall" />
					<feGaussianBlur in="bright" stdDeviation={19} result="bloomLarge" />
					<feMerge result="bloomMerge">
						<feMergeNode in="bloomLarge" />
						<feMergeNode in="bloomSmall" />
					</feMerge>
					<feBlend in="SourceGraphic" in2="bloomMerge" mode="screen" />
				</filter>
			</defs>
			{/* Off-cell placeholders (invisible, occupy space for consistent layout) */}
			<g opacity="0">
				{[0, 1, 2, 3, 4].map(ri =>
					[0, 1, 2, 3, 4].map(ci => (
						<circle key={`off-${ri}-${ci}`} cx={8 + ci * 19} cy={8 + ri * 19} r={8} fill="currentColor" />
					)),
				)}
			</g>
			{/* Animated on-cells: Manhattan-distance bloom from center (2,2) */}
			<g filter="url(#od-matrix-bloom)">
				{[0, 1, 2, 3, 4].map(ri =>
					[0, 1, 2, 3, 4].map(ci => {
						const d = Math.abs(ri - 2) + Math.abs(ci - 2);
						// Corner cells (d=4) are always off; center (d=0) always on.
						// The SMIL values mirror opendesign's 24-stop cycle.
						const hide = d === 4;
						const alwaysOn = d === 0;
						if (hide)
							return (
								<circle
									key={`on-${ri}-${ci}`}
									cx={8 + ci * 19}
									cy={8 + ri * 19}
									r={8}
									fill="currentColor"
									opacity={0}
								/>
							);
						if (alwaysOn)
							return (
								<circle key={`on-${ri}-${ci}`} cx={8 + ci * 19} cy={8 + ri * 19} r={8} fill="currentColor" />
							);
						return (
							<circle key={`on-${ri}-${ci}`} cx={8 + ci * 19} cy={8 + ri * 19} r={8} fill="currentColor">
								<animate
									attributeName="opacity"
									values="0.15;1;0.15"
									dur="1.333s"
									begin={`${d * 220}ms`}
									repeatCount="indefinite"
								/>
							</circle>
						);
					}),
				)}
			</g>
		</svg>
	);
}

/** 四合一 send control:
 *  - working → live agent state pill (dot-matrix bloom + morphing label
 *    "工作中" ↔ "停止"), plus Queue button beside it when the draft has content.
 *  - idle + empty + `onToggleVoiceMode` → live voice conversation button
 *    (replaces the dead disabled Send button in the primary slot).
 *  - idle + content (or no voice handler) → standard Send button. */
export function SendOrStopButton({
	canSend,
	busy,
	working,
	hasContent,
	voiceMode,
	onToggleVoiceMode,
	onPress,
	onStop,
	onQueue,
}: {
	canSend: boolean;
	busy: boolean;
	working: boolean;
	/** Whether the draft holds anything to send. */
	hasContent: boolean;
	/** Whether live voice conversation is currently active. */
	voiceMode?: boolean;
	/** Toggles live voice conversation when the draft is empty. */
	onToggleVoiceMode?(): void;
	onPress(): void;
	onStop(): void;
	/** Queue the draft for after the current turn. */
	onQueue?(): void;
}): ReactNode {
	// Hover/focus drives the label morph (工作中 ↔ 停止) so the swap reads as
	// a rolling text transition instead of a hard visibility toggle.
	const [interacting, setInteracting] = useState(false);
	if (!working) {
		if (!hasContent && onToggleVoiceMode) {
			const label = t("agents.voiceMode");
			return (
				<button
					type="button"
					className={`gui-composer-send gui-composer-send--voice${voiceMode ? " gui-composer-send--voice-on" : ""}`}
					onClick={onToggleVoiceMode}
					aria-pressed={voiceMode === true}
					data-voice-mode={voiceMode ? "on" : undefined}
					title={label}
					aria-label={label}
				>
					<AudioLines size={15} aria-hidden />
				</button>
			);
		}
		return (
			<button
				type="button"
				className="gui-composer-send"
				onClick={canSend && !busy ? onPress : undefined}
				disabled={!canSend || busy}
				title={t("settings.sendMessage")}
				aria-label={t("settings.sendMessage")}
			>
				<SendHorizontal size={14} />
			</button>
		);
	}
	return (
		<>
			{onQueue && hasContent && (
				<button
					type="button"
					className="gui-composer-queue"
					onClick={onQueue}
					title={t("composer.queueForNextTurn")}
					aria-label={t("composer.queueForNextTurn")}
				>
					<ListPlus size={14} />
				</button>
			)}
			<button
				type="button"
				className="gui-composer-send gui-composer-send--working"
				onClick={onStop}
				onMouseEnter={() => setInteracting(true)}
				onMouseLeave={() => setInteracting(false)}
				onFocus={() => setInteracting(true)}
				onBlur={() => setInteracting(false)}
				title={t("composer.stopCurrentTurn")}
				aria-label={t("composer.stopCurrentTurn")}
			>
				<span className="gui-send-work">
					<MatrixLoader className="gui-send-matrix" />
					<span className="gui-send-labels">
						{/* Invisible widest label reserves constant pill width across the
						 * morph (工作中 is longer than 停止), so the button never
						 * nudges the composer on hover. */}
						<span aria-hidden className="gui-send-label gui-send-label--sizer">
							{t("composer.workingActive")}
						</span>
						<TextMorph
							text={interacting ? t("composer.stopTurn") : t("composer.workingActive")}
							className="gui-send-morph"
						/>
					</span>
				</span>
			</button>
		</>
	);
}

/** Focus mode toggle (⌘⇧E): the composer fills the surface. */
export function FocusButton({ focused, onPress }: { focused: boolean; onPress(): void }): ReactNode {
	return (
		<button
			type="button"
			className={`gui-composer-ico${focused ? " gui-composer-ico--active" : ""}`}
			onClick={onPress}
			title={t("general.focusMode")}
			aria-label={t("general.focusMode")}
			aria-pressed={focused}
		>
			<Icon name="expand-up-down" className="h-3.5 w-3.5" />
		</button>
	);
}

import { t } from "@musepi/client-core";
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useId, useRef, useState } from "react";
import { THINKING_LEVELS, thinkingLabel } from "./thinking-selector-shared";
import {
	computeThinkingEnergy,
	THINKING_STAR_PARTICLES,
	type ThinkingBrandTone,
} from "./thinking-tone";

/**
 * Pointer and key math for the GUI's ladders — this thinking ladder and the
 * settings detent ladder (`./LadderSlider.tsx`), which imports it. One
 * implementation, so the two never drift into different drag feels. (The
 * desktop app's former copy of this file is deleted; the package is the
 * single home.)
 *
 * The pointer writes a FRACTIONAL rung position: the thumb stays glued to the
 * pointer instead of hopping between detents, which is what made the old drag
 * read as a sequence of jumps. Detents are magnetic, not binding — `target` is
 * the nearest reachable rung and follows the pointer while the readout and
 * `aria-valuenow`/`aria-valuetext` report it, and the thumb only settles onto it
 * when the gesture ends (the CSS eases `left`, so the release snaps; reduced
 * motion lands at once). Nothing is written during the gesture: `onSettle`
 * fires once on release, or once per discrete key step.
 */
export interface SliderDragOptions {
	/** Highest rung index: the measured travel span covers rungs 0..last. */
	last: number;
	/** Committed rung — where the thumb rests between gestures. */
	value: number;
	/** Rounded index → the rung a release may land on (a model ceiling, an
	 *  unreachable detent). Identity with clamping when every rung is legal. */
	reachable?(index: number): number;
	/** One call per gesture: the rung a release or a key step landed on. */
	onSettle(index: number): void;
	disabled?: boolean;
}

export interface SliderDrag {
	/** Callback ref for the element whose border box spans the travel. */
	setRail(node: HTMLElement | null): void;
	/** Fractional rung the thumb is drawn at. */
	position: number;
	/** Rung a release would land on right now. */
	target: number;
	dragging: boolean;
	handlers: {
		onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
		onPointerMove(event: ReactPointerEvent<HTMLElement>): void;
		onPointerUp(event: ReactPointerEvent<HTMLElement>): void;
		onPointerCancel(): void;
		onLostPointerCapture(): void;
	};
	/** Discrete move (arrow keys): settles exactly like a release. */
	step(index: number): void;
}

export function useSliderDrag({ last, value, reachable, onSettle, disabled = false }: SliderDragOptions): SliderDrag {
	const rail = useRef<HTMLElement | null>(null);
	const dragRef = useRef<{ pointerId: number } | null>(null);
	const rawRef = useRef<number | null>(null);
	// The fractional pointer position while a gesture is live; `null` when the
	// pointer does not own the thumb.
	const [drag, setDrag] = useState<number | null>(null);

	const settle = (index: number): number => {
		const rounded = Math.round(index);
		return reachable ? reachable(rounded) : Math.min(Math.max(rounded, 0), last);
	};

	/** Pointer x → fractional rung, or null while the rail has no laid-out
	 *  width (the first frame, a hidden panel). The rail's rect is exactly the
	 *  travel span, because CSS insets it by the knob radius. */
	const positionAt = (clientX: number): number | null => {
		const rect = rail.current?.getBoundingClientRect();
		if (!rect || rect.width <= 0) return null;
		return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * last;
	};

	const drop = (index: number | null): void => {
		if (!dragRef.current) return;
		dragRef.current = null;
		rawRef.current = null;
		setDrag(null);
		// A cancelled gesture writes nothing; an ended one settles on its rung and
		// the committed prop — updated optimistically by the owner in the same
		// batch — becomes the thumb's target, so the CSS transition eases it there.
		if (index != null) onSettle(settle(index));
	};

	const step = (index: number): void => {
		onSettle(settle(index));
	};

	// The pointer owns the thumb for the whole gesture: the rendered position is
	// the raw pointer position from the first frame, so a press between detents
	// never jumps the thumb to a detent and back. The readout and ARIA follow the
	// magnetic target instead, and a release under the pointer's last position
	// lands on the detent it resolves to — so a click without travel still picks
	// the rung under the cursor.
	const position = drag ?? value;
	const target = drag == null ? value : settle(drag);

	return {
		setRail: useCallback((node: HTMLElement | null) => {
			rail.current = node;
		}, []),
		position,
		target,
		dragging: drag !== null,
		handlers: {
			onPointerDown: event => {
				if (disabled || event.button !== 0) return;
				const raw = positionAt(event.clientX);
				if (raw == null) return;
				event.preventDefault();
				try {
					event.currentTarget.setPointerCapture?.(event.pointerId);
				} catch {
					/* capture is best-effort; the release still settles */
				}
				dragRef.current = { pointerId: event.pointerId };
				rawRef.current = raw;
				setDrag(raw);
				event.currentTarget.focus();
			},
			onPointerMove: event => {
				const state = dragRef.current;
				if (!state || state.pointerId !== event.pointerId) return;
				const raw = positionAt(event.clientX);
				if (raw == null) return;
				rawRef.current = raw;
				setDrag(raw);
			},
			onPointerUp: event => {
				const state = dragRef.current;
				if (!state || state.pointerId !== event.pointerId) return;
				drop(positionAt(event.clientX) ?? rawRef.current);
			},
			// A cancelled drag never commits: dropping the draft lets the
			// committed value drive the thumb again. `lostpointercapture` also
			// fires after a normal release, where no drag is left to cancel.
			onPointerCancel: () => drop(null),
			onLostPointerCapture: () => drop(null),
		},
		step,
	};
}

/**
 * The track both ladders draw: the hit pill, the inset groove with its
 * hairline, the fill that ends under the knob, one detent per rung and the
 * knob itself.
 *
 * It is the family's only track markup — the thinking ladder and the settings
 * detent ladder differ in their head (a label and a readout on one line, or
 * the value over the track) and in what a rung means, never in how the track
 * looks or how the pointer moves. `--gui-slider-p` is the fractional position
 * and `--gui-slider-dot-p` a rung's position; both are read by CSS, so a
 * pointer move re-renders nothing but the style attribute.
 *
 * There is deliberately no caption row beneath the track. Every rung names
 * itself twice instead: its dot carries the label as `title`, and the dot's
 * padded hover band (CSS `::after`, wider than the 4px ink) makes that title
 * reachable — a `pointer-events: none` dot could never be a hover target. The
 * track's own `aria-valuetext` names the rung a release would land on, and
 * arrow keys step through the same rungs, so assistive tech hears every level
 * without a caption strip. A press that starts on a dot still belongs to the
 * track: the handler sits on the track and the event bubbles.
 *
 * The key handler gates on `disabled` alone, deliberately. A ladder whose
 * model caps some rungs still has reachable rungs (`off`, `auto`, everything
 * at or below the ceiling), so refusing keys whenever any rung is capped would
 * make the whole control keyboard-dead on exactly the models that need the
 * cap explained. The cap is enforced where it belongs instead — `step()` and
 * the release path both go through the caller's `reachable`, so a key that
 * asks for a capped rung settles on the ceiling. Both paths, one rule.
 */
export interface SliderTrackProps {
	slider: SliderDrag;
	/** Highest rung index. */
	last: number;
	/** One label per rung, in track order. */
	labels: readonly string[];
	/** One flag per rung: visible but unreachable. */
	capped?: readonly boolean[];
	/** Rungs a PageUp/PageDown jumps; omit when the ladder has no page step. */
	pageStep?: number;
	disabled?: boolean;
	ariaLabel?: string;
	/** The rung a release would land on, named for the screen reader. */
	valueText: string;
	/** Id of a note the control explains itself with — the thinking ladder's
	 *  ceiling note, so the cap is part of the slider's accessible description
	 *  and not only a paragraph that happens to sit under it. */
	describedBy?: string;
	/** Optional GPU energy intensity (0..1) for the thinking ladder track. */
	energy?: number;
}

export function SliderTrack({
	slider,
	last,
	labels,
	capped,
	pageStep,
	disabled = false,
	ariaLabel,
	valueText,
	describedBy,
	energy,
}: SliderTrackProps): ReactNode {
	const showEnergy = typeof energy === "number";
	const clampedEnergy = showEnergy ? Math.max(0, Math.min(1, energy)) : 0;
	const visibleStars = showEnergy ? Math.round(clampedEnergy * THINKING_STAR_PARTICLES.length) : 0;
	return (
		<div
			className="gui-slider-track"
			role="slider"
			tabIndex={disabled ? -1 : 0}
			aria-label={ariaLabel}
			aria-disabled={disabled || undefined}
			aria-describedby={describedBy}
			aria-valuemin={0}
			aria-valuemax={last}
			aria-valuenow={slider.target}
			aria-valuetext={valueText}
			data-dragging={slider.dragging ? "" : undefined}
			data-disabled={disabled ? "true" : undefined}
			data-energy-on={showEnergy && clampedEnergy > 0.02 ? "1" : "0"}
			style={
				{
					"--gui-slider-p": slider.position / last,
					...(showEnergy ? { "--gui-slider-energy": clampedEnergy } : {}),
				} as CSSProperties
			}
			{...slider.handlers}
			onKeyDown={event => {
				if (disabled) return;
				let next: number | null = null;
				switch (event.key) {
					case "ArrowLeft":
					case "ArrowDown":
						next = slider.target - 1;
						break;
					case "ArrowRight":
					case "ArrowUp":
						next = slider.target + 1;
						break;
					case "Home":
						next = 0;
						break;
					case "End":
						next = last;
						break;
					case "PageUp":
						if (pageStep) next = slider.target + pageStep;
						break;
					case "PageDown":
						if (pageStep) next = slider.target - pageStep;
						break;
					default:
						break;
				}
				if (next == null) return;
				event.preventDefault();
				slider.step(next);
			}}
		>
			<span className="gui-slider-groove" aria-hidden="true" />
			<span ref={slider.setRail} className="gui-slider-rail" aria-hidden="true" />
			<span className="gui-slider-fill" aria-hidden="true" />
			{showEnergy ? (
				<>
					<span className="gui-slider-energy" aria-hidden="true">
						<span className="gui-slider-sweep" />
					</span>
					<span className="gui-slider-stars" aria-hidden="true">
						{THINKING_STAR_PARTICLES.map((star, idx) =>
							idx < visibleStars ? (
								<span
									key={star.id}
									className="gui-slider-star"
									style={
										{
											top: `${star.topPct}%`,
											animationDuration: `${star.durationSec}s`,
											animationDelay: `${star.delaySec}s`,
											"--gui-star-scale": star.scale,
										} as CSSProperties
									}
								/>
							) : null,
						)}
					</span>
				</>
			) : null}
			{labels.map((label, index) => (
				<span
					key={`${index}:${label}`}
					className={`gui-slider-dot${index <= slider.target ? " gui-slider-dot--on" : ""}`}
					data-capped={capped?.[index] ? "" : undefined}
					style={{ "--gui-slider-dot-p": index / last } as CSSProperties}
					title={label}
					aria-hidden="true"
				/>
			))}
			<span className="gui-slider-knob" aria-hidden="true" />
		</div>
	);
}

/**
 * Thinking-effort ladder slider.
 *
 * One discrete track over the current model's REAL efforts plus `auto` (and
 * `off` when the model has a ladder to turn off). The knob tracks the pointer
 * continuously and snaps to the nearest reachable rung on release; only the
 * release writes — a slider that committed every pointer tick would send one
 * RPC per pixel and race its own optimistic state.
 *
 * The control is ONE inline row: the section label and the current level share
 * a single line (the resolved `Auto · <level>` replaces the plain level while
 * the auto rung is selected), and the track below carries no caption strip —
 * rung names live on each dot's `title` and in `aria-valuetext`.
 *
 * `ceiling` is the model's top supported rung: rungs above it stay visible as
 * hollow dots, and neither the draft nor the commit can land on them, so the
 * model's limit is readable instead of silently missing.
 */

interface LadderRung {
	/** Wire level; null is `off`. */
	level: string | null;
	label: string;
	/** Above the model's ceiling — visible, unreachable. */
	capped: boolean;
	/** The `auto` rung (classified per turn by the daemon). */
	auto: boolean;
}

function ladderRungs(
	efforts: readonly string[],
	ceiling: string | null | undefined,
	labelFor: (level: string | null) => string,
	options: { offLabel?: string; showAuto?: boolean } = {},
): LadderRung[] {
	const ceilingIndex = ceiling ? efforts.indexOf(ceiling) : -1;
	const cappedFrom = ceilingIndex === -1 ? efforts.length : ceilingIndex + 1;
	const rungs: LadderRung[] = [{ level: null, label: options.offLabel ?? labelFor(null), capped: false, auto: false }];
	efforts.forEach((level, index) => {
		rungs.push({
			level,
			label: labelFor(level),
			capped: index >= cappedFrom,
			auto: false,
		});
	});
	if (options.showAuto !== false) {
		rungs.push({ level: "auto", label: t("transcript.thinkingAuto"), capped: false, auto: true });
	}
	return rungs;
}

/** Index of `value` on the rung list; an unknown level falls back to `off`. */
function ladderIndex(rungs: readonly LadderRung[], value: string | null | undefined): number {
	if (value == null) return 0;
	const index = rungs.findIndex(rung => rung.level === value);
	return index === -1 ? 0 : index;
}

/** Nearest reachable rung at or below `index` — moving right into a capped
 *  rung settles on the ceiling, moving left is untouched. `auto` is always
 *  reachable and sits past every effort, so it is never clamped. */
function clampLadderIndex(rungs: readonly LadderRung[], index: number): number {
	const bounded = Math.min(Math.max(Math.round(index), 0), rungs.length - 1);
	if (!rungs[bounded]?.capped) return bounded;
	let settled = bounded;
	while (settled > 0 && rungs[settled]?.capped) settled -= 1;
	return settled;
}

/** A configured level folded onto the model's real ladder. An unsupported
 *  rung settles on the nearest supported one below it (never above the
 *  model's ceiling); with no ladder at all the level is off. */
export function clampLadderValue(
	efforts: readonly string[],
	ceiling: string | null | undefined,
	value: string | null | undefined,
): string | null {
	if (value == null) return null;
	if (value === "auto") return "auto";
	if (efforts.length === 0) return null;
	const ceilingIndex = ceiling ? efforts.indexOf(ceiling) : -1;
	const allowed = ceilingIndex === -1 ? efforts : efforts.slice(0, ceilingIndex + 1);
	if (allowed.includes(value)) return value;
	const order = THINKING_LEVELS.indexOf(value as (typeof THINKING_LEVELS)[number]);
	let settled = allowed[0] ?? null;
	for (const level of allowed) {
		if (order === -1 || THINKING_LEVELS.indexOf(level as (typeof THINKING_LEVELS)[number]) <= order) settled = level;
	}
	return settled;
}

interface LadderSliderProps {
	/** The current model's supported efforts, lowest first. Empty means the
	 *  model has no thinking ladder. */
	efforts: readonly string[];
	/** Configured state: an effort, `auto`, or null for off. */
	value: string | null | undefined;
	/** Effort `auto` resolved to for the current turn — the secondary readout. */
	resolved?: string | null;
	/** Model's top supported rung. */
	ceiling?: string | null;
	disabled?: boolean;
	/** Hide the built-in head row (label + readout). For hosts that already
	 *  render their own single label/value row above the slider (the bot
	 *  manage pane), so the level is named once, not twice. */
	hideHead?: boolean;
	/** Label for the null rung; defaults to the built-in "off" copy. Local
	 *  engines use it for their own default-model value instead. */
	offLabel?: string;
	/** Whether the built-in per-turn `auto` rung is part of the ladder.
	 *  Local engines expose only the effort values their CLI names. */
	showAuto?: boolean;
	/** Optional provider-family tint for the energy layer on the thinking ladder. */
	brandTone?: ThinkingBrandTone;
	onCommit(level: string | null): void;
}

export function LadderSlider({
	efforts,
	value,
	resolved = null,
	ceiling = null,
	disabled = false,
	hideHead = false,
	offLabel,
	showAuto = true,
	brandTone = "default",
	onCommit,
}: LadderSliderProps): ReactNode {
	const rungs = ladderRungs(efforts, ceiling, thinkingLabel, { offLabel, showAuto });
	const last = Math.max(1, rungs.length - 1);
	const committed = ladderIndex(rungs, value);
	// Rungs above the model's ceiling are visible but unreachable: a gesture that
	// passes over them reports the ceiling instead, never a capped rung.
	const clampIndex = (index: number): number => clampLadderIndex(rungs, index);
	const commit = (index: number): void => {
		const next = rungs[index]?.level ?? null;
		if (next !== (value ?? null)) onCommit(next);
	};
	const slider = useSliderDrag({ last, value: committed, reachable: clampIndex, onSettle: commit, disabled });
	// Declared before the empty-ladder return so the hook order cannot depend on
	// the model's ladder.
	const noteId = useId();
	// A ladder with no efforts has no track; the note takes the place of the
	// control rather than sitting under a dead slider.
	if (efforts.length === 0) {
		return (
			<div className="gui-slider">
				<div className="gui-slider-head">
					<span className="gui-slider-label">{t("general.agentInfoThinking")}</span>
				</div>
				<p className="gui-agent-info-note">{t("general.agentInfoThinkingUnsupported")}</p>
			</div>
		);
	}

	const rung = rungs[slider.target] ?? rungs[0]!;
	// One readout, named once: while the auto rung is selected the resolved
	// effort replaces the bare `Auto`, so the visible value and the screen
	// reader's `aria-valuetext` are the same string.
	const readout = rung.auto && resolved ? `${t("transcript.thinkingAuto")} · ${thinkingLabel(resolved)}` : rung.label;
	// The ceiling note explains why some rungs are hollow; pointing the slider's
	// description at it keeps the cap inside the control's accessible name and
	// description instead of leaving it as a paragraph a screen reader may skip.
	const ceilingNote = rungs.some(item => item.capped) && ceiling;
	const energy = computeThinkingEnergy(slider.position, last);

	return (
		<div
			className="gui-slider gui-slider--thinking"
			data-brand-tone={brandTone}
			data-disabled={disabled ? "true" : undefined}
		>
			{hideHead ? null : (
				<div className="gui-slider-head">
					<span className="gui-slider-label">{t("general.agentInfoThinking")}</span>
					<span key={readout} className="gui-slider-value gui-slider-value--animated">
						{readout}
					</span>
				</div>
			)}
			<SliderTrack
				slider={slider}
				last={last}
				labels={rungs.map(item => item.label)}
				capped={rungs.map(item => item.capped)}
				disabled={disabled}
				ariaLabel={t("general.agentInfoThinking")}
				valueText={readout}
				describedBy={ceilingNote ? noteId : undefined}
				energy={energy}
			/>
			{ceilingNote ? (
				<p className="gui-agent-info-note" id={noteId}>
					{`${t("transcript.thinkingCappedModel")} · ${t("transcript.modelCap")} ${thinkingLabel(ceiling)}`}
				</p>
			) : null}
		</div>
	);
}

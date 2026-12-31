/**
 * CompanionCapsule — single source of truth for the desktop capsule styles.
 *
 * Exports:
 * - `CompanionCapsule`: the shared resting pill (settings preview + pet window).
 * - `CompanionCapsuleWindow`: the interactive floating pet-window wrapper with
 *   spring width morph, hide button, badge, and pointer/context handlers.
 * - Pure helpers for capsule style matching, expansion state, hitbox unions,
 *   window focus tracking, and display-name precedence.
 *
 * Styling lives in `apps/desktop/src/styles/gui-pet.css` (`.gui-pet-capsule`),
 * shared by the settings page and the pet window. Theme variables are the
 * document's own tokens; the pet window re-points `--pet-capsule-*` so the
 * pill reads light/near-white on light desktops and ink-glass on dark ones.
 */

import { t } from "@musepi/client-core";
import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import {
	BUILTIN_AORA_ART_ID,
	BUILTIN_VECTOR_ART_ID,
	type CompanionArtDescriptor,
	companionCapsuleName,
	type CompanionCapsuleStyle,
	type CompanionInteraction,
	type CompanionSessionCard,
	type CompanionState,
	type SpriteMood,
} from "@musepi/client-core/src/lib/companion";
import type { CompanionAccessory } from "@musepi/client-core/src/lib/companion-decor";
import { useMorphWidth } from "@musepi/client-core/src/lib/scene-morph";
import {
	type CSSProperties,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { CompanionArt, type CompanionFinish } from "./CompanionArt";

export type CompanionCapsuleKind = "pure" | "muse";

/** Avatar diameters inside the pill (px). Mirrored by the CSS custom property
 *  the wrapper publishes so layout and hitbox stay one measurement. */
export const COMPANION_CAPSULE_AVATAR: Record<CompanionCapsuleKind, number> = {
	pure: 34,
	muse: 38,
};

/** The capsular style of a stored preference; `classic` has no capsule. */
export function companionCapsuleKindOf(
	style: CompanionCapsuleStyle | string | null | undefined,
): CompanionCapsuleKind | null {
	return style === "pure" || style === "muse" ? style : null;
}

export interface CompanionCapsuleInteraction {
	/** Cursor inside the reported interactive rect (main-process hover push). */
	hovering: boolean;
	/** Cursor within the proximity halo (or the quick bar is held open). */
	near: boolean;
	/** Composer field is open — the window holds keyboard focus for typing. */
	composerOpen: boolean;
	/** The pet window itself currently holds focus. */
	windowFocused: boolean;
	/** A drag gesture is active. */
	dragging: boolean;
}

/**
 * Whether the capsule shows its controls (hide button, quick bar, badge).
 * At rest the pill shows only the companion face (+ name for Muse); any
 * hover / focus / interaction expands, and losing all of them returns the
 * rest pill. `near` is the proximity halo so the quick bar is reachable
 * before the cursor lands on the pill (the classic bar behaves the same).
 */
export function companionCapsuleExpanded(state: CompanionCapsuleInteraction): boolean {
	return state.hovering || state.near || state.composerOpen || state.windowFocused || state.dragging;
}

export interface CompanionCapsuleRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Union of client rects (rounded) for the hitbox report. The pet window is
 * transparent: only the returned union may receive pointer events, so an
 * empty list means "nothing interactive" and a single pill rect means the
 * click-through area is exactly that pill.
 */
export function unionCompanionCapsuleRects(
	rects: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>,
): CompanionCapsuleRect | null {
	let left = Infinity;
	let top = Infinity;
	let right = -Infinity;
	let bottom = -Infinity;
	for (const rect of rects) {
		const width = rect.right - rect.left;
		const height = rect.bottom - rect.top;
		if (!(width > 0) || !(height > 0)) continue;
		left = Math.min(left, rect.left);
		top = Math.min(top, rect.top);
		right = Math.max(right, rect.right);
		bottom = Math.max(bottom, rect.bottom);
	}
	if (!Number.isFinite(left) || !Number.isFinite(top) || !(right > left) || !(bottom > top)) return null;
	return {
		x: Math.round(left),
		y: Math.round(top),
		width: Math.round(right - left),
		height: Math.round(bottom - top),
	};
}

/**
 * Tracks whether the pet window itself holds focus. Focus is an expanded
 * state for capsule styles (keyboard users can reach the controls without a
 * hovering mouse); blur returns the resting pill. The real window is created
 * non-focusable and only opts in while the composer is open, so focus mostly
 * coincides with composing, but the rule stays honest for every arrival.
 */
export function useCompanionWindowFocus(): boolean {
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		const onFocus = (): void => setFocused(true);
		const onBlur = (): void => setFocused(false);
		window.addEventListener("focus", onFocus);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("blur", onBlur);
		};
	}, []);
	return focused;
}

/** Display name of the selected companion preset (fallback for the capsule). */
export function companionPresetDisplayName(art: CompanionArtDescriptor): string | null {
	if (art.kind === "petdex") return art.pkg.displayName?.trim() || null;
	if (art.id === BUILTIN_AORA_ART_ID) return t("settings.aoraPet");
	if (art.id === BUILTIN_VECTOR_ART_ID || art.id === "musepi") return t("settings.builtinPet");
	return null;
}

export interface CompanionCapsuleNameInput {
	/** Bot pushed by the main window as the companion's current association. */
	pushedBotName?: string | null;
	/** Bot on the latest notification bubble. */
	bubbleBotName?: string | null;
	/** Bot on the pending approval. */
	approvalBotName?: string | null;
	/** Session cards pushed for the bubbles window (working cards first). */
	sessions?: readonly CompanionSessionCard[] | null;
	/** Selected companion preset's display name. */
	presetName?: string | null;
	/** Localized "Companion" word. */
	genericName: string;
}

/**
 * Muse capsule name precedence: the associated bot (pushed selected-bot
 * identity, then any bot on the session cards / bubble / approval), then the
 * selected companion preset, then the generic localized "Companion". Blank
 * or whitespace names never win.
 */
export function companionCapsuleDisplayName(input: CompanionCapsuleNameInput): string {
	const clean = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
	const candidates: Array<string | null | undefined> = [
		input.pushedBotName,
		input.bubbleBotName,
		input.approvalBotName,
	];
	for (const card of input.sessions ?? []) candidates.push(card.bot?.name);
	for (const candidate of candidates) {
		const name = clean(candidate);
		if (name) return name;
	}
	return companionCapsuleName(null, input.presetName, input.genericName);
}

export function CompanionCapsule({
	kind,
	art,
	name,
	mood = "rest",
	state,
	interaction,
	hovering,
	dragging,
	sleeping,
	frozen,
	dictating,
	disconnected,
	hostSignals,
	gloss,
	finish,
	accessory,
	body,
	bead,
	beadSize,
	className,
	style,
	children,
}: {
	kind: CompanionCapsuleKind;
	art: CompanionArtDescriptor;
	/** Display name for the Muse style (already resolved + trimmed). */
	name?: string;
	mood?: SpriteMood;
	/** Session state (31-state axis), forwarded so multi-state SVG packages
	 *  (`svgset`) pick the same working/waiting/failed face as the main pet. */
	state?: CompanionState | null;
	interaction?: CompanionInteraction | null;
	hovering?: boolean;
	dragging?: boolean;
	sleeping?: boolean;
	frozen?: boolean;
	dictating?: boolean;
	disconnected?: boolean;
	hostSignals?: AgentSignals | null;
	gloss?: boolean;
	finish?: CompanionFinish;
	accessory?: CompanionAccessory;
	body?: string;
	bead?: boolean;
	beadSize?: number;
	className?: string;
	style?: CSSProperties;
	/** Expanded-state chrome (the hide button) rendered inside the same pill. */
	children?: ReactNode;
}): ReactNode {
	const avatar = COMPANION_CAPSULE_AVATAR[kind];
	return (
		<div
			className={`gui-pet-capsule gui-pet-capsule--${kind}${className ? ` ${className}` : ""}`}
			data-capsule-style={kind}
			data-has-action={children ? "" : undefined}
			style={{ "--gui-pet-capsule-avatar": `${avatar}px`, ...style } as CSSProperties}
		>
			<span className="gui-pet-capsule__avatar" aria-hidden="true">
				<CompanionArt
					art={art}
					mood={mood}
					state={state}
					interaction={interaction}
					hovering={hovering}
					dragging={dragging}
					sleeping={sleeping}
					frozen={frozen}
					dictating={dictating}
					disconnected={disconnected}
					hostSignals={hostSignals}
					tier="micro"
					size={avatar}
					scale={avatar / 100}
					gloss={gloss}
					finish={finish}
					accessory={accessory}
					body={body}
					bead={bead}
					beadSize={beadSize}
				/>
			</span>
			{kind === "muse" ? (
				<span className="gui-pet-capsule__name" data-capsule-name title={name}>
					{name}
				</span>
			) : null}
			{children}
		</div>
	);
}

interface CompanionCapsuleBadge {
	count: number;
	mode: "expanded" | "stacked" | "hidden";
	title: string;
	onAdvance(): void;
}

export interface CompanionCapsuleWindowProps {
	kind: CompanionCapsuleKind;
	art: CompanionArtDescriptor;
	name: string;
	expanded: boolean;
	hideLabel: string;
	onHide(): void;
	mood?: SpriteMood;
	/** Session state forwarded to the avatar so multi-state SVG packages switch
	 *  faces inside the capsule as well. */
	state?: CompanionState | null;
	interaction?: CompanionInteraction | null;
	hovering?: boolean;
	dragging?: boolean;
	sleeping?: boolean;
	frozen?: boolean;
	dictating?: boolean;
	disconnected?: boolean;
	hostSignals?: AgentSignals | null;
	gloss?: boolean;
	accessory?: CompanionAccessory;
	body?: string;
	bead?: boolean;
	beadSize?: number;
	badge?: CompanionCapsuleBadge | null;
	onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
	onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void;
	onPointerUp(event: ReactPointerEvent<HTMLDivElement>): void;
	onPointerCancel(event: ReactPointerEvent<HTMLDivElement>): void;
	onLostPointerCapture(event: ReactPointerEvent<HTMLDivElement>): void;
	onContextMenu(event: ReactMouseEvent<HTMLDivElement>): void;
}

/**
 * The pet window's interactive capsule. At rest: the shared pill only.
 * Expanded: the same pill grows a circular hide button inside its trailing
 * edge, the badge rides the top-right corner, and the quick bar (rendered by
 * the caller in the same stage) unfolds below.
 */
export function CompanionCapsuleWindow({
	kind,
	art,
	name,
	expanded,
	hideLabel,
	onHide,
	mood = "rest",
	state,
	interaction,
	hovering,
	dragging,
	sleeping,
	frozen,
	dictating,
	disconnected,
	hostSignals,
	gloss,
	accessory,
	body,
	bead,
	beadSize,
	badge,
	onPointerDown,
	onPointerMove,
	onPointerUp,
	onPointerCancel,
	onLostPointerCapture,
	onContextMenu,
}: CompanionCapsuleWindowProps): ReactNode {
	const capsuleRef = useRef<HTMLDivElement>(null);
	useMorphWidth(capsuleRef, `${kind}:${expanded ? "expanded" : "rest"}:${name}`, { maxWidth: 340 });
	return (
		<div
			ref={capsuleRef}
			className={`pet-window__capsule${expanded ? " pet-window__capsule--expanded" : ""}`}
			data-pet-capsule-state={expanded ? "expanded" : "rest"}
			data-pet-capsule-kind={kind}
		>
			{expanded && badge && badge.count > 0 && (
				<button
					type="button"
					className={`pet-window__badge pet-window__badge--${badge.mode}`}
					aria-label={badge.title}
					title={badge.title}
					onClick={badge.onAdvance}
				>
					{badge.mode === "hidden" ? (badge.count > 99 ? "99+" : badge.count) : "⌃"}
				</button>
			)}
			<div
				className="pet-window__capsule-pill"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerCancel}
				onLostPointerCapture={onLostPointerCapture}
				onContextMenu={onContextMenu}
			>
				<CompanionCapsule
					kind={kind}
					art={art}
					name={name}
					mood={mood}
					state={state}
					interaction={interaction}
					hovering={hovering}
					dragging={dragging}
					sleeping={sleeping}
					frozen={frozen}
					dictating={dictating}
					disconnected={disconnected}
					hostSignals={hostSignals}
					gloss={gloss}
					body={body}
					bead={bead}
					beadSize={beadSize}
					accessory={accessory}
				>
					{expanded ? (
						<button
							type="button"
							className="pet-window__capsule-hide"
							data-capsule-hide
							aria-label={hideLabel}
							title={hideLabel}
							onPointerDown={event => event.stopPropagation()}
							onClick={event => {
								event.stopPropagation();
								onHide();
							}}
						>
							<svg viewBox="0 0 12 12" aria-hidden="true">
								<path d="M3.1 3.1 8.9 8.9M8.9 3.1 3.1 8.9" />
							</svg>
						</button>
					) : null}
				</CompanionCapsule>
			</div>
		</div>
	);
}

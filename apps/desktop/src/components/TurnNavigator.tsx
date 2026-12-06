import { nearBottomTolerancePx, type TurnIndexItem, t } from "@musepi/client-core";
import { ArrowUp as ArrowUpIconData, LoaderCircle as LoaderCircleIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PacMan } from "../vendor/pac-man";

/** Chat-mode source: one record per turn from the daemon index, plus the
 *  paging state for history the index does not cover yet. */
export interface TurnNavigatorDataSource {
	turns: readonly TurnIndexItem[];
	/** Daemon still has history older than the index — the load control pages it. */
	hasMoreAbove: boolean;
	/** A page is in flight; the control owns its own pending state. */
	loadingOlder: boolean;
	onRequestOlder?: () => void;
}

export type TurnNavigatorSide = "right" | "left";
export type TurnNavigatorStyle = "burger" | "pacman";

/** Client-local preference, versioned like the shortcut registry
 *  (`musepi.shortcut-bindings.v1`). The pre-rename `omp-collab-turnrail-*`
 *  scalars are read once, folded in, and removed. */
export const TURN_NAV_KEY = "musepi.turn-navigator.v1";
export const TURN_NAV_CHANGED_EVENT = "musepi-turn-navigator-changed";
const LEGACY_SIDE_KEY = "omp-collab-turnrail-side";
const LEGACY_STYLE_KEY = "omp-collab-turnrail-style";

interface TurnNavigatorPref {
	side: TurnNavigatorSide;
	style: TurnNavigatorStyle;
}

const DEFAULT_PREF: TurnNavigatorPref = { side: "right", style: "burger" };

function normalizeSide(value: unknown): TurnNavigatorSide | null {
	return value === "left" || value === "right" ? value : null;
}

function normalizeStyle(value: unknown): TurnNavigatorStyle | null {
	return value === "burger" || value === "pacman" ? value : null;
}

/** Fold the old scalar keys into the versioned one and drop them. */
function migrateLegacyPref(): TurnNavigatorPref | null {
	try {
		const side = normalizeSide(localStorage.getItem(LEGACY_SIDE_KEY));
		const style = normalizeStyle(localStorage.getItem(LEGACY_STYLE_KEY));
		if (side === null && style === null) return null;
		const pref: TurnNavigatorPref = { side: side ?? DEFAULT_PREF.side, style: style ?? DEFAULT_PREF.style };
		localStorage.setItem(TURN_NAV_KEY, JSON.stringify(pref));
		localStorage.removeItem(LEGACY_SIDE_KEY);
		localStorage.removeItem(LEGACY_STYLE_KEY);
		return pref;
	} catch {
		return null;
	}
}

/** Read the preference; corrupt or absent state falls back to the migrated
 *  legacy values, then to the defaults. */
export function readTurnNavPref(): TurnNavigatorPref {
	try {
		const raw = localStorage.getItem(TURN_NAV_KEY);
		if (raw !== null) {
			const parsed: unknown = JSON.parse(raw);
			if (parsed !== null && typeof parsed === "object") {
				const record = parsed as Record<string, unknown>;
				return {
					side: normalizeSide(record.side) ?? DEFAULT_PREF.side,
					style: normalizeStyle(record.style) ?? DEFAULT_PREF.style,
				};
			}
		}
	} catch {
		// corrupt JSON: fall through to the legacy migration / defaults
	}
	return migrateLegacyPref() ?? DEFAULT_PREF;
}

/** Merge one field into the preference and persist it. */
export function writeTurnNavPref(patch: Partial<TurnNavigatorPref>): TurnNavigatorPref {
	const next = { ...readTurnNavPref(), ...patch };
	try {
		localStorage.setItem(TURN_NAV_KEY, JSON.stringify(next));
	} catch {
		// storage unavailable — the session keeps the in-memory choice
	}
	return next;
}

/** Fixed pitch between marks. The pac-man glyph needs a taller slot. */
const PITCH_BURGER = 10;
const PITCH_PACMAN = 12;
/** Padding above the first mark and below the last. */
const INSET_PX = 6;
/** Rows rendered beyond the viewport so marks slide in under the fade. */
const OVERSCAN = 4;
/** Fade band reserved at a scrollable end. */
const FADE_PX = 24;
const MAX_FRAME_PX = 420;
/** Reading line from the scrollport's top, capped for tall viewports. */
const READING_LINE_MAX_PX = 96;
/** Proximity wave: the previewed mark stretches, neighbours taper. */
const FALLOFF = [1, 0.6, 0.35, 0.15] as const;
const MARK_BASE_PX = 10;
const MARK_ACTIVE_PX = 14;
const MARK_FOCUS_PX = 20;
const MARK_FOCUS_PACMAN_PX = 16;

interface NavigatorTurn {
	summary: string;
	kind: "user" | "advisor";
	/** Chat mode: stable entry id the jump dispatcher resolves. */
	entryId?: string;
	/** Canvas mode: node id the caller selects. */
	id?: string;
}

function reducedMotion(): boolean {
	return (
		document.documentElement.classList.contains("gui-motion-off") ||
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
	);
}

/**
 * Which turn is under the reading line, computed WITHOUT the DOM.
 *
 * Written when the transcript was virtualized: the row that starts a turn was
 * frequently unmounted, so `querySelectorAll` described whichever rows happened to
 * be mounted and the highlight drifted on a short upscroll.
 *
 * The transcript now mounts a contiguous window, so the DOM is the better authority
 * wherever a marker was seen — this is the fallback for when none was. The turn
 * index carries each turn's absolute entry offset (`startIdx`), and the scroll
 * fraction maps onto that range, which holds while the document height and the turn
 * span agree.
 */
function activeTurnByOffset(root: HTMLElement, turns: readonly TurnIndexItem[], count: number): number | null {
	if (turns.length === 0 || count <= 0) return null;
	const scrollable = root.scrollHeight - root.clientHeight;
	if (scrollable <= 0) return turns.length - 1;
	// Reading line, not the pane top: it is where the reader's eye sits.
	const line = Math.min(READING_LINE_MAX_PX, root.clientHeight * 0.2);
	const fraction = Math.min(1, Math.max(0, (root.scrollTop + line) / scrollable));
	// Entry offsets are on the same axis as the scroll fraction because the
	// document height is the sum of the rows the offsets enumerate.
	const maxIdx = turns[turns.length - 1]?.startIdx ?? 0;
	const targetIdx = fraction * maxIdx;
	let found = 0;
	for (let i = 0; i < turns.length; i++) {
		if ((turns[i]?.startIdx ?? 0) <= targetIdx) found = i;
		else break;
	}
	return found;
}

/**
 * Transcript turn navigator: one fixed-pitch mark per turn inside a scrollable
 * frame. Hover or focus previews the turn's prompt in a non-interactive
 * tooltip; click navigates. The active mark centres itself only while the
 * pointer is outside the frame, so the rail never moves under the hand.
 *
 * The active turn follows reading, not the first row that happens to sit at the
 * top: near the bottom it is the latest turn, otherwise the last turn whose
 * start row is above a reading line (`min(96px, 20% of the scrollport)`).
 * Canvas mode supplies its own active node instead.
 */
export function TurnNavigator({
	rootRef,
	nodeTurns,
	activeTurnIndex,
	onSelectNode,
	turnsData,
	onJumpToTurn,
}: {
	rootRef: RefObject<HTMLDivElement | null>;
	/** Canvas mode: the transcript scroller is not mounted there, so the marks
	 *  ARE the active-path user messages and clicks hand the node to the caller. */
	nodeTurns?: readonly { id: string; summary: string }[];
	/** Index into nodeTurns of the turn the active leaf belongs to. */
	activeTurnIndex?: number | null;
	onSelectNode?(nodeId: string): void;
	/** Chat mode: the turn index and the daemon paging state. */
	turnsData?: TurnNavigatorDataSource;
	/** Chat mode: the clicked turn's entry id — the caller pages history in and
	 *  dispatches the jump, so an unloaded row is still reachable. */
	onJumpToTurn?(entryId: string): void;
}): ReactNode {
	const [initialPref] = useState<TurnNavigatorPref>(readTurnNavPref);
	const [side, setSide] = useState<TurnNavigatorSide>(initialPref.side);
	const [style, setStyle] = useState<TurnNavigatorStyle>(initialPref.style);
	const [preview, setPreview] = useState<number | null>(null);
	const [active, setActive] = useState<number | null>(null);
	const [scrollTop, setScrollTop] = useState(0);
	const [frameHeight, setFrameHeight] = useState(0);
	const frameRef = useRef<HTMLDivElement | null>(null);
	/** While the pointer works the rail, the active mark must not move under it. */
	const pointerInsideRef = useRef(false);

	const pitch = style === "pacman" ? PITCH_PACMAN : PITCH_BURGER;

	const turns = useMemo<NavigatorTurn[]>(() => {
		if (nodeTurns) return nodeTurns.map(turn => ({ summary: turn.summary, kind: "user" as const, id: turn.id }));
		return (turnsData?.turns ?? []).map(turn => ({
			summary: turn.summary,
			kind: turn.kind,
			entryId: turn.entryId,
		}));
	}, [nodeTurns, turnsData]);

	/** Timestamp → absolute mark index; the transcript rows carry the same key. */
	const tsToIndex = useMemo(() => {
		const map = new Map<string, number>();
		if (nodeTurns) return map;
		(turnsData?.turns ?? []).forEach((turn, index) => map.set(turn.timestamp, index));
		return map;
	}, [nodeTurns, turnsData]);

	// Preferences are written by the appearance settings; pick them up live.
	useEffect(() => {
		const onChange = (): void => {
			const next = readTurnNavPref();
			setSide(next.side);
			setStyle(next.style);
		};
		window.addEventListener(TURN_NAV_CHANGED_EVENT, onChange);
		return () => window.removeEventListener(TURN_NAV_CHANGED_EVENT, onChange);
	}, []);

	const computeActive = useCallback((): void => {
		if (nodeTurns) {
			setActive(activeTurnIndex ?? null);
			return;
		}
		const root = rootRef.current;
		if (!root || turns.length === 0) {
			setActive(null);
			return;
		}
		// Following the tail: the latest turn is what the reader is looking at,
		// even when its start row sits below the reading line (a short turn).
		// The tolerance is the SHARED one (`nearBottomTolerancePx`), so this
		// highlight and the back-to-bottom button cannot disagree about whether
		// the reader is at the tail.
		const remaining = root.scrollHeight - root.scrollTop - root.clientHeight;
		if (remaining <= nearBottomTolerancePx(root.clientHeight)) {
			setActive(turns.length - 1);
			return;
		}
		const rootTop = root.getBoundingClientRect().top;
		const line = Math.min(READING_LINE_MAX_PX, root.clientHeight * 0.2);
		// DOM first: a mounted marker's own offset is the most direct answer.
		// Fall back to the LATEST turn, not the first: with the reading line above
		// every mounted marker (exactly the state just after scrolling up from the
		// tail) the loop below breaks on its first iteration, and defaulting to 0
		// threw the highlight to the very top of the conversation.
		let index = turns.length - 1;
		let sawMarker = false;
		for (const el of root.querySelectorAll<HTMLElement>(
			".tr-row[data-turn-start-ts], .tr-round-fold[data-turn-start-ts]",
		)) {
			if (el.getBoundingClientRect().top - rootTop > line) break;
			const found = tsToIndex.get(el.dataset.turnStartTs ?? "");
			if (found !== undefined) {
				index = found;
				sawMarker = true;
			}
		}
		// The transcript mounts a window of rows, so the marker under the reading line
		// is usually mounted and the DOM answers. The offset map below exists for the
		// case it does not: it was written when the transcript was virtualized (the
		// row starting a turn was frequently unmounted, and once rows could be
		// placeholders no marker node existed at all). Under a window the mounted set
		// is contiguous, so this is now a narrow fallback rather than the main path —
		// and because it maps a scroll FRACTION onto the turn list, it is only right
		// while the document height and the turn span agree, which is why the DOM is
		// preferred whenever a marker was seen.
		if (!sawMarker) {
			// No mounted marker at all: the offset map is the only authority left.
			const byOffset = activeTurnByOffset(root, turnsData?.turns ?? [], turns.length);
			if (byOffset !== null) index = byOffset;
		} else if (index === turns.length - 1) {
			// The last marker sits above the reading line but the reader may still be
			// between turns; the offset estimate can place them earlier.
			const byOffset = activeTurnByOffset(root, turnsData?.turns ?? [], turns.length);
			if (byOffset !== null && byOffset < index) index = byOffset;
		}
		setActive(index);
	}, [activeTurnIndex, nodeTurns, rootRef, tsToIndex, turns.length, turnsData]);

	useEffect(() => {
		computeActive();
	}, [computeActive]);

	// Scroll-spy, rAF-throttled: a burst of scroll events collapses into one read.
	// It also listens for DOM churn, not scroll alone (via `ResizeObserver` +
	// `MutationObserver`): the transcript is virtualized, so rows mount and
	// unmount as the window slides and the marker under the reading line can
	// change WITHOUT a scroll event
	// arriving afterwards. Watching scroll only left the highlight describing a
	// window that no longer existed.
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		let raf = 0;
		const onScroll = (): void => {
			if (raf !== 0) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				computeActive();
			});
		};
		root.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("resize", computeActive);
		// Row mounts/unmounts and height changes (a widget reporting, a fold
		// collapsing) move the reading line's marker without any scroll event.
		const mutation = new MutationObserver(onScroll);
		mutation.observe(root, { subtree: true, childList: true });
		const resize = new ResizeObserver(onScroll);
		resize.observe(root);
		return () => {
			root.removeEventListener("scroll", onScroll);
			window.removeEventListener("resize", computeActive);
			mutation.disconnect();
			resize.disconnect();
			if (raf !== 0) cancelAnimationFrame(raf);
		};
	}, [computeActive, rootRef]);

	// The frame's height decides which marks are rendered and where the preview
	// sits; observe it rather than assume the max-height.
	useEffect(() => {
		const frame = frameRef.current;
		if (!frame) return;
		const sync = (): void => setFrameHeight(frame.clientHeight);
		sync();
		if (typeof ResizeObserver !== "function") return;
		const observer = new ResizeObserver(sync);
		observer.observe(frame);
		return () => observer.disconnect();
	}, [turns.length, style]);

	// Keep the active mark inside the fade-free band while the pointer is outside.
	useEffect(() => {
		const frame = frameRef.current;
		if (!frame || active === null || pointerInsideRef.current) return;
		const top = INSET_PX + active * pitch;
		const viewTop = frame.scrollTop + FADE_PX;
		const viewBottom = frame.scrollTop + frame.clientHeight - FADE_PX;
		if (top >= viewTop && top + pitch <= viewBottom) return;
		const target = Math.max(0, top - (frame.clientHeight - pitch) / 2);
		if (typeof frame.scrollTo === "function") {
			frame.scrollTo({ top: target, behavior: reducedMotion() ? "auto" : "smooth" });
		} else {
			frame.scrollTop = target;
		}
	}, [active, frameHeight, pitch, turns.length]);

	const reveal = useCallback(
		(index: number): void => {
			const frame = frameRef.current;
			if (!frame) return;
			const top = INSET_PX + index * pitch;
			const viewTop = frame.scrollTop + FADE_PX;
			const viewBottom = frame.scrollTop + frame.clientHeight - FADE_PX;
			if (top >= viewTop && top + pitch <= viewBottom) return;
			frame.scrollTop = Math.max(0, top - (frame.clientHeight - pitch) / 2);
		},
		[pitch],
	);

	const jumpTo = useCallback(
		(index: number): void => {
			const turn = turns[index];
			if (!turn) return;
			if (turn.id && onSelectNode) {
				onSelectNode(turn.id);
				return;
			}
			if (turn.entryId) onJumpToTurn?.(turn.entryId);
		},
		[onJumpToTurn, onSelectNode, turns],
	);

	const onFrameKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLDivElement>): void => {
			const length = turns.length;
			if (length === 0) return;
			const current = preview ?? active ?? length - 1;
			const moveTo = (index: number): void => {
				const next = Math.max(0, Math.min(length - 1, index));
				setPreview(next);
				reveal(next);
			};
			switch (event.key) {
				case "ArrowUp":
					event.preventDefault();
					moveTo(current - 1);
					break;
				case "ArrowDown":
					event.preventDefault();
					moveTo(current + 1);
					break;
				case "Home":
					event.preventDefault();
					moveTo(0);
					break;
				case "End":
					event.preventDefault();
					moveTo(length - 1);
					break;
				case "Enter":
				case " ":
					event.preventDefault();
					jumpTo(current);
					setPreview(null);
					break;
				case "Escape":
					event.preventDefault();
					setPreview(null);
					event.currentTarget.blur();
					break;
				default:
					break;
			}
		},
		[active, jumpTo, preview, reveal, turns.length],
	);

	const markWidth = (index: number): number => {
		const base = index === active ? MARK_ACTIVE_PX : MARK_BASE_PX;
		if (preview === null) return base;
		const factor = FALLOFF[Math.min(Math.abs(index - preview), FALLOFF.length - 1)] ?? 0;
		const focus = style === "pacman" ? MARK_FOCUS_PACMAN_PX : MARK_FOCUS_PX;
		return Math.round(base + (focus - base) * factor);
	};

	if (turns.length === 0) return null;

	const totalHeight = INSET_PX * 2 + turns.length * pitch;
	const viewport = frameHeight || MAX_FRAME_PX;
	const maxScroll = Math.max(0, totalHeight - viewport);
	const fadeTop = scrollTop > 1;
	const fadeBottom = scrollTop < maxScroll - 1;
	const mask =
		fadeTop || fadeBottom
			? `linear-gradient(to bottom, ${
					fadeTop ? `transparent, black ${FADE_PX}px` : "black"
				}, ${fadeBottom ? `black calc(100% - ${FADE_PX}px), transparent` : "black"})`
			: undefined;

	const firstVisible = Math.max(0, Math.floor((scrollTop - INSET_PX) / pitch) - OVERSCAN);
	const lastVisible = Math.min(turns.length, Math.ceil((scrollTop + viewport - INSET_PX) / pitch) + OVERSCAN);
	const previewTop =
		preview === null
			? 0
			: Math.min(Math.max(INSET_PX + preview * pitch + pitch / 2 - scrollTop, pitch / 2), viewport - pitch / 2);
	const previewTurn = preview === null ? undefined : turns[preview];
	// Only the daemon's verdict may raise the pager; "more marks above the
	// window" is a different condition (the frame scrolls instead).
	const olderPager = turnsData?.hasMoreAbove === true ? turnsData : null;

	return (
		<div
			className="gui-turn-nav"
			data-side={side}
			data-style={style}
			onPointerEnter={() => {
				pointerInsideRef.current = true;
			}}
			onPointerLeave={() => {
				pointerInsideRef.current = false;
				setPreview(null);
			}}
		>
			{olderPager && (
				<button
					type="button"
					className="gui-turn-loadmore"
					aria-label={t("settings.loadMorePrompts")}
					title={t("settings.loadMorePrompts")}
					disabled={olderPager.loadingOlder}
					onClick={() => {
						if (!olderPager.loadingOlder) olderPager.onRequestOlder?.();
					}}
				>
					<MorphIcon
						icon={olderPager.loadingOlder ? LoaderCircleIconData : ArrowUpIconData}
						size={14}
						spring="snappy"
						reducedMotion="user"
						className="gui-turn-loadmore-icon"
					/>
				</button>
			)}
			<div
				ref={frameRef}
				className="gui-turn-frame"
				role="listbox"
				tabIndex={0}
				aria-label={t("settings.jumpTurn")}
				aria-activedescendant={preview !== null ? `gui-turn-mark-${preview}` : undefined}
				style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
				onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
				onKeyDown={onFrameKeyDown}
				onBlur={() => setPreview(null)}
			>
				<div className="gui-turn-marks" style={{ height: `${totalHeight}px` }}>
					{turns.slice(firstVisible, lastVisible).map((turn, slot) => {
						const index = firstVisible + slot;
						return (
							<button
								key={index}
								id={`gui-turn-mark-${index}`}
								type="button"
								role="option"
								tabIndex={-1}
								aria-selected={preview === index}
								aria-current={active === index ? "true" : undefined}
								aria-label={turn.summary || t("settings.noText")}
								className={`gui-turn-mark${preview === index ? " gui-turn-mark--preview" : ""}${
									active === index ? " gui-turn-mark--active" : ""
								}`}
								style={{ top: `${INSET_PX + index * pitch}px`, height: `${pitch}px` }}
								onPointerEnter={() => setPreview(index)}
								onFocus={() => setPreview(index)}
								onClick={() => jumpTo(index)}
							>
								<span className="gui-turn-mark-bar" style={{ width: `${markWidth(index)}px` }}>
									{style === "pacman" && (
										<PacMan
											size={markWidth(index)}
											side={side === "left" ? "left" : "right"}
											mouth={active === index ? 0.04 : preview === index ? 0.6 : 0.3}
											animating={preview === index}
										/>
									)}
								</span>
							</button>
						);
					})}
				</div>
			</div>
			{previewTurn && (
				<div className="gui-turn-preview" role="tooltip" style={{ top: `${previewTop}px` }}>
					{previewTurn.kind === "advisor" && <span className="gui-turn-preview-kind">{t("general.advisor")}</span>}
					<span className="gui-turn-preview-text">{previewTurn.summary || t("settings.noText")}</span>
				</div>
			)}
		</div>
	);
}

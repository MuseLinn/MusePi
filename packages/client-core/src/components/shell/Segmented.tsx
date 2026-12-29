import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
import type { LucideIcon } from "lucide-react";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { pressableProps } from "./Pressable";

/** One segment of a sliding segmented control. */
export type SegmentedOption<T extends string> = {
	value: T;
	/** Visible text (hidden by `iconOnly`) — must already be translated. */
	label: string;
	/** Leading icon; becomes the whole content under `iconOnly`. */
	icon?: LucideIcon;
	/** Optional compact trailing count or status badge (hidden under `iconOnly`). */
	badge?: string | number;
	/** Optional tone for the trailing badge (`live` adds a subtle pulse dot). */
	badgeTone?: "default" | "live" | "danger";
	/** Tooltip / accessible name — falls back to `label`. */
	title?: string;
};

/** Box metrics of one rendered segment. */
export type SegmentBox = {
	/** Inner width the segment currently has. */
	clientWidth: number;
	/** Padding, icon, and gap without the flex free space. */
	chromeWidth?: number;
	/** The label span, when the segment has one. */
	label?: { clientWidth: number; scrollWidth: number };
};

/**
 * Width the widest segment actually needs. Equal-width segments share one
 * width, so the longest label sets all of them — and CSS cannot read "widest"
 * from siblings (a `flex: 1 1 0` container splits the SUM of the labels, so
 * 「运行中」+「全部」 gives each segment half of 60px and clips the long one).
 * A clipped label reports the full text width through `scrollWidth`. The
 * segment's padding, icon, and gap complete the required width; flex free
 * space must not feed back into this floor when the parent later shrinks.
 */
export function segmentFitWidth(items: readonly SegmentBox[]): number {
	let widest = 0;
	for (const item of items) {
		const need = item.label
			? item.label.scrollWidth + (item.chromeWidth ?? Math.max(0, item.clientWidth - item.label.clientWidth))
			: item.clientWidth;
		widest = Math.max(widest, need);
	}
	return Math.ceil(widest);
}

/**
 * Segmented control with a single sliding thumb (iOS/ HarmonyOS "方案切换"
 * language): one element translates between equal-width segments instead of
 * every button repainting its own background, so the motion is a single
 * composited transform on an overshoot spring.
 *
 * Feel rules baked in:
 * - **Hover previews the landing spot** — the thumb slides to the hovered
 *   segment before the click commits, so pressing only settles it (never
 *   surprises the user with a jump they didn't aim at).
 * - **Draggable, like the ladders** — press and move: past a few px the
 *   thumb leaves the detents and follows the pointer fractionally (no
 *   transition while dragging), and the release commits the nearest
 *   segment once. A press without travel is an ordinary click.
 * - **The first paint doesn't animate** — the transition is armed one frame
 *   after mount, otherwise every mounted control slides in from index 0.
 * - **Keyboard is a first-class path** — roving tabindex + arrows/Home/End
 *   move the selection and the focus together.
 * - **`shake`** jiggles the thumb in place for a repeat-pick (the theme
 *   switch's "already active" feedback). It animates the standalone
 *   `translate` property so it composes with the thumb's `transform`
 *   offset instead of dropping it.
 * - **Segments are never narrower than their longest label** — the width is
 *   measured and published as `--seg-min` (see {@link segmentFitWidth}).
 */

/** `useLayoutEffect` that degrades to `useEffect` when there is no DOM, so
 *  SSR `renderToStaticMarkup` callers do not log React's "does nothing on the
 *  server" warning for a purely visual measurement. */
const useMeasuredLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const SEG_GLIDE_TRANSITION = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";

function readSegMotionReduced(): boolean {
	if (typeof document === "undefined") return false;
	if (document.documentElement.classList.contains("gui-motion-off")) return true;
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	}
	return false;
}

function subscribeSegMotionReduced(onStoreChange: () => void): () => void {
	if (typeof document === "undefined") return () => {};
	const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(onStoreChange) : null;
	observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
	const mq =
		typeof window !== "undefined" && typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-reduced-motion: reduce)")
			: null;
	mq?.addEventListener?.("change", onStoreChange);
	return () => {
		observer?.disconnect();
		mq?.removeEventListener?.("change", onStoreChange);
	};
}

function useSegMotionReduced(): boolean {
	return useSyncExternalStore(subscribeSegMotionReduced, readSegMotionReduced, () => false);
}
export function Segmented<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
	iconOnly = false,
	shake = false,
	onShakeEnd,
	className,
	disabled = false,
}: {
	value: T;
	options: readonly SegmentedOption<T>[];
	onChange(next: T): void;
	/** Omit only when a wrapping field already names the group. */
	ariaLabel?: string;
	/** Icon-only layout: no labels, fixed-width segments (header usage). */
	iconOnly?: boolean;
	/** Jiggle the thumb in place (repeat-pick feedback). */
	shake?: boolean;
	/** Fired when the jiggle finishes — clear `shake` here (no timers:
	 *  background-window timers throttle and would leave it stuck). */
	onShakeEnd?(): void;
	className?: string;
	/** Prevent pointer and keyboard selection while preserving the current value. */
	disabled?: boolean;
}): ReactNode {
	const activeIndex = Math.max(
		0,
		options.findIndex(o => o.value === value),
	);
	const [hoverIndex, setHoverIndex] = useState<number | null>(null);
	const [armed, setArmed] = useState(false);
	const motionReduced = useSegMotionReduced();
	const itemsRef = useRef<(HTMLButtonElement | null)[]>([]);
	const rootRef = useRef<HTMLDivElement | null>(null);
	// Drag state: `dragIndex` is the FRACTIONAL index under the pointer
	// while a drag is live (the thumb follows 1:1, transition off via
	// gui-seg--dragging); the commit happens once, on release, at the
	// nearest detent — the same feel as useSliderDrag's ladders.
	const [dragIndex, setDragIndex] = useState<number | null>(null);
	const dragRef = useRef<{ pointerId: number; startX: number; active: boolean } | null>(null);
	const suppressClickRef = useRef(false);

	const fractionAt = (clientX: number): number | null => {
		const rect = rootRef.current?.getBoundingClientRect();
		if (!rect || rect.width <= 4 || options.length === 0) return null;
		const thumbWidth = (rect.width - 4) / options.length;
		if (thumbWidth <= 0) return null;
		return Math.min(options.length - 1, Math.max(0, (clientX - rect.left - 2) / thumbWidth));
	};

	// Latest props for the window-level drag listeners (registered on press,
	// so their closures would otherwise freeze the values at press time).
	const liveRef = useRef({ value, options, disabled });
	liveRef.current = { value, options, disabled };
	const dragCleanupRef = useRef<(() => void) | null>(null);
	useEffect(() => () => dragCleanupRef.current?.(), []);

	// Drag tracking lives on WINDOW listeners registered at press time, never
	// on pointer capture: capturing at press retargets the click to the root
	// (buttons never see it), and arming capture mid-move proved unreliable
	// in Electron (the thumb followed a little, then moves stopped reaching
	// the root and the release never committed). Window listeners see the
	// gesture wherever it goes, and a plain press stays an ordinary click.
	const onDragPointerDown = (event: React.PointerEvent<HTMLElement>): void => {
		if (disabled || event.button !== 0) return;
		const drag = { pointerId: event.pointerId, startX: event.clientX, active: false };
		dragRef.current = drag;
		// Fresh press: clear any swallow armed by a previous drag release —
		// only that gesture's trailing click is covered.
		suppressClickRef.current = false;
		const cleanup = (): void => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
		};
		const onMove = (moveEvent: PointerEvent): void => {
			if (dragRef.current !== drag || moveEvent.pointerId !== drag.pointerId || liveRef.current.disabled) return;
			if (!drag.active && Math.abs(moveEvent.clientX - drag.startX) <= 4) return;
			drag.active = true;
			const fraction = fractionAt(moveEvent.clientX);
			if (fraction !== null) setDragIndex(fraction);
		};
		// Release commits at the pointer's fresh fractional position (never
		// the last rendered state, which can lag a fast final move).
		const onUp = (upEvent: PointerEvent): void => {
			cleanup();
			if (dragRef.current !== drag || upEvent.pointerId !== drag.pointerId) return;
			dragRef.current = null;
			setDragIndex(null);
			// The pointerleave during the drag was skipped (drag owns the
			// thumb), so hover may be stale; drop it or it outranks the
			// committed index and the thumb settles on the wrong segment.
			setHoverIndex(null);
			if (!drag.active) return;
			const { value: liveValue, options: liveOptions, disabled: liveDisabled } = liveRef.current;
			if (liveDisabled) return;
			const fraction = fractionAt(upEvent.clientX);
			if (fraction === null) return;
			const next = liveOptions[Math.round(fraction)];
			if (next && next.value !== liveValue) onChange(next.value);
			// Swallow the trailing click so the segment under the pointer
			// cannot also fire for the same gesture.
			suppressClickRef.current = true;
		};
		const onCancel = (): void => {
			cleanup();
			if (dragRef.current !== drag) return;
			dragRef.current = null;
			setDragIndex(null);
			setHoverIndex(null);
		};
		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
	};

	// Arm the thumb transition after first paint with zero rAF: first paint
	// lands directly on the active segment, and every subsequent switch glides
	// on the GPU via `transform: translateX(...)`.
	useEffect(() => {
		const timer = setTimeout(() => setArmed(true), 0);
		return () => clearTimeout(timer);
	}, []);

	// Publish the widest segment's required width as `--seg-min`; CSS turns it
	// into `min-width: var(--seg-count) * var(--seg-min)` so the equal-width
	// segments are never narrower than their longest label (labels are
	// `nowrap` + `overflow: hidden`, so an under-sized control silently clips
	// instead of overflowing). Written straight to the node — a var that only
	// drives one min-width must not cost a render pass on every control.
	const labelKey = `${iconOnly ? "i" : "t"}:${options.map(o => `${o.label}\u0001${o.badge ?? ""}\u0001${o.badgeTone ?? ""}`).join("\u0000")}`;
	useMeasuredLayoutEffect(() => {
		// `labelKey` is the only input that changes the measurement (labels,
		// badges, or the icon-only switch); `options` is a fresh array each
		// render and would re-measure forever.
		let lastFit = 0;
		const measure = (): void => {
			const root = rootRef.current;
			if (!root) return;
			const boxes: SegmentBox[] = [];
			for (const item of root.querySelectorAll<HTMLElement>(".gui-seg-item")) {
				const label = item.querySelector<HTMLElement>(".gui-seg-item-label");
				const style = getComputedStyle(item);
				const colGap = Number.parseFloat(style.columnGap) || 0;
				const icon = label ? item.querySelector("svg") : null;
				const badge = label ? item.querySelector<HTMLElement>(".gui-seg-item-badge") : null;
				const chromeWidth =
					(Number.parseFloat(style.paddingLeft) || 0) +
					(Number.parseFloat(style.paddingRight) || 0) +
					(icon ? icon.getBoundingClientRect().width + colGap : 0) +
					(badge ? badge.getBoundingClientRect().width + colGap : 0);
				boxes.push({
					clientWidth: item.clientWidth,
					chromeWidth,
					...(label ? { label: { clientWidth: label.clientWidth, scrollWidth: label.scrollWidth } } : {}),
				});
			}
			const fit = segmentFitWidth(boxes);
			if (fit > 0 && fit !== lastFit) {
				lastFit = fit;
				root.style.setProperty("--seg-min", `${fit}px`);
			}
		};
		let rafId = 0;
		const schedule = (): void => {
			if (rafId) return;
			rafId = requestAnimationFrame(() => {
				rafId = 0;
				measure();
			});
		};
		measure();
		let disposed = false;
		void document.fonts?.ready?.then(() => {
			if (!disposed) schedule();
		});
		window.addEventListener("resize", schedule, { passive: true });
		const root = rootRef.current;
		const unobserveResize = root ? observeResize(root, schedule) : () => {};
		return () => {
			disposed = true;
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener("resize", schedule);
			unobserveResize();
		};
	}, [labelKey]);

	const thumbIndex = disabled ? activeIndex : (dragIndex ?? hoverIndex ?? activeIndex);
	const thumbStyle: CSSProperties = {
		width: options.length > 0 ? `calc((100% - 4px) / ${options.length})` : undefined,
		transform: `translateX(${thumbIndex * 100}%)`,
		transition: motionReduced || dragIndex !== null || !armed ? "none" : SEG_GLIDE_TRANSITION,
		willChange: motionReduced ? undefined : "transform",
	};

	/** Move by `delta` with wraparound, keeping focus on the new segment. */
	const move = (delta: number): void => {
		if (disabled) return;
		const n = options.length;
		if (n === 0) return;
		const next = (((activeIndex + delta) % n) + n) % n;
		const opt = options[next];
		if (!opt) return;
		onChange(opt.value);
		itemsRef.current[next]?.focus();
	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
		// Keyboard activation never follows a pointerup, so a stale swallow
		// armed by an earlier drag must not eat this gesture's click.
		suppressClickRef.current = false;
		if (disabled) return;
		if (e.key === "ArrowRight" || e.key === "ArrowDown") {
			e.preventDefault();
			move(1);
		} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
			e.preventDefault();
			move(-1);
		} else if (e.key === "Home") {
			e.preventDefault();
			move(-activeIndex);
		} else if (e.key === "End") {
			e.preventDefault();
			move(options.length - 1 - activeIndex);
		}
	};

	return (
		<div
			ref={rootRef}
			className={`gui-seg${iconOnly ? " gui-seg--icon" : ""}${armed ? " gui-seg--armed" : ""}${dragIndex !== null ? " gui-seg--dragging" : ""}${shake ? " gui-seg--shake" : ""}${className ? ` ${className}` : ""}`}
			role="radiogroup"
			aria-label={ariaLabel}
			aria-disabled={disabled || undefined}
			style={{ "--seg-count": options.length, "--seg-index": thumbIndex } as CSSProperties}
			onPointerLeave={() => {
				if (!dragRef.current) setHoverIndex(null);
			}}
			onKeyDown={onKeyDown}
			// The TRACK presses, not the segments: a finger lands on the control,
			// and shrinking one segment inside its own row would fight the thumb
			// that is sliding under it. `docs/mobile-design.md` §5.2 names this as
			// the segmented control's one exception. The press callback also
			// arms the thumb drag (see onDragPointerDown).
			{...pressableProps({ disabled, onPointerDown: onDragPointerDown })}
		>
			<span
				className="gui-seg-thumb"
				data-seg-thumb=""
				data-seg-index={String(thumbIndex)}
				style={thumbStyle}
				aria-hidden
				onAnimationEnd={onShakeEnd}
			/>
			{options.map((o, i) => {
				const active = i === activeIndex;
				return (
					<button
						key={o.value}
						ref={el => {
							itemsRef.current[i] = el;
						}}
						type="button"
						role="radio"
						aria-checked={active}
						tabIndex={!disabled && active ? 0 : -1}
						disabled={disabled}
						className="gui-seg-item"
						title={o.title ?? o.label}
						aria-label={iconOnly ? (o.title ?? o.label) : undefined}
						onPointerEnter={event => {
							if (!disabled && event.pointerType === "mouse") setHoverIndex(i);
						}}
						onFocus={() => {
							if (!disabled) setHoverIndex(i);
						}}
						onBlur={() => setHoverIndex(null)}
						onClick={() => {
							if (suppressClickRef.current) {
								suppressClickRef.current = false;
								return;
							}
							if (!disabled) onChange(o.value);
						}}
					>
						{o.icon ? <o.icon size={iconOnly ? 15 : 14} /> : null}
						{iconOnly ? null : <span className="gui-seg-item-label">{o.label}</span>}
						{!iconOnly && o.badge !== undefined ? (
							<span
								className={`gui-seg-item-badge${o.badgeTone && o.badgeTone !== "default" ? ` gui-seg-item-badge--${o.badgeTone}` : ""}`}
							>
								{o.badgeTone === "live" ? <span className="gui-seg-item-badge-dot" aria-hidden="true" /> : null}
								{o.badge}
							</span>
						) : null}
					</button>
				);
			})}
		</div>
	);
}

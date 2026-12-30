import "./SlidingIndicator.css";
import { motionDisabled } from "@musepi/client-motion/client";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type SlidingIndicatorVariant = "pill" | "underline";

export interface SlidingIndicatorProps {
	/** Container holding the selectable items (must be `position: relative`). */
	containerRef: RefObject<HTMLElement | null>;
	/** Active key or value — changing this re-measures the active target. */
	activeKey: string | number | null | undefined;
	/** CSS selector matching the active item inside `containerRef`. */
	selector?: string;
	/** Visual style: floating pill behind the item or bottom underline bar. */
	variant?: SlidingIndicatorVariant;
	className?: string;
}

interface IndicatorBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

const DEFAULT_SELECTOR = "[aria-selected='true'], [aria-current='page'], [data-active='true']";

function bindIndicator(
	container: HTMLElement,
	selector: string,
	setBox: React.Dispatch<React.SetStateAction<IndicatorBox | null>>,
	hadBoxRef: RefObject<boolean>,
	setArmed: React.Dispatch<React.SetStateAction<boolean>>,
): () => void {
	let armFrame = 0;
	let resizeFrame = 0;

	const measure = (): void => {
		const activeEl = container.querySelector<HTMLElement>(selector);
		if (!activeEl) {
			setBox(null);
			return;
		}
		const cRect = container.getBoundingClientRect();
		const aRect = activeEl.getBoundingClientRect();
		if (aRect.width === 0 && aRect.height === 0) {
			setBox(null);
			return;
		}
		const scaleX = container.offsetWidth > 0 && cRect.width > 0 ? cRect.width / container.offsetWidth : 1;
		const scaleY = container.offsetHeight > 0 && cRect.height > 0 ? cRect.height / container.offsetHeight : 1;
		const next: IndicatorBox = {
			x: Math.round(((aRect.left - cRect.left) / scaleX + container.scrollLeft - container.clientLeft) * 10) / 10,
			y: Math.round(((aRect.top - cRect.top) / scaleY + container.scrollTop - container.clientTop) * 10) / 10,
			w: Math.round((aRect.width / scaleX) * 10) / 10,
			h: Math.round((aRect.height / scaleY) * 10) / 10,
		};
		setBox(prev =>
			prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next,
		);
		if (!hadBoxRef.current) {
			hadBoxRef.current = true;
			if (!motionDisabled() && typeof requestAnimationFrame === "function") {
				armFrame = requestAnimationFrame(() => setArmed(true));
			}
		}
	};

	measure();

	const scheduleMeasure = (): void => {
		if (typeof requestAnimationFrame !== "function") {
			measure();
			return;
		}
		if (resizeFrame) return;
		resizeFrame = requestAnimationFrame(() => {
			resizeFrame = 0;
			measure();
		});
	};

	let ro: ResizeObserver | undefined;
	if (typeof ResizeObserver !== "undefined") {
		ro = new ResizeObserver(scheduleMeasure);
		ro.observe(container);
		const activeEl = container.querySelector<HTMLElement>(selector);
		if (activeEl) ro.observe(activeEl);
	}
	return () => {
		ro?.disconnect();
		if (armFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(armFrame);
		if (resizeFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(resizeFrame);
	};
}

/**
 * Reusable sliding selection indicator for variable-width horizontal tabs,
 * pill groups, and vertical nav lists. Measures the active element inside
 * `containerRef` and translates a single GPU-composited surface to match it.
 *
 * - First paint snaps cleanly without sliding in from `(0, 0)`.
 * - Normalizes `getBoundingClientRect()` against ancestor scale transforms.
 * - Falls back to `useEffect` when React 19 runs a child `useLayoutEffect`
 *   before its parent host element has attached `containerRef`.
 * - Responds to container / active-item resizes via `ResizeObserver`.
 * - Respects `.gui-motion-off` and `prefers-reduced-motion`.
 */
export function SlidingIndicator({
	containerRef,
	activeKey,
	selector = DEFAULT_SELECTOR,
	variant = "pill",
	className,
}: SlidingIndicatorProps): ReactNode {
	const [box, setBox] = useState<IndicatorBox | null>(null);
	const [armed, setArmed] = useState(false);
	const hadBoxRef = useRef(false);
	const boundContainerRef = useRef<HTMLElement | null>(null);

	useIsomorphicLayoutEffect(() => {
		const container = containerRef.current;
		boundContainerRef.current = container;
		if (!container) return;
		return bindIndicator(container, selector, setBox, hadBoxRef, setArmed);
	}, [containerRef, activeKey, selector]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) {
			setBox(null);
			return;
		}
		if (boundContainerRef.current === container) return;
		boundContainerRef.current = container;
		return bindIndicator(container, selector, setBox, hadBoxRef, setArmed);
	}, [containerRef, activeKey, selector]);

	if (!box) return null;

	const style = {
		"--gui-si-x": `${box.x}px`,
		"--gui-si-y": `${box.y}px`,
		"--gui-si-w": `${box.w}px`,
		"--gui-si-h": `${box.h}px`,
	} as CSSProperties;

	return (
		<span
			aria-hidden="true"
			className={`gui-sliding-indicator${className ? ` ${className}` : ""}`}
			data-variant={variant}
			data-armed={armed ? "true" : undefined}
			style={style}
		/>
	);
}

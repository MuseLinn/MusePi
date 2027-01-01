import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/client";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { isHarmonyShell } from "../../lib/capacitor";

interface Rect {
	top: number;
	left: number;
	width: number;
	height: number;
}

interface ScrollEdgeState {
	top: boolean;
	bottom: boolean;
	rect: Rect;
	isTabPage: boolean;
}

export interface MobileViewportEdgeBlurProps {
	/** Element inside (or equal to) the scrollable container. */
	anchorRef: RefObject<HTMLElement | null>;
	/** Optional ancestor selector that owns scrolling (for example `".sh-tab-page, .sh-panel"`). */
	selector?: string;
	/** Explicit top solid blur height (for example `"var(--safe-top, 0px)"` or `"0px"`). */
	topSolid?: string;
	/** Explicit bottom solid blur height (defaults to safe-bottom + floating tabbar reserve). */
	endSolid?: string;
	/** Progressive feather distance beyond the solid zone (px). */
	tailPx?: number;
	/** Disable when rendered in split mode, desktop, or native-chrome shells. */
	enabled?: boolean;
}

const DEFAULT_END_SOLID =
	"calc(var(--safe-bottom, 0px) + var(--sh-mobile-edge-end-tabbar, var(--sh-tabbar-space, 0px)) * 0.45)";

function sameState(a: ScrollEdgeState | null, b: ScrollEdgeState): boolean {
	if (!a) return false;
	return (
		a.top === b.top &&
		a.bottom === b.bottom &&
		a.isTabPage === b.isTabPage &&
		a.rect.top === b.rect.top &&
		a.rect.left === b.rect.left &&
		a.rect.width === b.rect.width &&
		a.rect.height === b.rect.height
	);
}

/**
 * Portaled progressive scroll-edge blur overlay for mobile scroll hosts owned
 * outside a component (such as `.sh-tab-page` / `.sh-panel` hosting
 * `MobileSettings`, or mobile `.tr-root` inside `.sh-transcript`).
 *
 * Mounts as a fixed sibling in `document.body` so it never places
 * `backdrop-filter` directly onto masked scrollers or establishes a parent
 * Backdrop Root. Automatically disabled on HarmonyOS where ArkUI owns native
 * `linearGradientBlur`.
 */
export function MobileViewportEdgeBlur({
	anchorRef,
	selector,
	topSolid,
	endSolid,
	tailPx = 36,
	enabled = true,
}: MobileViewportEdgeBlurProps): ReactNode {
	const [state, setState] = useState<ScrollEdgeState | null>(null);

	useEffect(() => {
		if (!enabled || isHarmonyShell() || typeof document === "undefined" || typeof window === "undefined") {
			setState(null);
			return;
		}
		const anchor = anchorRef.current;
		if (!anchor) {
			setState(null);
			return;
		}
		const scroller = selector ? anchor.closest<HTMLElement>(selector) : anchor;
		if (!scroller) {
			setState(null);
			return;
		}

		const measure = (): void => {
			const r = scroller.getBoundingClientRect();
			const next: ScrollEdgeState = {
				top: scroller.scrollTop > 1,
				bottom: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1,
				rect: {
					top: Math.round(r.top),
					left: Math.round(r.left),
					width: Math.round(r.width),
					height: Math.round(r.height),
				},
				isTabPage: scroller.classList.contains("sh-tab-page"),
			};
			setState(prev => (sameState(prev, next) ? prev : next));
		};

		measure();
		scroller.addEventListener("scroll", measure, { passive: true });
		window.addEventListener("resize", measure, { passive: true });

		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
		ro?.observe(scroller);
		if (anchor !== scroller) ro?.observe(anchor);

		return () => {
			scroller.removeEventListener("scroll", measure);
			window.removeEventListener("resize", measure);
			ro?.disconnect();
		};
	}, [anchorRef, selector, enabled]);

	if (!enabled || !state || state.rect.width <= 0 || state.rect.height <= 0 || typeof document === "undefined") {
		return null;
	}
	if (isHarmonyShell()) return null;

	const resolvedTopSolid = topSolid ?? (state.isTabPage ? "var(--safe-top, 0px)" : "0px");
	const resolvedEndSolid = endSolid ?? DEFAULT_END_SOLID;

	const style = {
		top: `${state.rect.top}px`,
		left: `${state.rect.left}px`,
		width: `${state.rect.width}px`,
		height: `${state.rect.height}px`,
		"--edge-blur-top-solid": resolvedTopSolid,
		"--edge-blur-end-solid": resolvedEndSolid,
		"--edge-blur-tail": `${tailPx}px`,
	} as CSSProperties;

	return createPortal(
		<div
			className="sh-mobile-edge-blur-host"
			data-mobile-edge-blur="true"
			data-edge-top={state.top ? "true" : "false"}
			data-edge-end={state.bottom ? "true" : "false"}
			style={style}
			aria-hidden="true"
		>
			<ScrollEdgeBlur edge="top" overlay />
			<ScrollEdgeBlur edge="end" overlay />
		</div>,
		document.body,
	);
}

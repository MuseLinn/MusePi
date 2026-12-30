import "./ScrollEdgeBlur.css";
import { createContext, type HTMLAttributes, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { observeResize } from "./shared-resize";

export interface ScrollEdgeBlurProps {
	/** Which edge of the scroll frame the band anchors to. */
	edge: "top" | "end";
	/** Opt out of `.gui-scroll-frame:has()` reveal so the owning page drives display and offset. */
	overlay?: boolean;
	/**
	 * Render 5 self-masked graduated blur layers (`1 → 2.5 → 5 → 9 → 14px`)
	 * inside an unmasked wrapper with zero tint wash (default `true`). In
	 * Chromium 145+ / Electron 45+, putting `mask-image` or `opacity < 1` on a
	 * parent creates a Backdrop Root that suppresses child `backdrop-filter`;
	 * pairing `backdrop-filter`, `mask-image`, tight per-layer height, and
	 * scroll-driven `opacity` on each layer individually delivers continuous
	 * spatial blur and smooth scroll-linked reveal with exact `ΔRGB = 0`
	 * against translucent card surfaces above or below the scroller. Pass
	 * `progressive={false}` only to opt into the legacy single-layer band.
	 *
	 * Customize reach and reveal ramp with CSS custom properties:
	 * - `--edge-blur-top-solid` (falls back to `--edge-blur-solid`, default `0px`, e.g. top floating header height)
	 * - `--edge-blur-end-solid` (default `0px`, bottom floating footer height; never inherits top header height)
	 * - `--edge-blur-tail` (default `44px`, feather distance beyond solid zone)
	 * - `--edge-blur-ramp` (default `36px`, scroll distance over which blur & dissolve ramp from `0 → 1`)
	 */
	progressive?: boolean;
}

interface ScrollHeaderHostContextValue {
	container: HTMLDivElement | null;
}

const ScrollHeaderContext = createContext<ScrollHeaderHostContextValue | null>(null);
const ScrollHeaderScopeContext = createContext<boolean>(true);

export interface ScrollHeaderHostProps extends HTMLAttributes<HTMLDivElement> {
	/** Optional callback invoked whenever the measured active floating header height changes. */
	onHeaderHeightChange?: (height: number) => void;
	/** Extra data attributes (`data-edge-start`, `data-edge-end`, etc.) forwarded to the frame element. */
	[dataAttr: `data-${string}`]: string | undefined;
}

/**
 * Scroll frame host that lifts floating toolbars into a sibling overlay layer
 * outside the masked scroller. Pairing this with `data-scroll-dissolve-target`
 * on the scroller fades scrolled rows to 0% alpha before `y = 0` — eliminating
 * the mid-air blurred-ink cutoff seam while keeping the floating toolbar crisp
 * and interactive above `ScrollEdgeBlur`.
 */
export function ScrollHeaderHost({
	className,
	children,
	onHeaderHeightChange,
	...rest
}: ScrollHeaderHostProps): ReactNode {
	const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
	const [headerEl, setHeaderEl] = useState<HTMLDivElement | null>(null);
	const contextValue = useMemo<ScrollHeaderHostContextValue>(() => ({ container: headerEl }), [headerEl]);

	useEffect(() => {
		if (!hostEl || !headerEl) return;
		const measure = (): void => {
			const h = Math.round(headerEl.getBoundingClientRect().height);
			hostEl.style.setProperty("--scroll-header-h", `${h}px`);
			hostEl.style.setProperty("--edge-blur-top-solid", `${h}px`);
			onHeaderHeightChange?.(h);
		};
		measure();
		return observeResize(headerEl, measure);
	}, [hostEl, headerEl, onHeaderHeightChange]);

	return (
		<ScrollHeaderContext.Provider value={contextValue}>
			<div
				ref={setHostRef(setHostEl)}
				className={`gui-scroll-frame gui-scroll-frame--dissolve${className ? ` ${className}` : ""}`}
				{...rest}
			>
				<div ref={setHeaderEl} className="gui-scroll-floating-header" />
				{children}
			</div>
		</ScrollHeaderContext.Provider>
	);
}

function setHeaderRefHelper(setter: (el: HTMLDivElement | null) => void) {
	return (el: HTMLDivElement | null): void => setter(el);
}
const setHostRef = setHeaderRefHelper;

/** Marks whether kept-mounted child tabs should show their portaled `ScrollFloatingHeader`. */
export function ScrollHeaderScope({ active, children }: { active: boolean; children: ReactNode }): ReactNode {
	return <ScrollHeaderScopeContext.Provider value={active}>{children}</ScrollHeaderScopeContext.Provider>;
}

/**
 * Portals a pane's toolbar into the enclosing `ScrollHeaderHost` overlay layer
 * so it stays crisp and unmasked above progressive blur + top alpha dissolve.
 * When rendered standalone (no `ScrollHeaderHost`), renders `children` inline.
 */
export function ScrollFloatingHeader({ children }: { children: ReactNode }): ReactNode {
	const host = useContext(ScrollHeaderContext);
	const active = useContext(ScrollHeaderScopeContext);
	if (host === null) return children;
	// The overlay node is attached by a ref, so SSR and the first client
	// render have no portal target. Keep the toolbar inline until then.
	if (!host.container) return children;
	return createPortal(
		<div className="gui-scroll-floating-header-slot" hidden={!active}>
			{children}
		</div>,
		host.container,
	);
}

/**
 * Progressive-blur scroll edge (one band).
 *
 * Render it as a SIBLING of the scroller inside a `.gui-scroll-frame`: the
 * frame's `:has()` rules read the scroller's own `data-top-scroll` /
 * `data-bottom-scroll` (useScrollShadow) and reveal the band. A band inside
 * the scroller would align to its padding edge and stop at the content box,
 * which leaves a sharp strip and a vertical seam on padded panes.
 */
export function ScrollEdgeBlur({ edge, overlay, progressive = true }: ScrollEdgeBlurProps): ReactNode {
	return (
		<div
			className={`gui-edge-blur gui-edge-blur--${edge}${overlay ? " gui-edge-blur--overlay" : ""}${progressive ? " gui-edge-blur--progressive" : ""}`}
			aria-hidden="true"
		>
			<span className="gui-edge-blur-tint" />
			{progressive ? (
				<>
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p1" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p2" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p3" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p4" />
					<span className="gui-edge-blur-layer gui-edge-blur-layer--p5" />
				</>
			) : (
				<span className="gui-edge-blur-layer" />
			)}
		</div>
	);
}

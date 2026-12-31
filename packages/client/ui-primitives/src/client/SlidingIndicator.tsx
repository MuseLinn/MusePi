import "./SlidingIndicator.css";
import { DEFAULT_INDICATOR_SELECTOR, useSlidingIndicator } from "@musepi/client-motion/client";
import type { CSSProperties, ReactNode, RefObject } from "react";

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

/**
 * Declarative sliding selection indicator backed by the unified
 * `useSlidingIndicator` hook in `@musepi/client-motion/client`.
 */
export function SlidingIndicator({
	containerRef,
	activeKey,
	selector = DEFAULT_INDICATOR_SELECTOR,
	variant = "pill",
	className,
}: SlidingIndicatorProps): ReactNode {
	const { box, armed } = useSlidingIndicator(containerRef, activeKey, { selector, mode: "rect" });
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

import "./IconSwap.css";
import type { ReactNode } from "react";

export interface IconSwapProps {
	/** When `true`, shows `secondary` (e.g. Check); otherwise `primary` (e.g. Copy). */
	swapped: boolean;
	primary: ReactNode;
	secondary: ReactNode;
	className?: string;
}

/**
 * In-place scale + fade crossfade between two icon states (Copy ↔ Check,
 * Play ↔ Stop, Pin ↔ Unpin). Both layers share a single `inline-grid` cell
 * so swapping never shifts surrounding layout.
 */
export function IconSwap({ swapped, primary, secondary, className }: IconSwapProps): ReactNode {
	return (
		<span
			className={`gui-icon-swap${className ? ` ${className}` : ""}`}
			data-swapped={swapped ? "true" : undefined}
			aria-hidden="true"
		>
			<span className="gui-icon-swap__layer gui-icon-swap__primary">{primary}</span>
			<span className="gui-icon-swap__layer gui-icon-swap__secondary">{secondary}</span>
		</span>
	);
}

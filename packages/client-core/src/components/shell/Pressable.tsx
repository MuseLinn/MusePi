import { motionDisabled } from "@musepi/client-motion";
import type { ReactNode } from "react";
import { hapticSemantic } from "../../lib/haptics";

/**
 * The one press response on the phone surface.
 *
 * A phone has no hover, so a press is the only thing that proves the tap
 * landed. It used to be declared inline per control, which produced six
 * different scales (0.92 / 0.94 / 0.96 / 0.97 / 0.98 / 0.99) across 34 rules —
 * the same gesture with a different force depending on which control you hit —
 * and two tappable rows carrying no press state at all. `docs/mobile-design.md`
 * §5.2 now owns the value; this module is its only implementation.
 *
 * Protocol (attribute, not element):
 *   - The host element gets `data-pressable` and, for the tactile pulse,
 *     `onPointerDown`. No wrapper element is inserted: a wrapper becomes the
 *     flex/grid child of whatever container it is dropped into and silently
 *     changes the layout it was supposed to inherit.
 *   - The scale and its easing live in `shell.css` under `[data-pressable]`,
 *     so they cannot drift between React and CSS.
 *   - `data-pressable="strong"` is for a full-bleed row or card where 0.97 of
 *     its own size reads as too little; it is a named exception, not a second
 *     default.
 */

/** Marker attribute the shell stylesheet keys its press rules off. */
export const PRESSABLE_ATTR = "data-pressable";

export interface PressableProps {
	/** `strong` deepens the scale for a full-bleed row or card. */
	tone?: "default" | "strong";
	/** Skipped when the control is disabled, so a dead button stays silent. */
	disabled?: boolean;
	onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
}

/**
 * Props to spread onto an element that handles its own click.
 *
 * `onPointerDown` fires on the way down, which is what a press is; `click`
 * fires after release, too late to feel attached to the finger.
 */
export function pressableProps({
	tone = "default",
	disabled = false,
	onPointerDown,
}: PressableProps = {}): Record<string, unknown> {
	return {
		[PRESSABLE_ATTR]: tone,
		onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
			if (!disabled) hapticSemantic("tap");
			if (!disabled && !motionDisabled()) {
				const el = event.currentTarget;
				const rect = el.getBoundingClientRect();
				if (rect.width > 0 && rect.height > 0) {
					el.style.setProperty("--press-x", `${Math.round(event.clientX - rect.left)}px`);
					el.style.setProperty("--press-y", `${Math.round(event.clientY - rect.top)}px`);
				}
			}
			onPointerDown?.(event);
		},
	};
}

/** A button that is nothing but a press target. */
export function Pressable({
	tone = "default",
	disabled,
	onClick,
	onPointerDown,
	className,
	children,
	type = "button",
	...rest
}: {
	tone?: "default" | "strong";
	disabled?: boolean;
	onClick?: () => void;
	onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
	className?: string;
	children: ReactNode;
	type?: "button" | "submit";
} & Omit<
	React.JSX.IntrinsicElements["button"],
	"onClick" | "onPointerDown" | "className" | "children" | "type"
>): ReactNode {
	return (
		<button
			{...rest}
			type={type}
			className={className}
			disabled={disabled}
			onClick={onClick}
			{...pressableProps({ tone, disabled, onPointerDown })}
		>
			{children}
		</button>
	);
}

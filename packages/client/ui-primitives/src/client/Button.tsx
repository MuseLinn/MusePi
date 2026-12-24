import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { useCallback, useRef } from "react";
import "./Button.css";
import { Icon, type IconName } from "./oc-icons";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md" | "icon";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
	variant?: ButtonVariant;
	size?: ButtonSize;
	/** Selected/active toggle state for filter or segmented action buttons. */
	active?: boolean;
	/** Leading icon (IconName or custom ReactNode), locked to 14×14px. */
	leadingIcon?: IconName | Exclude<ReactNode, string | number>;
	/** Trailing icon (IconName or custom ReactNode), locked to 14×14px. */
	trailingIcon?: IconName | Exclude<ReactNode, string | number>;
	/** Opt into pointer-following edge glow (enabled by default on secondary). */
	pointerLight?: boolean;
	/** Optional ref forwarded to the underlying `<button>` element. */
	ref?: Ref<HTMLButtonElement>;
	children?: ReactNode;
}

function renderSlotIcon(icon: IconName | ReactNode): ReactNode {
	if (icon === undefined || icon === null || icon === false) return null;
	return (
		<span className="gui-pbtn__icon" aria-hidden="true">
			{typeof icon === "string" ? <Icon name={icon as IconName} /> : icon}
		</span>
	);
}

/**
 * Shared Button primitive — enforces single-line labels, locked 14px icon
 * slots, tactile scale press feedback, and consistent height/variant tokens.
 */
export function Button({
	variant = "secondary",
	size = "md",
	active = false,
	leadingIcon,
	trailingIcon,
	pointerLight,
	ref,
	type = "button",
	className,
	children,
	...rest
}: ButtonProps): ReactNode {
	const btnRef = useRef<HTMLButtonElement | null>(null);
	const mergedRef = useCallback(
		(node: HTMLButtonElement | null) => {
			btnRef.current = node;
			if (typeof ref === "function") ref(node);
			else if (ref && "current" in ref) (ref as { current: HTMLButtonElement | null }).current = node;
		},
		[ref],
	);
	const enableGlow = pointerLight ?? (variant === "secondary" && size !== "icon");
	usePointerLight(enableGlow ? btnRef : { current: null }, {
		glowSize: 120,
		nearDistance: 90,
		restingOpacity: 0,
	});

	const classes = [
		"gui-pbtn",
		`gui-pbtn--${variant}`,
		`gui-pbtn--${size}`,
		active ? "gui-pbtn--active" : "",
		enableGlow ? "gui-edge-glow" : "",
		className ?? "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<button ref={mergedRef} type={type} data-variant={variant} data-size={size} className={classes} {...rest}>
			{renderSlotIcon(leadingIcon)}
			{children !== undefined && children !== null ? <span className="gui-pbtn__label">{children}</span> : null}
			{renderSlotIcon(trailingIcon)}
		</button>
	);
}

import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import type { HTMLAttributes, ReactNode, RefObject } from "react";
import { useRef } from "react";
import "./Card.css";

export type CardVariant = "raised" | "subtle" | "interactive";
export type CardPadding = "none" | "sm" | "md" | "lg";

export interface CardProps extends HTMLAttributes<HTMLElement> {
	as?: "div" | "section" | "article" | "button";
	variant?: CardVariant;
	padding?: CardPadding;
	muted?: boolean;
	/** Built-in pointer-following edge glow (default true). */
	pointerLight?: boolean;
	glowSize?: number;
	nearDistance?: number;
	disabled?: boolean;
	children: ReactNode;
}

/**
 * Shared Card surface primitive — solid raised card with MusePi's hairline rim
 * and automatic `usePointerLight` + `.gui-edge-glow` near-field pointer glow.
 */
export function Card({
	as = "div",
	variant = "raised",
	padding = "md",
	muted = false,
	pointerLight = true,
	glowSize = 200,
	nearDistance = 140,
	disabled,
	className,
	children,
	...rest
}: CardProps): ReactNode {
	const cardRef = useRef<HTMLElement | null>(null);
	usePointerLight(pointerLight ? cardRef : { current: null }, {
		glowSize,
		nearDistance,
		restingOpacity: 0,
	});

	const resolvedVariant = as === "button" && variant === "raised" ? "interactive" : variant;
	const classes = [
		"gui-pcard",
		resolvedVariant !== "raised" ? `gui-pcard--${resolvedVariant}` : "",
		`gui-pcard--pad-${padding}`,
		muted ? "gui-pcard--muted" : "",
		pointerLight ? "gui-edge-glow" : "",
		className ?? "",
	]
		.filter(Boolean)
		.join(" ");

	if (as === "button") {
		return (
			<button
				ref={cardRef as RefObject<HTMLButtonElement | null>}
				type="button"
				disabled={disabled}
				className={classes}
				{...(rest as HTMLAttributes<HTMLButtonElement>)}
			>
				{children}
			</button>
		);
	}
	if (as === "section") {
		return (
			<section ref={cardRef} className={classes} {...rest}>
				{children}
			</section>
		);
	}
	if (as === "article") {
		return (
			<article ref={cardRef} className={classes} {...rest}>
				{children}
			</article>
		);
	}
	return (
		<div ref={cardRef as RefObject<HTMLDivElement | null>} className={classes} {...rest}>
			{children}
		</div>
	);
}

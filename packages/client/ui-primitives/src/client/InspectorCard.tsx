import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import type { ReactNode } from "react";
import { useRef } from "react";
import "./InspectorCard.css";

export type InspectorCardVariant = "default" | "hero";
export type InspectorCardTone = "neutral" | "ok" | "warn" | "hot";

/**
 * Shared liquid-glass inspector card with built-in pointer-following edge light
 * (`usePointerLight` + `.gui-edge-glow`), unified header bar, and tone support.
 */
export function InspectorCard({
	title,
	icon,
	meta,
	variant = "default",
	tone = "neutral",
	glowSize = 210,
	nearDistance = 140,
	className,
	children,
}: {
	title?: ReactNode;
	icon?: ReactNode;
	meta?: ReactNode;
	variant?: InspectorCardVariant;
	tone?: InspectorCardTone;
	glowSize?: number;
	nearDistance?: number;
	className?: string;
	children: ReactNode;
}): ReactNode {
	const cardRef = useRef<HTMLElement | null>(null);
	usePointerLight(cardRef, { glowSize, nearDistance, restingOpacity: 0 });

	const hasHeader = title !== undefined || meta !== undefined;
	return (
		<section
			ref={cardRef}
			className={`gui-inspector-card gui-edge-glow${className ? ` ${className}` : ""}`}
			data-variant={variant}
			data-tone={tone}
		>
			{hasHeader ? (
				<div className="gui-inspector-card__head">
					<span className="gui-inspector-card__title">
						{icon ? <span className="gui-inspector-card__icon">{icon}</span> : null}
						{title}
					</span>
					{meta !== undefined && meta !== null ? <div className="gui-inspector-card__meta">{meta}</div> : null}
				</div>
			) : null}
			{children}
		</section>
	);
}

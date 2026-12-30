import { attachInvisibleInk, type InvisibleInkController } from "@musepi/client-motion/client";
import { type ReactNode, useEffect, useRef } from "react";

export interface InvisibleInkProps {
	children: ReactNode;
	/** Whether the shimmering dust veil is currently concealed. */
	concealed?: boolean;
	/** Dust particle count (`12`–`48`, defaults to `26`). */
	speckCount?: number;
	/** Extra class names for the host container. */
	className?: string;
	/** Fired when the user clicks or presses Enter/Space to blow the veil away. */
	onReveal?: () => void;
}

/**
 * Reusable privacy / spoiler reveal wrapper backed by `@musepi/client-motion`'s
 * `attachInvisibleInk` primitive. Intended for non-vault spoilers, previews,
 * and masked readouts — never for bypassing the write-only secret vault contract.
 */
export function InvisibleInk({
	children,
	concealed = true,
	speckCount,
	className,
	onReveal,
}: InvisibleInkProps): ReactNode {
	const hostRef = useRef<HTMLSpanElement | null>(null);
	const controllerRef = useRef<InvisibleInkController | null>(null);
	const onRevealRef = useRef(onReveal);
	onRevealRef.current = onReveal;

	useEffect(() => {
		const el = hostRef.current;
		if (!el) return;
		const controller = attachInvisibleInk(el, {
			speckCount,
			onReveal: () => onRevealRef.current?.(),
		});
		controllerRef.current = controller;
		return () => {
			controller.destroy();
			controllerRef.current = null;
		};
	}, [speckCount]);

	useEffect(() => {
		const controller = controllerRef.current;
		if (!controller) return;
		if (concealed) controller.conceal();
		else controller.reveal();
	}, [concealed]);

	return (
		<span ref={hostRef} className={className}>
			{children}
		</span>
	);
}

import type { MouseEvent, PointerEvent } from "react";
import { useCallback, useRef } from "react";

export interface BackdropDismissHandlers {
	onPointerDown(event: PointerEvent<HTMLElement>): void;
	onClick(event: MouseEvent<HTMLElement>): void;
}

/**
 * Guard modal backdrop clicks so a drag-selection started inside the dialog
 * and released over the backdrop never accidentally dismisses the dialog.
 */
export function useBackdropDismiss(onDismiss: (() => void) | undefined): BackdropDismissHandlers {
	// Track where the current pointer press began so drag-selections started inside
	// the dialog and released over the backdrop do not dismiss it, while synthetic
	// backdrop `.click()` calls without a preceding pointerdown still dismiss.
	const downOrigin = useRef<"none" | "backdrop" | "inside">("none");

	const onPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
		downOrigin.current = event.target === event.currentTarget ? "backdrop" : "inside";
	}, []);

	const onClick = useCallback(
		(event: MouseEvent<HTMLElement>): void => {
			const origin = downOrigin.current;
			downOrigin.current = "none";
			if (event.target === event.currentTarget && origin !== "inside") onDismiss?.();
		},
		[onDismiss],
	);

	return { onPointerDown, onClick };
}

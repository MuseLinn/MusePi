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
	const startedOnBackdrop = useRef(false);

	const onPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
		startedOnBackdrop.current = event.target === event.currentTarget;
	}, []);

	const onClick = useCallback(
		(event: MouseEvent<HTMLElement>): void => {
			const shouldDismiss = startedOnBackdrop.current && event.target === event.currentTarget;
			startedOnBackdrop.current = false;
			if (shouldDismiss) onDismiss?.();
		},
		[onDismiss],
	);

	return { onPointerDown, onClick };
}

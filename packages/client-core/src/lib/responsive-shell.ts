import { useEffect, useState } from "react";
import {
	SHELL_COMPACT_MAX_PX,
	SHELL_MEDIUM_MAX_PX,
	SHELL_SHORT_HEIGHT_MAX_PX,
	SHELL_SHORT_WIDTH_MAX_PX,
} from "./layout-metrics";

/** Shared width classes for native and browser shells. Compact also covers
 * short landscape viewports, where a persistent multi-column layout would
 * leave too little room for the transcript and software keyboard. */
export type ShellLayout = "compact" | "medium" | "wide";

export function shellLayoutForViewport(width: number, height: number): ShellLayout {
	// A media query cannot read a custom property, so these literals are built
	// from the shared constants instead of being typed twice; the compact query
	// is spelled out once below and reused by the hook.
	if (width <= SHELL_COMPACT_MAX_PX || (height <= SHELL_SHORT_HEIGHT_MAX_PX && width < SHELL_SHORT_WIDTH_MAX_PX + 1)) {
		return "compact";
	}
	return width <= SHELL_MEDIUM_MAX_PX ? "medium" : "wide";
}

/** The two queries the layout classes are read from, built from the shared
 *  breakpoints so a change in `layout-metrics.ts` reaches both the hook and
 *  `shell.css`. */
export const COMPACT_QUERY = `(max-width: ${SHELL_COMPACT_MAX_PX}px), (max-height: ${SHELL_SHORT_HEIGHT_MAX_PX}px) and (max-width: ${SHELL_SHORT_WIDTH_MAX_PX}px)`;
export const MEDIUM_QUERY = `(max-width: ${SHELL_MEDIUM_MAX_PX}px)`;

function readShellLayout(): ShellLayout {
	if (typeof window === "undefined" || !window.matchMedia) return "wide";
	if (window.matchMedia(COMPACT_QUERY).matches) return "compact";
	return window.matchMedia(MEDIUM_QUERY).matches ? "medium" : "wide";
}

export function useShellLayout(): ShellLayout {
	const [layout, setLayout] = useState<ShellLayout>(readShellLayout);
	useEffect(() => {
		if (typeof window === "undefined" || !window.matchMedia) return;
		const compact = window.matchMedia(COMPACT_QUERY);
		const medium = window.matchMedia(MEDIUM_QUERY);
		const update = (): void => setLayout(readShellLayout());
		update();
		compact.addEventListener("change", update);
		medium.addEventListener("change", update);
		return () => {
			compact.removeEventListener("change", update);
			medium.removeEventListener("change", update);
		};
	}, []);
	return layout;
}

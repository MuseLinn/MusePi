import { useEffect, useState } from "react";

/**
 * In-app Chat | inspector split ratios for foldable and tablet windows.
 *
 * HarmonyOS EasyGo snaps a draggable divider to 1:2, 1:1, and 2:1. The
 * WebView shell owns the same three stops so Chat + Files / Terminal /
 * Preview keep that contract on a single Index page.
 */

export const MOBILE_SPLIT_RATIOS = [1 / 3, 1 / 2, 2 / 3] as const;
export type MobileSplitRatio = (typeof MOBILE_SPLIT_RATIOS)[number];

export const MOBILE_SPLIT_RATIO_DEFAULT: MobileSplitRatio = 1 / 2;
export const MOBILE_SPLIT_RATIO_KEY = "musepi-mobile-inspector-split";
export const MOBILE_SPLIT_SNAP_PX = 28;
export const MOBILE_INSPECTOR_SPLIT_MIN_WIDTH_PX = 720;
export const MOBILE_INSPECTOR_SPLIT_MIN_SHORT_EDGE_PX = 600;

export function clampMobileSplitRatio(value: number): number {
	if (!Number.isFinite(value)) return MOBILE_SPLIT_RATIO_DEFAULT;
	return Math.min(2 / 3, Math.max(1 / 3, value));
}

export function snapMobileSplitRatio(value: number, widthPx: number): number {
	const clamped = clampMobileSplitRatio(value);
	if (!(widthPx > 0)) return clamped;
	let best: number = MOBILE_SPLIT_RATIO_DEFAULT;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const stop of MOBILE_SPLIT_RATIOS) {
		const dist = Math.abs(stop - clamped) * widthPx;
		if (dist < bestDist) {
			best = stop;
			bestDist = dist;
		}
	}
	return bestDist <= MOBILE_SPLIT_SNAP_PX ? best : clamped;
}

export function readStoredMobileSplitRatio(): number {
	if (typeof localStorage === "undefined") return MOBILE_SPLIT_RATIO_DEFAULT;
	const raw = localStorage.getItem(MOBILE_SPLIT_RATIO_KEY);
	if (raw === null) return MOBILE_SPLIT_RATIO_DEFAULT;
	return clampMobileSplitRatio(Number(raw));
}

export function storeMobileSplitRatio(value: number): void {
	if (typeof localStorage === "undefined") return;
	localStorage.setItem(MOBILE_SPLIT_RATIO_KEY, String(clampMobileSplitRatio(value)));
}

export function isMobileInspectorSplitActive(mobile: boolean, desktop: boolean): boolean {
	if (!mobile || desktop) return false;
	if (typeof window === "undefined") return false;
	const screenW = window.screen?.width ?? 0;
	const screenH = window.screen?.height ?? 0;
	const shortEdge =
		screenW > 0 && screenH > 0 ? Math.min(screenW, screenH) : Math.min(window.innerWidth, window.innerHeight);
	return (
		window.innerWidth >= MOBILE_INSPECTOR_SPLIT_MIN_WIDTH_PX && shortEdge >= MOBILE_INSPECTOR_SPLIT_MIN_SHORT_EDGE_PX
	);
}

/** Reactive wrapper: resize, rotation, and HarmonyOS window-form updates. */
export function useMobileInspectorSplitMode(mobile: boolean, desktop: boolean): boolean {
	const [split, setSplit] = useState(() => isMobileInspectorSplitActive(mobile, desktop));
	useEffect(() => {
		const sync = (): void => setSplit(isMobileInspectorSplitActive(mobile, desktop));
		sync();
		if (typeof window === "undefined") return;
		const mq = window.matchMedia?.(`(min-width: ${MOBILE_INSPECTOR_SPLIT_MIN_WIDTH_PX}px)`);
		mq?.addEventListener("change", sync);
		window.addEventListener("resize", sync);
		window.addEventListener("orientationchange", sync);
		return () => {
			mq?.removeEventListener("change", sync);
			window.removeEventListener("resize", sync);
			window.removeEventListener("orientationchange", sync);
		};
	}, [mobile, desktop]);
	return split;
}

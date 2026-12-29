import { motionDisabled } from "@musepi/client-motion";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef } from "react";
import type { BackProgress } from "./back-stack";
import { animateSpring, schemeSpring } from "./spring-motion";

export interface PredictiveBackStyle {
	readonly transform: string;
	readonly radiusFactor: number;
}

/** Pure mapping from predictive-back gesture progress `[0, 1]` and edge to visual transform. */
export function predictiveBackStyle(progress: number, edge: "left" | "right"): PredictiveBackStyle {
	const clamped = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
	const sign = edge === "left" ? 1 : -1;
	const tx = sign * 8 * clamped;
	const scale = 1 - 0.1 * clamped;
	return {
		transform: `translateX(${tx}px) scale(${scale})`,
		radiusFactor: clamped,
	};
}

function clearPredictiveBack(el: HTMLElement | null): void {
	if (!el) return;
	delete el.dataset.predictiveBack;
	el.style.removeProperty("--pb-progress");
	el.style.removeProperty("--pb-edge");
}

/**
 * Drive Android predictive-back preview transforms directly on `ref` via CSS
 * variables (`--pb-progress`, `--pb-edge`) and `data-predictive-back="active"`.
 *
 * Returns an `onProgress` handler to pass into an existing `useBackLayer`
 * registration — never registers a duplicate back layer.
 */
export function usePredictiveBack(ref: RefObject<HTMLElement | null>): (event: BackProgress) => void {
	const stopSpringRef = useRef<(() => void) | null>(null);
	const currentProgressRef = useRef(0);
	const activeElRef = useRef<HTMLElement | null>(null);

	const stopSpring = useCallback((): void => {
		if (stopSpringRef.current) {
			stopSpringRef.current();
			stopSpringRef.current = null;
		}
	}, []);

	useEffect(() => {
		return () => {
			stopSpring();
			clearPredictiveBack(activeElRef.current ?? ref.current);
			activeElRef.current = null;
			currentProgressRef.current = 0;
		};
	}, [ref, stopSpring]);

	return useCallback(
		(event: BackProgress): void => {
			const el = ref.current;
			if (!el || motionDisabled()) {
				stopSpring();
				clearPredictiveBack(el);
				currentProgressRef.current = 0;
				return;
			}
			activeElRef.current = el;

			if (event.phase === "start" || event.phase === "progress") {
				stopSpring();
				const clamped = Number.isFinite(event.progress) ? Math.min(1, Math.max(0, event.progress)) : 0;
				currentProgressRef.current = clamped;
				el.dataset.predictiveBack = "active";
				el.style.setProperty("--pb-progress", String(clamped));
				el.style.setProperty("--pb-edge", event.edge === "left" ? "1" : "-1");
				return;
			}

			if (event.phase === "commit") {
				stopSpring();
				currentProgressRef.current = 0;
				clearPredictiveBack(el);
				return;
			}

			// Cancel: spring back from current progress to 0 using spatialRelease.
			stopSpring();
			const start = currentProgressRef.current;
			if (start <= 0.001) {
				clearPredictiveBack(el);
				currentProgressRef.current = 0;
				return;
			}
			stopSpringRef.current = animateSpring(
				{ from: start, to: 0, ...schemeSpring("spatialRelease"), maxDuration: 0.6 },
				value => {
					const clamped = Math.max(0, value);
					currentProgressRef.current = clamped;
					el.style.setProperty("--pb-progress", String(clamped));
				},
				() => {
					stopSpringRef.current = null;
					currentProgressRef.current = 0;
					clearPredictiveBack(el);
				},
			);
		},
		[ref, stopSpring],
	);
}

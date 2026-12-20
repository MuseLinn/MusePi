import { type RefObject, useEffect } from "react";
import { type PointerLightOptions, registerPointerLightSurface } from "./pointer-light-bus";

/**
 * Subscribe a card or panel element to the shared pointer-light bus so its
 * spotlight wash and 1px accent rim react smoothly with zero per-card listeners.
 */
export function usePointerLight(ref: RefObject<HTMLElement | null>, options?: PointerLightOptions): void {
	const glowSize = options?.glowSize;
	const nearDistance = options?.nearDistance;
	const restingOpacity = options?.restingOpacity;
	const target = options?.target;

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		return registerPointerLightSurface(el, { glowSize, nearDistance, restingOpacity, target });
	}, [ref, glowSize, nearDistance, restingOpacity, target]);
}

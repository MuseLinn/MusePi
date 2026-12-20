import { motionDisabled } from "./motion-tokens";

export interface PointerLightOptions {
	/** Radius (px) within which the pointer lights this surface's inner wash. */
	glowSize?: number;
	/** Distance (px) beyond the surface edge where the 1px rim starts reacting. */
	nearDistance?: number;
	/** Resting opacity of the inner spotlight wash (0..1). */
	restingOpacity?: number;
	/** Optional element whose inline CSS variables receive the coordinates. Defaults to `element`. */
	target?: HTMLElement | null;
}

interface SurfaceEntry {
	element: HTMLElement;
	target: HTMLElement;
	glowSize: number;
	nearDistance: number;
	restingOpacity: number;
	rect: DOMRect | null;
	lastX: number;
	lastY: number;
	lastStrength: number;
	lastEdge: number;
	dirty: boolean;
}

function edgeDistance(px: number, py: number, left: number, top: number, right: number, bottom: number): number {
	const dx = px < left ? left - px : px > right ? px - right : 0;
	const dy = py < top ? top - py : py > bottom ? py - bottom : 0;
	return Math.hypot(dx, dy);
}

/**
 * Pure computation for a surface's spotlight & near-field rim strengths.
 * Exported for deterministic contract testing without DOM layout.
 */
export function computePointerLight(
	pointerX: number,
	pointerY: number,
	rect: { left: number; top: number; width: number; height: number },
	nearDistance: number,
	restingOpacity: number,
): { localX: number; localY: number; strength: number; edgeAlpha: number; inside: boolean } {
	const right = rect.left + rect.width;
	const bottom = rect.top + rect.height;
	const dist = edgeDistance(pointerX, pointerY, rect.left, rect.top, right, bottom);
	const inside = dist === 0;
	const localX = pointerX - rect.left;
	const localY = pointerY - rect.top;
	const strength = inside ? 1 : restingOpacity;
	const safeNear = Math.max(1, nearDistance);
	const edgeAlpha = dist >= safeNear ? 0 : Number((1 - dist / safeNear).toFixed(3));
	return { localX, localY, strength, edgeAlpha, inside };
}

class PointerLightBus {
	#entries = new Set<SurfaceEntry>();
	#resizeObserver: ResizeObserver | null = null;
	#pointerX = -9999;
	#pointerY = -9999;
	#rafId = 0;
	#bound = false;
	#blurred = false;

	register(element: HTMLElement, options: PointerLightOptions = {}): () => void {
		const entry: SurfaceEntry = {
			element,
			target: options.target ?? element,
			glowSize: options.glowSize ?? 240,
			nearDistance: options.nearDistance ?? 160,
			restingOpacity: options.restingOpacity ?? 0.25,
			rect: null,
			lastX: Number.NaN,
			lastY: Number.NaN,
			lastStrength: Number.NaN,
			lastEdge: Number.NaN,
			dirty: true,
		};
		this.#entries.add(entry);
		this.#seedStyle(entry);
		this.#ensureBound();
		this.#observe(element);
		if (this.#pointerX > -9000) this.#schedule();

		return () => {
			this.#entries.delete(entry);
			this.#resizeObserver?.unobserve(element);
			this.#clearStyle(entry);
			if (this.#entries.size === 0) {
				this.#teardown();
			}
		};
	}

	#seedStyle(entry: SurfaceEntry): void {
		entry.target.style.setProperty("--gui-ptr-size", `${entry.glowSize}px`);
		entry.target.style.setProperty("--gui-ptr-strength", String(entry.restingOpacity));
		entry.target.style.setProperty("--gui-ptr-edge-a", "0");
	}

	#clearStyle(entry: SurfaceEntry): void {
		entry.target.style.removeProperty("--gui-ptr-x");
		entry.target.style.removeProperty("--gui-ptr-y");
		entry.target.style.removeProperty("--gui-ptr-strength");
		entry.target.style.removeProperty("--gui-ptr-edge-a");
		entry.target.style.removeProperty("--gui-ptr-size");
	}

	#observe(element: HTMLElement): void {
		if (typeof ResizeObserver === "undefined") return;
		if (!this.#resizeObserver) {
			this.#resizeObserver = new ResizeObserver(records => {
				const targets = new Set(records.map(r => r.target));
				for (const entry of this.#entries) {
					if (targets.has(entry.element)) {
						entry.dirty = true;
					}
				}
				if (this.#pointerX > -9000) this.#schedule();
			});
		}
		this.#resizeObserver.observe(element);
	}

	#ensureBound(): void {
		if (this.#bound || typeof window === "undefined") return;
		this.#bound = true;
		window.addEventListener("pointermove", this.#onPointerMove, { passive: true });
		window.addEventListener("pointerleave", this.#onPointerLeave, { passive: true });
		window.addEventListener("scroll", this.#onInvalidateAll, { capture: true, passive: true });
		window.addEventListener("resize", this.#onInvalidateAll, { passive: true });
		window.addEventListener("blur", this.#onBlur);
		window.addEventListener("focus", this.#onFocus);
		document.addEventListener("visibilitychange", this.#onVisibilityChange);
	}

	#teardown(): void {
		if (this.#rafId && typeof cancelAnimationFrame !== "undefined") {
			cancelAnimationFrame(this.#rafId);
			this.#rafId = 0;
		}
		this.#resizeObserver?.disconnect();
		this.#resizeObserver = null;
		if (!this.#bound || typeof window === "undefined") return;
		this.#bound = false;
		window.removeEventListener("pointermove", this.#onPointerMove);
		window.removeEventListener("pointerleave", this.#onPointerLeave);
		window.removeEventListener("scroll", this.#onInvalidateAll, true);
		window.removeEventListener("resize", this.#onInvalidateAll);
		window.removeEventListener("blur", this.#onBlur);
		window.removeEventListener("focus", this.#onFocus);
		document.removeEventListener("visibilitychange", this.#onVisibilityChange);
	}

	#resetAll(): void {
		this.#pointerX = -9999;
		this.#pointerY = -9999;
		for (const entry of this.#entries) {
			if (entry.lastEdge !== 0) {
				entry.lastEdge = 0;
				entry.target.style.setProperty("--gui-ptr-edge-a", "0");
			}
			if (entry.lastStrength !== entry.restingOpacity) {
				entry.lastStrength = entry.restingOpacity;
				entry.target.style.setProperty("--gui-ptr-strength", String(entry.restingOpacity));
			}
		}
	}

	#onPointerMove = (event: PointerEvent): void => {
		if (this.#blurred || document.hidden || motionDisabled()) return;
		this.#pointerX = event.clientX;
		this.#pointerY = event.clientY;
		this.#schedule();
	};

	#onPointerLeave = (): void => {
		this.#resetAll();
	};

	#onInvalidateAll = (): void => {
		for (const entry of this.#entries) {
			entry.dirty = true;
		}
		if (!this.#blurred && !document.hidden && this.#pointerX > -9000) {
			this.#schedule();
		}
	};

	#onBlur = (): void => {
		this.#blurred = true;
		this.#resetAll();
	};

	#onFocus = (): void => {
		this.#blurred = false;
	};

	#onVisibilityChange = (): void => {
		if (document.hidden) {
			this.#resetAll();
		}
	};

	#schedule(): void {
		if (this.#rafId || typeof requestAnimationFrame === "undefined") return;
		this.#rafId = requestAnimationFrame(this.#flush);
	}

	#flush = (): void => {
		this.#rafId = 0;
		if (this.#blurred || document.hidden || motionDisabled()) {
			this.#resetAll();
			return;
		}

		// Read phase: refresh only dirty rects to avoid layout thrashing.
		for (const entry of this.#entries) {
			if (!entry.element.isConnected) continue;
			if (entry.dirty || !entry.rect) {
				entry.rect = entry.element.getBoundingClientRect();
				entry.dirty = false;
			}
		}

		// Write phase: emit CSS variables only on meaningful deltas.
		for (const entry of this.#entries) {
			const rect = entry.rect;
			if (!rect || rect.width < 2 || rect.height < 2) continue;

			const state = computePointerLight(
				this.#pointerX,
				this.#pointerY,
				rect,
				entry.nearDistance,
				entry.restingOpacity,
			);

			if (state.edgeAlpha > 0) {
				if (Number.isNaN(entry.lastX) || Math.abs(state.localX - entry.lastX) >= 0.5) {
					entry.lastX = state.localX;
					entry.target.style.setProperty("--gui-ptr-x", `${Math.round(state.localX * 2) / 2}px`);
				}
				if (Number.isNaN(entry.lastY) || Math.abs(state.localY - entry.lastY) >= 0.5) {
					entry.lastY = state.localY;
					entry.target.style.setProperty("--gui-ptr-y", `${Math.round(state.localY * 2) / 2}px`);
				}
			}

			if (entry.lastStrength !== state.strength) {
				entry.lastStrength = state.strength;
				entry.target.style.setProperty("--gui-ptr-strength", String(state.strength));
			}

			if (entry.lastEdge !== state.edgeAlpha) {
				entry.lastEdge = state.edgeAlpha;
				entry.target.style.setProperty("--gui-ptr-edge-a", String(state.edgeAlpha));
			}
		}
	};
}

const singleton = new PointerLightBus();

export function registerPointerLightSurface(element: HTMLElement, options?: PointerLightOptions): () => void {
	return singleton.register(element, options);
}

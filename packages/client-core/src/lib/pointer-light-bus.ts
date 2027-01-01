import { motionDisabled } from "@musepi/client-motion/client";
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";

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

export const DEFAULT_AUTO_POINTER_LIGHT_SELECTOR = [
	".gui-edge-glow",
	".gui-settings-group-card",
	".gui-layout-card",
	".gui-pet-card",
	".gui-pet-capsule-preview",
	".gui-pet-trigger",
	".gui-pixel-editor",
	".gui-github-card",
	".gui-usage-panel",
	".gui-schema-card",
	".gui-provider-card",
	".gui-overview-attention",
	".gui-overview-card",
	".gui-overview-link",
	".gui-knowledge-card",
	".gui-agent-card",
	".gui-cap-card",
	".gui-skill-market-card",
	".gui-skill-market-fcard",
	// Floating glass menus, context menus, dialogs, palettes & popovers (prism parity).
	// CSS paints their 1.5px pointer rim on ::before so .gui-liquid-glass::after stays untouched.
	".gui-menu-popup",
	".gui-context-menu",
	".gui-dialog",
	".gui-palette",
	".gui-hover-card",
	".gui-onboarding-card",
	".gui-task-modal-card",
	".gui-action-toast-pane",
	".gui-update-toast-pane",
	".gui-btw-card",
	".gui-suggest-chip",
	".gui-agent-island-body",
	// Mobile touch surfaces sharing the same optical bus.
	".sh-connect-method",
	".sh-approval",
	".sh-mobile-island .gui-agent-island",
].join(", ");

class PointerLightBus {
	#entries = new Set<SurfaceEntry>();
	#elementCounts = new Map<HTMLElement, number>();
	#autoDisposers = new Map<HTMLElement, () => void>();
	#autoObserver: MutationObserver | null = null;
	#autoScanRaf = 0;
	#unobservers = new Map<HTMLElement, () => void>();
	#pointerX = -9999;
	#pointerY = -9999;
	#rafId = 0;
	#touchDecayTimer: ReturnType<typeof setTimeout> | null = null;
	#bound = false;
	#blurred = false;

	hasElement(element: HTMLElement): boolean {
		return (this.#elementCounts.get(element) ?? 0) > 0;
	}

	register(element: HTMLElement, options: PointerLightOptions = {}): () => void {
		const entry: SurfaceEntry = {
			element,
			target: options.target ?? element,
			glowSize: options.glowSize ?? 180,
			nearDistance: options.nearDistance ?? 180,
			restingOpacity: options.restingOpacity ?? 0,
			rect: null,
			lastX: Number.NaN,
			lastY: Number.NaN,
			lastStrength: Number.NaN,
			lastEdge: Number.NaN,
			dirty: true,
		};
		this.#entries.add(entry);
		this.#elementCounts.set(element, (this.#elementCounts.get(element) ?? 0) + 1);
		this.#seedStyle(entry);
		this.#ensureBound();
		this.#observe(element);
		if (this.#pointerX > -9000) this.#schedule();

		return () => {
			this.#entries.delete(entry);
			const nextCount = (this.#elementCounts.get(element) ?? 1) - 1;
			if (nextCount <= 0) {
				this.#elementCounts.delete(element);
				const unobserve = this.#unobservers.get(element);
				if (unobserve) {
					this.#unobservers.delete(element);
					unobserve();
				}
				this.#clearStyle(entry);
			} else {
				this.#elementCounts.set(element, nextCount);
			}
			if (this.#entries.size === 0) {
				this.#teardown();
			}
		};
	}

	initAutoBind(selector = DEFAULT_AUTO_POINTER_LIGHT_SELECTOR): () => void {
		if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
		const pendingRoots = new Set<HTMLElement>();
		let pendingRemoval = false;
		const registerMatches = (root: HTMLElement | Document): boolean => {
			let changed = false;
			const registerOne = (el: HTMLElement): void => {
				// Avoid double-painting a context menu hosted inside a .gui-menu-popup shell.
				if (el.classList.contains("gui-context-menu") && el.closest(".gui-menu-popup")) return;
				if (this.#autoDisposers.has(el) || this.hasElement(el)) return;
				const dispose = this.register(el, { glowSize: 180, nearDistance: 180, restingOpacity: 0 });
				this.#autoDisposers.set(el, dispose);
				changed = true;
			};
			if (root instanceof HTMLElement && root.matches(selector)) {
				registerOne(root);
			}
			if (root instanceof Document || root.firstElementChild !== null) {
				for (const el of root.querySelectorAll<HTMLElement>(selector)) {
					registerOne(el);
				}
			}
			return changed;
		};
		const flushPending = (): void => {
			this.#autoScanRaf = 0;
			let changed = false;
			if (pendingRemoval) {
				pendingRemoval = false;
				for (const [el, dispose] of this.#autoDisposers) {
					if (!el.isConnected) {
						dispose();
						this.#autoDisposers.delete(el);
						changed = true;
					}
				}
			}
			if (pendingRoots.size > 0) {
				const roots = Array.from(pendingRoots);
				pendingRoots.clear();
				for (const root of roots) {
					if (!root.isConnected) continue;
					if (registerMatches(root)) changed = true;
				}
			}
			if (changed) {
				for (const entry of this.#entries) entry.dirty = true;
				if (!this.#blurred && !document.hidden && this.#pointerX > -9000) this.#schedule();
			}
		};
		const scheduleFlush = (): void => {
			if (this.#autoScanRaf || typeof requestAnimationFrame === "undefined") return;
			this.#autoScanRaf = requestAnimationFrame(flushPending);
		};
		registerMatches(document);
		this.#autoObserver?.disconnect();
		this.#autoObserver = new MutationObserver(records => {
			let dirty = false;
			for (const rec of records) {
				if (rec.removedNodes.length > 0 && this.#autoDisposers.size > 0) {
					pendingRemoval = true;
					dirty = true;
				}
				for (const node of rec.addedNodes) {
					if (!(node instanceof HTMLElement)) continue;
					// Ignore streaming inline text spans with no element children unless they match.
					if (node.firstElementChild === null && !node.matches(selector)) continue;
					pendingRoots.add(node);
					dirty = true;
				}
			}
			if (dirty) scheduleFlush();
		});
		this.#autoObserver.observe(document.body, { childList: true, subtree: true });
		return () => {
			if (this.#autoScanRaf && typeof cancelAnimationFrame !== "undefined") {
				cancelAnimationFrame(this.#autoScanRaf);
				this.#autoScanRaf = 0;
			}
			pendingRoots.clear();
			pendingRemoval = false;
			this.#autoObserver?.disconnect();
			this.#autoObserver = null;
			for (const dispose of this.#autoDisposers.values()) dispose();
			this.#autoDisposers.clear();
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
		if (this.#unobservers.has(element)) return;
		const unobserve = observeResize(element, () => {
			for (const entry of this.#entries) {
				if (entry.element === element) {
					entry.dirty = true;
				}
			}
			if (this.#pointerX > -9000) this.#schedule();
		});
		this.#unobservers.set(element, unobserve);
	}

	#ensureBound(): void {
		if (this.#bound || typeof window === "undefined") return;
		this.#bound = true;
		window.addEventListener("pointermove", this.#onPointerMove, { passive: true });
		window.addEventListener("pointerdown", this.#onPointerDown, { passive: true });
		window.addEventListener("pointerup", this.#onPointerUpOrCancel, { passive: true });
		window.addEventListener("pointercancel", this.#onPointerUpOrCancel, { passive: true });
		window.addEventListener("contextmenu", this.#onContextMenu, { passive: true, capture: true });
		window.addEventListener("pointerleave", this.#onPointerLeave, { passive: true });
		window.addEventListener("scroll", this.#onScroll, { capture: true, passive: true });
		window.addEventListener("resize", this.#onInvalidateAll, { passive: true });
		window.addEventListener("transitionrun", this.#onTransitionRun, { capture: true, passive: true });
		window.addEventListener("transitionend", this.#onTransitionEnd, { capture: true, passive: true });
		window.addEventListener("transitioncancel", this.#onTransitionEnd, { capture: true, passive: true });
		window.addEventListener("blur", this.#onBlur);
		window.addEventListener("focus", this.#onFocus);
		document.addEventListener("visibilitychange", this.#onVisibilityChange);
	}

	#teardown(): void {
		if (this.#rafId && typeof cancelAnimationFrame !== "undefined") {
			cancelAnimationFrame(this.#rafId);
			this.#rafId = 0;
		}
		if (this.#touchDecayTimer !== null) {
			clearTimeout(this.#touchDecayTimer);
			this.#touchDecayTimer = null;
		}
		this.#pointerX = -9999;
		this.#pointerY = -9999;
		for (const unobserve of this.#unobservers.values()) unobserve();
		this.#unobservers.clear();
		this.#activeTransitionTargets.clear();
		if (!this.#bound || typeof window === "undefined") return;
		this.#bound = false;
		window.removeEventListener("pointermove", this.#onPointerMove);
		window.removeEventListener("pointerdown", this.#onPointerDown);
		window.removeEventListener("pointerup", this.#onPointerUpOrCancel);
		window.removeEventListener("pointercancel", this.#onPointerUpOrCancel);
		window.removeEventListener("contextmenu", this.#onContextMenu, { capture: true });
		window.removeEventListener("pointerleave", this.#onPointerLeave);
		window.removeEventListener("scroll", this.#onScroll, true);
		window.removeEventListener("resize", this.#onInvalidateAll);
		window.removeEventListener("transitionrun", this.#onTransitionRun, true);
		window.removeEventListener("transitionend", this.#onTransitionEnd, true);
		window.removeEventListener("transitioncancel", this.#onTransitionEnd, true);
		window.removeEventListener("blur", this.#onBlur);
		window.removeEventListener("focus", this.#onFocus);
		document.removeEventListener("visibilitychange", this.#onVisibilityChange);
	}

	#activeTransitionTargets = new Set<EventTarget>();

	#isLayoutTransition(event: TransitionEvent): boolean {
		const prop = event.propertyName;
		// Intentionally omit `transform`: card hover lifts (`translateY(-1px)`)
		// are compositor-only on the hovered element and must not force
		// synchronous getBoundingClientRect() across every surface on every frame.
		return (
			prop === "height" ||
			prop === "max-height" ||
			prop === "width" ||
			prop === "max-width" ||
			prop === "margin-top" ||
			prop === "padding-top"
		);
	}

	#onTransitionRun = (event: Event): void => {
		if (!this.#isLayoutTransition(event as TransitionEvent)) return;
		if (event.target) this.#activeTransitionTargets.add(event.target);
		this.#onInvalidateAll();
	};

	#onTransitionEnd = (event: Event): void => {
		if (!this.#isLayoutTransition(event as TransitionEvent)) return;
		if (event.target) this.#activeTransitionTargets.delete(event.target);
		this.#onInvalidateAll();
	};

	#resetAll(): void {
		if (this.#touchDecayTimer !== null) {
			clearTimeout(this.#touchDecayTimer);
			this.#touchDecayTimer = null;
		}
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

	#isResizing(): boolean {
		if (typeof document === "undefined") return false;
		const cl = document.body?.classList;
		return Boolean(cl && (cl.contains("gui-resizing") || cl.contains("gui-window-resizing")));
	}

	#onPointerMove = (event: PointerEvent): void => {
		if (this.#blurred || document.hidden || motionDisabled() || this.#isResizing()) return;
		this.#pointerX = event.clientX;
		this.#pointerY = event.clientY;
		this.#schedule();
	};

	#onPointerDown = (event: PointerEvent): void => {
		if (this.#blurred || document.hidden || motionDisabled() || this.#isResizing()) return;
		if (this.#touchDecayTimer !== null) {
			clearTimeout(this.#touchDecayTimer);
			this.#touchDecayTimer = null;
		}
		this.#pointerX = event.clientX;
		this.#pointerY = event.clientY;
		this.#schedule();
	};

	#onPointerUpOrCancel = (event: PointerEvent): void => {
		if (event.pointerType !== "touch") return;
		if (this.#touchDecayTimer !== null) clearTimeout(this.#touchDecayTimer);
		this.#touchDecayTimer = setTimeout(() => {
			this.#touchDecayTimer = null;
			this.#resetAll();
		}, 220);
	};

	#onContextMenu = (event: MouseEvent): void => {
		if (this.#blurred || document.hidden || motionDisabled()) return;
		if (event.clientX === 0 && event.clientY === 0) return;
		this.#pointerX = event.clientX;
		this.#pointerY = event.clientY;
		this.#schedule();
	};

	#onPointerLeave = (): void => {
		this.#resetAll();
	};

	#onScroll = (event: Event): void => {
		const target = event.target;
		if (target instanceof Element) {
			let hit = false;
			for (const entry of this.#entries) {
				if (target.contains(entry.element)) {
					entry.dirty = true;
					hit = true;
				}
			}
			if (hit && !this.#blurred && !document.hidden && this.#pointerX > -9000 && !this.#isResizing()) {
				this.#schedule();
			}
			return;
		}
		this.#onInvalidateAll();
	};

	#onInvalidateAll = (): void => {
		for (const entry of this.#entries) {
			entry.dirty = true;
		}
		if (!this.#blurred && !document.hidden && this.#pointerX > -9000 && !this.#isResizing()) {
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
		if (this.#isResizing()) {
			for (const entry of this.#entries) entry.dirty = true;
			return;
		}

		// Read phase: reuse cached rects during steady pointer motion so hovering
		// across cards never forces synchronous layout across the whole page.
		// Only re-measure dirty entries, newly mounted nodes, or while a layout
		// transition (e.g. HeightMorph) is actively shifting geometry.
		for (const target of this.#activeTransitionTargets) {
			if (target instanceof Node && !target.isConnected) {
				this.#activeTransitionTargets.delete(target);
			}
		}
		const forceRead = this.#activeTransitionTargets.size > 0;
		for (const entry of this.#entries) {
			if (!entry.element.isConnected) continue;
			// Skip `[hidden]` / `[inert]` AND `display: none` subtrees (inactive keep-alive
			// tabs) without triggering synchronous layout reads across hidden cards.
			// Check `[hidden]/[inert]` first so DOM shims whose `checkVisibility()` always
			// returns `true` still skip them accurately.
			const isHidden =
				Boolean(entry.element.closest("[hidden], [inert]")) ||
				(typeof entry.element.checkVisibility === "function" && !entry.element.checkVisibility());
			if (isHidden) {
				entry.rect = null;
				entry.dirty = true;
				continue;
			}
			if (forceRead || entry.dirty || !entry.rect) {
				const measured = entry.element.getBoundingClientRect();
				if (measured.width >= 2 && measured.height >= 2) {
					entry.rect = measured;
					entry.dirty = false;
				} else {
					entry.rect = null;
					entry.dirty = true;
				}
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

export function initPointerLightAutoBind(selector?: string): () => void {
	return singleton.initAutoBind(selector);
}

export function hasPointerLightSurface(element: HTMLElement): boolean {
	return singleton.hasElement(element);
}

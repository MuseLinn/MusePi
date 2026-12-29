/**
 * Back-key layer stack for the Capacitor Android shell.
 *
 * Every modal overlay registers its own close handler with a priority.
 * On the Android back key press, `dispatchBack()` iterates from highest
 * priority (topmost modal) to lowest, stopping at the first handler that
 * returns `true` (consumed). This prevents "one back press closes two
 * layers" — the bug that occurs when every component listens independently
 * on the shared `musepi:back` CustomEvent.
 *
 * Priority values (design doc §3.2 z-order alignment):
 *   100 — AgentDrawer (most modal)
 *    95 — QrScanner (ConnectScreen)
 *    90 — SessionsSheet
 *    85 — HostManager
 *    80 — AgentsRail
 *    60 — Panel (board/scheduled/files)
 *    40 — Workspace back (session → directory)
 *    30 — An expanded accordion on the connect screen (pair code, link)
 *
 * Only the Capacitor native shell calls `dispatchBack()` — the browser
 * history path is unaffected. Registering a handler in a non-native shell
 * is harmless (no call ever reaches it).
 */

import { useEffect, useRef } from "react";

export interface BackProgress {
	phase: "start" | "progress" | "cancel" | "commit";
	progress: number;
	edge: "left" | "right";
}

type BackHandler = () => boolean;
type BackProgressHandler = (event: BackProgress) => void;

interface BackLayer {
	id: number;
	priority: number;
	handler: BackHandler;
	onProgress?: BackProgressHandler;
}

const layers: BackLayer[] = [];
let nextId = 0;
/** Notified after any registration change, with the new depth. */
const depthListeners = new Set<(depth: number) => void>();

function notifyDepth(): void {
	for (const listener of depthListeners) listener(layers.length);
}

/**
 * Register a back-key handler. The handler is called when the Android back
 * key is pressed, from highest-priority handler down. Returns an unregister
 * function.
 *
 * Handlers are called in priority order; the first one returning `true`
 * (consumed) stops the iteration. When `dispatchBack()` returns `false`,
 * the shell falls through to `history.back()` or `exitApp()`.
 */
export function registerBackLayer(
	priority: number,
	handler: BackHandler,
	onProgress?: BackProgressHandler,
): () => void {
	const layer: BackLayer = { id: nextId++, priority, handler, onProgress };
	layers.push(layer);
	notifyDepth();
	return () => {
		const i = layers.indexOf(layer);
		if (i >= 0) {
			layers.splice(i, 1);
			notifyDepth();
		}
	};
}

/**
 * Depth of the layer stack right now.
 *
 * Native shells that cannot wait for an asynchronous round trip need this
 * synchronously: HarmonyOS `onBackPress()` must answer "did the page consume
 * it?" on the spot, while `runJavaScript()` is async. The page therefore
 * mirrors this number into the shell through `harmonyNative.setBackDepth()`.
 */
export function backLayerDepth(): number {
	return layers.length;
}

/** Subscribe to depth changes (fires once per register/unregister). */
export function subscribeBackLayers(listener: (depth: number) => void): () => void {
	depthListeners.add(listener);
	listener(layers.length);
	return () => {
		depthListeners.delete(listener);
	};
}

function sortedLayers(): BackLayer[] {
	// Sort by priority descending; stable within same priority (earlier id first).
	return [...layers].sort((a, b) => b.priority - a.priority || a.id - b.id);
}

/** Consume the back press: try handlers from highest priority down. */
export function dispatchBack(): boolean {
	for (const layer of sortedLayers()) {
		if (layer.handler()) return true;
	}
	return false;
}

/**
 * Deliver predictive-back gesture progress strictly to the topmost layer.
 * Returns `true` if that topmost layer has an `onProgress` callback; never
 * falls through to lower layers.
 */
export function dispatchBackProgress(event: BackProgress): boolean {
	const top = sortedLayers()[0];
	if (!top?.onProgress) return false;
	top.onProgress(event);
	return true;
}

/** Reset all registered layers. Used in tests between test cases. */
export function resetBackLayers(): void {
	layers.length = 0;
	nextId = 0;
	notifyDepth();
}

/**
 * React hook: registers a back-layer handler while `active` is true.
 * Both handlers are kept in refs so they always read the latest closure
 * without re-registering on every render.
 */
export function useBackLayer(
	priority: number,
	active: boolean,
	handler: BackHandler,
	onProgress?: BackProgressHandler,
): void {
	const ref = useRef(handler);
	ref.current = handler;
	const progressRef = useRef(onProgress);
	progressRef.current = onProgress;
	const hasProgress = onProgress !== undefined;
	useEffect(() => {
		if (!active) return;
		return registerBackLayer(
			priority,
			() => ref.current(),
			hasProgress ? event => progressRef.current?.(event) : undefined,
		);
	}, [priority, active, hasProgress]);
}

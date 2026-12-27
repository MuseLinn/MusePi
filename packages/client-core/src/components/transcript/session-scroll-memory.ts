/**
 * Per-session viewport scroll anchor memory (in-memory LRU).
 *
 * Stores a semantic row anchor (`data-entry-key` + pixel offset from the
 * scroller top) rather than a bare `scrollTop` so font, width, or fold reflows
 * still land back on the row the reader was inspecting. Leaving a session at
 * the bottom deletes its entry so returning continues to follow the tail.
 */

export interface SessionScrollAnchor {
	/** Row key (`data-entry-key`) of the topmost visible row in the viewport. */
	readonly key: string;
	/** Offset in px of the row's top edge from the scroller top (`rowRect.top - scrollerRect.top`). */
	readonly offset: number;
}

export const SESSION_SCROLL_MEMORY_LIMIT = 100;

const sessionScrollAnchors = new Map<string, SessionScrollAnchor>();

export function readSessionScrollAnchor(sessionKey: string): SessionScrollAnchor | null {
	const hit = sessionScrollAnchors.get(sessionKey);
	if (!hit) return null;
	sessionScrollAnchors.delete(sessionKey);
	sessionScrollAnchors.set(sessionKey, hit);
	return hit;
}

export function rememberSessionScrollAnchor(sessionKey: string, anchor: SessionScrollAnchor | null): void {
	sessionScrollAnchors.delete(sessionKey);
	if (!anchor) return;
	sessionScrollAnchors.set(sessionKey, anchor);
	while (sessionScrollAnchors.size > SESSION_SCROLL_MEMORY_LIMIT) {
		const oldest = sessionScrollAnchors.keys().next().value;
		if (oldest === undefined) break;
		sessionScrollAnchors.delete(oldest);
	}
}

export function rememberOutgoingSessionScrollAnchor(
	sessionKey: string,
	atBottom: boolean,
	anchor: SessionScrollAnchor | null,
): void {
	if (!atBottom && anchor === null) return;
	rememberSessionScrollAnchor(sessionKey, atBottom ? null : anchor);
}

/**
 * Capture the first mounted `[data-row-index][data-entry-key]` row intersecting
 * the scroller viewport using client-rect coordinates (independent of
 * `offsetParent` nesting).
 */
export function captureViewportAnchor(scroller: HTMLElement): SessionScrollAnchor | null {
	const scrollerRect = scroller.getBoundingClientRect();
	const top = scrollerRect.top;
	let bestStable: { key: string; offset: number; order: number } | null = null;
	let bestAny: { key: string; offset: number; order: number } | null = null;
	for (const el of scroller.querySelectorAll<HTMLElement>("[data-row-index]")) {
		const index = Number(el.dataset.rowIndex);
		const key = el.dataset.entryKey;
		if (!Number.isFinite(index) || key === undefined) continue;
		const rect = el.getBoundingClientRect();
		if (rect.height === 0 && rect.width === 0) continue;
		if (rect.bottom <= top + 1) continue;
		const candidate = { key, offset: rect.top - top, order: index };
		if (bestAny === null || index < bestAny.order) bestAny = candidate;
		// Synthetic fold/activity keys shift when older history prepends change
		// entry indices; prefer an entry-id key when one is visible.
		if (!key.startsWith("fold:") && !key.startsWith("activity:")) {
			if (bestStable === null || index < bestStable.order) bestStable = candidate;
		}
	}
	const best = bestStable ?? bestAny;
	return best === null ? null : { key: best.key, offset: best.offset };
}

export function clearSessionScrollMemory(): void {
	sessionScrollAnchors.clear();
}

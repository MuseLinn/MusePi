/**
 * Window navigation history for the header's back/forward arrows.
 *
 * A *place* is where the window IS, not what it shows: a rail destination
 * (`home` / `board` / `scheduled` / `capability` / `prboard` /
 * `notifications`, or `ext:<id>` for a contributed lane), or the settings
 * shell (`settings`). Session switches are deliberately NOT places — they
 * are content inside `home`, and pushing one per click would fill the
 * stack with sidebar taps and make Back mean "previous chat I glanced
 * at" instead of "previous place I went".
 *
 * Pure state transitions only; app.tsx owns deriving the current place
 * from its view flags, feeding user navigations in, and applying a place
 * when the arrows move. Same-target pushes collapse (two equal neighbours
 * would make Back land where you already are), a push after going back
 * truncates the forward tail (browser semantics), and the stack is capped
 * so a long session cannot grow it without bound.
 */

export type NavPlace = string;

export interface NavHistory {
	stack: NavPlace[];
	index: number;
}

const MAX_PLACES = 50;

export function createNavHistory(initial: NavPlace): NavHistory {
	return { stack: [initial], index: 0 };
}

export function currentNavPlace(history: NavHistory): NavPlace {
	return history.stack[history.index] ?? history.stack[0] ?? "home";
}

export function canGoBack(history: NavHistory): boolean {
	return history.index > 0;
}

export function canGoForward(history: NavHistory): boolean {
	return history.index < history.stack.length - 1;
}

/** Record a user navigation. Going to the place you are already on (or whose
 *  push is interrupted by the same 150ms view swap landing twice) is a no-op,
 *  so Back never targets the current place. */
export function pushNavPlace(history: NavHistory, place: NavPlace): NavHistory {
	if (currentNavPlace(history) === place) return history;
	const stack = [...history.stack.slice(0, history.index + 1), place];
	return {
		stack: stack.length > MAX_PLACES ? stack.slice(stack.length - MAX_PLACES) : stack,
		index: Math.min(history.index + 1, MAX_PLACES - 1),
	};
}

export function goBack(history: NavHistory): { history: NavHistory; place: NavPlace | null } {
	if (!canGoBack(history)) return { history, place: null };
	const index = history.index - 1;
	return { history: { stack: history.stack, index }, place: history.stack[index] ?? null };
}

export function goForward(history: NavHistory): { history: NavHistory; place: NavPlace | null } {
	if (!canGoForward(history)) return { history, place: null };
	const index = history.index + 1;
	return { history: { stack: history.stack, index }, place: history.stack[index] ?? null };
}

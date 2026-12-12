/**
 * The island's brief notices: "memory updated", and whatever else earns one.
 *
 * Why this is its own hook rather than a prop: a notice is **transient state
 * that outlives the event that caused it**. The event arrives once (a memory
 * write finished), the notice has to stay readable for a couple of seconds, and
 * then leave without a trace. Modelling that as a prop means every caller has to
 * own a timer; modelled here, a caller only says "this just happened".
 *
 * Three rules, each from a way this goes wrong:
 *
 * - **One at a time.** Two notices stacked would push the island taller than the
 *   52px band the transcript reserves for it. A newer notice replaces the
 *   current one rather than queueing — a queue means the island shows a stale
 *   message after the moment that made it worth showing has passed.
 * - **The same notice twice in a row does not restart.** A memory write can fire
 *   several times in a burst (one per saved entry); re-arming on each would keep
 *   the island saying the same thing for ten seconds.
 * - **Reduced motion shortens, never removes.** The notice is information, not
 *   decoration — the fade is what gets dropped, not the text.
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** One thing worth showing for a moment. */
export interface IslandNotice {
	/** What kind of thing happened. Drives the icon and the tone. */
	kind: "memory" | "saved" | "learned" | "error";
	/** Already-translated text. Short: it shares a line with the agent's state. */
	text: string;
	/** Where it came from, for the tooltip — the full sentence when the line is
	 *  abbreviated. Optional. */
	title?: string;
}

/** How long a notice stays on screen. Long enough to read five characters,
 *  short enough that it does not become part of the interface. Not exported:
 *  the only reader is the hook's default, and a constant nothing else imports
 *  reads as configuration that does not exist. */
const ISLAND_NOTICE_MS = 2600;

/**
 * Hold one transient notice.
 *
 * @returns the notice to render (null when none) and a function to post one.
 */
export function useIslandNotice(durationMs: number = ISLAND_NOTICE_MS): {
	notice: IslandNotice | null;
	post(next: IslandNotice): void;
} {
	const [notice, setNotice] = useState<IslandNotice | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	// The most recent notice, so a repeat can be recognised without re-arming.
	const last = useRef<IslandNotice | null>(null);

	const clear = useCallback((): void => {
		if (timer.current !== null) {
			clearTimeout(timer.current);
			timer.current = null;
		}
	}, []);

	const post = useCallback(
		(next: IslandNotice): void => {
			// Same notice, still showing: leave its timer alone. A burst of memory
			// writes must not extend the message indefinitely.
			if (last.current && last.current.kind === next.kind && last.current.text === next.text) return;
			clear();
			last.current = next;
			setNotice(next);
			timer.current = setTimeout(() => {
				timer.current = null;
				last.current = null;
				setNotice(null);
			}, durationMs);
		},
		[clear, durationMs],
	);

	// A notice must not fire after unmount — the session switch this hook lives
	// under is exactly when a pending timer would land on a dead component.
	useEffect(() => () => clear(), [clear]);

	return { notice, post };
}

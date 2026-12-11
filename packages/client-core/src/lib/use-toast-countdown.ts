import { useEffect, useRef, useState } from "react";

/**
 * Remaining-lifetime fraction (1 = full, 0 = expiry) for a toast's countdown
 * ring, derived from the store's own `expiresAt` so the ring can never drift
 * from the deadline it advertises.
 *
 * Why not a CSS animation (the previous mechanism): pausing rewrites
 * `expiresAt` to Infinity and resuming rewrites it again, and a CSS animation
 * on the ring restarts or freezes independently of those writes — the ring
 * visibly never decayed. Driving the dash offset from `expiresAt` makes every
 * store transition land on the ring in the same commit.
 *
 * Held state: both shells RESET every countdown to full when the deck is
 * taken hold of (hover/focus) and freeze it there; that reset+pause pair
 * batches into one render at Infinity, so the finite intermediate never
 * reaches this hook. `held` therefore refills the fraction on entry and the
 * last value stands while held — matching the store's full remainder.
 */
export function useToastCountdown(expiresAt: number, totalMs: number, held: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	const last = useRef(1);
	const wasHeld = useRef(false);

	useEffect(() => {
		if (held || !Number.isFinite(expiresAt) || !(totalMs > 0)) return;
		const id = window.setInterval(() => setNow(Date.now()), 100);
		return () => window.clearInterval(id);
	}, [expiresAt, totalMs, held]);

	if (held && !wasHeld.current) last.current = 1;
	wasHeld.current = held;
	if (!held && Number.isFinite(expiresAt) && totalMs > 0) {
		last.current = Math.min(1, Math.max(0, (expiresAt - now) / totalMs));
	}
	return last.current;
}

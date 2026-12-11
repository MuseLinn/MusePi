import { useEffect, useState } from "react";

/**
 * Time-based pass-through filter for the pet proximity channel.
 *
 * The main process already applies distance hysteresis (enter 40px /
 * leave 56px from the sprite), but a cursor SWEEPING through the halo on
 * its way somewhere else still flashes the quick bar open and shut. This
 * hook delays the expand edge (a swoop rarely dwells) and the collapse
 * edge a little longer (boundary jitter), keeping the settled value the
 * bar renders from. Distance hysteresis stays in the main process; this
 * is purely temporal.
 */
export function useDebouncedProximity(raw: boolean, enterMs = 140, exitMs = 220): boolean {
	const [settled, setSettled] = useState(raw);
	useEffect(() => {
		if (raw === settled) return;
		const timer = window.setTimeout(() => setSettled(raw), raw ? enterMs : exitMs);
		return () => window.clearTimeout(timer);
	}, [raw, settled, enterMs, exitMs]);
	return settled;
}

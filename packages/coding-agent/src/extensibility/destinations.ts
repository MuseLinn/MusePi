/**
 * Rail destinations a plugin contributes.
 *
 * A destination is data, not renderer code: a label key, an icon name, the pair
 * it morphs between, and optionally the second-tier panel it owns. The host's
 * rail renders it, so the three-band alignment and the hover peek stay in one
 * place instead of being re-implemented per plugin.
 */
export interface ExtensionDestination {
	id: string;
	label: string;
	icon: string;
	/** The pair this destination morphs between: `idle` while another
	 *  destination is current, `current` when this one is. */
	morphIcon?: { idle: string; current: string };
	/** Second-tier panel this destination owns. Only a destination with a panel
	 *  may float one on hover; without one the rail's empty band stays empty. */
	panelId?: string;
	/** Position in the column; `undefined` sorts last. */
	order?: number;
}

/**
 * Merge contributed destinations over the built-in ones.
 *
 * Later entries win by id (a plugin may take over a built-in destination), an
 * empty id is dropped rather than becoming an unreachable rail button, and the
 * result is ordered by `order` (ascending, `undefined` last) with insertion
 * order breaking ties.
 */
export function mergeDestinations(
	builtin: readonly ExtensionDestination[],
	contributed: readonly ExtensionDestination[],
): ExtensionDestination[] {
	const byId = new Map<string, ExtensionDestination>();
	for (const destination of [...builtin, ...contributed]) {
		if (destination.id.length === 0) continue;
		byId.set(destination.id, destination);
	}
	return [...byId.values()]
		.map((destination, index) => ({ destination, index }))
		.sort(
			(a, b) =>
				(a.destination.order ?? Number.MAX_SAFE_INTEGER) - (b.destination.order ?? Number.MAX_SAFE_INTEGER) ||
				a.index - b.index,
		)
		.map(entry => entry.destination);
}

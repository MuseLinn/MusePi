/**
 * Slot seats the HOST has, as a REMOTE peer is allowed to see them.
 *
 * The peer cannot evaluate a slot component: `extensions.list` ships compiled
 * JavaScript, and a phone holding a share link must never be handed that. So
 * the daemon answers `extensions.slots` with a declaration-only projection —
 * slot id, declaring extension, label, order, entry id — and this module caches
 * it so surfaces can ask "is there a plugin seat here, and what is it called?"
 * without a round trip per render.
 *
 * What this does NOT do is render the plugin. A data-shaped seat still needs its
 * own read route (the host decides what the seat shows); this is the discovery
 * half, which is the part every peer surface needs and none of them can get
 * from the current wire.
 */
import type { SessionClient } from "./client";

/** One seat as the daemon describes it: placement only, never executable. */
export interface SlotSeat {
	slot: string;
	extensionId: string;
	label?: string;
	order?: number;
	id?: string;
}

export interface SlotSnapshot {
	seats: readonly SlotSeat[];
	/** Contribution-set version; a client re-reads only when it changes. */
	version: string;
}

const EMPTY: SlotSnapshot = { seats: [], version: "" };

/** In-flight read, shared so two surfaces mounting together do not double-fetch. */
let inFlight: Promise<SlotSnapshot> | null = null;
let cached: SlotSnapshot | null = null;
/** Host-switch epoch: resetSlotSnapshot bumps it, and a read that started in
 *  an older epoch discards its result instead of caching the previous host's
 *  seats (or clearing the new host's in-flight read) when it lands late. */
let generation = 0;
const listeners = new Set<(snapshot: SlotSnapshot) => void>();

/** Last snapshot this page received. Empty before the first successful read. */
export function slotSnapshot(): SlotSnapshot {
	return cached ?? EMPTY;
}

/** Seats registered under one slot id, in the daemon's order. */
export function seatsForSlot(slot: string): readonly SlotSeat[] {
	return slotSnapshot().seats.filter(seat => seat.slot === slot);
}

/** True when the host has at least one pluggable seat at this slot. */
export function hasSlotSeats(slot: string): boolean {
	return slotSnapshot().seats.some(seat => seat.slot === slot);
}

/**
 * Read the snapshot, reusing the cache.
 *
 * The daemon route compiles the extension graph on a cold call (measured ~7s in
 * the service test), so this must never be called per render and the result
 * must survive a component remount. A SUCCESSFUL empty reply is cached (an
 * older host with no seats must not re-pay the cold compile per mount); a
 * FAILED read is not cached and logs — transient link/route failures retry
 * on the next load instead of pinning an empty snapshot for the page's
 * lifetime, and an empty snapshot is never mistaken for "host has no
 * plugins" without a log line saying which of the two it was.
 */
export async function loadSlotSnapshot(client: SessionClient): Promise<SlotSnapshot> {
	if (cached !== null) return cached;
	if (inFlight !== null) return inFlight;
	const gen = generation;
	inFlight = (async (): Promise<SlotSnapshot> => {
		try {
			const reply = await client.rpc<{ slots?: unknown; version?: unknown }>("extensions.slots", {});
			// Host switched while this read was in flight: the reply belongs
			// to the previous host — discard it (no cache write, no notify).
			if (gen !== generation) return EMPTY;
			const seats = normalizeSeats(reply?.slots);
			const version = typeof reply?.version === "string" ? reply.version : "";
			// A host that answers with nothing (route missing, older build) is
			// cached as empty: the next render must not retry a cold compile.
			cached = { seats, version };
			for (const listener of [...listeners]) listener(cached);
			return cached;
		} catch (error) {
			// Stale failure from the previous host: equally discarded — logging
			// (or clearing) for a host we already switched away from is noise.
			if (gen !== generation) return EMPTY;
			// An empty snapshot from a SUCCESSFUL reply (above) is a host with
			// no plugin seats — correct rendering. A thrown RPC is different:
			// the route or link failed, and that must leave a log line so an
			// empty snapshot is never mistaken for "host has no plugins".
			console.warn(
				`[musepi] slot snapshot fetch failed, treating as no plugin seats: ${error instanceof Error ? error.message : String(error)}`,
			);
			// NOT cached: the next loadSlotSnapshot retries. Listeners still
			// hear EMPTY now so any mounted seat clears for this round.
			for (const listener of [...listeners]) listener(EMPTY);
			return EMPTY;
		} finally {
			// Only the read that owns the current epoch may clear inFlight —
			// a stale read landing late must not cancel the new host's read.
			if (gen === generation) inFlight = null;
		}
	})();
	return inFlight;
}

/** Observe snapshot changes (a fetch that landed after mount). */
export function subscribeSlotSnapshot(listener: (snapshot: SlotSnapshot) => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Drop the cache — for a host switch, where seats belong to the other machine.
 *  Listeners hear EMPTY so the previous host's seats unmount immediately
 *  instead of lingering until the new host's read lands. */
export function resetSlotSnapshot(): void {
	const hadSnapshot = cached !== null || inFlight !== null;
	generation++;
	cached = null;
	inFlight = null;
	if (hadSnapshot) {
		for (const listener of [...listeners]) listener(EMPTY);
	}
}

/**
 * Validate one wire row.
 *
 * Deliberately strict about the shape but permissive about a missing label: a
 * seat with no label is legitimate (it renders as an icon), while a row without
 * a slot id addresses nothing and is dropped rather than half-rendered.
 */
function normalizeSeats(raw: unknown): SlotSeat[] {
	if (!Array.isArray(raw)) return [];
	const out: SlotSeat[] = [];
	for (const row of raw) {
		if (row === null || typeof row !== "object") continue;
		const entry = row as Record<string, unknown>;
		if (typeof entry.slot !== "string" || entry.slot === "") continue;
		if (typeof entry.extensionId !== "string" || entry.extensionId === "") continue;
		out.push({
			slot: entry.slot,
			extensionId: entry.extensionId,
			...(typeof entry.label === "string" && entry.label ? { label: entry.label } : {}),
			...(typeof entry.order === "number" && Number.isFinite(entry.order) ? { order: entry.order } : {}),
			...(typeof entry.id === "string" && entry.id ? { id: entry.id } : {}),
		});
	}
	return out;
}

/**
 * The single active dictation surface.
 *
 * Several composers can be mounted at once (the main session composer, the
 * welcome hero composer, and the right-panel side-session composer), and
 * each owns a `useDictation` instance. The desktop pet's voice button used
 * to broadcast one window event that EVERY mounted composer answered — a
 * single pet click toggled every dictation session at the same time, and
 * the voice engine's module-level singleton made the loser's recording an
 * orphan whose transcript still landed in its draft.
 *
 * This registry replaces the broadcast: composers register their surface
 * (kind + toggle), and the pet command path dispatches through
 * {@link dispatchDictateToggle}, which reaches ONLY the highest-priority
 * mounted surface (session > hero > side). The active surface also reports
 * its phase/error/starting snapshot here; subscribers (the app shell's pet
 * bridge) forward it to the pet window so the pet button renders the real
 * engine state instead of a locally-guessed pulse. Non-active surfaces
 * still cache their last snapshot, so when the active surface unmounts the
 * newly active one re-publishes what it has instead of the pet sticking on
 * the dead surface's last phase.
 */
import type { DictationPhase } from "./use-dictation";

export type DictationSurfaceKind = "session" | "hero" | "side";

export interface DictationSnapshot {
	phase: DictationPhase;
	/** Friendly (already localized) failure copy from the dictation hook, or
	 *  {@link DICTATE_NO_SURFACE_ERROR} when a toggle arrived with no surface
	 *  mounted. Null when there is nothing to report. */
	error: string | null;
	/** The first-use setup gate's dialog is open (model download pending):
	 *  the click was accepted but capture has not started yet. */
	starting: boolean;
}

export interface DictationSnapshotUpdate extends DictationSnapshot {
	surface: DictationSurfaceKind | null;
}

/** Error code carried by a synthesized snapshot when a dictate request
 *  arrives while no composer surface is mounted to own it. */
export const DICTATE_NO_SURFACE_ERROR = "no-dictation-surface";

const PRIORITY: readonly DictationSurfaceKind[] = ["session", "hero", "side"];

const IDLE_SNAPSHOT: DictationSnapshot = { phase: "idle", error: null, starting: false };

interface SurfaceEntry {
	toggle: () => void;
	count: number;
	last: DictationSnapshot;
}

const surfaces = new Map<DictationSurfaceKind, SurfaceEntry>();
const listeners = new Set<(update: DictationSnapshotUpdate) => void>();

export function activeDictationSurfaceKind(): DictationSurfaceKind | null {
	for (const kind of PRIORITY) {
		if (surfaces.has(kind)) return kind;
	}
	return null;
}

function emitCurrent(): void {
	const kind = activeDictationSurfaceKind();
	const snap = kind ? (surfaces.get(kind)?.last ?? IDLE_SNAPSHOT) : IDLE_SNAPSHOT;
	const update: DictationSnapshotUpdate = { ...snap, surface: kind };
	for (const fn of listeners) fn(update);
}

/**
 * Register one mounted composer surface. Returns the unregister cleanup.
 * Re-registering the same kind refreshes its toggle (latest wins) and must
 * be balanced by the matching unregister, like any mount/unmount pair.
 * Registration re-publishes the (possibly newly) active snapshot so late
 * subscribers and a pet stuck on a previous surface converge immediately.
 */
export function registerDictationSurface(kind: DictationSurfaceKind, toggle: () => void): () => void {
	const prev = surfaces.get(kind);
	surfaces.set(kind, { toggle, count: (prev?.count ?? 0) + 1, last: prev?.last ?? IDLE_SNAPSHOT });
	emitCurrent();
	return () => {
		const entry = surfaces.get(kind);
		if (!entry) return;
		entry.count--;
		if (entry.count <= 0) surfaces.delete(kind);
		emitCurrent();
	};
}

/** Report this surface's latest snapshot. Cached always; forwarded to
 *  subscribers only while this kind is the active surface. */
export function reportDictationSnapshot(kind: DictationSurfaceKind, snapshot: DictationSnapshot): void {
	const entry = surfaces.get(kind);
	if (!entry) return;
	entry.last = snapshot;
	if (activeDictationSurfaceKind() === kind) emitCurrent();
}

/** Outcome of one external dictate dispatch. `focusMain` is decided here,
 *  at the single dispatch point: the caller raises the main window only
 *  when this click STARTS a dictation (pre-toggle phase idle and no setup
 *  dialog already in flight), so stop/cancel clicks — and repeat clicks
 *  during first-use setup — never yank the user out of the app they are
 *  working in. */
export interface DictateDispatchResult {
	dispatched: boolean;
	focusMain: boolean;
}

/**
 * Route one external dictate request (the pet quick bar) to the active
 * surface's toggle — the exact same gate+dance the composer's own mic
 * button runs. `dispatched:false` when no surface is mounted, so the caller
 * can surface the failure instead of pretending the click landed.
 */
export function dispatchDictateToggle(): DictateDispatchResult {
	const kind = activeDictationSurfaceKind();
	if (!kind) return { dispatched: false, focusMain: false };
	const before = surfaces.get(kind)?.last ?? IDLE_SNAPSHOT;
	surfaces.get(kind)?.toggle();
	return { dispatched: true, focusMain: before.phase === "idle" && !before.starting };
}

/** Subscribe to active-surface snapshots. Fires immediately with the
 *  current snapshot so a late subscriber starts converged. */
export function subscribeDictationSnapshots(fn: (update: DictationSnapshotUpdate) => void): () => void {
	listeners.add(fn);
	emitCurrent();
	return () => {
		listeners.delete(fn);
	};
}

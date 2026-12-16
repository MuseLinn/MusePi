/**
 * Which second-tier panel occupies the sidebar slot, and when it may float.
 *
 * Pure decisions so the layout states are contract-tested without mounting
 * Electron (2026-11-08). The rail is a DESTINATION column, not a panel:
 * hovering its empty band or an action button must not float the 首页 session
 * list. A peek starts on one rail button that declares `panelId`, and the
 * host floats the panel with that id — 任务中心 therefore peeks its own task
 * list, 能力中心 its own capability navigation, instead of the session list.
 *
 * Panel ids are open: a plugin destination contributes its own (`bot`), so the
 * id is whatever the active or hovered destination declared — never a
 * host-side white list. A destination that declares no `panelId` floats none.
 *
 * `data-panel` on `.gui-side-keeper` is the single CSS authority for which
 * mounted pane is visible; `data-peek` only adds the floating geometry.
 */

export function railPeekEligible(state: {
	sideCollapsed: boolean;
	settingsActive: boolean;
	narrowSidebarOpen: boolean;
	/** Drawer mode: the narrow layout owns the panel as an overlay, so the
	 *  docked-collapse hover preview has nothing to float. */
	narrowSidebar?: boolean;
}): boolean {
	// A page destination is NOT excluded: its rail button owns a panel too.
	return state.sideCollapsed && !state.settingsActive && !state.narrowSidebarOpen && state.narrowSidebar !== true;
}

/**
 * The hover-peek lifecycle as ONE state value. This used to be three
 * separately-updated facts in the shell (panel id, hovered flag, exit timer),
 * each callback hand-maintaining the others — "closing" was an implicit
 * combination (id set, hovered clear, timer pending) that every transition
 * had to re-derive. As a reducer the combination is a named phase: `open`
 * (pane shown), `closing` (pane id kept mounted for the 140ms fade-out the
 * host times with an `elapsed` action), `closed` (nothing mounted as peek).
 * Unchanged transitions return the same object, so a repeated `hold`/`close`
 * on the same phase does not re-render.
 */
export type PeekPhase = { phase: "closed" } | { phase: "open" | "closing"; panelId: string };

export type PeekAction =
	| { type: "open"; panelId: string }
	| { type: "hold" }
	| { type: "close" }
	| { type: "dismiss" }
	| { type: "elapsed" };

export const PEEK_CLOSED: PeekPhase = { phase: "closed" };

export function peekReducer(state: PeekPhase, action: PeekAction): PeekPhase {
	switch (action.type) {
		case "open":
			return state.phase === "open" && state.panelId === action.panelId
				? state
				: { phase: "open", panelId: action.panelId };
		case "hold":
			// Re-entering button or pane while fading out cancels the exit.
			return state.phase === "closing" ? { phase: "open", panelId: state.panelId } : state;
		case "close":
			return state.phase === "open" ? { phase: "closing", panelId: state.panelId } : state;
		case "dismiss":
			return state.phase === "closed" ? state : PEEK_CLOSED;
		case "elapsed":
			return state.phase === "closing" ? PEEK_CLOSED : state;
	}
}

/** Panel ids the host mounts itself (built-in panes + the rail capsule). */
const HOST_OWNED_PANEL_IDS: ReadonlySet<string> = new Set(["home", "scheduled", "capability", "gettingStarted"]);

/** The structural slice of a slot component this decision needs. */
export interface ContributedPanelCandidate {
	slot: string;
	code?: string;
	url?: string;
	error?: string;
}

/**
 * Which plugin-contributed sidebar panels mount RESIDENTLY (W304), and which
 * one the active destination promotes.
 *
 * Built-in panes (home/scheduled/capability) already stay mounted and swap
 * by `data-panel` alone. Contributed panes mount the same way: every
 * registered `sidebar.panel.<id>` contribution outside the host-owned set
 * stays mounted for the app's lifetime, and at most one — the active
 * destination's — is marked promoted, which is exactly the pane the CSS
 * `data-panel` rules lift into view. A failed compile never mounts (no
 * error card in the slot, the `selectSidebarPanelComponent` rule).
 *
 * The old single-mount form unmounted the whole contributed subtree on
 * every destination change (bot lane included): its poll, search text and
 * selection restarted on return, which read as switch lag. Resident
 * mounting removes that class of jank; hidden panes cost no layout under
 * the keeper's `content-visibility: hidden` base rule.
 */
export function contributedSidebarPanels<T extends ContributedPanelCandidate>(
	components: readonly T[],
	activePanelId: string | null,
): Array<T & { promoted: boolean; panelId: string }> {
	const out: Array<T & { promoted: boolean; panelId: string }> = [];
	for (const component of components) {
		if (!component.slot.startsWith("sidebar.panel.")) continue;
		if (component.error) continue;
		if ((component.code?.length ?? 0) === 0 && !component.url) continue;
		const panelId = component.slot.slice("sidebar.panel.".length);
		if (HOST_OWNED_PANEL_IDS.has(panelId)) continue;
		out.push({ ...component, panelId, promoted: panelId === activePanelId });
	}
	return out;
}

/**
 * Whether the active contributed destination owns a second-tier sidebar
 * panel.
 *
 * A plugin destination can own either a panel lane (`panelId` declared, e.g.
 * bot) or a whole-column page with no panel (PR board). Both ride the
 * `contributedDestinationId` latch so their rail row reads active; only the
 * former makes the sidebar panel visible. Counting the latch alone told the
 * header a panel was available on a page destination, which suppressed its
 * collapsed spacer and put the title underneath the window-anchored controls.
 */
export function contributedPanelActive(
	destinations: readonly { id: string; panelId?: string | null }[],
	activeId: string | null,
): boolean {
	if (activeId === null) return false;
	const active = destinations.find(destination => destination.id === activeId);
	return typeof active?.panelId === "string" && active.panelId.length > 0;
}

/**
 * Resolve the pane visible in the docked (or floating) sidebar slot.
 * `null` means every mounted pane stays hidden — a folded panel with no
 * hover, a destination without a panel, or the settings nav slot in charge.
 */
export function resolveSidebarPanel(state: {
	settingsActive: boolean;
	sideCollapsed: boolean;
	/** Panel id reported by the hovered rail button, or null. */
	peekPanel: string | null;
	/** Panel id declared by the active destination, or null when it owns none. */
	activePanelId: string | null;
	pageDestinationActive: boolean;
}): string | null {
	if (state.settingsActive) return null;
	// Folded: only a hovered panel may appear, and only the one that owns the
	// hovered destination. No hover → no panel (the old bug floated 首页).
	if (state.sideCollapsed) return state.peekPanel;
	// Docked: the destination's own panel. A page destination that declared no
	// panel leaves the slot empty rather than falling back to 首页.
	if (state.activePanelId !== null) return state.activePanelId;
	if (state.pageDestinationActive) return null;
	return "home";
}

/**
 * Settings-shell slot-replacement contract (2026-09-24).
 *
 * The settings shell reuses the main layout instead of overlaying the chat
 * column: while it is active, the settings NAV fills the app sidebar's slot
 * (`.gui-settings-nav-slot`, SettingsView portals into it) and the settings
 * content fills the chat column below the header. The real sidebar and the
 * chat surface stay MOUNTED underneath, only display:none — closing restores
 * the workspace (expanded groups, transcript, virtual list) without a
 * re-mount. The GuiHeader itself is resident above both (app.tsx renders it
 * outside the keeper), so chat and settings share one topbar.
 *
 * This function is the single decision point app.tsx renders from; the test
 * in test/settings-shell.test.tsx pins the table:
 *
 *   closed                 → workspace visible, no slot
 *   open                   → slot mounted, sidebar + chat keepers hidden
 *   open + leavingSettings → same, nav slot flagged for its blur-out
 *   closed (after leave)   → identical to closed (keepers reveal, slot gone)
 *   page destination       → sidebar keeper hidden only (the page owns the
 *                            surface; the chat column keeps rendering it)
 *   scheduled destination  → sidebar keeper VISIBLE: the task center owns a
 *                            real left panel in that slot, not a page column
 *                            (2026-11-08). Settings still takes the slot back.
 *   capability destination → same: the capability center owns a second-tier
 *                            panel in that slot (2026-11-08).
 */

/**
 * What an open-settings request does, given the shell's current flags
 * (app.tsx's `openSettings` is the single caller):
 *
 *   closed              → "open": the blur-out + timer path lands the pane
 *                         on the target (or the default when targetless).
 *   open + target       → "switch": the shell is already up (overview quick
 *                         links, bell/palette deep links), so the request
 *                         switches section in place through the row-nonce
 *                         channel instead of re-opening.
 *   open, no target     → "noop": a targetless call is an event-prop accident
 *                         (`onClick={openSettings}`), never a navigation —
 *                         the current page stays.
 *   leaving (close win) → "noop": the close in flight wins; the request
 *                         would land on a pane that is already gone.
 */
export type SettingsOpenAction = "open" | "switch" | "noop";

export function settingsOpenAction(
	state: { settingsOpen: boolean; leavingSettings: boolean },
	target: string | undefined,
): SettingsOpenAction {
	if (!state.settingsOpen) return "open";
	if (state.leavingSettings || target === undefined) return "noop";
	return "switch";
}

export interface SettingsShellState {
	/** True while the settings shell occupies the slots (open OR leaving). */
	settingsActive: boolean;
	/** Render the portal-target div in the sidebar slot. */
	navSlotMounted: boolean;
	/** Nav slot plays the 150ms blur-out (close transition window). */
	navSlotLeaving: boolean;
	/** Sidebar keeper display:none (session list state preserved). */
	sideKeeperHidden: boolean;
	/** Chat-column keeper (surface only — the header above it stays resident)
	 *  display:none (transcript state preserved). It stays hidden through the
	 *  whole close window because it and the settings shell are `flex: 1`
	 *  siblings in one column: showing both would split the column instead
	 *  of cross-fading. */
	chatColKeeperHidden: boolean;
}

export function computeSettingsShellState(state: {
	settingsOpen: boolean;
	leavingSettings: boolean;
	/** A page destination (board / scheduled / PR board / capability center)
	 *  owns the surface. Those pages carry their own header and back path, so
	 *  the session panel folds away instead of sitting next to a surface it
	 *  does not describe — the rail's 首页 destination brings it back. The
	 *  sidebar stays mounted (display:none), so expanded groups survive.
	 *  Scheduled and capability are the exceptions: each supplies its OWN
	 *  second-tier panel in the same slot, so the keeper must stay visible
	 *  while either is the destination. */
	pageDestinationActive?: boolean;
	/** Task center is the active destination (open or inside its swap frame). */
	scheduledPanelActive?: boolean;
	/** Capability center is the active destination (open or leaving frame). */
	capabilityPanelActive?: boolean;
}): SettingsShellState {
	const settingsActive = state.settingsOpen || state.leavingSettings;
	const secondTierPanelVisible =
		!settingsActive && (state.scheduledPanelActive === true || state.capabilityPanelActive === true);
	return {
		settingsActive,
		navSlotMounted: settingsActive,
		navSlotLeaving: state.leavingSettings,
		sideKeeperHidden: settingsActive || (state.pageDestinationActive === true && !secondTierPanelVisible),
		chatColKeeperHidden: settingsActive,
	};
}

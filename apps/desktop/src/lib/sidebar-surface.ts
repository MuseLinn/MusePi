/**
 * Which pane the sidebar's fold control owns.
 *
 * The fold animates ONE pane back into the toggle button, so it must name the
 * pane that is actually docked. `data-docked-panel` is the destination's own
 * `panelId` (`home` / `scheduled` / `capability` / a plugin id), and the pane
 * for it is whichever mounted child carries that slot class:
 *
 *   home        → the pane with no slot class (the session sidebar)
 *   scheduled   → `.gui-scheduled-slot`
 *   capability  → `.gui-capability-slot`
 *   anything    → `.gui-contributed-slot` (a plugin destination's own pane)
 *
 * Reading this as "the first pane that is not scheduled or capability" — which
 * `app.tsx` did — resolved the HOME pane for every plugin destination. That
 * pane is zero-width and hidden whenever another destination is docked, so the
 * clip was computed against a 2x2 box at the top-left of the window: the fold
 * ran, but it ran to the wrong rectangle. The bot lane, whose pane is the only
 * contributed one in the tree, is where that showed up first.
 *
 * Returns null when the docked pane is not mounted, so the caller falls back to
 * a plain state change instead of animating to a guess.
 */
/**
 * Whether the resolved sidebar panel has a mounted pane behind it.
 *
 * `home` is host-rendered and always present; `scheduled` / `capability` and
 * plugin panels exist only once their slot contribution is in the registry.
 * The light nav metadata names a plugin destination's panel before its
 * compiled bundle lands, so treating the panel id alone as "docked" made the
 * header spacer assume a sidebar that was still 0 px wide — the bot lane title
 * overlapped the command capsule during that window.
 */
export function sidebarPanelPresent(options: {
	panelId: string | null;
	hasScheduledPanel: boolean;
	hasCapabilityPanel: boolean;
	hasContributedPanel: (panelId: string) => boolean;
}): boolean {
	const { panelId } = options;
	if (panelId === null) return false;
	if (panelId === "home") return true;
	if (panelId === "scheduled") return options.hasScheduledPanel;
	if (panelId === "capability") return options.hasCapabilityPanel;
	return options.hasContributedPanel(panelId);
}

export function dockedPane(
	root: ParentNode | null | undefined,
	panelId: string | null | undefined,
): HTMLElement | null {
	if (!root) return null;
	// Children only: a nested pane (a plugin rendering its own inner column)
	// must not be mistaken for the docked one.
	const panes = Array.from(root.querySelectorAll<HTMLElement>(":scope > .gui-pane-side"));
	const isHome = (pane: HTMLElement): boolean =>
		!pane.classList.contains("gui-scheduled-slot") &&
		!pane.classList.contains("gui-capability-slot") &&
		!pane.classList.contains("gui-contributed-slot");
	if (panelId === "scheduled") return panes.find(pane => pane.classList.contains("gui-scheduled-slot")) ?? null;
	if (panelId === "capability") return panes.find(pane => pane.classList.contains("gui-capability-slot")) ?? null;
	if (panelId === "home") return panes.find(isHome) ?? null;
	// Resident contributed panes (e.g. Bot lane) live inside a promoted
	// `[data-contributed-panel]` wrapper rather than as direct `.gui-pane-side` children.
	const promotedWrapper = root.querySelector<HTMLElement>(
		':scope > [data-contributed-panel][data-promoted="true"]',
	);
	if (promotedWrapper) {
		return promotedWrapper.querySelector<HTMLElement>(":scope > .gui-pane-side") ?? promotedWrapper;
	}
	// Legacy slot fallback: a direct `.gui-contributed-slot` pane.
	return panes.find(pane => pane.classList.contains("gui-contributed-slot")) ?? null;
}

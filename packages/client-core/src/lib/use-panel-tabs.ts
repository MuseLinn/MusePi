/**
 * React binding for the panel-level tab model (lib/panel-tabs.ts). State is
 * per chat session (key convention: `musepi-gui-panel-tabs-${sessionId}`), or
 * per pre-session directory (the selected project, else cwd) while the welcome
 * scene owns the panel; persisted to localStorage on every change, and
 * re-loaded when the key changes.
 *
 * All mutators are useCallback-stable: they sit in dependency arrays of
 * ChatView/ContextPanel callbacks and effects, so an unstable identity here
 * would re-run those effects on every render (the openPreview lesson).
 */

import {
	activatePanelTab,
	closePanelTab,
	closePanelTabs,
	duplicatePanelTab,
	EMPTY_PANEL_TAB_STATE,
	movePanelTabToColumn,
	type PanelColumn,
	type PanelTabDescriptor,
	type PanelTabState,
	reorderPanelTabs,
	restorePanelTabs,
	serializePanelTabs,
	setPanelSplit,
	setPanelSplitRatio,
	setPanelTabDirty,
	type UpsertPanelTabOptions,
	upsertPanelTab,
} from "@musepi/client-core/src/lib/panel-tabs";
import { useCallback, useEffect, useState } from "react";

export interface UsePanelTabsResult extends PanelTabState {
	open(descriptor: PanelTabDescriptor, options?: UpsertPanelTabOptions): void;
	close(id: string): void;
	closeMany(ids: readonly string[]): void;
	/** Same target, an independent instance (M1.12 tab-menu parity). */
	duplicate(id: string): void;
	activate(id: string): void;
	reorder(fromId: string, toId: string): void;
	setDirty(id: string, dirty: boolean): void;
	/** Cross-column drag (dsh split parity): move + focus. */
	moveToColumn(id: string, column: PanelColumn): void;
	/** Toggle the two-column split; disabling merges column 1 into column 0. */
	setSplit(split: boolean): void;
	/** Move the divider: column 0's share of the split track (clamped). */
	setSplitRatio(ratio: number): void;
}

/** Pre-rename local-preview spelling inside a persisted layout. It is rewritten
 *  on read (and written back) so no surface ever renders the retired scheme. */
const LEGACY_LOCAL_PREVIEW_URL = /omp-file:\/\//gi;

function readPanelTabs(storageKey: string): PanelTabState {
	try {
		const raw = localStorage.getItem(storageKey);
		if (!raw) return { ...EMPTY_PANEL_TAB_STATE };
		const migrated = raw.replace(LEGACY_LOCAL_PREVIEW_URL, "musepi-file://");
		if (migrated !== raw) {
			try {
				localStorage.setItem(storageKey, migrated);
			} catch {
				// Storage full / disabled — the in-memory migration still applies.
			}
		}
		return restorePanelTabs(JSON.parse(migrated));
	} catch {
		return { ...EMPTY_PANEL_TAB_STATE };
	}
}

export function usePanelTabs(storageKey: string): UsePanelTabsResult {
	const [entry, setEntry] = useState<{ key: string; state: PanelTabState }>(() => ({
		key: storageKey,
		state: readPanelTabs(storageKey),
	}));

	// Synchronously expose the target key's saved tabs on render 0 of a key
	// change so switching focused sessions never flashes or persists the
	// previous session's tab strip into the next session's storage slot.
	const activeState = entry.key === storageKey ? entry.state : readPanelTabs(storageKey);

	// Keep the stored state synced to the current key once the switch commits.
	useEffect(() => {
		setEntry(prev => (prev.key === storageKey ? prev : { key: storageKey, state: readPanelTabs(storageKey) }));
	}, [storageKey]);

	useEffect(() => {
		if (entry.key !== storageKey) return;
		try {
			localStorage.setItem(entry.key, JSON.stringify(serializePanelTabs(entry.state)));
		} catch {
			// Storage full / disabled — tab layout is cosmetic, never fatal.
		}
	}, [storageKey, entry]);

	const mutate = useCallback(
		(updater: (current: PanelTabState) => PanelTabState): void => {
			setEntry(prev => {
				const base = prev.key === storageKey ? prev.state : readPanelTabs(storageKey);
				return { key: storageKey, state: updater(base) };
			});
		},
		[storageKey],
	);

	const open = useCallback(
		(descriptor: PanelTabDescriptor, options?: UpsertPanelTabOptions): void =>
			mutate(s => upsertPanelTab(s, descriptor, options)),
		[mutate],
	);
	const close = useCallback((id: string): void => mutate(s => closePanelTab(s, id)), [mutate]);
	const closeMany = useCallback((ids: readonly string[]): void => mutate(s => closePanelTabs(s, ids)), [mutate]);
	const duplicate = useCallback((id: string): void => mutate(s => duplicatePanelTab(s, id)), [mutate]);
	const activate = useCallback((id: string): void => mutate(s => activatePanelTab(s, id)), [mutate]);
	const reorder = useCallback(
		(fromId: string, toId: string): void =>
			mutate(s => {
				const tabs = reorderPanelTabs(s.tabs, fromId, toId);
				return tabs === s.tabs ? s : { ...s, tabs };
			}),
		[mutate],
	);
	const setDirty = useCallback(
		(id: string, dirty: boolean): void => mutate(s => setPanelTabDirty(s, id, dirty)),
		[mutate],
	);
	const moveToColumn = useCallback(
		(id: string, column: PanelColumn): void => mutate(s => movePanelTabToColumn(s, id, column)),
		[mutate],
	);
	const setSplit = useCallback((split: boolean): void => mutate(s => setPanelSplit(s, split)), [mutate]);
	const setSplitRatio = useCallback((ratio: number): void => mutate(s => setPanelSplitRatio(s, ratio)), [mutate]);

	return {
		...activeState,
		open,
		close,
		closeMany,
		duplicate,
		activate,
		reorder,
		setDirty,
		moveToColumn,
		setSplit,
		setSplitRatio,
	};
}

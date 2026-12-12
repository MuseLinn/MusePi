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
	const [state, setState] = useState<PanelTabState>(() => readPanelTabs(storageKey));

	// cwd arrives asynchronously on cold boot — the storage key changes after
	// mount, so re-load instead of writing the old cwd's layout into the new.
	useEffect(() => {
		setState(readPanelTabs(storageKey));
	}, [storageKey]);

	useEffect(() => {
		try {
			localStorage.setItem(storageKey, JSON.stringify(serializePanelTabs(state)));
		} catch {
			// Storage full / disabled — tab layout is cosmetic, never fatal.
		}
	}, [storageKey, state]);

	const open = useCallback(
		(descriptor: PanelTabDescriptor, options?: UpsertPanelTabOptions): void =>
			setState(s => upsertPanelTab(s, descriptor, options)),
		[],
	);
	const close = useCallback((id: string): void => setState(s => closePanelTab(s, id)), []);
	const closeMany = useCallback((ids: readonly string[]): void => setState(s => closePanelTabs(s, ids)), []);
	const duplicate = useCallback((id: string): void => setState(s => duplicatePanelTab(s, id)), []);
	const activate = useCallback((id: string): void => setState(s => activatePanelTab(s, id)), []);
	const reorder = useCallback(
		(fromId: string, toId: string): void =>
			setState(s => {
				const tabs = reorderPanelTabs(s.tabs, fromId, toId);
				return tabs === s.tabs ? s : { ...s, tabs };
			}),
		[],
	);
	const setDirty = useCallback(
		(id: string, dirty: boolean): void => setState(s => setPanelTabDirty(s, id, dirty)),
		[],
	);
	const moveToColumn = useCallback(
		(id: string, column: PanelColumn): void => setState(s => movePanelTabToColumn(s, id, column)),
		[],
	);
	const setSplit = useCallback((split: boolean): void => setState(s => setPanelSplit(s, split)), []);
	const setSplitRatio = useCallback((ratio: number): void => setState(s => setPanelSplitRatio(s, ratio)), []);

	return {
		...state,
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

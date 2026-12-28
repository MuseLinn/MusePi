/**
 * Header session tabs — the window's horizontal working set of sessions.
 *
 * The store owns session ids, their order, pinned ids, and the single preview
 * id (each persisted separately in localStorage); titles and live status
 * resolve at render time from the app's session metadata. A tab is a per-client
 * projection: closing one never touches the session itself, and ids whose
 * session the client has not loaded stay stored but do not render (a partially
 * loaded session list must not destroy the working set).
 */
import { createContext, useSyncExternalStore } from "react";

export const SESSION_TABS_ENABLED_KEY = "musepi-gui-session-tabs";
export const SESSION_TAB_IDS_KEY = "musepi-gui-session-tab-ids";
export const SESSION_PINNED_TAB_IDS_KEY = "musepi-gui-session-pinned-tab-ids";
export const SESSION_PREVIEW_TAB_ID_KEY = "musepi-gui-session-preview-tab-id";
export const CHAT_WIDTH_STORAGE_KEY = "musepi-gui-chat-width";
export const CHAT_WIDTH_CHANGED_EVENT = "musepi-gui-chat-width-changed";
export const WORKBENCH_SESSION_DRAG_MIME = "application/x-musepi-session-drag";
/** Fired on window when the enabled toggle changes (settings page and header
 * live in different subtrees; storage events only reach OTHER windows). */
export const SESSION_TABS_CHANGED_EVENT = "musepi-gui-session-tabs-changed";

export type ChatReadingWidth = "centered" | "full";

/**
 * Soft cap: opening sessions auto-adds tabs, so the strip only grows. Past
 * the cap the OLDEST tab leaves the working set — never the one being
 * opened, which always lands last.
 */
export const MAX_SESSION_TABS = 10;

export const TAB_DROP_HYSTERESIS_PX = 8;

export interface TabSlotGeometry {
	readonly id: string;
	readonly left: number;
	readonly right: number;
}

export interface TabSplitDragPayload {
	readonly tabId: string;
	readonly label: string;
	readonly clientX: number;
	readonly clientY: number;
	readonly isBot?: boolean;
}

export interface SidebarSessionDragPayload {
	readonly sessionId: string;
	readonly title: string;
	readonly isBot: boolean;
	readonly botId?: string;
	readonly hostId?: string;
}

export interface SessionTabsWorkbenchContextValue {
	readonly pinnedIds?: readonly string[];
	readonly onTogglePin?: (id: string) => void;
	readonly onCloseToRight?: (id: string) => void;
	readonly onNewSession?: () => void;
	readonly onSplitRight?: (id: string) => void;
	readonly onSplitDown?: (id: string) => void;
	readonly onTabDragSplitMove?: (payload: TabSplitDragPayload) => void;
	readonly onTabDragSplitEnd?: (payload: TabSplitDragPayload & { readonly cancelled: boolean }) => void;
	/** Persisted workbench reading-width preference (`"centered"` at 820px vs `"full"`). */
	readonly chatWidth?: ChatReadingWidth;
	readonly onToggleChatWidth?: () => void;
	/** Empty-state pending runtime (`"native"` or `"local:<id>"`) forwarded into `session.create`. */
	readonly pendingEngine?: string;
	readonly onPendingEngineChange?: (engine: string) => void;
	/** Starts a fresh empty workbench draft optionally pre-selected to `engine`. */
	readonly onStartNewSessionWithEngine?: (engine?: string) => void;
}

let activeSidebarDrag: SidebarSessionDragPayload | null = null;
const sidebarDragListeners = new Set<(payload: SidebarSessionDragPayload | null) => void>();

export function getActiveSidebarSessionDrag(): SidebarSessionDragPayload | null {
	return activeSidebarDrag;
}

export function setActiveSidebarSessionDrag(payload: SidebarSessionDragPayload | null): void {
	activeSidebarDrag = payload;
	for (const listener of sidebarDragListeners) listener(payload);
}

export function subscribeSidebarSessionDrag(listener: (payload: SidebarSessionDragPayload | null) => void): () => void {
	sidebarDragListeners.add(listener);
	return () => {
		sidebarDragListeners.delete(listener);
	};
}

export function writeSidebarSessionDragData(
	dataTransfer: DataTransfer | null | undefined,
	payload: SidebarSessionDragPayload,
): void {
	setActiveSidebarSessionDrag(payload);
	if (!dataTransfer) return;
	try {
		dataTransfer.setData(WORKBENCH_SESSION_DRAG_MIME, JSON.stringify(payload));
		if (payload.sessionId) dataTransfer.setData("text/plain", payload.sessionId);
	} catch {
		// Synthetic DataTransfer objects in tests may not support custom MIME types.
	}
}

export function readSidebarSessionDragData(dataTransfer?: DataTransfer | null): SidebarSessionDragPayload | null {
	if (dataTransfer) {
		try {
			const raw = dataTransfer.getData(WORKBENCH_SESSION_DRAG_MIME);
			if (raw) {
				const parsed = JSON.parse(raw) as Partial<SidebarSessionDragPayload>;
				const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId : "";
				const botId = typeof parsed.botId === "string" && parsed.botId.length > 0 ? parsed.botId : undefined;
				if (sessionId.length > 0 || botId) {
					return {
						sessionId,
						title:
							typeof parsed.title === "string" && parsed.title.trim() ? parsed.title : sessionId || botId || "",
						isBot: parsed.isBot === true,
						...(botId ? { botId } : {}),
					};
				}
			}
		} catch {
			// Fall back to in-memory active drag state (browsers hide getData during dragover).
		}
	}
	return activeSidebarDrag;
}

export function hasSidebarSessionDrag(dataTransfer?: DataTransfer | null): boolean {
	if (activeSidebarDrag !== null) return true;
	if (!dataTransfer?.types) return false;
	return Array.from(dataTransfer.types).includes(WORKBENCH_SESSION_DRAG_MIME);
}

/**
 * Compute target insertion boundary index `0..slots.length` for horizontal tab
 * dragging with midpoint hysteresis so crossing a slot boundary never
 * oscillates between adjacent tabs.
 */
export function computeTabDropInsertIndex(
	clientX: number,
	slots: readonly TabSlotGeometry[],
	prevIndex: number | null,
	hysteresisPx: number = TAB_DROP_HYSTERESIS_PX,
): number {
	const count = slots.length;
	if (count === 0) return 0;
	if (prevIndex !== null && prevIndex >= 0 && prevIndex <= count) {
		const leftSlot = prevIndex > 0 ? slots[prevIndex - 1] : null;
		const rightSlot = prevIndex < count ? slots[prevIndex] : null;
		const leftThreshold = leftSlot ? (leftSlot.left + leftSlot.right) / 2 - hysteresisPx : Number.NEGATIVE_INFINITY;
		const rightThreshold = rightSlot
			? (rightSlot.left + rightSlot.right) / 2 + hysteresisPx
			: Number.POSITIVE_INFINITY;
		if (clientX >= leftThreshold && clientX <= rightThreshold) {
			return prevIndex;
		}
	}
	for (let i = 0; i < count; i++) {
		const slot = slots[i]!;
		const mid = (slot.left + slot.right) / 2;
		if (clientX < mid) return i;
	}
	return count;
}

/**
 * Map a drag insertion boundary `0..ids.length` for `activeId` to the `overId`
 * argument expected by `reorderTabIds(ids, activeId, overId)`. Returns `null`
 * when dropping at a no-op position adjacent to `activeId`.
 */
export function tabDropInsertToOverId(ids: readonly string[], activeId: string, insertIndex: number): string | null {
	const from = ids.indexOf(activeId);
	if (from < 0 || insertIndex < 0 || insertIndex > ids.length) return null;
	if (insertIndex === from || insertIndex === from + 1) return null;
	const targetIndex = insertIndex > from ? insertIndex - 1 : insertIndex;
	return ids[targetIndex] ?? null;
}

/** Read persisted chat reading width (`"centered"` default, `"full"` opt-in). */
export function readChatReadingWidth(storage: Pick<Storage, "getItem"> | null = defaultStorage()): ChatReadingWidth {
	if (!storage) return "centered";
	try {
		return storage.getItem(CHAT_WIDTH_STORAGE_KEY) === "full" ? "full" : "centered";
	} catch {
		return "centered";
	}
}

/** Persist chat reading width and notify listeners in this window. */
export function writeChatReadingWidth(
	mode: ChatReadingWidth,
	storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
	if (storage) {
		try {
			storage.setItem(CHAT_WIDTH_STORAGE_KEY, mode);
		} catch {
			// Storage can be unavailable in restricted contexts.
		}
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(CHAT_WIDTH_CHANGED_EVENT, { detail: mode }));
	}
}

export function toggleChatReadingWidth(current: ChatReadingWidth): ChatReadingWidth {
	return current === "centered" ? "full" : "centered";
}

/**
 * Bridges desktop workbench tab capabilities (pin/unpin, close tabs to right,
 * quick actions, and drag-to-split hand-off) between `app.tsx` and
 * `SessionTabsStrip` without forcing intermediate header chrome to forward
 * every optional workbench callback.
 */
export const SessionTabsWorkbenchContext = createContext<SessionTabsWorkbenchContextValue | null>(null);

/** Live view of the settings toggle (multi-session header tabs). */
export function useSessionTabsEnabled(): boolean {
	return useSyncExternalStore(subscribeEnabled, () => readSessionTabsEnabled());
}

/** Read the persisted toggle. First-run onboarding passes its recommended
 * default; ordinary callers keep the historical opt-in default. */
export function readSessionTabsEnabled(defaultWhenUnset = false): boolean {
	return readEnabled(defaultStorage(), defaultWhenUnset);
}

/** Persist the shared preference and notify the header in this window. */
export function setSessionTabsEnabled(enabled: boolean): void {
	try {
		localStorage.setItem(SESSION_TABS_ENABLED_KEY, enabled ? "1" : "0");
	} catch {
		// Storage can be unavailable in embedded or restricted contexts.
	}
	if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_TABS_CHANGED_EVENT));
}

function readEnabled(storage: StorageLike | null, defaultWhenUnset: boolean): boolean {
	if (!storage) return false;
	try {
		const stored = storage.getItem(SESSION_TABS_ENABLED_KEY);
		return stored === null ? defaultWhenUnset : stored === "1";
	} catch {
		return false;
	}
}

/** The toggle lives in the settings subtree, the strip in the header — the
 * settings page fires SESSION_TABS_CHANGED_EVENT; storage events cover
 * changes from other windows. */
function subscribeEnabled(onStoreChange: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = () => onStoreChange();
	window.addEventListener("storage", handler);
	window.addEventListener(SESSION_TABS_CHANGED_EVENT, handler);
	return () => {
		window.removeEventListener("storage", handler);
		window.removeEventListener(SESSION_TABS_CHANGED_EVENT, handler);
	};
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
	try {
		return localStorage;
	} catch {
		return null;
	}
}

function loadStringArray(key: string, storage: StorageLike | null): string[] {
	if (!storage) return [];
	try {
		const raw = storage.getItem(key);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
	} catch {
		return [];
	}
}

function saveStringArray(key: string, ids: readonly string[], storage: StorageLike | null): void {
	if (!storage) return;
	try {
		storage.setItem(key, JSON.stringify(ids));
	} catch {
		// storage unavailable — the working set just won't persist
	}
}

export function loadTabIds(storage: StorageLike | null = defaultStorage()): string[] {
	return loadStringArray(SESSION_TAB_IDS_KEY, storage);
}

export function saveTabIds(ids: readonly string[], storage: StorageLike | null = defaultStorage()): void {
	saveStringArray(SESSION_TAB_IDS_KEY, ids, storage);
}

export function loadPinnedTabIds(storage: StorageLike | null = defaultStorage()): string[] {
	return loadStringArray(SESSION_PINNED_TAB_IDS_KEY, storage);
}

export function savePinnedTabIds(ids: readonly string[], storage: StorageLike | null = defaultStorage()): void {
	saveStringArray(SESSION_PINNED_TAB_IDS_KEY, ids, storage);
}

export function togglePinTabId(pinnedIds: readonly string[], sessionId: string): string[] {
	if (!sessionId) return [...pinnedIds];
	return pinnedIds.includes(sessionId) ? pinnedIds.filter(id => id !== sessionId) : [...pinnedIds, sessionId];
}

export function isPinnedTab(pinnedIds: readonly string[], sessionId: string): boolean {
	return pinnedIds.includes(sessionId);
}

/** Order tabs so pinned tabs sit cleanly at the leading edge while preserving
 * relative order within both pinned and unpinned groups. */
export function orderTabsWithPinned(ids: readonly string[], pinnedIds: readonly string[]): string[] {
	if (pinnedIds.length === 0) return [...ids];
	const pinnedSet = new Set(pinnedIds);
	const pinned: string[] = [];
	const unpinned: string[] = [];
	for (const id of ids) {
		if (pinnedSet.has(id)) pinned.push(id);
		else unpinned.push(id);
	}
	return [...pinned, ...unpinned];
}

export function loadPreviewTabId(storage: StorageLike | null = defaultStorage()): string | null {
	if (!storage) return null;
	try {
		return storage.getItem(SESSION_PREVIEW_TAB_ID_KEY) || null;
	} catch {
		return null;
	}
}

export function savePreviewTabId(previewTabId: string | null, storage: StorageLike | null = defaultStorage()): void {
	if (!storage) return;
	try {
		storage.setItem(SESSION_PREVIEW_TAB_ID_KEY, previewTabId ?? "");
	} catch {
		// storage unavailable — preview state just won't persist
	}
}

export interface SessionTabPreviewState {
	ids: string[];
	previewTabId: string | null;
}

export function openPreviewTab(
	ids: readonly string[],
	previewTabId: string | null,
	sessionId: string,
): SessionTabPreviewState {
	if (!sessionId || ids.includes(sessionId)) return { ids: [...ids], previewTabId };
	if (previewTabId) {
		const previewIndex = ids.indexOf(previewTabId);
		if (previewIndex >= 0) {
			const next = [...ids];
			next[previewIndex] = sessionId;
			return { ids: next, previewTabId: sessionId };
		}
	}
	return { ids: ensureTabId(ids, sessionId), previewTabId: sessionId };
}

export function pinPreviewTab(previewTabId: string | null, sessionId: string): string | null {
	return previewTabId === sessionId ? null : previewTabId;
}

export function clearPreviewTab(previewTabId: string | null, sessionId: string): string | null {
	return pinPreviewTab(previewTabId, sessionId);
}

/** Append a session's tab (idempotent). Returns the same array when nothing changed. */
export function ensureTabId(ids: readonly string[], sessionId: string): string[] {
	if (!sessionId) return [...ids];
	if (ids.includes(sessionId)) return [...ids];
	const next = [...ids, sessionId];
	return next.length > MAX_SESSION_TABS ? next.slice(next.length - MAX_SESSION_TABS) : next;
}

export function removeTabId(ids: readonly string[], sessionId: string): string[] {
	if (!ids.includes(sessionId)) return [...ids];
	return ids.filter(id => id !== sessionId);
}

/** Keep only the given tab (plus any pinned tabs when supplied). */
export function closeOtherTabIds(
	ids: readonly string[],
	sessionId: string,
	pinnedIds: readonly string[] = [],
): string[] {
	if (!ids.includes(sessionId)) return [...ids];
	if (ids.length === 1) return [...ids];
	if (pinnedIds.length === 0) return [sessionId];
	const pinnedSet = new Set(pinnedIds);
	return ids.filter(id => id === sessionId || pinnedSet.has(id));
}

/** Close all unpinned tabs to the right of `sessionId`. */
export function closeTabsToRight(
	ids: readonly string[],
	sessionId: string,
	pinnedIds: readonly string[] = [],
): string[] {
	const index = ids.indexOf(sessionId);
	if (index < 0 || index === ids.length - 1) return [...ids];
	const pinnedSet = new Set(pinnedIds);
	return ids.filter((id, i) => i <= index || pinnedSet.has(id));
}

export function reorderTabIds(ids: readonly string[], activeId: string, overId: string): string[] {
	const from = ids.indexOf(activeId);
	const to = ids.indexOf(overId);
	if (from < 0 || to < 0 || from === to) return [...ids];
	const next = [...ids];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
}

/**
 * Whether a tab's session is known to the client right now (metadata or
 * tree row exists). Unknown ids stay stored but do not render, and never
 * count as neighbours for activation.
 */
export type TabRenderable = (id: string) => boolean;

function renderableIds(ids: readonly string[], renderable: TabRenderable): string[] {
	return ids.filter(id => renderable(id));
}

/**
 * Close one tab. Closing the CURRENT tab activates its right neighbour
 * (falling back left); null means the caller opens a new-session draft.
 * Closing any other tab just removes it.
 */
export function closeTabAndActivateNeighbour(
	ids: readonly string[],
	sessionId: string,
	currentId: string | null,
	renderable: TabRenderable,
): { ids: string[]; nextId: string | null } {
	if (!ids.includes(sessionId)) return { ids: [...ids], nextId: null };
	if (sessionId !== currentId) return { ids: removeTabId(ids, sessionId), nextId: null };
	const renderableNow = renderableIds(ids, renderable);
	const index = renderableNow.indexOf(sessionId);
	const neighbourId = renderableNow[index + 1] ?? renderableNow[index - 1] ?? null;
	return { ids: removeTabId(ids, sessionId), nextId: neighbourId };
}

/** The tab one step right (+1) or left (−1) of the current, wrapping around the
 * ends of the RENDERED order. null when the current session has no tab. */
export function adjacentTabId(
	ids: readonly string[],
	currentId: string | null,
	delta: -1 | 1,
	renderable: TabRenderable,
): string | null {
	const renderableNow = renderableIds(ids, renderable);
	if (!currentId || renderableNow.length < 2) return null;
	const index = renderableNow.indexOf(currentId);
	if (index === -1) return null;
	return renderableNow[(index + delta + renderableNow.length) % renderableNow.length] ?? null;
}

/** Activate the nth (0-based) RENDERED tab. null when out of range. */
export function tabIdAtIndex(ids: readonly string[], index: number, renderable: TabRenderable): string | null {
	const renderableNow = renderableIds(ids, renderable);
	return renderableNow[index] ?? null;
}

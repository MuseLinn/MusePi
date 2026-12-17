import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Desktop bridge for installing library apps on this computer and placing
 * them on the desktop (W474 preload: `window.electronAPI.appInstall`).
 *
 * The UI treats the bridge as optional: the web build has no bridge, so
 * install/desktop controls disappear. The real bridge shape (W474) returns
 * `{ available, canDesktop, apps: [{ id, name, path, desktop }] }` from
 * `list()`, takes `{ id, name, iconPng? }` for `install`, takes an
 * `OpenAppWindowInput` for `openWindow`, and returns `{ ok, error? }` results.
 * The normalizer still accepts the older array / envelope shapes so tests and
 * a future bridge revision never break the viewer.
 *
 * Mutations refresh the local state and broadcast `musepi-app-install-changed`
 * (W474's cross-surface event) so the desktop page and bot panels stay in sync.
 */
export interface AppInstallResult {
	ok?: boolean;
	error?: string;
	path?: string;
	already?: boolean;
	removed?: string[];
	windowId?: number;
	[key: string]: unknown;
}

export interface AppInstallWindowInput {
	appId: string;
	name: string;
	title?: string;
	renderer: string;
	artifactKind?: string;
	content: string;
	rev?: number;
	versionCount?: number;
}

export interface AppInstallBridge {
	list?(): unknown | Promise<unknown>;
	install?(input: { id: string; name: string; iconPng?: Uint8Array }): unknown | Promise<unknown>;
	uninstall?(id: string): unknown | Promise<unknown>;
	addToDesktop?(id: string): unknown | Promise<unknown>;
	removeFromDesktop?(id: string): unknown | Promise<unknown>;
	cleanup?(ids: string[]): unknown | Promise<unknown>;
	openWindow?(input: AppInstallWindowInput): unknown | Promise<unknown>;
	onOpenApp?(listener: (payload: { id: string; window?: boolean }) => void): (() => void) | void;
}

export interface AppInstallState {
	installed: Set<string>;
	desktop: Set<string>;
	/** False when the desktop bridge reported the installer unavailable. */
	available: boolean;
	/** False when the desktop cannot host pinned app windows on this platform. */
	canDesktop: boolean;
}

export interface AppInstallCapabilities {
	install: boolean;
	uninstall: boolean;
	addToDesktop: boolean;
	removeFromDesktop: boolean;
	openWindow: boolean;
}

export interface AppInstallController {
	available: boolean;
	canDesktop: boolean;
	installed: ReadonlySet<string>;
	desktop: ReadonlySet<string>;
	capabilities: AppInstallCapabilities;
	refresh(): Promise<void>;
	/** Each call resolves to `null` on success or a short error code/message. */
	install(id: string, name: string): Promise<string | null>;
	uninstall(id: string): Promise<string | null>;
	addToDesktop(id: string, name: string): Promise<string | null>;
	removeFromDesktop(id: string): Promise<string | null>;
	openWindow(input: AppInstallWindowInput): Promise<string | null>;
}

const NO_CAPABILITIES: AppInstallCapabilities = {
	install: false,
	uninstall: false,
	addToDesktop: false,
	removeFromDesktop: false,
	openWindow: false,
};

/** Cross-surface change event dispatched by W474's desktop helpers. */
const APP_INSTALL_CHANGED_EVENT = "musepi-app-install-changed";

export function getAppInstallBridge(): AppInstallBridge | null {
	if (typeof window === "undefined") return null;
	const holder = window as unknown as { electronAPI?: { appInstall?: unknown } };
	const bridge = holder.electronAPI?.appInstall;
	return bridge !== null && typeof bridge === "object" ? (bridge as AppInstallBridge) : null;
}

function idOfEntry(entry: unknown): string | null {
	if (typeof entry === "string") return entry.trim() || null;
	if (!entry || typeof entry !== "object") return null;
	const record = entry as Record<string, unknown>;
	const id = record.appId ?? record.id ?? record.app_id;
	return typeof id === "string" && id.trim() ? id : null;
}

/** Read whatever `list()` returns into installed/desktop sets + capability flags. */
export function normalizeAppInstallList(raw: unknown): AppInstallState {
	const installed = new Set<string>();
	const desktop = new Set<string>();
	let available = true;
	let canDesktop = true;
	const visitArray = (list: unknown[]): void => {
		for (const entry of list) {
			if (typeof entry === "string") {
				if (entry.trim()) installed.add(entry);
				continue;
			}
			if (!entry || typeof entry !== "object") continue;
			const record = entry as Record<string, unknown>;
			const id = idOfEntry(record);
			if (!id) continue;
			const onDesktop =
				record.desktop === true ||
				record.onDesktop === true ||
				record.pinned === true ||
				record.pinnedToDesktop === true;
			if (record.installed !== false) installed.add(id);
			if (onDesktop) desktop.add(id);
		}
	};
	if (Array.isArray(raw)) {
		visitArray(raw);
		return { installed, desktop, available, canDesktop };
	}
	if (!raw || typeof raw !== "object") return { installed, desktop, available, canDesktop };
	const record = raw as Record<string, unknown>;
	if (record.available === false) available = false;
	if (record.canDesktop === false) canDesktop = false;
	if (Array.isArray(record.apps)) visitArray(record.apps);
	if (Array.isArray(record.installed)) {
		for (const id of record.installed) if (typeof id === "string" && id.trim()) installed.add(id);
	} else if (record.installed && typeof record.installed === "object") {
		for (const [id, value] of Object.entries(record.installed as Record<string, unknown>)) {
			if (value === true || (value && typeof value === "object")) installed.add(id);
		}
	}
	if (Array.isArray(record.desktop)) {
		for (const id of record.desktop) if (typeof id === "string" && id.trim()) desktop.add(id);
	} else if (record.desktop && typeof record.desktop === "object" && !Array.isArray(record.apps)) {
		for (const [id, value] of Object.entries(record.desktop as Record<string, unknown>)) {
			if (value === true || (value && typeof value === "object")) desktop.add(id);
		}
	}
	// Record map: { [appId]: true | { installed?, desktop? } }
	for (const [id, value] of Object.entries(record)) {
		if (
			id === "apps" ||
			id === "installed" ||
			id === "desktop" ||
			id === "available" ||
			id === "canDesktop" ||
			id === "ok" ||
			id === "error"
		) {
			continue;
		}
		if (value === true) {
			installed.add(id);
			continue;
		}
		if (!value || typeof value !== "object") continue;
		const entry = value as Record<string, unknown>;
		const onDesktop = entry.desktop === true || entry.onDesktop === true || entry.pinned === true;
		if (entry.installed === true || (entry.installed === undefined && onDesktop)) installed.add(id);
		if (onDesktop) desktop.add(id);
	}
	return { installed, desktop, available, canDesktop };
}

/** Extract the error from a bridge result; `null` means success. */
export function appInstallResultError(result: unknown): string | null {
	if (result === null || result === undefined) return null;
	if (typeof result === "string") {
		const text = result.trim();
		if (!text || text === "ok" || text === "true") return null;
		return text;
	}
	if (typeof result === "boolean") return result ? null : "failed";
	if (typeof result === "object") {
		const record = result as Record<string, unknown>;
		if (record.ok === false) {
			return typeof record.error === "string" && record.error.trim() ? record.error : "failed";
		}
		if (typeof record.error === "string" && record.error.trim()) return record.error;
	}
	return null;
}

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message || "failed";
	if (typeof error === "string") return error || "failed";
	return "failed";
}

/**
 * Controlled install/desktop state for one window. The page creates one
 * controller so cards can show installed/desktop badges, and passes it down
 * to `LibraryDetail`; a host that renders `LibraryDetail` alone can omit it
 * and the viewer creates its own.
 */
export function useAppInstallController(override?: AppInstallBridge | null): AppInstallController {
	const bridge = useMemo(() => (override === undefined ? getAppInstallBridge() : override), [override]);
	const capabilities = useMemo<AppInstallCapabilities>(
		() => ({
			install: typeof bridge?.install === "function",
			uninstall: typeof bridge?.uninstall === "function",
			addToDesktop: typeof bridge?.addToDesktop === "function",
			removeFromDesktop: typeof bridge?.removeFromDesktop === "function",
			openWindow: typeof bridge?.openWindow === "function",
		}),
		[bridge],
	);
	const [state, setState] = useState<AppInstallState>(() => ({
		installed: new Set(),
		desktop: new Set(),
		available: bridge !== null,
		canDesktop: bridge !== null,
	}));
	const installedRef = useRef(state.installed);
	installedRef.current = state.installed;

	const refresh = useCallback(async (): Promise<void> => {
		if (!bridge || typeof bridge.list !== "function") {
			setState({
				installed: new Set(),
				desktop: new Set(),
				available: false,
				canDesktop: false,
			});
			return;
		}
		try {
			const raw = await bridge.list();
			setState(normalizeAppInstallList(raw));
		} catch {
			// A listing failure must not take the viewer down; keep the last known state.
		}
	}, [bridge]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useEffect(() => {
		if (!bridge) return;
		const onChange = (): void => {
			void refresh();
		};
		window.addEventListener(APP_INSTALL_CHANGED_EVENT, onChange);
		return () => window.removeEventListener(APP_INSTALL_CHANGED_EVENT, onChange);
	}, [bridge, refresh]);

	const broadcastChanged = useCallback((): void => {
		window.dispatchEvent(new Event(APP_INSTALL_CHANGED_EVENT));
	}, []);

	const install = useCallback(
		async (id: string, name: string): Promise<string | null> => {
			const fn = bridge?.install;
			if (typeof fn !== "function") return "unavailable";
			let error: string | null;
			try {
				const result = await fn.call(bridge, { id, name });
				error = appInstallResultError(result);
			} catch (err) {
				error = errorText(err);
			}
			if (!error) {
				broadcastChanged();
				await refresh();
			}
			return error;
		},
		[bridge, broadcastChanged, refresh],
	);

	const uninstall = useCallback(
		async (id: string): Promise<string | null> => {
			const fn = bridge?.uninstall;
			if (typeof fn !== "function") return "unavailable";
			let error: string | null;
			try {
				const result = await fn.call(bridge, id);
				error = appInstallResultError(result);
			} catch (err) {
				error = errorText(err);
			}
			if (!error) {
				broadcastChanged();
				await refresh();
			}
			return error;
		},
		[bridge, broadcastChanged, refresh],
	);

	const addToDesktop = useCallback(
		async (id: string, name: string): Promise<string | null> => {
			// The desktop item requires an installed app. Clicking "Add to desktop"
			// on a fresh app installs it first instead of failing with not-installed
			// (OpenMausBot's addLocalAppToDesktop behaviour), then places it.
			if (!installedRef.current.has(id)) {
				const installedError = await install(id, name);
				if (installedError) return installedError;
			}
			const fn = bridge?.addToDesktop;
			if (typeof fn !== "function") return "unavailable";
			let error: string | null;
			try {
				const result = await fn.call(bridge, id);
				error = appInstallResultError(result);
			} catch (err) {
				error = errorText(err);
			}
			broadcastChanged();
			await refresh();
			return error;
		},
		[bridge, broadcastChanged, install, refresh],
	);

	const removeFromDesktop = useCallback(
		async (id: string): Promise<string | null> => {
			const fn = bridge?.removeFromDesktop;
			if (typeof fn !== "function") return "unavailable";
			let error: string | null;
			try {
				const result = await fn.call(bridge, id);
				error = appInstallResultError(result);
			} catch (err) {
				error = errorText(err);
			}
			broadcastChanged();
			await refresh();
			return error;
		},
		[bridge, broadcastChanged, refresh],
	);

	const openWindow = useCallback(
		async (input: AppInstallWindowInput): Promise<string | null> => {
			const fn = bridge?.openWindow;
			if (typeof fn !== "function") return "unavailable";
			try {
				const result = await fn.call(bridge, input);
				return appInstallResultError(result);
			} catch (error) {
				return errorText(error);
			}
		},
		[bridge],
	);

	return {
		available: bridge !== null && state.available,
		canDesktop: bridge !== null && state.canDesktop,
		installed: state.installed,
		desktop: state.desktop,
		capabilities: bridge ? capabilities : NO_CAPABILITIES,
		refresh,
		install,
		uninstall,
		addToDesktop,
		removeFromDesktop,
		openWindow,
	};
}

/** Known bridge error codes get localized copy; anything else is shown as-is. */
export function appInstallErrorKey(
	code: string,
): "tools.libraryErrNotInstalled" | "tools.libraryErrUnavailable" | "tools.libraryActionFailedPlain" | null {
	if (code === "not-installed") return "tools.libraryErrNotInstalled";
	if (code === "unavailable") return "tools.libraryErrUnavailable";
	if (code === "failed") return "tools.libraryActionFailedPlain";
	return null;
}

/**
 * Renderer-side bridge for installed saved-app launchers and independent app
 * windows. Every helper is a guarded no-op outside Electron / before the
 * preload bridge exists, so library surfaces can import this without W473.
 */
import { useCallback, useEffect, useState } from "react";

export interface AppInstallEntry {
	id: string;
	name: string;
	path: string;
	desktop: boolean;
}

export interface AppInstallList {
	available: boolean;
	canDesktop: boolean;
	apps: AppInstallEntry[];
}

export interface AppInstallMutationResult {
	ok: boolean;
	error?: string;
	path?: string;
	name?: string;
	already?: boolean;
	removed?: string[];
	app?: AppInstallEntry;
}

export interface OpenAppWindowInput {
	appId: string;
	name: string;
	title?: string;
	renderer: string;
	artifactKind?: string;
	content: string;
	rev?: number;
	versionCount?: number;
}

export interface OpenWindowResult {
	ok: boolean;
	error?: string;
	windowId?: number;
	updated?: boolean;
	appId?: string;
}

export interface AppInstallApi {
	list(): Promise<AppInstallList>;
	install(input: { id: string; name: string; iconPng?: Uint8Array }): Promise<AppInstallMutationResult>;
	uninstall(id: string): Promise<AppInstallMutationResult>;
	addToDesktop(id: string): Promise<AppInstallMutationResult>;
	removeFromDesktop(id: string): Promise<AppInstallMutationResult>;
	cleanup(ids: string[]): Promise<AppInstallMutationResult>;
	openWindow(input: OpenAppWindowInput): Promise<OpenWindowResult>;
	onOpenApp?(cb: (payload: { id: string; window?: boolean }) => void): () => void;
}

const EMPTY_STATE: AppInstallList = { available: false, canDesktop: false, apps: [] };
export const APP_INSTALL_CHANGED_EVENT = "musepi-app-install-changed";

function bridge(): AppInstallApi | null {
	if (typeof window === "undefined") return null;
	const api = (window as unknown as { electronAPI?: { appInstall?: AppInstallApi } }).electronAPI;
	return api?.appInstall ?? null;
}

export async function listAppInstall(): Promise<AppInstallList> {
	const api = bridge();
	if (!api) return EMPTY_STATE;
	try {
		const res = await api.list();
		if (!res || typeof res !== "object") return EMPTY_STATE;
		return {
			available: res.available === true,
			canDesktop: res.canDesktop === true,
			apps: Array.isArray(res.apps) ? res.apps : [],
		};
	} catch {
		return EMPTY_STATE;
	}
}

async function mutation(
	run: (api: AppInstallApi) => Promise<AppInstallMutationResult>,
	fallback: AppInstallMutationResult = { ok: false, error: "unavailable" },
): Promise<AppInstallMutationResult> {
	const api = bridge();
	if (!api) return fallback;
	try {
		const res = await run(api);
		return res && typeof res === "object" ? res : fallback;
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export function installApp(id: string, name: string, iconPng?: Uint8Array): Promise<AppInstallMutationResult> {
	return mutation(api => api.install({ id, name, ...(iconPng ? { iconPng } : {}) }));
}

export function uninstallApp(id: string): Promise<AppInstallMutationResult> {
	return mutation(api => api.uninstall(id));
}

export function addAppToDesktop(id: string): Promise<AppInstallMutationResult> {
	return mutation(api => api.addToDesktop(id));
}

export function removeAppFromDesktop(id: string): Promise<AppInstallMutationResult> {
	return mutation(api => api.removeFromDesktop(id));
}

export function cleanupAppInstall(ids: string[]): Promise<AppInstallMutationResult> {
	return mutation(api => api.cleanup(ids));
}

export async function openAppWindow(input: OpenAppWindowInput): Promise<OpenWindowResult> {
	const api = bridge();
	if (!api) return { ok: false, error: "unavailable" };
	try {
		return await api.openWindow(input);
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export interface AppInstallState extends AppInstallList {
	refresh(): Promise<AppInstallList>;
	install(id: string, name: string): Promise<AppInstallMutationResult>;
	uninstall(id: string): Promise<AppInstallMutationResult>;
	addToDesktop(id: string): Promise<AppInstallMutationResult>;
	removeFromDesktop(id: string): Promise<AppInstallMutationResult>;
	cleanup(ids: string[]): Promise<AppInstallMutationResult>;
}

/** Subscribable installed-app state: fetches on mount, refreshes after every
 *  mutation and when another surface dispatches APP_INSTALL_CHANGED_EVENT. */
export function useAppInstallState(): AppInstallState {
	const [state, setState] = useState<AppInstallList>(EMPTY_STATE);
	const refresh = useCallback(async (): Promise<AppInstallList> => {
		const next = await listAppInstall();
		setState(next);
		return next;
	}, []);
	useEffect(() => {
		let alive = true;
		void listAppInstall().then(next => {
			if (alive) setState(next);
		});
		const onChange = (): void => {
			void refresh();
		};
		window.addEventListener(APP_INSTALL_CHANGED_EVENT, onChange);
		return () => {
			alive = false;
			window.removeEventListener(APP_INSTALL_CHANGED_EVENT, onChange);
		};
	}, [refresh]);
	const notify = useCallback(
		async (run: () => Promise<AppInstallMutationResult>): Promise<AppInstallMutationResult> => {
			const result = await run();
			if (result.ok) {
				window.dispatchEvent(new Event(APP_INSTALL_CHANGED_EVENT));
				await refresh();
			}
			return result;
		},
		[refresh],
	);
	return {
		...state,
		refresh,
		install: (id, name) => notify(() => installApp(id, name)),
		uninstall: id => notify(() => uninstallApp(id)),
		addToDesktop: id => notify(() => addAppToDesktop(id)),
		removeFromDesktop: id => notify(() => removeAppFromDesktop(id)),
		cleanup: ids => notify(() => cleanupAppInstall(ids)),
	};
}

/** RPC surface needed by library.read; keeps this module independent of W473's daemon types. */
export interface AppLibraryRpc {
	request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/**
 * Resolve a launcher deep link id through `library.read` and open its own
 * window with the returned app document. Never throws; malformed/failed
 * responses return `{ok:false,error}`.
 */
export async function openInstalledAppFromLibrary(
	rpc: AppLibraryRpc,
	appId: string,
	api: Pick<AppInstallApi, "openWindow"> | null = bridge(),
): Promise<{ ok: true; windowId?: number; updated?: boolean } | { ok: false; error: string }> {
	if (!appId || typeof appId !== "string") return { ok: false, error: "invalid-id" };
	if (!api) return { ok: false, error: "unavailable" };
	try {
		const raw = (await rpc.request("library.read", { id: appId })) as Record<string, unknown> | null;
		if (!raw || typeof raw !== "object" || raw.kind !== "app") return { ok: false, error: "not-an-app" };
		if (typeof raw.content !== "string" || typeof raw.renderer !== "string" || !raw.renderer) {
			return { ok: false, error: "invalid-document" };
		}
		const item = raw.item && typeof raw.item === "object" ? (raw.item as Record<string, unknown>) : {};
		const app = raw.app && typeof raw.app === "object" ? (raw.app as Record<string, unknown>) : {};
		const name =
			(typeof app.name === "string" && app.name.trim()) ||
			(typeof item.title === "string" && item.title.trim()) ||
			appId;
		const revisions = Array.isArray(app.revisions) ? app.revisions : null;
		const input: OpenAppWindowInput = {
			appId,
			name,
			renderer: raw.renderer,
			content: raw.content,
			...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title.trim() } : {}),
			...(typeof raw.artifactKind === "string" && raw.artifactKind ? { artifactKind: raw.artifactKind } : {}),
			...(Number.isFinite(raw.rev) ? { rev: Math.trunc(raw.rev as number) } : {}),
			...(revisions ? { versionCount: revisions.length } : {}),
		};
		const res = await api.openWindow(input);
		if (res && res.ok === false) return { ok: false, error: res.error || "open-failed" };
		return { ok: true, windowId: res?.windowId, updated: res?.updated };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export interface AppOpenBridgeOptions {
	getRpc(): AppLibraryRpc | null;
	api?: Pick<AppInstallApi, "openWindow"> | null;
	onError?(error: string, id: string): void;
}

/**
 * Queue installed-app launch requests until the daemon RPC is ready, then
 * resolve each through `library.read` and open the app window. Invalid or
 * failed opens are reported through onError and never reject.
 */
export function createAppOpenBridge({ getRpc, api = bridge(), onError }: AppOpenBridgeOptions): {
	handle(id: string): Promise<void>;
	flush(): Promise<void>;
	pending(): string[];
} {
	const pending: string[] = [];
	let draining = false;
	async function run(id: string): Promise<void> {
		const rpc = getRpc();
		if (!rpc) {
			if (!pending.includes(id)) pending.push(id);
			return;
		}
		const result = await openInstalledAppFromLibrary(rpc, id, api);
		if (!result.ok) onError?.(result.error, id);
	}
	return {
		async handle(id: string): Promise<void> {
			if (typeof id !== "string" || !id) return;
			const rpc = getRpc();
			if (!rpc) {
				if (!pending.includes(id)) pending.push(id);
				return;
			}
			await run(id);
		},
		async flush(): Promise<void> {
			if (draining || pending.length === 0 || !getRpc()) return;
			draining = true;
			try {
				while (pending.length > 0 && getRpc()) {
					const next = pending.shift()!;
					await run(next);
				}
			} finally {
				draining = false;
			}
		},
		pending: () => [...pending],
	};
}

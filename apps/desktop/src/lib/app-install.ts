/**
 * Renderer-side bridge for launching installed saved-app windows from
 * `library.read`. Library CRUD helpers live in `@musepi/client-ui-agents`;
 * every helper here is a guarded no-op outside Electron / before preload.
 */

interface OpenAppWindowInput {
	appId: string;
	name: string;
	title?: string;
	renderer: string;
	artifactKind?: string;
	content: string;
	rev?: number;
	versionCount?: number;
}

interface OpenWindowResult {
	ok: boolean;
	error?: string;
	windowId?: number;
	updated?: boolean;
	appId?: string;
}

export interface AppInstallApi {
	openWindow(input: OpenAppWindowInput): Promise<OpenWindowResult>;
	onOpenApp?(cb: (payload: { id: string; window?: boolean }) => void): () => void;
}

function bridge(): AppInstallApi | null {
	if (typeof window === "undefined") return null;
	const api = (window as unknown as { electronAPI?: { appInstall?: AppInstallApi } }).electronAPI;
	return api?.appInstall ?? null;
}

/** RPC surface needed by library.read; keeps this module independent of daemon types. */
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

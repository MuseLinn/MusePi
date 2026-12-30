import type { RpcClient } from "@musepi/client-core";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { useCallback, useEffect, useState } from "react";
import type { LiveMcpServerInfo } from "./plugin-detail-tabs";

const CACHE_TTL_MS = 10_000;

interface CacheEntry {
	readonly at: number;
	readonly includeCatalog: boolean;
	readonly servers: readonly LiveMcpServerInfo[];
}

const cacheByRpc = new WeakMap<RpcClient, CacheEntry>();

function readActiveProjectCwd(): string {
	try {
		return typeof localStorage !== "undefined" ? (localStorage.getItem("musepi-gui-project") ?? "") : "";
	} catch {
		return "";
	}
}

function hostnameFromUrl(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname || undefined;
	} catch {
		return undefined;
	}
}

async function fetchLiveMcpServers(rpc: RpcClient, includeCatalog: boolean): Promise<readonly LiveMcpServerInfo[]> {
	const cwd = readActiveProjectCwd();
	const [configuredRes, liveRes, catalogRes] = await Promise.allSettled([
		rpc.request<{
			servers?: Array<{
				name: string;
				transport?: "stdio" | "http" | "sse";
				url?: string;
				command?: string;
				auth?: "oauth" | "apikey";
				enabled?: boolean;
			}>;
		}>("mcp.servers.list", {}),
		rpc.request<{
			servers?: Array<{
				name: string;
				transport?: "stdio" | "http" | "sse";
				status?: "connected" | "connecting" | "disconnected";
				authType?: "oauth" | "apikey";
				authenticated?: boolean;
				authRequired?: boolean;
				scopes?: string[];
				authDomain?: string;
				connectorId?: string;
			}>;
		}>("connectors.list", { cwd }),
		includeCatalog
			? rpc.request<{
					connectors?: Array<{
						id: string;
						authMode?: "oauth" | "none" | "token";
						tokenSet?: boolean;
						deviceAuth?: boolean;
						verified?: "oauth" | "none" | "token" | "needs-app";
						docsUrl?: string;
						enabled?: boolean;
						status?: "connected" | "connecting" | "disconnected";
						server?: { transport?: "stdio" | "http" | "sse"; url?: string; command?: string };
					}>;
				}>("connectors.catalog.list", {})
			: Promise.resolve({ connectors: [] }),
	]);

	if (configuredRes.status === "rejected" && liveRes.status === "rejected" && catalogRes.status === "rejected") {
		throw configuredRes.reason;
	}

	const merged = new Map<string, LiveMcpServerInfo>();
	if (catalogRes.status === "fulfilled") {
		for (const item of catalogRes.value?.connectors ?? []) {
			if (!item?.id) continue;
			const name = `connector:${item.id}`;
			const url = item.server?.url;
			const authDomain = hostnameFromUrl(url);
			merged.set(name, {
				name,
				connectorId: item.id,
				...(item.server?.transport ? { transport: item.server.transport } : {}),
				...(url ? { url } : {}),
				...(item.server?.command ? { command: item.server.command } : {}),
				...(authDomain ? { authDomain } : {}),
				...(item.authMode ? { connectorAuthMode: item.authMode } : {}),
				...(item.authMode === "oauth" ? { authType: "oauth" as const } : {}),
				...(item.tokenSet !== undefined ? { connectorTokenSet: item.tokenSet } : {}),
				...(item.deviceAuth !== undefined ? { connectorDeviceAuth: item.deviceAuth } : {}),
				...(item.verified ? { connectorVerified: item.verified } : {}),
				...(item.docsUrl ? { connectorDocsUrl: item.docsUrl } : {}),
				...(item.status ? { status: item.status } : {}),
			});
		}
	}
	if (configuredRes.status === "fulfilled") {
		for (const srv of configuredRes.value?.servers ?? []) {
			if (!srv?.name) continue;
			const prev = merged.get(srv.name);
			const authDomain = hostnameFromUrl(srv.url);
			merged.set(srv.name, {
				...prev,
				name: srv.name,
				...(srv.transport ? { transport: srv.transport } : {}),
				...(srv.url ? { url: srv.url } : {}),
				...(srv.command ? { command: srv.command } : {}),
				...(srv.auth ? { authType: srv.auth } : {}),
				...(authDomain ? { authDomain } : {}),
				...(srv.enabled !== undefined ? { enabled: srv.enabled } : {}),
			});
		}
	}
	if (liveRes.status === "fulfilled") {
		for (const srv of liveRes.value?.servers ?? []) {
			if (!srv?.name) continue;
			const prev = merged.get(srv.name);
			merged.set(srv.name, {
				...prev,
				name: srv.name,
				...(srv.transport ? { transport: srv.transport } : {}),
				...(srv.status ? { status: srv.status } : {}),
				...(srv.authType ? { authType: srv.authType } : {}),
				...(srv.authenticated !== undefined ? { authenticated: srv.authenticated } : {}),
				...(srv.authRequired !== undefined ? { authRequired: srv.authRequired } : {}),
				...(srv.scopes ? { scopes: srv.scopes } : {}),
				...(srv.authDomain ? { authDomain: srv.authDomain } : {}),
				...(srv.connectorId ? { connectorId: srv.connectorId } : {}),
			});
		}
	}
	return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Shared read-only hook joining configured MCP server summaries (`mcp.servers.list`),
 * live connection & auth health (`connectors.list`), and optional catalog metadata
 * (`connectors.catalog.list`) for `connector:*` references.
 */
export function usePluginMcpStatus(
	rpc: RpcClient | null,
	enabled: boolean,
	options?: { includeCatalog?: boolean },
): { servers: readonly LiveMcpServerInfo[] | null; refresh(): void } {
	const includeCatalog = options?.includeCatalog === true;
	const [servers, setServers] = useState<readonly LiveMcpServerInfo[] | null>(() => {
		if (!rpc || !enabled) return null;
		const cached = cacheByRpc.get(rpc);
		if (!cached || Date.now() - cached.at >= CACHE_TTL_MS) return null;
		if (includeCatalog && !cached.includeCatalog) return null;
		return cached.servers;
	});

	const load = useCallback(
		(force: boolean): (() => void) | undefined => {
			if (!rpc || !enabled) {
				setServers(null);
				return undefined;
			}
			const cached = cacheByRpc.get(rpc);
			const fresh = cached && Date.now() - cached.at < CACHE_TTL_MS && (!includeCatalog || cached.includeCatalog);
			if (!force && fresh) {
				setServers(cached.servers);
				return undefined;
			}
			let alive = true;
			void fetchLiveMcpServers(rpc, includeCatalog)
				.then(list => {
					cacheByRpc.set(rpc, { at: Date.now(), includeCatalog, servers: list });
					if (alive) setServers(list);
				})
				.catch(() => {
					if (alive) setServers(null);
				});
			return () => {
				alive = false;
			};
		},
		[rpc, enabled, includeCatalog],
	);

	useEffect(() => {
		if (!rpc || !enabled) {
			setServers(null);
			return;
		}
		let cancelRequest = load(false);
		const unlisten = onDaemonEvent(rpc, "extensions.changed", () => {
			cacheByRpc.delete(rpc);
			cancelRequest?.();
			cancelRequest = load(true);
		});
		return () => {
			cancelRequest?.();
			unlisten();
		};
	}, [rpc, enabled, load]);

	const refresh = useCallback(() => {
		if (!rpc) return;
		cacheByRpc.delete(rpc);
		load(true);
	}, [rpc, load]);

	return { servers, refresh };
}

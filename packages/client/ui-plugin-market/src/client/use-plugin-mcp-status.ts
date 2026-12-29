import type { RpcClient } from "@musepi/client-core";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { useCallback, useEffect, useState } from "react";
import type { LiveMcpServerInfo } from "./plugin-detail-tabs";

const CACHE_TTL_MS = 10_000;

interface CacheEntry {
	readonly at: number;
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

async function fetchLiveMcpServers(rpc: RpcClient): Promise<readonly LiveMcpServerInfo[]> {
	const cwd = readActiveProjectCwd();
	const [configuredRes, liveRes] = await Promise.allSettled([
		rpc.request<{
			servers?: Array<{
				name: string;
				transport?: "stdio" | "http" | "sse";
				url?: string;
				command?: string;
				enabled?: boolean;
			}>;
		}>("mcp.servers.list", {}),
		rpc.request<{
			servers?: Array<{
				name: string;
				transport?: "stdio" | "http" | "sse";
				status?: "connected" | "connecting" | "disconnected";
			}>;
		}>("connectors.list", { cwd }),
	]);

	if (configuredRes.status === "rejected" && liveRes.status === "rejected") {
		throw configuredRes.reason;
	}

	const merged = new Map<string, LiveMcpServerInfo>();
	if (configuredRes.status === "fulfilled") {
		for (const srv of configuredRes.value?.servers ?? []) {
			if (!srv?.name) continue;
			merged.set(srv.name, {
				name: srv.name,
				...(srv.transport ? { transport: srv.transport } : {}),
				...(srv.url ? { url: srv.url } : {}),
				...(srv.command ? { command: srv.command } : {}),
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
			});
		}
	}
	return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Shared read-only hook joining configured MCP server summaries (`mcp.servers.list`)
 * with live connection health (`connectors.list`). Caches per `RpcClient` for 10s
 * and invalidates automatically on `extensions.changed`.
 */
export function usePluginMcpStatus(
	rpc: RpcClient | null,
	enabled: boolean,
): { servers: readonly LiveMcpServerInfo[] | null; refresh(): void } {
	const [servers, setServers] = useState<readonly LiveMcpServerInfo[] | null>(() => {
		if (!rpc || !enabled) return null;
		const cached = cacheByRpc.get(rpc);
		return cached && Date.now() - cached.at < CACHE_TTL_MS ? cached.servers : null;
	});

	const load = useCallback(
		(force: boolean): (() => void) | undefined => {
			if (!rpc || !enabled) {
				setServers(null);
				return undefined;
			}
			const cached = cacheByRpc.get(rpc);
			if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
				setServers(cached.servers);
				return undefined;
			}
			let alive = true;
			void fetchLiveMcpServers(rpc)
				.then(list => {
					cacheByRpc.set(rpc, { at: Date.now(), servers: list });
					if (alive) setServers(list);
				})
				.catch(() => {
					if (alive) setServers(null);
				});
			return () => {
				alive = false;
			};
		},
		[rpc, enabled],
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

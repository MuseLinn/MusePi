import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { openExternalUrl } from "../../lib/electron";
import { tapFeedback } from "../../lib/haptic";
import { useExtensionRegistry } from "../../lib/slot-host";
import type { McpItem } from "../settings-sections/shared";
import { useMcpOAuth } from "../settings-sections/use-mcp-oauth";

/** One row of daemon `mcp.servers.list` (headers/tokens never cross the wire). */
interface ConfiguredMcpServer {
	name: string;
	transport: "stdio" | "http" | "sse";
	url?: string;
	command?: string;
	auth?: "oauth" | "apikey";
	enabled?: boolean;
	/** `mcp.json` for the file this app owns; otherwise the agent that declared it. */
	source?: string;
}

/** One server row: the extension entry (state + toggle) merged with its config. */
interface ServerRow {
	name: string;
	displayName: string;
	description?: string;
	transport?: ConfiguredMcpServer["transport"];
	url?: string;
	command?: string;
	auth?: ConfiguredMcpServer["auth"];
	source?: string;
	state?: McpItem["state"];
	extension?: McpItem;
	/** No extension entry (rare): keep the row readable, without a toggle. */
	enabled?: boolean;
}

/**
 * Servers outside the connector catalog, at the bottom of the Connectors page.
 *
 * Two sources describe the same set: `extensions.list` owns the enable toggle
 * (the mcp.json denylist path) and the live state, while `mcp.servers.list`
 * adds transport, URL and auth kind. They used to render as two stacked
 * inventories, so the same server appeared twice with different chrome. This
 * merges them by name into one row per server — one place to see what it is
 * and one switch that decides whether a session can use it.
 */
export function McpServersSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const data = useExtensionRegistry(rpc);
	const mcps = useMemo(() => (data?.extensions ?? []).filter(e => e.kind === "mcp"), [data]);
	const [servers, setServers] = useState<ConfiguredMcpServer[] | null>(null);

	const loadServers = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ servers?: ConfiguredMcpServer[] }>("mcp.servers.list", {});
			setServers(Array.isArray(res?.servers) ? res.servers : []);
		} catch {
			// A malformed mcp.json rejects the RPC; the extension rows below still
			// describe what discovery found, instead of pretending nothing exists.
			setServers([]);
		}
	}, [rpc]);

	useEffect(() => {
		void loadServers();
	}, [loadServers]);

	const { flows, login, cancel: cancelLogin } = useMcpOAuth(rpc ?? null, () => void loadServers());

	/** One row per server name; the config enriches, the extension decides state. */
	const rows = useMemo<ServerRow[]>(() => {
		const byName = new Map<string, ServerRow>();
		for (const server of servers ?? []) {
			byName.set(server.name, {
				name: server.name,
				displayName: server.name,
				transport: server.transport,
				...(server.url ? { url: server.url } : {}),
				...(server.command ? { command: server.command } : {}),
				...(server.auth ? { auth: server.auth } : {}),
				...(server.source ? { source: server.source } : {}),
				...(server.enabled !== undefined ? { enabled: server.enabled } : {}),
			});
		}
		for (const item of mcps) {
			const existing = byName.get(item.name);
			if (existing) {
				existing.extension = item;
				existing.state = item.state;
				existing.displayName = item.displayName || item.name;
				if (item.description) existing.description = item.description;
			} else {
				byName.set(item.name, {
					name: item.name,
					displayName: item.displayName || item.name,
					...(item.description ? { description: item.description } : {}),
					state: item.state,
					extension: item,
				});
			}
		}
		return [...byName.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
	}, [mcps, servers]);

	const toggle = (row: ServerRow, next: boolean): void => {
		if (!row.extension) return;
		// daemon 广播 extensions.changed → 单例重拉,不本地乐观更新。
		void rpc?.request("extensions.setEnabled", { id: row.extension.id, enabled: next });
	};

	return (
		<section className="gui-settings-section-divider">
			<h3 className="gui-settings-section-title">{t("settings.mcpServers")}</h3>
			<p className="gui-settings-page-desc">{t("settings.mcpSettings")}</p>
			{rows.length === 0 ? (
				<div className="gui-settings-row">{t("settings.noMcpServers")}</div>
			) : (
				rows.map(row => {
					const flow = flows[row.name];
					// OAuth is the only browser flow; a token-auth server keeps its
					// token in mcp.json, and stdio servers own their credentials.
					const canLogin =
						row.state !== "discovered" &&
						row.transport !== undefined &&
						row.transport !== "stdio" &&
						row.auth !== "apikey";
					const active = row.state ? row.state === "active" : row.enabled !== false;
					return (
						<div key={row.name} className="gui-agent-card">
							<div className="min-w-0 flex-1">
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="truncate text-[13px] font-medium">{row.displayName}</span>
									{row.transport && <span className="gui-provider-chip">{row.transport}</span>}
									{row.source && row.source !== "mcp.json" && (
										<span className="gui-provider-chip">{row.source}</span>
									)}
									{row.auth && (
										<span className="gui-provider-chip">
											{row.auth === "oauth" ? t("settings.mcpAuthOauth") : t("settings.mcpAuthToken")}
										</span>
									)}
									<span className="gui-provider-chip">
										{row.state === "discovered"
											? t("tools.extDiscovered")
											: active
												? t("settings.mcpAvailable")
												: t("settings.disabled")}
									</span>
								</div>
								<div className="truncate font-mono text-[11.5px] text-[var(--color-text-muted)]">
									{row.url ?? row.command ?? row.description ?? ""}
								</div>
								{row.auth === "apikey" && (
									<div className="text-[12px] text-[var(--color-text-muted)]">
										{t("settings.mcpTokenManagedByConfig")}
									</div>
								)}
								{flow?.kind === "starting" && (
									<div className="text-[12px] text-[var(--color-text-muted)]">
										{t("settings.mcpOauthLoginStarting")}
									</div>
								)}
								{flow?.kind === "waiting" && (
									<div className="text-[12px] text-[var(--color-text-muted)]">
										{t("settings.mcpOauthLoginWaiting")}
									</div>
								)}
								{flow?.kind === "success" && (
									<div className="text-[12px] text-[var(--color-success)]">
										{t("settings.authorizationDone")}
									</div>
								)}
								{flow?.kind === "error" && (
									<div className="text-[12px] text-[var(--color-danger)]">{flow.message}</div>
								)}
							</div>
							<div className="flex flex-shrink-0 items-center gap-1.5">
								{canLogin &&
									(flow?.kind === "waiting" ? (
										<>
											<button
												type="button"
												className="gui-btn"
												onClick={() => void openExternalUrl(flow.authorizationUrl).catch(() => {})}
											>
												{t("settings.mcpOpenAuthorization")}
											</button>
											<button
												type="button"
												className="gui-btn"
												onClick={() => void cancelLogin(row.name, flow.flowId)}
											>
												{t("settings.cancel")}
											</button>
										</>
									) : (
										<button
											type="button"
											className="gui-btn"
											disabled={flow?.kind === "starting"}
											onClick={() => void login(row.name)}
										>
											{t("settings.login")}
										</button>
									))}
								{row.extension && row.state !== "discovered" ? (
									<button
										type="button"
										role="switch"
										aria-checked={row.state === "active"}
										className={`gui-toggle${row.state === "active" ? " gui-toggle--on" : ""}`}
										onClick={() => {
											tapFeedback();
											toggle(row, row.state !== "active");
										}}
									>
										<span className="gui-toggle-knob" />
									</button>
								) : null}
							</div>
						</div>
					);
				})
			)}
		</section>
	);
}

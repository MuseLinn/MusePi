/**
 * McpAppHostPanel — right-panel (`aux_pane`) host for SEP-1865 MCP Apps.
 *
 * Renders tabs owned by a `McpAppTabStore` (single tab per `(server, tool)`
 * with in-place refresh and keep-alive iframes so tab switches never reload or
 * drop UI state), auto-discovers live `ui://` apps via `mcp.apps.list` when
 * empty, loads HTML via `mcp.apps.readResource`, and wires `McpAppFrame`
 * callbacks to the daemon `mcp.apps.*` RPC bridge.
 */
import { McpAppFrame, type McpAppFrameProps, t } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
	clearMcpAppModelContext,
	createMcpAppCallbacks,
	extractMcpAppHtml,
	listMcpApps,
	type McpAppDescriptor,
	type McpAppsRpc,
	type McpAppTabStore,
	mcpAppTabStore,
	readMcpAppResource,
} from "../lib/mcp-apps-client";

export interface McpAppHostPanelProps {
	readonly rpc: McpAppsRpc | null;
	readonly sessionId?: string;
	readonly cwd?: string;
	readonly store?: McpAppTabStore;
	readonly onSendMessage?: NonNullable<McpAppFrameProps["callbacks"]>["sendMessage"];
	readonly onOpenLink?: NonNullable<McpAppFrameProps["callbacks"]>["openLink"];
}

export function McpAppHostPanel({
	rpc,
	sessionId,
	cwd,
	store = mcpAppTabStore,
	onSendMessage,
	onOpenLink,
}: McpAppHostPanelProps) {
	const snapshot = useSyncExternalStore(
		useCallback(cb => store.subscribe(cb), [store]),
		() =>
			`${store.getActiveKey() ?? ""}|${store
				.list()
				.map(t => `${t.appKey}:${t.updatedAt}`)
				.join(",")}`,
	);

	// Re-derive live tab list & active tab whenever the store notifies.
	const tabs = useMemo(() => store.list(), [store, snapshot]);
	const activeTab = useMemo(() => store.getActive(), [store, snapshot]);

	const [availableApps, setAvailableApps] = useState<readonly McpAppDescriptor[]>([]);
	const [discovering, setDiscovering] = useState(false);
	const [loadedHtml, setLoadedHtml] = useState<Record<string, string>>({});
	const [loadingKey, setLoadingKey] = useState<string | null>(null);
	const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});

	const refreshDiscovery = useCallback(async () => {
		if (!rpc) return;
		setDiscovering(true);
		try {
			const res = await listMcpApps(rpc, { sessionId, cwd });
			setAvailableApps(res.apps.filter(app => typeof app.ui?.resourceUri === "string"));
		} catch {
			setAvailableApps([]);
		} finally {
			setDiscovering(false);
		}
	}, [rpc, sessionId, cwd]);

	useEffect(() => {
		if (tabs.length === 0) {
			void refreshDiscovery();
		}
	}, [tabs.length, refreshDiscovery]);

	const loadResource = useCallback(
		async (appKey: string, serverName: string, resourceUri: string, force = false) => {
			if (!rpc) return;
			if (!force && loadedHtml[appKey] !== undefined) return;
			setLoadingKey(appKey);
			setErrorByKey(prev => {
				if (!(appKey in prev)) return prev;
				const next = { ...prev };
				delete next[appKey];
				return next;
			});
			try {
				const res = await readMcpAppResource(rpc, { serverName, uri: resourceUri, sessionId, cwd });
				const html = extractMcpAppHtml(res.contents);
				if (html === undefined) {
					throw new Error(`资源 ${resourceUri} 未返回 HTML 内容`);
				}
				setLoadedHtml(prev => ({ ...prev, [appKey]: html }));
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				setErrorByKey(prev => ({ ...prev, [appKey]: message }));
			} finally {
				setLoadingKey(current => (current === appKey ? null : current));
			}
		},
		[rpc, sessionId, cwd, loadedHtml],
	);

	useEffect(() => {
		if (!activeTab) return;
		if (activeTab.html !== undefined) return;
		void loadResource(activeTab.appKey, activeTab.serverName, activeTab.resourceUri);
	}, [activeTab, loadResource]);

	const handleCloseTab = useCallback(
		(appKey: string) => {
			store.close(appKey);
			setLoadedHtml(prev => {
				if (!(appKey in prev)) return prev;
				const next = { ...prev };
				delete next[appKey];
				return next;
			});
			setErrorByKey(prev => {
				if (!(appKey in prev)) return prev;
				const next = { ...prev };
				delete next[appKey];
				return next;
			});
			if (rpc && sessionId) {
				void clearMcpAppModelContext(rpc, { sessionId, appKey }).catch(() => {
					// Best-effort cleanup when closing a tab.
				});
			}
		},
		[rpc, sessionId, store],
	);

	const callbacksByKey = useMemo(() => {
		if (!rpc) return new Map<string, McpAppFrameProps["callbacks"]>();
		const map = new Map<string, McpAppFrameProps["callbacks"]>();
		for (const tab of tabs) {
			map.set(
				tab.appKey,
				createMcpAppCallbacks({
					rpc,
					serverName: tab.serverName,
					toolName: tab.toolName,
					sessionId,
					cwd,
					onSendMessage,
					onOpenLink,
				}),
			);
		}
		return map;
	}, [rpc, tabs, sessionId, cwd, onSendMessage, onOpenLink]);

	if (tabs.length === 0 || !activeTab) {
		return (
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					height: "100%",
					padding: "12px",
					gap: "10px",
					fontSize: "13px",
					color: "var(--color-text-muted, inherit)",
				}}
			>
				<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
					<span style={{ fontWeight: 500, color: "var(--color-text, inherit)" }}>{t("tools.mcpApps")}</span>
					{rpc ? (
						<button
							type="button"
							onClick={() => void refreshDiscovery()}
							style={{
								background: "transparent",
								border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
								borderRadius: "6px",
								padding: "2px 8px",
								fontSize: "12px",
								color: "var(--color-text-muted, inherit)",
								cursor: "pointer",
							}}
						>
							{t("tools.mcpAppsRefresh")}
						</button>
					) : null}
				</div>
				{discovering ? (
					<div style={{ fontSize: "12px" }}>{t("tools.mcpAppsDiscovering")}</div>
				) : availableApps.length === 0 ? (
					<div style={{ fontSize: "12px", lineHeight: "18px" }}>
						{t("tools.mcpAppsEmptyBefore")} <code>{t("tools.mcpAppsEmptyScheme")}</code>{" "}
						{t("tools.mcpAppsEmptyAfter")}
					</div>
				) : (
					<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
						{availableApps.map(app => {
							const uri = app.ui?.resourceUri;
							if (!uri) return null;
							const label = `${app.serverName}/${app.toolName}`;
							return (
								<button
									key={label}
									type="button"
									onClick={() =>
										store.openOrRefresh({
											serverName: app.serverName,
											toolName: app.toolName,
											resourceUri: uri,
											title: app.toolName,
										})
									}
									style={{
										display: "flex",
										flexDirection: "column",
										alignItems: "flex-start",
										gap: "2px",
										padding: "8px 10px",
										borderRadius: "8px",
										border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
										background: "transparent",
										color: "var(--color-text, inherit)",
										cursor: "pointer",
										textAlign: "left",
									}}
								>
									<span style={{ fontSize: "12px", fontWeight: 500 }}>{label}</span>
									{app.description ? (
										<span style={{ fontSize: "11px", color: "var(--color-text-muted, inherit)" }}>
											{app.description}
										</span>
									) : null}
								</button>
							);
						})}
					</div>
				)}
			</div>
		);
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", gap: "8px", minHeight: 0 }}>
			<div
				role="tablist"
				aria-label={t("tools.mcpApps")}
				style={{
					display: "flex",
					alignItems: "center",
					gap: "4px",
					overflowX: "auto",
					borderBottom: "1px solid var(--color-border, rgba(128, 128, 128, 0.2))",
					paddingBottom: "6px",
				}}
			>
				{tabs.map(tab => {
					const active = tab.appKey === activeTab.appKey;
					const label = tab.title?.trim() || `${tab.serverName}/${tab.toolName}`;
					return (
						<div
							key={tab.appKey}
							role="tab"
							aria-selected={active}
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: "6px",
								padding: "4px 8px",
								borderRadius: "8px",
								border: active
									? "1px solid var(--color-border, rgba(128, 128, 128, 0.36))"
									: "1px solid transparent",
								fontSize: "12px",
								lineHeight: "16px",
								whiteSpace: "nowrap",
								color: active ? "var(--color-text, inherit)" : "var(--color-text-muted, inherit)",
							}}
						>
							<button
								type="button"
								onClick={() => store.setActive(tab.appKey)}
								style={{
									background: "transparent",
									border: "none",
									color: "inherit",
									cursor: "pointer",
									padding: 0,
									font: "inherit",
								}}
							>
								{label}
							</button>
							<button
								type="button"
								aria-label={t("tools.mcpAppCloseTab", { label })}
								onClick={() => handleCloseTab(tab.appKey)}
								style={{
									background: "transparent",
									border: "none",
									color: "var(--color-text-muted, inherit)",
									cursor: "pointer",
									padding: "0 2px",
									fontSize: "12px",
									lineHeight: 1,
								}}
							>
								×
							</button>
						</div>
					);
				})}
			</div>

			{/* Keep mounted iframes alive across tab switches for instant, flicker-free UX. */}
			<div style={{ flex: 1, minHeight: 0, position: "relative" }}>
				{tabs.map(tab => {
					const active = tab.appKey === activeTab.appKey;
					const html = tab.html ?? loadedHtml[tab.appKey];
					const error = errorByKey[tab.appKey];
					const isLoading = loadingKey === tab.appKey && html === undefined;
					return (
						<div
							key={tab.appKey}
							style={{
								display: active ? "flex" : "none",
								flexDirection: "column",
								height: "100%",
								width: "100%",
							}}
						>
							{error ? (
								<div
									style={{
										padding: "12px",
										border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
										borderRadius: "8px",
										fontSize: "12px",
										color: "var(--color-danger, inherit)",
									}}
								>
									{t("tools.mcpAppLoadFailed", { error })}
								</div>
							) : isLoading || html === undefined ? (
								<div
									style={{
										padding: "12px",
										fontSize: "12px",
										color: "var(--color-text-muted, inherit)",
									}}
								>
									{t("tools.mcpAppLoading")}
								</div>
							) : (
								<McpAppFrame
									serverName={tab.serverName}
									toolName={tab.toolName}
									title={tab.title}
									html={html}
									surface="aux_pane"
									toolInput={tab.toolInput}
									toolResult={tab.toolResult}
									callbacks={callbacksByKey.get(tab.appKey)}
									onRefresh={() => void loadResource(tab.appKey, tab.serverName, tab.resourceUri, true)}
								/>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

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
	/** When hosted inside a dedicated `ContextPanel` `mcp-app:<appKey>` tab,
	 *  auto-activate/open that app and omit the redundant inner tablist bar. */
	readonly focusedAppKey?: string;
	readonly onSendMessage?: NonNullable<McpAppFrameProps["callbacks"]>["sendMessage"];
	readonly onOpenLink?: NonNullable<McpAppFrameProps["callbacks"]>["openLink"];
}

export function McpAppHostPanel({
	rpc,
	sessionId,
	cwd,
	store = mcpAppTabStore,
	focusedAppKey,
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
	const [resolvingFocused, setResolvingFocused] = useState(false);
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
		if (!focusedAppKey && tabs.length === 0) {
			void refreshDiscovery();
		}
	}, [focusedAppKey, tabs.length, refreshDiscovery]);

	// When opened via a dedicated right-panel `mcp-app:<server>/<tool>` tab,
	// activate an existing tab or auto-open the matching descriptor in 1 click.
	useEffect(() => {
		if (!focusedAppKey) {
			setResolvingFocused(false);
			return;
		}
		const existing = store.list().find(tab => tab.appKey === focusedAppKey);
		if (existing) {
			setResolvingFocused(false);
			if (store.getActiveKey() !== focusedAppKey) store.setActive(focusedAppKey);
			return;
		}
		if (!rpc) {
			setResolvingFocused(false);
			return;
		}
		let cancelled = false;
		setResolvingFocused(true);
		void listMcpApps(rpc, { sessionId, cwd })
			.then(res => {
				if (cancelled) return;
				const match = res.apps.find(
					app => `${app.serverName}/${app.toolName}` === focusedAppKey && typeof app.ui?.resourceUri === "string",
				);
				if (!match?.ui?.resourceUri) return;
				store.openOrRefresh({
					serverName: match.serverName,
					toolName: match.toolName,
					resourceUri: match.ui.resourceUri,
					title: match.toolName,
				});
			})
			.catch(() => {
				// Fall back to the discovery list if listing fails.
			})
			.finally(() => {
				if (!cancelled) setResolvingFocused(false);
			});
		return () => {
			cancelled = true;
		};
	}, [focusedAppKey, rpc, sessionId, cwd, store]);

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

	const visibleTabs = useMemo(
		() => (focusedAppKey ? tabs.filter(tab => tab.appKey === focusedAppKey) : tabs),
		[focusedAppKey, tabs],
	);
	const visibleActiveTab = focusedAppKey ? (visibleTabs[0] ?? null) : activeTab;

	useEffect(() => {
		if (!visibleActiveTab) return;
		if (loadedHtml[visibleActiveTab.appKey] !== undefined || visibleActiveTab.html !== undefined) return;
		void loadResource(visibleActiveTab.appKey, visibleActiveTab.serverName, visibleActiveTab.resourceUri);
	}, [visibleActiveTab, loadedHtml, loadResource]);

	// Sync outer ContextPanel tab close events so closed tabs release cached HTML and store entries.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onClosed = (ev: Event): void => {
			const appKey = (ev as CustomEvent<{ appKey?: string }>).detail?.appKey;
			if (!appKey) return;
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
		};
		window.addEventListener("musepi-mcp-app-closed", onClosed);
		return () => window.removeEventListener("musepi-mcp-app-closed", onClosed);
	}, [store]);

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

	if (visibleTabs.length === 0 || !visibleActiveTab) {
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
								borderRadius: "var(--radius-md)",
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
				{discovering || resolvingFocused ? (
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
										borderRadius: "var(--radius-md)",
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
			{!focusedAppKey && (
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
						const active = tab.appKey === visibleActiveTab.appKey;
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
									borderRadius: "var(--radius-md)",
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
										display: "inline-flex",
										alignItems: "center",
										justifyContent: "center",
										minWidth: "28px",
										minHeight: "28px",
										background: "transparent",
										border: "none",
										borderRadius: "var(--radius-sm)",
										color: "var(--color-text-muted, inherit)",
										cursor: "pointer",
										padding: 0,
										fontSize: "14px",
										lineHeight: 1,
									}}
								>
									×
								</button>
							</div>
						);
					})}
				</div>
			)}

			{/* Keep mounted iframes alive across tab switches for instant, flicker-free UX. */}
			<div style={{ flex: 1, minHeight: 0, position: "relative" }}>
				{visibleTabs.map(tab => {
					const active = tab.appKey === visibleActiveTab.appKey;
					// Prefer freshly fetched loadedHtml so clicking Refresh replaces any promoted inline html.
					const html = loadedHtml[tab.appKey] ?? tab.html;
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
										borderRadius: "var(--radius-md)",
										fontSize: "12px",
										color: "var(--color-danger, inherit)",
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<span>{t("tools.mcpAppLoadFailed", { error })}</span>
									<button
										type="button"
										className="gui-mcp-app-btn"
										onClick={() => void loadResource(tab.appKey, tab.serverName, tab.resourceUri, true)}
									>
										{t("tools.mcpAppsRefresh")}
									</button>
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

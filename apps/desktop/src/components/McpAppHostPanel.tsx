/**
 * McpAppHostPanel — right-panel (`aux_pane`) host for SEP-1865 MCP Apps.
 *
 * Renders tabs owned by a `McpAppTabStore` (single tab per `(server, tool)`
 * with in-place refresh), loads `ui://` HTML via `mcp.apps.readResource`, and
 * wires `McpAppFrame` callbacks to the daemon `mcp.apps.*` RPC bridge.
 */
import { McpAppFrame, type McpAppFrameProps } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
	clearMcpAppModelContext,
	createMcpAppCallbacks,
	extractMcpAppHtml,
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

	const [loadedHtml, setLoadedHtml] = useState<Record<string, string>>({});
	const [loadingKey, setLoadingKey] = useState<string | null>(null);
	const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});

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

	const activeCallbacks = useMemo(() => {
		if (!rpc || !activeTab) return undefined;
		return createMcpAppCallbacks({
			rpc,
			serverName: activeTab.serverName,
			toolName: activeTab.toolName,
			sessionId,
			cwd,
			onSendMessage,
			onOpenLink,
		});
	}, [rpc, activeTab, sessionId, cwd, onSendMessage, onOpenLink]);

	if (tabs.length === 0 || !activeTab) {
		return (
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					height: "100%",
					padding: "16px",
					fontSize: "13px",
					color: "var(--color-text-muted, inherit)",
				}}
			>
				暂无打开的 MCP App
			</div>
		);
	}

	const activeHtml = activeTab.html ?? loadedHtml[activeTab.appKey];
	const activeError = errorByKey[activeTab.appKey];
	const isLoading = loadingKey === activeTab.appKey && activeHtml === undefined;

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", gap: "8px", minHeight: 0 }}>
			<div
				role="tablist"
				aria-label="MCP Apps"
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
								aria-label={`关闭 ${label}`}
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

			<div style={{ flex: 1, minHeight: 0 }}>
				{activeError ? (
					<div
						style={{
							padding: "12px",
							border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
							borderRadius: "8px",
							fontSize: "12px",
							color: "var(--color-danger, inherit)",
						}}
					>
						加载失败：{activeError}
					</div>
				) : isLoading || activeHtml === undefined ? (
					<div
						style={{
							padding: "12px",
							fontSize: "12px",
							color: "var(--color-text-muted, inherit)",
						}}
					>
						正在加载 MCP App…
					</div>
				) : (
					<McpAppFrame
						serverName={activeTab.serverName}
						toolName={activeTab.toolName}
						title={activeTab.title}
						html={activeHtml}
						surface="aux_pane"
						toolInput={activeTab.toolInput}
						toolResult={activeTab.toolResult}
						callbacks={activeCallbacks}
						onRefresh={() =>
							void loadResource(activeTab.appKey, activeTab.serverName, activeTab.resourceUri, true)
						}
					/>
				)}
			</div>
		</div>
	);
}

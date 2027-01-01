/**
 * InlineMcpAppCard — chat-flow inline host for SEP-1865 MCP Apps (`ui://`).
 *
 * Designed to be passed into `ToolCard`'s `renderMcpApp` slot from desktop/web
 * shells. Caches loaded `ui://` HTML per `(serverName, resourceUri)` in memory
 * so transcript re-renders never re-fetch, and promotes the view cleanly into
 * the right-panel keep-alive host (`mcpAppTabStore.openOrRefresh`) when the
 * user clicks「在侧边栏打开」.
 */
import { McpAppFrame, type McpAppFrameProps, type McpAppToolCardMeta, t } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	createMcpAppCallbacks,
	extractMcpAppHtml,
	type McpAppsRpc,
	mcpAppTabStore,
	readMcpAppResource,
} from "../lib/mcp-apps-client";

/** Lightweight in-memory HTML cache keyed by `${serverName}\0${resourceUri}`. */
const htmlCache = new Map<string, string>();

export interface InlineMcpAppCardProps {
	readonly rpc: McpAppsRpc | null;
	readonly meta: McpAppToolCardMeta;
	readonly sessionId?: string;
	readonly cwd?: string;
	/** Optional shell hook to expand/focus the right panel's `panel.tab.mcp-apps` tab. */
	readonly onOpenInSidePane?: (meta: McpAppToolCardMeta) => void;
	readonly onSendMessage?: NonNullable<McpAppFrameProps["callbacks"]>["sendMessage"];
	readonly onOpenLink?: NonNullable<McpAppFrameProps["callbacks"]>["openLink"];
}

export function InlineMcpAppCard({
	rpc,
	meta,
	sessionId,
	cwd,
	onOpenInSidePane,
	onSendMessage,
	onOpenLink,
}: InlineMcpAppCardProps) {
	const cacheKey = `${meta.serverName}\0${meta.resourceUri}`;
	const [html, setHtml] = useState<string | undefined>(() => htmlCache.get(cacheKey));
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(
		async (force = false) => {
			if (!rpc) return;
			if (!force) {
				const cached = htmlCache.get(cacheKey);
				if (cached !== undefined) {
					setHtml(cached);
					setError(null);
					return;
				}
			}
			setLoading(true);
			setError(null);
			try {
				const res = await readMcpAppResource(rpc, {
					serverName: meta.serverName,
					uri: meta.resourceUri,
					sessionId,
					cwd,
				});
				const nextHtml = extractMcpAppHtml(res.contents);
				if (nextHtml === undefined) {
					throw new Error(`资源 ${meta.resourceUri} 未返回 HTML 内容`);
				}
				htmlCache.set(cacheKey, nextHtml);
				setHtml(nextHtml);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setLoading(false);
			}
		},
		[rpc, cacheKey, meta.serverName, meta.resourceUri, sessionId, cwd],
	);

	useEffect(() => {
		void load(false);
	}, [load]);

	const callbacks = useMemo(() => {
		if (!rpc) return undefined;
		return createMcpAppCallbacks({
			rpc,
			serverName: meta.serverName,
			toolName: meta.toolName,
			sessionId,
			cwd,
			onSendMessage,
			onOpenLink,
		});
	}, [rpc, meta.serverName, meta.toolName, sessionId, cwd, onSendMessage, onOpenLink]);

	const handlePromote = useCallback(() => {
		mcpAppTabStore.openOrRefresh({
			serverName: meta.serverName,
			toolName: meta.toolName,
			resourceUri: meta.resourceUri,
			title: meta.toolName,
			toolInput: meta.toolInput,
			toolResult: meta.toolResult,
			html,
		});
		onOpenInSidePane?.(meta);
	}, [meta, html, onOpenInSidePane]);

	if (!rpc) return null;

	if (error) {
		return (
			<div
				style={{
					marginTop: "6px",
					padding: "8px 10px",
					border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
					borderRadius: "var(--radius-lg)",
					fontSize: "12px",
					color: "var(--color-danger, inherit)",
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "8px",
				}}
			>
				<span>{t("tools.mcpAppLoadFailed", { error })}</span>
				<button type="button" className="gui-mcp-app-btn" onClick={() => void load(true)}>
					{t("tools.mcpAppsRefresh")}
				</button>
			</div>
		);
	}

	if (loading || html === undefined) {
		return (
			<div
				style={{
					marginTop: "6px",
					padding: "8px 10px",
					border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
					borderRadius: "var(--radius-lg)",
					fontSize: "12px",
					color: "var(--color-text-muted, inherit)",
				}}
			>
				{t("tools.mcpAppLoadingNamed", { name: `${meta.serverName}/${meta.toolName}` })}
			</div>
		);
	}

	return (
		<div style={{ marginTop: "6px" }}>
			<McpAppFrame
				serverName={meta.serverName}
				toolName={meta.toolName}
				title={meta.toolName}
				html={html}
				surface="inline"
				toolInput={meta.toolInput}
				toolResult={meta.toolResult}
				callbacks={callbacks}
				onRefresh={() => void load(true)}
				onOpenInSidePane={handlePromote}
			/>
		</div>
	);
}

/**
 * Mobile inline host for SEP-1865 MCP Apps.
 *
 * Loads `ui://` HTML through the peer/host `mcp.apps.readResource` RPC and
 * mounts `McpAppFrame`. The previous mobile card only showed a URI stub.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "../i18n/index.js";
import type { SessionClient } from "../lib/client";
import { McpAppFrame } from "./McpAppFrame";
import type { MCPAppBridgeCallbacks } from "./protocol";
import { extractMcpAppHtml, type McpAppResourceContent } from "./resource-html";
import type { McpAppToolCardMeta } from "./tool-card-meta";

const htmlCache = new Map<string, string>();
const READ_TIMEOUT_MS = 60_000;

function makeMcpAppKey(serverName: string, toolName: string): string {
	return `${serverName}/${toolName}`;
}

function sessionParams(sessionId: string | null | undefined, cwd: string | null | undefined): Record<string, string> {
	return {
		...(sessionId ? { sessionId } : {}),
		...(cwd ? { cwd } : {}),
	};
}

export interface MobileMcpAppCardProps {
	readonly client: SessionClient;
	readonly meta: McpAppToolCardMeta;
	readonly sessionId?: string | null;
	readonly cwd?: string | null;
}

export function MobileMcpAppCard({ client, meta, sessionId, cwd }: MobileMcpAppCardProps) {
	const cacheKey = `${meta.serverName}\0${meta.resourceUri}`;
	const [html, setHtml] = useState<string | undefined>(() => htmlCache.get(cacheKey));
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(
		async (force = false) => {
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
				const res = await client.rpc<{ contents?: McpAppResourceContent[] }>(
					"mcp.apps.readResource",
					{
						serverName: meta.serverName,
						uri: meta.resourceUri,
						...sessionParams(sessionId, cwd),
					},
					{ timeoutMs: READ_TIMEOUT_MS },
				);
				const nextHtml = extractMcpAppHtml(Array.isArray(res?.contents) ? res.contents : []);
				if (nextHtml === undefined) {
					throw new Error(meta.resourceUri);
				}
				htmlCache.set(cacheKey, nextHtml);
				setHtml(nextHtml);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setLoading(false);
			}
		},
		[client, cacheKey, meta.serverName, meta.resourceUri, sessionId, cwd],
	);

	useEffect(() => {
		void load(false);
	}, [load]);

	const callbacks = useMemo((): Omit<MCPAppBridgeCallbacks, "onSizeChange" | "onInitialized"> => {
		const appKey = makeMcpAppKey(meta.serverName, meta.toolName);
		return {
			callTool: (name, args) =>
				client.rpc("mcp.apps.callTool", {
					serverName: meta.serverName,
					toolName: name,
					arguments: args,
					...sessionParams(sessionId, cwd),
				}),
			readResource: uri =>
				client.rpc(
					"mcp.apps.readResource",
					{
						serverName: meta.serverName,
						uri,
						...sessionParams(sessionId, cwd),
					},
					{ timeoutMs: READ_TIMEOUT_MS },
				),
			...(sessionId
				? {
						updateModelContext: payload =>
							client.rpc("mcp.apps.updateModelContext", {
								sessionId,
								serverName: meta.serverName,
								toolName: meta.toolName,
								appKey,
								...(payload.content !== undefined ? { content: payload.content } : {}),
								...(payload.structuredContent !== undefined
									? { structuredContent: payload.structuredContent }
									: {}),
							}),
					}
				: {}),
			sendMessage: async payload => {
				const text = typeof payload.content === "string" ? payload.content : JSON.stringify(payload.content ?? "");
				if (text.trim()) await client.sendPrompt(text);
			},
			openLink: url => {
				if (typeof window !== "undefined") {
					window.open(url, "_blank", "noopener,noreferrer");
				}
			},
		};
	}, [client, meta.serverName, meta.toolName, sessionId, cwd]);

	if (error) {
		return (
			<div className="sh-mcp-app-card sh-mcp-app-card-error" role="alert">
				<span>{t("tools.mcpAppLoadFailed", { error })}</span>
				<button type="button" className="gui-mcp-app-btn" onClick={() => void load(true)}>
					{t("tools.mcpAppsRefresh")}
				</button>
			</div>
		);
	}

	if (loading || html === undefined) {
		return (
			<div className="sh-mcp-app-card sh-mcp-app-card-loading">
				{t("tools.mcpAppLoadingNamed", { name: `${meta.serverName}/${meta.toolName}` })}
			</div>
		);
	}

	return (
		<div className="sh-mcp-app-card">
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
			/>
		</div>
	);
}

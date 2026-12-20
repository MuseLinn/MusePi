/**
 * McpAppFrame — sandboxed iframe host for SEP-1865 MCP Apps (`ui://`).
 *
 * Visual rules follow MusePi's widget contract (`docs/gui/widgets.md`):
 * transparent/inherit host surface, hairline border, restrained monochrome
 * chrome, 10px radius, and zero external runtime dependencies.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/index.js";
import {
	handleMCPAppNotification,
	handleMCPAppRequest,
	injectMCPAppCspMeta,
	isMCPAppNotification,
	isMCPAppRequest,
	MCP_APP_INLINE_FALLBACK_HEIGHT_PX,
	MCP_APP_INLINE_MAX_HEIGHT_PX,
	type MCPAppBridgeCallbacks,
	type MCPAppDisplayMode,
	type MCPAppSurface,
	readMCPAppHostContext,
} from "./protocol";

export interface McpAppFrameProps {
	/** MCP server name owning the `ui://` resource. */
	serverName: string;
	/** MCP tool name driving this view. */
	toolName: string;
	/** Display title shown in the frame header. */
	title?: string;
	/** Raw HTML loaded from `mcp.apps.readResource` (`text/html;profile=mcp-app`). */
	html: string;
	/** Where this frame is mounted: `inline` in chat, `aux_pane` in side panel, or `global` full-page. */
	surface: MCPAppSurface;
	/** Tool arguments pushed via `ui/notifications/tool-input`. */
	toolInput?: Record<string, unknown>;
	/** Tool result pushed via `ui/notifications/tool-result`. */
	toolResult?: unknown;
	/** Host bridge callbacks (connected to `mcp.apps.*` daemon RPCs by the shell). */
	callbacks?: Omit<MCPAppBridgeCallbacks, "onSizeChange" | "onInitialized">;
	/** Optional action to promote an inline frame into the right side panel (`aux_pane`). */
	onOpenInSidePane?: () => void;
	/** Optional manual refresh action. */
	onRefresh?: () => void;
}

export function McpAppFrame({
	serverName,
	toolName,
	title,
	html,
	surface,
	toolInput,
	toolResult,
	callbacks,
	onOpenInSidePane,
	onRefresh,
}: McpAppFrameProps) {
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [initialized, setInitialized] = useState(false);
	const [height, setHeight] = useState<number>(surface === "inline" ? MCP_APP_INLINE_FALLBACK_HEIGHT_PX : 480);
	const [displayMode, setDisplayMode] = useState<MCPAppDisplayMode>(surface === "inline" ? "inline" : "fullscreen");

	const sandboxedHtml = useMemo(() => injectMCPAppCspMeta(html), [html]);
	const hostContext = useMemo(() => readMCPAppHostContext(surface, displayMode), [surface, displayMode]);

	// Keep latest callbacks/context in refs so the message listener never re-binds.
	const callbacksRef = useRef(callbacks);
	callbacksRef.current = callbacks;
	const hostContextRef = useRef(hostContext);
	hostContextRef.current = hostContext;

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const win = iframeRef.current?.contentWindow;
			if (!win || event.source !== win) return;

			const data = event.data;
			if (isMCPAppNotification(data)) {
				handleMCPAppNotification(data, {
					onInitialized: () => setInitialized(true),
					onSizeChange: nextHeight => {
						if (surface === "inline") {
							setHeight(Math.min(Math.max(Math.round(nextHeight), 48), MCP_APP_INLINE_MAX_HEIGHT_PX));
						}
					},
				});
				return;
			}

			if (isMCPAppRequest(data)) {
				void handleMCPAppRequest(data, surface, hostContextRef.current, {
					...callbacksRef.current,
					requestDisplayMode: async mode => {
						setDisplayMode(mode);
						return mode;
					},
				}).then(response => {
					win.postMessage(response, "*");
				});
			}
		};

		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
			iframeRef.current?.contentWindow?.postMessage(
				{ jsonrpc: "2.0", method: "ui/resource-teardown", params: {} },
				"*",
			);
		};
	}, [surface]);

	// Push tool input & result once the iframe completes ui/initialize handshake.
	useEffect(() => {
		if (!initialized) return;
		const win = iframeRef.current?.contentWindow;
		if (!win) return;
		if (toolInput !== undefined) {
			win.postMessage(
				{ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: toolInput } },
				"*",
			);
		}
		if (toolResult !== undefined) {
			win.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: toolResult }, "*");
		}
	}, [initialized, toolInput, toolResult]);

	// Notify iframe when host theme / display mode context changes.
	useEffect(() => {
		if (!initialized) return;
		iframeRef.current?.contentWindow?.postMessage(
			{ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext },
			"*",
		);
	}, [initialized, hostContext]);

	const label = title?.trim() || `${serverName}/${toolName}`;
	const isInline = surface === "inline";

	return (
		<div
			data-mcp-app-surface={surface}
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: isInline ? "auto" : "100%",
				border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
				borderRadius: isInline ? "10px" : "8px",
				overflow: "hidden",
				background: "transparent",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "8px",
					padding: "6px 10px",
					borderBottom: "1px solid var(--color-border, rgba(128, 128, 128, 0.16))",
					fontSize: "12px",
					lineHeight: "16px",
					color: "var(--color-text-muted, inherit)",
				}}
			>
				<span
					style={{
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
						fontWeight: 500,
						color: "var(--color-text, inherit)",
					}}
				>
					{label}
				</span>
				<div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
					{onRefresh ? (
						<button
							type="button"
							onClick={onRefresh}
							aria-label={t("tools.mcpAppsRefresh")}
							style={{
								background: "transparent",
								border: "none",
								color: "var(--color-text-muted, inherit)",
								cursor: "pointer",
								padding: "2px 6px",
								borderRadius: "6px",
								fontSize: "12px",
							}}
						>
							{t("tools.mcpAppsRefresh")}
						</button>
					) : null}
					{isInline && onOpenInSidePane ? (
						<button
							type="button"
							onClick={onOpenInSidePane}
							aria-label={t("tools.mcpAppOpenInSidebar")}
							style={{
								background: "transparent",
								border: "none",
								color: "var(--color-text-muted, inherit)",
								cursor: "pointer",
								padding: "2px 6px",
								borderRadius: "6px",
								fontSize: "12px",
							}}
						>
							{t("tools.mcpAppOpenInSidebar")}
						</button>
					) : null}
				</div>
			</div>
			<iframe
				ref={iframeRef}
				title={label}
				sandbox="allow-scripts"
				srcDoc={sandboxedHtml}
				style={{
					width: "100%",
					height: isInline ? `${height}px` : "100%",
					minHeight: isInline ? `${MCP_APP_INLINE_FALLBACK_HEIGHT_PX}px` : "0",
					border: "none",
					background: "transparent",
					display: "block",
					flex: isInline ? undefined : 1,
				}}
			/>
		</div>
	);
}

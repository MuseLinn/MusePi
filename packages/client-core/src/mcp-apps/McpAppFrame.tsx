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
	const [themeRevision, setThemeRevision] = useState(0);

	// Re-read host theme tokens whenever light/dark mode or theme classes change
	// so mounted MCP App iframes receive `ui/notifications/host-context-changed`.
	useEffect(() => {
		if (typeof document === "undefined" || typeof window === "undefined") return;
		const bump = () => setThemeRevision(v => v + 1);
		const observer = new MutationObserver(bump);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "class", "style"],
		});
		const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
		mql?.addEventListener?.("change", bump);
		return () => {
			observer.disconnect();
			mql?.removeEventListener?.("change", bump);
		};
	}, []);

	const sandboxedHtml = useMemo(() => injectMCPAppCspMeta(html), [html]);
	const hostContext = useMemo(() => {
		void themeRevision;
		return readMCPAppHostContext(surface, displayMode);
	}, [surface, displayMode, themeRevision]);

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
	const isAuxPane = surface === "aux_pane";
	const showHeader = !isAuxPane || Boolean(onRefresh);

	return (
		<div
			data-mcp-app-surface={surface}
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: isInline ? "auto" : "100%",
				border: isAuxPane ? "none" : "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
				borderRadius: isAuxPane ? 0 : isInline ? "10px" : "8px",
				overflow: "hidden",
				background: "transparent",
			}}
		>
			{showHeader ? (
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: isAuxPane ? "flex-end" : "space-between",
						gap: "8px",
						padding: isAuxPane ? "4px 8px" : "6px 10px",
						borderBottom: "1px solid var(--color-border, rgba(128, 128, 128, 0.14))",
						fontSize: "12px",
						lineHeight: "16px",
						color: "var(--color-text-muted, inherit)",
					}}
				>
					{!isAuxPane ? (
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
					) : null}
					<div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
						{onRefresh ? (
							<button
								type="button"
								className="gui-mcp-app-btn"
								onClick={onRefresh}
								aria-label={t("tools.mcpAppsRefresh")}
							>
								{t("tools.mcpAppsRefresh")}
							</button>
						) : null}
						{isInline && onOpenInSidePane ? (
							<button
								type="button"
								className="gui-mcp-app-btn"
								onClick={onOpenInSidePane}
								aria-label={t("tools.mcpAppOpenInSidebar")}
							>
								{t("tools.mcpAppOpenInSidebar")}
							</button>
						) : null}
					</div>
				</div>
			) : null}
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

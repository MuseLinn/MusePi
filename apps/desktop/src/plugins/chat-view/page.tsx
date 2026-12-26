import type { McpAppToolCardMeta } from "@musepi/client-core";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { type ReactNode, useCallback, useEffect } from "react";
import { InlineMcpAppCard } from "../../components/InlineMcpAppCard";
import { McpAppHostPanel } from "../../components/McpAppHostPanel";
import { syncMcpAppFileViewers } from "../../lib/mcp-app-file-viewer";
import { syncPluginFileViewers } from "../../lib/plugin-file-viewer";
import type { SlotComponentProps } from "../../lib/slot-host";

/** Extract plain text from a SEP-1865 `ui/message` payload for `chatView.onSend`. */
function extractMcpAppMessageText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block === "string" && block.trim()) {
			parts.push(block.trim());
		} else if (block && typeof block === "object") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string" && text.trim()) parts.push(text.trim());
		}
	}
	return parts.join("\n").trim();
}

/** Render the host-owned session contract without creating a second state owner. */
export default function ChatViewPage({ chatView, rpc, sessionId, cwd }: SlotComponentProps): ReactNode {
	useEffect(() => {
		if (!rpc) return;
		let disposed = false;
		let cleanupMcp: (() => void) | undefined;
		let cleanupPlugins: (() => void) | undefined;
		const sync = (): void => {
			void syncMcpAppFileViewers(rpc, {
				sessionId: sessionId ?? undefined,
				cwd: cwd ?? undefined,
			})
				.then(dispose => {
					if (disposed) {
						dispose();
						return;
					}
					cleanupMcp?.();
					cleanupMcp = dispose;
				})
				.catch(() => {
					// Best-effort discovery: servers without MCP Apps leave viewers untouched.
				});
			void syncPluginFileViewers(rpc)
				.then(dispose => {
					if (disposed) {
						dispose();
						return;
					}
					cleanupPlugins?.();
					cleanupPlugins = dispose;
				})
				.catch(() => {
					// Best-effort discovery: unavailable plugin list leaves viewers untouched.
				});
		};
		sync();
		const unlisten = rpc.addEventListener(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "extensions.changed") sync();
		});
		if (typeof window === "undefined") {
			return () => {
				disposed = true;
				unlisten();
				cleanupMcp?.();
				cleanupPlugins?.();
			};
		}
		window.addEventListener("focus", sync);
		window.addEventListener("musepi-mcp-servers-changed", sync);
		window.addEventListener("musepi-plugins-changed", sync);
		return () => {
			disposed = true;
			unlisten();
			window.removeEventListener("focus", sync);
			window.removeEventListener("musepi-mcp-servers-changed", sync);
			window.removeEventListener("musepi-plugins-changed", sync);
			cleanupMcp?.();
			cleanupPlugins?.();
		};
	}, [rpc, sessionId, cwd]);

	const handleMcpAppSendMessage = useCallback(
		async (payload: { role: string; content: unknown }) => {
			const text = extractMcpAppMessageText(payload.content);
			if (!text || !chatView?.onSend) return { accepted: false };
			chatView.onSend(text);
			return { accepted: true };
		},
		[chatView],
	);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onSendMessage = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ role?: string; content?: unknown }>).detail;
			if (!detail) return;
			void handleMcpAppSendMessage({ role: detail.role ?? "user", content: detail.content });
		};
		window.addEventListener("musepi-mcp-app-send-message", onSendMessage);
		return () => window.removeEventListener("musepi-mcp-app-send-message", onSendMessage);
	}, [handleMcpAppSendMessage]);

	const handleMcpAppOpenLink = useCallback((url: string) => {
		if (typeof window === "undefined" || !url) return;
		window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url } }));
	}, []);

	const handleOpenMcpAppInSidePane = useCallback((meta: McpAppToolCardMeta) => {
		if (typeof window === "undefined") return;
		const appKey = `${meta.serverName}/${meta.toolName}`;
		window.dispatchEvent(new CustomEvent("musepi-open-mcp-app", { detail: { appKey } }));
	}, []);

	const renderMcpApp = useCallback(
		(meta: McpAppToolCardMeta): ReactNode => (
			<InlineMcpAppCard
				rpc={rpc ?? null}
				meta={meta}
				sessionId={sessionId ?? undefined}
				cwd={cwd ?? undefined}
				onOpenInSidePane={handleOpenMcpAppInSidePane}
				onSendMessage={handleMcpAppSendMessage}
				onOpenLink={handleMcpAppOpenLink}
			/>
		),
		[rpc, sessionId, cwd, handleOpenMcpAppInSidePane, handleMcpAppSendMessage, handleMcpAppOpenLink],
	);

	const renderMcpAppPanel = useCallback(
		(appKey: string): ReactNode => (
			<McpAppHostPanel
				rpc={rpc ?? null}
				sessionId={sessionId ?? undefined}
				cwd={cwd ?? undefined}
				focusedAppKey={appKey}
				onSendMessage={handleMcpAppSendMessage}
				onOpenLink={handleMcpAppOpenLink}
			/>
		),
		[rpc, sessionId, cwd, handleMcpAppSendMessage, handleMcpAppOpenLink],
	);

	return chatView ? (
		<ChatView
			{...chatView}
			renderMcpApp={rpc ? renderMcpApp : undefined}
			renderMcpAppPanel={rpc ? renderMcpAppPanel : undefined}
		/>
	) : null;
}

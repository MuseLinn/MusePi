import type { McpAppToolCardMeta } from "@musepi/client-core";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { type ReactNode, useCallback, useEffect } from "react";
import { InlineMcpAppCard } from "../../components/InlineMcpAppCard";
import { McpAppHostPanel } from "../../components/McpAppHostPanel";
import { syncMcpAppFileViewers } from "../../lib/mcp-app-file-viewer";
import { mcpAppTabStore } from "../../lib/mcp-apps-client";
import type { SlotComponentProps } from "../../lib/slot-host";

/** Render the host-owned session contract without creating a second state owner. */
export default function ChatViewPage({ chatView, rpc, sessionId, cwd }: SlotComponentProps): ReactNode {
	useEffect(() => {
		if (!rpc) return;
		let disposed = false;
		let cleanup: (() => void) | undefined;
		void syncMcpAppFileViewers(rpc, {
			sessionId: sessionId ?? undefined,
			cwd: cwd ?? undefined,
		})
			.then(dispose => {
				if (disposed) {
					dispose();
				} else {
					cleanup = dispose;
				}
			})
			.catch(() => {
				// Best-effort discovery: servers without MCP Apps leave viewers untouched.
			});
		return () => {
			disposed = true;
			cleanup?.();
		};
	}, [rpc, sessionId, cwd]);

	const renderMcpApp = useCallback(
		(meta: McpAppToolCardMeta): ReactNode => (
			<InlineMcpAppCard rpc={rpc ?? null} meta={meta} sessionId={sessionId ?? undefined} cwd={cwd ?? undefined} />
		),
		[rpc, sessionId, cwd],
	);

	const renderMcpAppPanel = useCallback(
		(appKey: string): ReactNode => {
			const existing = mcpAppTabStore.list().find(tab => tab.appKey === appKey);
			if (existing) {
				mcpAppTabStore.setActive(appKey);
			}
			return <McpAppHostPanel rpc={rpc ?? null} sessionId={sessionId ?? undefined} cwd={cwd ?? undefined} />;
		},
		[rpc, sessionId, cwd],
	);

	return chatView ? (
		<ChatView
			{...chatView}
			renderMcpApp={rpc ? renderMcpApp : undefined}
			renderMcpAppPanel={rpc ? renderMcpAppPanel : undefined}
		/>
	) : null;
}

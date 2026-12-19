import type { ReactNode } from "react";
import { McpAppHostPanel } from "../../components/McpAppHostPanel";
import type { SlotComponentProps } from "../../lib/slot-host";

/** Slot adapter: the panel.tab.mcp-apps seat → McpAppHostPanel. */
export default function McpAppsPanelPage({ rpc, sessionId, cwd }: SlotComponentProps): ReactNode {
	return <McpAppHostPanel rpc={rpc ?? null} sessionId={sessionId ?? undefined} cwd={cwd ?? undefined} />;
}

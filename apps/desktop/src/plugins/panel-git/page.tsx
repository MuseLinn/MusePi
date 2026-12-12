import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";
import { GitPanel } from "./GitPanel";

/** Slot adapter: the panel.tab.git seat → GitPanel on the standard host
 *  props (rpc/cwd/sessionId); no extra channel — the panel needs nothing
 *  the host session store owns. */
export default function GitPanelPage({ rpc, cwd, sessionId }: SlotComponentProps): ReactNode {
	if (!rpc) return null;
	return <GitPanel rpc={rpc} cwd={cwd ?? ""} sessionId={sessionId ?? null} />;
}

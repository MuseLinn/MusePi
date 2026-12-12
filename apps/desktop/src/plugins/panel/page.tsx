import { ContextPanel } from "@musepi/client-ui-panel/src/client/ContextPanel";
import type { ReactNode } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

export default function RightPanelPage({ panelShell }: SlotComponentProps): ReactNode {
	return panelShell ? <ContextPanel {...panelShell} /> : null;
}

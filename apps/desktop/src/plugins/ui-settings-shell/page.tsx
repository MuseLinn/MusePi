import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

import { ShellMinimizerStatsCard } from "./shell-minimizer-stats";

/** Settings → Shell: TUI shell-tab parity (bash/eval groups), schema
 *  driven. */
export default function ShellSettingsPage({ rpc }: SlotProps): ReactNode {
	return (
		<>
			<h2 className="gui-settings-page-title">{t("settings.shell")}</h2>
			<SchemaTabSection rpc={rpc ?? null} tabs={["shell"]} />
			<ShellMinimizerStatsCard rpc={rpc ?? null} />
		</>
	);
}

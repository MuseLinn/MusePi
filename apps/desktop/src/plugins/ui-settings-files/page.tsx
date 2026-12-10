import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

/** Settings → Files & LSP: every setting with ui metadata on the daemon's
 *  "files" tab (edit/read/summarize/lsp groups), rendered from
 *  settings.schema — the single source of truth the TUI panel uses, so
 *  the GUI can't drift from the underlying implementation. */
export default function FilesSettingsPage({ rpc }: SlotProps): ReactNode {
	return (
		<>
			<h2 className="gui-settings-page-title">{t("general.filesLsp")}</h2>
			<p className="gui-settings-page-desc">{t("general.filesLspSettings")}</p>
			<SchemaTabSection rpc={rpc ?? null} tabs={["files"]} />
		</>
	);
}

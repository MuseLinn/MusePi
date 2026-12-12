import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { Switch } from "@musepi/client-ui-settings-form";
import type { McpItem } from "@musepi/client-ui-settings-form/src/client/shared";
import type { ReactNode } from "react";
import { useMemo } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

import { useExtensionRegistry } from "../../lib/slot-host";

/** Settings → 智能体 → 钩子: hook-capability extensions (pre/post tool
 * scripts) with enable toggles — same extensions.list/setEnabled path the
 * skills center and MCP tab use. Data comes from the shared registry
 * singleton (10s poll + extensions.changed instant refresh). */
export default function HooksSettingsPage({ rpc }: SlotProps): ReactNode {
	const data = useExtensionRegistry(rpc ?? null);
	const hooks = useMemo(() => (data?.extensions ?? []).filter(e => e.kind === "hook"), [data]);
	const toggle = (e: McpItem, next: boolean): void => {
		// daemon 广播 extensions.changed → 单例重拉,不本地乐观更新。
		void rpc?.request("extensions.setEnabled", { id: e.id, enabled: next });
	};
	return (
		<>
			<h2 className="gui-settings-page-title">{t("settings.hooks")}</h2>
			<p className="gui-settings-page-desc">{t("settings.hooksDescription")}</p>
			{hooks.length === 0 ? (
				<div className="gui-settings-row">{t("settings.noHooks")}</div>
			) : (
				hooks.map(h => (
					<div key={h.id} className="gui-agent-card">
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-1.5">
								<span className="truncate text-[13px] font-medium">{h.displayName || h.name}</span>
								<span className="gui-provider-chip">hook</span>
							</div>
							{h.description && (
								<div className="truncate text-[12px] text-[var(--color-text-muted)]">{h.description}</div>
							)}
						</div>
						<Switch
							checked={h.state === "active"}
							onChange={next => {
								tapFeedback();
								toggle(h, next);
							}}
						/>
					</div>
				))
			)}
		</>
	);
}

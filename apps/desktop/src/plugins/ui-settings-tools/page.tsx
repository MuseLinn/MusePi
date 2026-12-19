import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ComputerPermissionsSection } from "@musepi/client-core/src/lib/computer-permissions/rows";
import { ComputerPermissionsDialog } from "@musepi/client-ui-agents/src/client/ComputerPermissionsDialog";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ComputerAccessSection } from "./computer-access-section";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

/** localStorage dismiss 标记:首次启用 computer 时弹出的权限引导,
 *  用户点"稍后"后不再自动弹出(设置面板仍可手动进入)。 */
const PERMISSIONS_DISMISSED_KEY = "musepi-gui-computer-permissions-dismissed";

/** Settings → 工具: TUI tools-tab parity (available tools/todos/grep &
 *  browser/computer/github/output-limits/execution/discovery/dev groups),
 *  schema driven. macOS computer-use 权限区 + 首次启用引导弹窗(Kimi Work
 *  parity:computer 开启时检测屏幕录制/辅助功能/输入监控,缺失弹窗引导授权)。 */
export default function ToolsSettingsPage({ rpc }: SlotProps): ReactNode {
	const [dialogOpen, setDialogOpen] = useState(false);

	// 首次启用 computer 功能时,若权限缺失且用户未 dismiss,弹出权限引导。
	useEffect(() => {
		if (!rpc) return;
		let dismissed = false;
		try {
			dismissed = localStorage.getItem(PERMISSIONS_DISMISSED_KEY) === "1";
		} catch {
			// ignore
		}
		if (dismissed) return;
		let cancelled = false;
		void (async () => {
			const settings = await rpc
				.request<Record<string, unknown>>("settings.get", { keys: ["computer.enabled"] })
				.catch(() => null);
			if (cancelled || settings?.["computer.enabled"] !== true) return;
			const caps = await rpc.request<Record<string, unknown>>("computer.capabilities", {}).catch(() => null);
			if (cancelled || !caps) return;
			const rows = computerPermissionRowsFor(caps);
			if (rows.some(row => row.state !== "granted")) {
				setDialogOpen(true);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [rpc]);

	const dismiss = (): void => {
		try {
			localStorage.setItem(PERMISSIONS_DISMISSED_KEY, "1");
		} catch {
			// ignore
		}
		setDialogOpen(false);
	};

	return (
		<>
			<ComputerPermissionsSection rpc={rpc ?? null} />
			{/* 按应用保存的始终允许/始终拒绝决定（W571）：与系统权限同属电脑操作的同意层，
			 *  旧 daemon 没有 computer.accessList 时该组件自行隐藏。 */}
			<ComputerAccessSection rpc={rpc ?? null} />
			{/* computer.glow lives in 浏览器与桌面 (its custom row live-applies
			 * via the omp-glow-setting event) — the schema copy would duplicate
			 * it here (user: 工具/浏览器与桌面 重合). */}
			<SchemaTabSection rpc={rpc ?? null} tabs={["tools"]} excludeKeys={["computer.glow", "computer.viewer"]} />
			{/* Tool approvals moved from 交互 (group-level dedupe): the
			 * approval policy gates exactly the tools toggled above. */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.approvals")}</div>
				<SchemaTabSection rpc={rpc ?? null} tabs={["interaction"]} groups={["Approvals"]} groupLabels={false} />
			</div>
			<ComputerPermissionsDialog rpc={rpc ?? null} open={dialogOpen} onClose={dismiss} />
		</>
	);
}

/** 弹窗/面板共用:从 DesktopCapabilities 提取权限行(避免重复逻辑)。 */
function computerPermissionRowsFor(caps: Record<string, unknown>): Array<{ kind: string; state: string }> {
	const rows: Array<{ kind: string; state: string }> = [];
	for (const [kind, stateKey] of [
		["capture", "capturePermission"],
		["ax", "axPermission"],
		["input", "inputPermission"],
	] as const) {
		const state = caps[stateKey];
		if (typeof state === "string") rows.push({ kind, state });
	}
	return rows;
}

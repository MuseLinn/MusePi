import { setLocale } from "@musepi/client-core";
import { initPointerLightAutoBind } from "@musepi/client-core/src/lib/pointer-light-bus";
import { SubagentMiniPets } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function PointerLightOverlaysHarness() {
	return (
		<div
			data-probe-overlays=""
			style={{
				position: "relative",
				width: 780,
				height: 460,
				padding: 28,
				background: "var(--color-bg)",
			}}
		>
			{/* Right-click context menu hosted inside .gui-menu-popup (.gui-liquid-glass) */}
			<div
				className="gui-menu-popup gui-liquid-glass gui-pane-regular gui-menu-popup--entered"
				data-probe-ctx-menu=""
				style={{
					position: "absolute",
					left: 36,
					top: 36,
					width: 224,
					padding: 6,
				}}
			>
				<div className="gui-context-menu" role="menu">
					<button type="button" className="gui-menu-item" role="menuitem">
						<span>引用到会话</span>
					</button>
					<button type="button" className="gui-menu-item" role="menuitem">
						<span>复制为 Markdown</span>
					</button>
					<div className="gui-menu-sep" role="separator" />
					<button type="button" className="gui-menu-item" role="menuitem">
						<span>从这里分叉会话</span>
					</button>
					<button type="button" className="gui-menu-item" role="menuitem">
						<span>在新窗口打开</span>
					</button>
				</div>
			</div>

			{/* Frosted dialog (.gui-dialog.gui-liquid-glass) */}
			<div
				className="gui-dialog gui-liquid-glass gui-dialog--entered"
				data-probe-dialog=""
				style={{
					position: "absolute",
					left: 310,
					top: 36,
					width: 390,
					padding: 20,
				}}
			>
				<div className="gui-dialog-title">确认归档当前会话</div>
				<p className="gui-dialog-body" style={{ marginTop: 8 }}>
					归档后可在会话管理中恢复，所有历史消息与工具输出都会保留。
				</p>
				<div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
					<button type="button" className="gui-btn">
						取消
					</button>
					<button type="button" className="gui-btn gui-btn-primary">
						确认归档
					</button>
				</div>
			</div>

			{/* Composer status row with SubagentMiniPets */}
			<div
				className="gui-settings-group-card"
				data-probe-subagents=""
				style={{
					position: "absolute",
					left: 36,
					top: 260,
					width: 664,
					padding: "14px 18px",
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
				}}
			>
				<div
					className="gui-mode-row gui-mode-row--status"
					style={{ display: "flex", alignItems: "center", gap: 10 }}
				>
					<span className="gui-mode-chip">并行子代理 · 4 运行中</span>
					<SubagentMiniPets count={4} size={22} forceShow />
				</div>
				<span className="gui-settings-row-desc">右键菜单与弹窗保持玻璃边缘带，光效走 ::before</span>
			</div>
		</div>
	);
}

let disposeAutoBind: (() => void) | null = null;

async function renderOverlays(root: HTMLElement): Promise<void> {
	setLocale("zh-CN");
	await mount(<PointerLightOverlaysHarness />, root);
	disposeAutoBind?.();
	disposeAutoBind = initPointerLightAutoBind();
	await sleep(140);
	const menu = root.querySelector<HTMLElement>("[data-probe-ctx-menu]");
	if (menu) {
		const rect = menu.getBoundingClientRect();
		// Fire contextmenu right on the menu's upper-right edge so it lights the menu
		// AND falls across the adjacent dialog's left edge too.
		window.dispatchEvent(
			new MouseEvent("contextmenu", {
				clientX: rect.right - 16,
				clientY: rect.top + 38,
				bubbles: true,
			}),
		);
		await sleep(180);
	}
}

export default {
	"pointer-light-overlays": {
		capture: "[data-probe-overlays]",
		async render(root) {
			await renderOverlays(root);
		},
		async measure(body) {
			const menu = body.querySelector<HTMLElement>("[data-probe-ctx-menu]");
			const innerCtx = menu?.querySelector<HTMLElement>(".gui-context-menu");
			const dlg = body.querySelector<HTMLElement>("[data-probe-dialog]");
			const minis = body.querySelector<HTMLElement>("[data-subagent-minis]");
			return {
				elements: measure(body, {
					ctxMenu: "[data-probe-ctx-menu]",
					dialog: "[data-probe-dialog]",
					subagentMinis: "[data-subagent-minis]",
				}),
				pointerLight: {
					menuEdge: menu?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
					innerCtxEdge: innerCtx?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
					dialogEdge: dlg?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
					minisCount: minis?.getAttribute("data-subagent-minis") ?? "",
				},
			};
		},
		expect: {
			ctxMenu: { "box.w": { min: 150 } },
			dialog: { "box.w": { min: 250 } },
			subagentMinis: { "box.w": { min: 40 } },
		},
	},
} satisfies Record<string, GuiScenario>;

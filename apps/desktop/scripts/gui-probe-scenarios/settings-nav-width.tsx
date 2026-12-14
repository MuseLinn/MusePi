/**
 * Settings nav slot width follows the seam drag transiently.
 *
 * A sidebar seam drag writes `--gui-side-w` per animation frame and commits
 * React state only on release (app.tsx `startResize`). Built-in panes size
 * from the variable, so they track the pointer. The settings nav slot used
 * to size from an inline `sideWidth` style instead — it ignored the
 * transient variable mid-drag and jumped on mouseup. This scenario renders
 * the real wrap/slot/grip structure, then writes the variable exactly as
 * the drag handler does (two positions) and reads the slot back: the width
 * must follow each write, not just the committed state.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";

function scene(): ReactNode {
	return (
		<div
			style={
				{
					width: 900,
					height: 560,
					display: "flex",
					background: "var(--color-background)",
					color: "var(--color-text)",
					"--gui-side-w": "340px",
				} as CSSProperties
			}
		>
			<div className="gui-settings-nav-wrap">
				<div className="gui-settings-nav-slot">
					<div className="gui-settings-nav-col flex h-full w-full flex-shrink-0 flex-col overflow-hidden">
						<div className="gui-settings-nav-head">
							<span>返回</span>
						</div>
						<div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
							<span>模型与供应商</span>
							<span>会话与记忆</span>
							<span>工具与权限</span>
							<span>外观</span>
						</div>
					</div>
				</div>
				<div className="gui-resize-x gui-resize-x--side" data-resizing="">
					<SplitterGrip />
				</div>
			</div>
			<div style={{ flex: 1, minWidth: 0, padding: 24 }}>设置内容区（示意）</div>
		</div>
	);
}

function slotWidth(): number {
	const slot = document.querySelector<HTMLElement>(".gui-settings-nav-slot");
	return slot ? Math.round(slot.getBoundingClientRect().width) : -1;
}

export default {
	"settings nav width follows transient var": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(scene(), root);
			await sleep(250);
			return undefined;
		},
		measure() {
			const host = document.querySelector<HTMLElement>(".gui-settings-nav-wrap")?.parentElement;
			const at340 = slotWidth();
			host?.style.setProperty("--gui-side-w", "212px");
			const at212 = slotWidth();
			host?.style.setProperty("--gui-side-w", "340px");
			return {
				slotAt340: at340,
				slotAt212: at212,
			};
		},
		expect: {
			slotAt340: { min: 336, max: 344 },
			slotAt212: { min: 208, max: 216 },
		},
	},
} satisfies Record<string, GuiScenario>;

/**
 * 能力缝声明（索引：docs/capability-seams.md）：
 * - `panel-artifacts` 注册 `panel.tab.artifacts`（供右侧面板按需打开富文本/轮播/预览标签页）
 *   与左栏 `main`（key `artifacts`）资料库整页；右侧面板空态首页直接集成实时产物分区，
 *   不再默认占用冗余常驻空标签页。
 */
interface PanelArtifactsPluginApi {
	readonly slots: {
		register(component: {
			slot: string;
			key?: string;
			moduleUrl: string;
			label: string;
			availability?: string;
		}): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-artifacts";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelArtifactsPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.artifacts",
		moduleUrl: "./panel.tsx",
		label: "产物",
		availability: "always",
	});
	ctx.slots.register({
		slot: "main",
		key: "artifacts",
		moduleUrl: "./page.tsx",
		label: "产物",
	});
}

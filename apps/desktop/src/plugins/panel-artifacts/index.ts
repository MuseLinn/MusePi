/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 capability-center）：
 * - 名称+ns：`panel-artifacts` 桌面 Cordis 插件、`panel.tab.artifacts` 面板
 *   槽位 + `main`（key `artifacts`）整页槽位。
 * - 输入：宿主 rpc/cwd 与 artifacts 通道（本会话文件、预览/浏览/打开整页
 *   回调）；数据走 daemon artifact.list 扫描（宿主 lib 共享）。
 * - 输出：右面板产物双源列表 + 左栏产物库整页（画廊 + 预览），两面共用
 *   同一次扫描与同一个入口预览。
 * - 生命周期：两面随插件 fiber 与槽位挂载/卸载；扫描无本地权威副本。
 * - 启停：停用时移除产物入口与整页目的地，不保留宿主备用实现。
 * - 冲突：沿用注册表 `artifacts` 表面 id 与左栏目的地 id，旧布局直接恢复。
 * - 检视入口：本目录与 `artifacts-panel.test.tsx`。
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

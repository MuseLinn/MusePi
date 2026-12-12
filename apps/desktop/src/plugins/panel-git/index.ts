/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 panel-notes）：
 * - 名称+ns：`panel-git` 桌面 Cordis 插件、`panel.tab.git` 面板槽位。
 * - 输入：宿主 rpc/cwd/session（标准槽位 props，无专用通道）；数据走
 *   daemon git.* RPC 与 git.status 订阅。
 * - 输出：右侧面板 Git 表面 —— 工作区变更、提交历史（泳道图）、stash
 *   三个子页签；旧 git/diff/pr 三表面已折叠进本面。
 * - 生命周期：面板随插件 fiber 与槽位挂载/卸载；git 状态归 daemon 与
 *   工作区文件系统，面板不持有权威副本。
 * - 启停：停用时移除 Git 入口与渲染，不保留宿主备用实现（同文件工作区）；
 *   rail 的变更计数徽标随入口一同消失。
 * - 冲突：沿用注册表 `git` 表面 id，旧布局直接恢复，不建第二套 Git 面。
 * - 检视入口：本目录与 `context-panel-add-menu`、`right-panel-heads` 探针。
 */
interface PanelGitPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-git";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelGitPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.git",
		moduleUrl: "./page.tsx",
		label: "Git",
		availability: "always",
	});
}

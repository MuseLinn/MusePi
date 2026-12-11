/**
 * 能力缝声明（索引：docs/capability-seams.md「Cordis 二级左栏面板」）：
 * - 名称+ns：`getting-started` 桌面 Cordis 插件、`sidebar.panel.gettingStarted` 前缀席位。
 *   本插件不注册 rail 目的地：入口是宿主在 rail 底部渲染的竖胶囊，点开经共享
 *   MenuPopup 浮层打开本席位内容——浮层不替换第二级栏目的会话列表。
 * - 输入：宿主共享的 rpc 桥（仅供应商种子探针读 `setup.status`）、浮层显隐由宿主
 *   `useFloatingMenu` 状态决定；面板动作经窗口事件 `musepi-getting-started-open`
 *   （detail 为步骤 id）回宿主打开真实入口，宿主回 `musepi-getting-started-arrived`
 *   后面板才标完成。
 * - 输出：悬浮面板内容——下一步英雄区、入门/探索两组步骤、你的进度（完成计数、
 *   最近完成、连续完成天数，均为渲染端本地记录的真实日期）。
 * - 生命周期：随插件 fiber 与槽位挂载/卸载；胶囊在插件缺失/编译失败时整颗消失
 *   （宿主仅在席位解析成功时渲染胶囊），没有离线回退，与 bot 通道的无回退一致。
 *   已保存的本地进度保存在 localStorage（`musepi-gui-getting-started-v1`），插件
 *   回来后继续可用。
 * - 冲突：不注册 rail 目的地、不占用第二级栏目、不在页面内复制清单；面板只发动作，
 *   真实入口（设置、供应商、导入、任务中心、看板、能力中心、新会话）的打开归宿主
 *   一条路径，胶囊本体（环/计数/未读点/隐藏过滤）也归宿主。
 * - 检视入口：本目录、`components/GettingStartedPanel.tsx`（浮层内容）、
 *   `components/GettingStartedCapsule.tsx`（宿主胶囊）与
 *   `test/getting-started-plugin.test.tsx`、`test/getting-started-panel.test.tsx`、
 *   `test/getting-started-capsule.test.tsx`。
 */
interface GettingStartedPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-getting-started";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: GettingStartedPluginApi): void {
	ctx.slots.register({
		slot: "sidebar.panel.gettingStarted",
		moduleUrl: "./panel.tsx",
		label: "Getting started",
	});
}

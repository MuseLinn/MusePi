/**
 * 能力缝声明（索引：docs/capability-seams.md「Cordis 二级左栏面板」）：
 * - 名称+ns：`getting-started` 桌面 Cordis 插件、`sidebar.panel.gettingStarted` 前缀席位，
 *   并以 `destinations.register` 贡献 rail 目的地 `gettingStarted`（`panelId: "gettingStarted"`）。
 * - 输入：`data-panel` 显隐权威、keeper 上的 `--gui-side-w` 宽度变量；面板动作经窗口事件
 *   `musepi-getting-started-open`（detail 为步骤 id）回宿主打开真实入口，进度变化经
 *   `musepi-getting-started-changed` 通知宿主刷新 rail 未读点。
 * - 输出：左侧栏「开始使用」目的地与其二级面板——下一步英雄区、入门/探索两组步骤、
 *   你的进度（完成计数、最近完成、连续完成天数，均为渲染端本地记录的真实日期）。
 * - 生命周期：随插件 fiber 与槽位挂载/卸载；面板常驻挂载，目的地切换与 hover-peek
 *   期间状态保留。进度保存在 localStorage（`musepi-gui-getting-started-v1`）。
 * - 启停：**没有内建回退**。父插件停用或编译失败时目的地随之消失，宿主不保留一份
 *   离线版本；已保存的本地进度不受影响，插件回来后继续可用。
 * - 冲突：不注册第二个 rail 目的地，不在会话页内复制清单；面板只发动作，真实入口
 *   （设置、供应商、导入、任务中心、看板、能力中心、新会话）的打开归宿主一条路径。
 * - 检视入口：本目录、`components/GettingStartedPanel.tsx` 与
 *   `test/getting-started-plugin.test.tsx`、`test/getting-started-panel.test.tsx`。
 */
interface GettingStartedPluginApi {
	readonly destinations: {
		register(destination: { id: string; label: string; icon: string; panelId?: string; order?: number }): void;
	};
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-getting-started";
export const inject = ["destinations", "slots"] as const;
export const provide = [] as const;

export function apply(ctx: GettingStartedPluginApi): void {
	// A dot-free key, not a written label: the rail resolves it through `tLoose`
	// exactly like the built-in `"rail sessions"` and the bot lane's
	// `"rail bots"`, so a zh-CN UI shows 开始使用 without the plugin reaching
	// the renderer's locale state (it cannot — this runs in the daemon).
	ctx.destinations.register({
		id: "gettingStarted",
		label: "rail getting started",
		icon: "rocket",
		panelId: "gettingStarted",
		// Directly under 会话: this is the first page a new user is pointed at,
		// ahead of the conversation lane and the place destinations.
		order: 3,
	});
	ctx.slots.register({
		slot: "sidebar.panel.gettingStarted",
		moduleUrl: "./panel.tsx",
		label: "Getting started",
	});
}

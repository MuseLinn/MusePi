/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`musepi-ui-deepseek-import` 桌面 Cordis 插件、`import.deepseek` 槽位。
 * - 输入：宿主传入的 rpc；组件读 `deepseekChat.limits` 并驱动导入 job。
 * - 输出：导入对话框顶部的 DeepSeek 官网会话区块（ZIP 上传 / 账号导入）。
 * - 生命周期：随导入对话框挂载/卸载；job 状态轮询随卸载停止，daemon 侧
 *   导入不随之取消。
 * - 启停：停用/编译失败时槽位消失，导入对话框只剩来源选择器两步流
 *   （本插件是区块的唯一提供者，宿主不保留内建副本）。
 * - 冲突：独占 `import.deepseek` 槽位；不接管 import.* 其它来源的扫描与导入。
 * - 检视入口：本目录。
 */
interface DeepseekImportPluginApi {
	slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
}

export const name = "musepi-ui-deepseek-import";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: DeepseekImportPluginApi): void {
	ctx.slots.register({
		slot: "import.deepseek",
		moduleUrl: "./page.tsx",
		label: "DeepSeek 官网会话",
	});
}

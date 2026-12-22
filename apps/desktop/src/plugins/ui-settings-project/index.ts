/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`musepi-ui-settings-project` 桌面 Cordis 插件、`settings.section` 设置页（id `project`）。
 * - 输入：RPC `workspace.list/update/delete`、`projectConfig.get/extensions/setExtensionOverride/clearExtensionOverride/setTokenBudgets`。
 * - 输出：设置页「项目」整页 —— 多工作区目录、分层扩展覆写开关（内置 < 全局 < 项目）、Token 预算可视化与超限治理。
 * - 生命周期：随设置页导航挂载/卸载；变更通过 daemon RPC 实时落盘并触发 `extensions.changed` 热生效。
 * - 启停：停用时槽位消失，「项目」导航项随之消失。
 * - 冲突：独占 `settings.section` 的 `project` 页。
 */
interface SettingsPagePluginApi {
	slots: {
		register(component: {
			slot: "settings.section";
			id: "project";
			moduleUrl: "./page.tsx";
			label: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability: "always";
		}): void;
	};
}

export const name = "musepi-ui-settings-project";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsPagePluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "project",
		moduleUrl: "./page.tsx",
		label: "项目",
		icon: "folder",
		order: 11,
		keywords: [
			"项目",
			"project",
			"工作区",
			"workspace",
			"目录",
			"folders",
			"预算",
			"budget",
			"token",
			"覆写",
			"override",
			"扩展",
			"plugin",
			"skill",
			"mcp",
			"rule",
		],
		availability: "always",
	});
}

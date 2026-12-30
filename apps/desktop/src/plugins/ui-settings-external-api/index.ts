/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`musepi-ui-settings-external-api` 桌面 Cordis 插件、`settings.section` 设置页（id `external-api`）。
 * - 输入：RPC `externalApi.status/updateConfig/createToken/updateToken/revokeToken/audit/auditClear/runs`、`bot.list`、`group.list`。
 * - 输出：设置页「外部 API 与 MCP」整页 —— 服务启停与监听配置、多协议端点与客户端接入片段、一次性令牌签发与范围控制、运行记录与审计日志。
 * - 生命周期：随设置页导航挂载/卸载；变更通过 daemon RPC 热生效。
 * - 启停：停用时槽位消失，导航项随之消失。
 * - 冲突：独占 `settings.section` 的 `external-api` 页。
 */
interface SettingsPagePluginApi {
	slots: {
		register(component: {
			slot: "settings.section";
			id: "external-api";
			moduleUrl: "./page.tsx";
			label: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability: "always";
		}): void;
	};
}

export const name = "musepi-ui-settings-external-api";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsPagePluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "external-api",
		moduleUrl: "./page.tsx",
		label: "外部 API 与 MCP",
		icon: "plug",
		order: 3,
		keywords: [
			"api",
			"mcp",
			"external",
			"外部",
			"网关",
			"gateway",
			"token",
			"令牌",
			"openai",
			"rest",
			"openapi",
			"sse",
			"audit",
			"审计",
		],
		availability: "always",
	});
}

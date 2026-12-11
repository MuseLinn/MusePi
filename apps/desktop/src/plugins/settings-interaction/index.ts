/**
 * 六字段能力缝声明（docs/capability-seams.md 待补「Cordis 交互设置页」行）：
 * - 名称+ns：`settings-interaction` 桌面 Cordis 插件、`settings.section` 设置页（id `interaction`）。
 * - 输入：宿主传入的 rpc（schema 驱动的交互偏好读写）。
 * - 输出：设置页「交互」整页（输入/审批/通知/启动/语言等分组，组级去重）。
 * - 生命周期：页面随设置页导航挂载/卸载。
 * - 启停：停用插件后该页导航行消失（dsh 插件页语义），无内置回退。
 * - 冲突：独占 `settings.section` 的 `interaction` 页 id；nav 行身份/本地化标签由宿主模板行提供，注册不带 label/icon/order 以免覆盖本地化。
 * - 检视入口：本目录与 `test/settings-shell.test.tsx`。
 */
interface SettingsInteractionPluginApi {
	readonly slots: {
		register(component: { slot: string; id?: string; moduleUrl: string; label?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-settings-interaction";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsInteractionPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "interaction",
		moduleUrl: "./page.tsx",
	});
}

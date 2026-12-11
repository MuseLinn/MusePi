/**
 * 六字段能力缝声明（docs/capability-seams.md 待补「Cordis Git 设置页」行）：
 * - 名称+ns：`settings-git` 桌面 Cordis 插件、`settings.section` 设置页（id `git`）。
 * - 输入：宿主传入的 rpc（git 偏好读写走既有 git-prefs 键）。
 * - 输出：设置页「Git」整页 —— 更改视图、忽略文件显示、补丁拆分等仓库偏好。
 * - 生命周期：页面随设置页导航挂载/卸载。
 * - 启停：停用插件后该页导航行消失（dsh 插件页语义），无内置回退。
 * - 冲突：独占 `settings.section` 的 `git` 页 id；nav 行身份/本地化标签由宿主模板行提供，注册不带 label/icon/order 以免覆盖本地化。
 * - 检视入口：本目录与 `test/settings-shell.test.tsx`。
 */
interface SettingsGitPluginApi {
	readonly slots: {
		register(component: { slot: string; id?: string; moduleUrl: string; label?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-settings-git";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsGitPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "git",
		moduleUrl: "./page.tsx",
	});
}

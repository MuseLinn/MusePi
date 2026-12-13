/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`settings-about` 桌面 Cordis 插件、`settings.section` 设置页（id `about`）。
 * - 输入：宿主传入的 rpc；页面读取 `system.meta`（版本、配置目录）与更新检查能力。
 * - 输出：设置页「关于」整页 —— 产品名与版本、更新状态行、发布说明、源码仓库、
 *   报告问题、打开配置目录。
 * - 生命周期：页面随设置页导航挂载/卸载；更新检查状态属页面状态，随通用页同一
 *   更新器取数（不另起状态源）。
 * - 启停：停用/编译失败时槽位消失，「关于」导航项随之消失（本页无宿主内建回退）。
 * - 冲突：独占 `settings.section` 的 `about` 页；不接管更新器实现。
 * - 检视入口：本目录与 `apps/desktop/test/settings-about.test.tsx`。
 */
interface AboutSettingsPluginApi {
	slots: {
		register(component: {
			slot: "settings.section";
			id: "about";
			moduleUrl: "./page.tsx";
			label: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability: "always";
		}): void;
	};
}

export const name = "musepi-ui-settings-about";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: AboutSettingsPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "about",
		moduleUrl: "./page.tsx",
		label: "关于",
		icon: "information",
		order: 90,
		keywords: ["关于", "about", "版本", "version", "更新", "update", "仓库", "repository", "反馈", "feedback"],
		availability: "always",
	});
}

/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`settings-general` 桌面 Cordis 插件、`settings.section` 设置页（id `general`）。
 * - 输入：宿主传入的 rpc；页面读取 `system.*`（版本、数据目录）、更新检查能力与欢迎语偏好。
 * - 输出：设置页「通用」整页 —— 产品 banner、版本信息、数据目录、更新通道与检查更新、
 *   欢迎语、通用偏好行，以及并入的关于/发布说明/源码仓库/反馈入口。
 * - 生命周期：页面随设置页导航挂载/卸载；更新检查状态属页面状态，卸载即丢。
 * - 启停：停用/编译失败时槽位消失，「通用」导航项随之消失（本页无宿主内建回退）。
 * - 冲突：独占 `settings.section` 的 `general` 页；不接管 `system.*` 与更新器实现。
 * - 子席位：本页声明并渲染 `settings.general.item`（dsh `children` 语义，见 `provides`）。
 * - 检视入口：本目录与 `apps/desktop/test/settings-general-plugin.test.tsx`。
 */
interface GeneralSettingsPluginApi {
	slots: {
		register(component: {
			slot: "settings.section";
			id: "general";
			moduleUrl: "./page.tsx";
			label: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability: "always";
			/** Child seats this page renders (dsh `children` declaration). */
			provides?: readonly string[];
		}): void;
	};
}

export const name = "musepi-ui-settings-general";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: GeneralSettingsPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "general",
		moduleUrl: "./page.tsx",
		label: "通用",
		icon: "settings-3",
		order: 0,
		// W456: rename 常规→通用 everywhere; the retired 关于 page's search
		// terms (关于/仓库/反馈/issue/仓库) merged here so search still finds
		// the moved rows on this tab.
		keywords: [
			"通用",
			"general",
			"版本",
			"version",
			"更新",
			"update",
			"更新通道",
			"channel",
			"stable",
			"beta",
			"稳定版",
			"测试版",
			"数据目录",
			"welcome",
			"欢迎",
			"关于",
			"about",
			"仓库",
			"repository",
			"反馈",
			"feedback",
			"issue",
			"输入",
			"input",
			"markdown",
			"Markdown",
			"输入框",
			"composer",
		],
		availability: "always",
		provides: ["settings.general.item"],
	});
}

/**
 * 六字段能力缝声明（docs/capability-seams.md 的 Cordis 行）：
 * - 名称+ns：`musepi-ui-seasonal-touches` 桌面 Cordis 皮肤主题插件，占用
 *   `settings.item.appearance.seasonal` 与 `conversation.hero.frame` 之外的
 *   外观效果设置卡槽位。
 * - 输入：宿主注入的 `slots` 与 `lib/seasonal-touches`（localStorage + 窗口事件），
 *   不新增后端依赖。
 * - 输出：「设置 → 外观 → 效果」中的季节氛围开关与四季选择卡，以及输入框
 *   `ComposerSnowCap` / `ComposerFrostCorners` 的启停控制。
 * - 生命周期：设置分区随外观页挂载，读写 `localStorage` 并广播窗口事件。
 * - 启停：停用插件或在设置/输入框右上角关闭开关后，装饰层卸载并回退为纯净
 *   双层液态玻璃边框。
 * - 冲突：独占 `settings.item.appearance.seasonal`；不接管 `ui-theme` 滚动条皮肤。
 * - 检视入口：本目录、`lib/seasonal-touches.ts` 与 `test/composer-snow-shell.test.tsx`。
 */
interface SeasonalTouchesPluginApi {
	readonly slots: {
		register(component: { slot: string; id?: string; moduleUrl: string; label: string; availability?: string }): void;
	};
}

export const name = "musepi-ui-seasonal-touches";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SeasonalTouchesPluginApi): void {
	ctx.slots.register({
		slot: "settings.item.appearance.seasonal",
		id: "seasonal-touches",
		moduleUrl: "./settings.tsx",
		label: "季节氛围皮肤",
		availability: "always",
	});
}

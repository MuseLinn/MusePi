/**
 * 六字段能力缝声明（docs/capability-seams.md 待补「Cordis 语音设置页」行）：
 * - 名称+ns：`settings-voice` 桌面 Cordis 插件、`settings.section` 设置页（id `voice`）。
 * - 输入：宿主传入的 rpc/sessionId（语音 schema 读写、麦克风枚举与听写/TTS 测试）。
 * - 输出：设置页「语音」整页 —— STT/TTS 模型档位选择、听写与合成测试。
 * - 生命周期：页面随设置页导航挂载/卸载。
 * - 启停：停用插件后该页导航行消失（dsh 插件页语义），无内置回退。
 * - 冲突：独占 `settings.section` 的 `voice` 页 id；nav 行身份/本地化标签由宿主模板行提供，注册不带 label/icon/order 以免覆盖本地化。
 * - 检视入口：本目录与 `test/voice-settings.test.tsx`。
 */
interface SettingsVoicePluginApi {
	readonly slots: {
		register(component: { slot: string; id?: string; moduleUrl: string; label?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-settings-voice";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsVoicePluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "voice",
		moduleUrl: "./page.tsx",
	});
}

import { fieldMeta, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	"computer.display": string;
	"computer.maxWidth": number;
	/** Hide the picture-in-picture desktop preview while the tool runs. */
	"computer.blockPreview": boolean;
	/** Suppress the full-screen glow overlay animations (veto over computer.glow). */
	"computer.blockAnimations": boolean;
	/** Refuse actions that request foreground (system) input delivery. */
	"computer.blockSystemInput": boolean;
}

export const Config = z.object({
	"computer.display": fieldMeta(z.string().default("all").describe("选择截图与操作使用的显示器。"), {
		placeholder: "all",
		presets: [
			{ value: "all", label: "全部显示器" },
			{ value: "primary", label: "主显示器" },
		],
	}),
	"computer.maxWidth": z.number().default(3840).describe("限制电脑操作截图的最大宽度。"),
	"computer.blockPreview": z.boolean().default(false).describe("运行时不显示桌面预览小窗。"),
	"computer.blockAnimations": z
		.boolean()
		.default(false)
		.describe("不显示全屏辉光动画（在 computer.glow 总开关之下生效）。"),
	"computer.blockSystemInput": z.boolean().default(false).describe("拒绝要求前台（系统）输入传递的操作。"),
});

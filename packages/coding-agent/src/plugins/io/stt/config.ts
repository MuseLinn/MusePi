import { fieldMeta, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	"stt.modelName": "fast" | "balanced" | "turbo" | "parakeet" | "sensevoice" | "qwen3-0.6b" | "qwen3-1.7b";
	"stt.language": string;
	"stt.vadEndMs": number;
	"stt.submitTrigger": "never" | "release" | "release-complete" | "say-submit";
}

export const Config = z.object({
	"stt.modelName": z
		.enum(["fast", "balanced", "turbo", "parakeet", "sensevoice", "qwen3-0.6b", "qwen3-1.7b"])
		.default("balanced")
		.describe("选择默认的本地语音转写模型。"),
	"stt.language": fieldMeta(z.string().default("").describe("留空时自动检测语言。"), {
		placeholder: "留空自动检测",
		presets: [
			{ value: "", label: "自动检测" },
			{ value: "zh", label: "中文" },
			{ value: "en", label: "English" },
			{ value: "ja", label: "日本語" },
		],
	}),
	"stt.vadEndMs": z.number().default(700).describe("连续静音达到该毫秒数后结束录音。"),
	"stt.submitTrigger": z
		.enum(["never", "release", "release-complete", "say-submit"])
		.default("never")
		.describe("选择听写完成后是否以及如何提交。"),
});

import { fieldMeta, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	"browser.headless": boolean;
	"browser.cdpUrl": string;
}

export const Config = z.object({
	"browser.headless": z.boolean().default(true).describe("无桌面内置浏览器时以无头 Chromium 兜底。"),
	"browser.cdpUrl": fieldMeta(
		z.string().default("").describe("连接已有 Chromium 调试端点；留空时使用默认启动方式。"),
		{
			advanced: true,
			placeholder: "http://127.0.0.1:9222",
			presets: [
				{ value: "", label: "自动启动" },
				{ value: "http://127.0.0.1:9222", label: "本机 9222" },
			],
		},
	),
});

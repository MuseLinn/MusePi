import { z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	providerName: string;
	executable: string;
	model: string;
	env: string;
	disposeGraceMs: number;
}

export const Config = z.object({
	providerName: z.string().default("").describe("注册名；留空使用默认名 opencode。"),
	executable: z.string().default("").describe("留空时从 PATH 查找 opencode。"),
	model: z.string().default("").describe("可选的 provider/model 标识。"),
	env: z.string().default("").describe("可选的字符串键值 JSON 对象。"),
	disposeGraceMs: z.number().int().min(0).max(2_147_483_647).default(3000).describe("退出宽限（毫秒）"),
});

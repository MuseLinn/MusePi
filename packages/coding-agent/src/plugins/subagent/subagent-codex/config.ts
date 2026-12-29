import { fieldMeta, pathField, z } from "@musepi/pi-coding-agent/plugin-config";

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
	permissionMode: "never" | "approve-for-me" | "dangerously-bypass-approvals-and-sandbox";
	env: string;
	disposeGraceMs: number;
}

export const Config = z.object({
	providerName: fieldMeta(z.string().default("").describe("注册名；留空使用默认名 codex。"), {
		advanced: true,
		placeholder: "codex",
	}),
	executable: pathField(z.string().default("").describe("留空时从 PATH 查找 codex。"), {
		kind: "executable",
		placeholder: "自动从 PATH 查找 codex",
	}),
	model: fieldMeta(z.string().default("").describe("可选的 Codex 原生模型标识。"), {
		placeholder: "留空使用默认模型",
	}),
	permissionMode: z
		.enum(["never", "approve-for-me", "dangerously-bypass-approvals-and-sandbox"])
		.default("never")
		.describe("权限模式"),
	env: fieldMeta(z.string().default("").describe("可选的字符串键值 JSON 对象。"), {
		advanced: true,
		placeholder: '{"KEY": "value"}',
	}),
	disposeGraceMs: fieldMeta(z.number().int().min(0).max(2_147_483_647).default(3000).describe("退出宽限（毫秒）"), {
		advanced: true,
	}),
});

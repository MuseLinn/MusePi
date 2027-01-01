import { fieldMeta, pathField, z } from "@musepi/pi-coding-agent/plugin-config";

/** Declared configuration schema for the DeepSeek Harness external subagent plugin. */
export interface Config {
	providerName: string;
	executable: string;
	permissionMode: string;
	env: string;
	disposeGraceMs: number;
}

export const Config = z.object({
	providerName: fieldMeta(z.string().default("").describe("注册名；留空使用默认名 dsh。"), {
		advanced: true,
		placeholder: "dsh",
	}),
	executable: pathField(z.string().default("").describe("留空时从 PATH 查找 dsh。"), {
		kind: "executable",
		placeholder: "自动从 PATH 查找 dsh",
	}),
	permissionMode: fieldMeta(z.string().default("").describe("可选的 --permission-mode 预设名。"), {
		placeholder: "留空使用默认权限预设",
	}),
	env: fieldMeta(z.string().default("").describe("可选的字符串键值 JSON 对象。"), {
		advanced: true,
		placeholder: '{"KEY": "value"}',
	}),
	disposeGraceMs: fieldMeta(z.number().int().min(0).max(2_147_483_647).default(3000).describe("退出宽限（毫秒）"), {
		advanced: true,
	}),
});

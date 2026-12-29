import { fieldMeta, pathField, secretField, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	serverName: string;
	transport: "stdio" | "http" | "sse";
	command: string;
	args: string;
	env: string;
	cwd: string;
	url: string;
	headers: string;
	timeout: number;
	enabled: boolean;
}

export const Config = z.object({
	serverName: fieldMeta(z.string().default("").describe("工具命名空间 mcp__<serverName>__<tool>；同一会话内唯一。"), {
		placeholder: "github",
	}),
	transport: z.enum(["stdio", "http", "sse"]).default("stdio").describe("传输方式"),
	command: pathField(z.string().default("").describe("仅 transport=stdio：可执行文件。"), {
		kind: "executable",
		placeholder: "npx / uvx / 可执行文件路径",
	}),
	args: fieldMeta(z.string().default("").describe('例如 ["-y","@modelcontextprotocol/server-github"]'), {
		placeholder: '["-y", "@modelcontextprotocol/server-github"]',
	}),
	env: secretField(z.string().default("").describe('例如 {"GITHUB_TOKEN":"..."}；与进程环境合并。'), {
		advanced: true,
		placeholder: '{"GITHUB_TOKEN": "..."}',
	}),
	cwd: pathField(z.string().default("").describe("留空时使用会话工作目录。"), {
		kind: "directory",
		advanced: true,
		placeholder: "默认使用会话工作目录",
	}),
	url: fieldMeta(z.string().default("").describe("仅 transport=http 或 sse。"), {
		placeholder: "https://example.com/mcp",
	}),
	headers: secretField(z.string().default("").describe('例如 {"Authorization":"Bearer ..."}'), {
		advanced: true,
		placeholder: '{"Authorization": "Bearer ..."}',
	}),
	timeout: fieldMeta(z.number().default(30000).describe("请求超时（毫秒）"), { advanced: true }),
	enabled: z.boolean().default(true).describe("关闭后保留该行但不连接。"),
});

import { pathField, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	configPath: string;
	projectDir: string;
	pluginRoot: string;
	defaultTimeoutMs: number;
}

export const Config = z.object({
	configPath: pathField(
		z
			.string()
			.default("")
			.describe("Claude Code 的 hooks.json，或含 hooks 键的 settings 文件；相对路径按会话工作目录解析。"),
		{ kind: "file", placeholder: "~/.claude/settings.json" },
	),
	projectDir: pathField(z.string().default("").describe("替换 ${CLAUDE_PROJECT_DIR}；留空时使用会话工作目录。"), {
		kind: "directory",
		advanced: true,
		placeholder: "默认使用会话工作目录",
	}),
	pluginRoot: pathField(z.string().default("").describe("替换 ${CLAUDE_PLUGIN_ROOT}。"), {
		kind: "directory",
		advanced: true,
		placeholder: "可选插件根目录",
	}),
	defaultTimeoutMs: z.number().default(600000).describe("钩子未设置 timeout 时的预算。"),
});

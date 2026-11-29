/**
 * 只读 Cordis 运行时检查工具。
 *
 * 插件开发的事实来源是运行时的真实契约，不是记忆里的方法名。一个入口
 * 同时回答两步：省略 `provider + method` 返回 API 目录（platform /
 * provider / method），两者都给时按目录条目精确查询签名与输入契约。
 *
 * 全部方法只读：不调用业务 Service、不修改运行时。
 */

import { type } from "@musepi/musepi-type";
import type { AgentToolResult, CustomTool, CustomToolContext } from "../extensibility/custom-tools/types";
import type { AgentSession } from "../session/agent-session";
import { inspectProviderDirectory, inspectQuery } from "./cordis-inspect";

export type LiveSessionLookup = (sessionId: string) => { agentSession: AgentSession } | undefined;

/**
 * 创建只读 Cordis 检查工具。`sessionOf` 用于把当前会话的已注册工具名
 * 一并交给 `tools` provider（会话查表由 DaemonSessionHost 注入）。
 */
export function createExtensionRuntimeTools(
	sessionOf: (ctx: CustomToolContext) => AgentSession | null,
): Array<CustomTool<any, any>> {
	const inspectSchema = type({
		platform: type("string").describe("host 或 client;省略 = 全部").optional(),
		provider: type("string").describe("与 method 同时给出时做精确查询;省略 = 返回目录").optional(),
		method: type("string").describe("目录中该 provider 的方法名").optional(),
	});

	const textResult = (text: string): { content: Array<{ type: "text"; text: string }> } => ({
		content: [{ type: "text", text }],
	});

	const inspectTool: CustomTool<typeof inspectSchema> = {
		name: "cordis_inspect",
		defaultInactive: true,
		label: "检查 Cordis API",
		description:
			"查插件可用的运行时 API:省略 provider 与 method 返回目录(platform / provider / method),两者都给时返回该条目的签名与输入契约;slots 与 tools 可列。写代码或配置插件前先查,不要凭记忆写方法名。只读:不调用业务方法、不修改运行时。",
		parameters: inspectSchema,
		async execute(
			_toolCallId: string,
			params: typeof inspectSchema.infer,
			_onUpdate,
			ctx: CustomToolContext,
			_signal?: AbortSignal,
		): Promise<AgentToolResult<any, typeof inspectSchema.infer>> {
			const p = params as { platform?: string; provider?: string; method?: string };
			const session = sessionOf(ctx);
			if (p.provider !== undefined && p.method !== undefined) {
				return textResult(
					JSON.stringify(
						await inspectQuery(
							{
								provider: p.provider,
								method: p.method,
								...(p.platform ? { platform: p.platform } : {}),
							},
							{ toolNames: session?.getActiveToolNames() ?? [] },
						),
						null,
						2,
					),
				);
			}
			const providers = inspectProviderDirectory(p.platform);
			return textResult(JSON.stringify({ ok: true, providers }, null, 2));
		},
	};

	return [inspectTool];
}

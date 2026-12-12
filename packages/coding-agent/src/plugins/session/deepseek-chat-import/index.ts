/**
 * 能力缝声明（M2-2.4 纪律）：
 * - 名称+ns：`musepi-deepseek-chat-import` 插件、`deepseekChatImport` 服务，
 *   消费方经 `ctx.get("deepseekChatImport")`（daemon 路由经宿主服务注册表）。
 * - 输入：导入对话框的 ZIP 路径或账号导出请求、工作区目录；账号令牌只从
 *   进程环境 `MUSEPI_DEEPSEEK_CHAT_TOKEN` 读（GUI 不接触令牌）。
 * - 输出：导入 job 的轮询状态与最终计数；会话经 `persistForeignSession`
 *   落进所选工作区。
 * - 生命周期：核心是 daemon 服务层 `DeepseekChatImportService`；本插件只
 *   构造并持有它，卸载时停掉在途 job。daemon 未挂载本插件时，其注册的
 *   同型服务自建核心作回退（行为不变）。
 * - 启停：关掉本插件后导入对话框仍在、DeepSeek 区块由 client 插件停用
 *   决定；daemon 路由回退自有核心。独占 `deepseekChatImport` 服务名。
 * - 检视入口：`daemon/services/deepseek-chat-import-service.ts` 与
 *   `test/daemon/deepseek-chat-import-service.test.ts`。
 */
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { DeepseekChatImportService } from "@musepi/pi-coding-agent/daemon/services/deepseek-chat-import-service";

export const name = "musepi-deepseek-chat-import";

/** The `deepseekChatImport` service a consumer resolves. */
export class DeepseekChatImportPlugin extends Service {
	static inject = [] as const;
	static provide = ["deepseekChatImport"] as const;

	readonly core: DeepseekChatImportService;

	constructor(ctx: Context) {
		super(ctx, "deepseekChatImport");
		const api = ctx as unknown as { cwd?: string };
		this.core = new DeepseekChatImportService({
			hostCwd: () => api.cwd ?? process.cwd(),
			accountToken: () => process.env.MUSEPI_DEEPSEEK_CHAT_TOKEN || undefined,
			accountOrigin: process.env.MUSEPI_DEEPSEEK_CHAT_ORIGIN || undefined,
		});
		ctx.effect(
			() => () => {
				this.core.stop();
			},
			"deepseek-chat-import:stop",
		);
	}
}

export default DeepseekChatImportPlugin;

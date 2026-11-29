/**
 * SummaryService — 会话意图摘要的读取与按需生成面（L2 宿主服务）。
 *
 * 能力缝声明：
 * - 输入：RPC `session.summary`（读一个会话的摘要，`generate: true` 时先现场
 *   生成一趟再读）。读与写分开成参数而不是两条路由，因为它们回答的是同一个
 *   问题——"这个会话现在要接着干什么"——只是要不要为它花钱。
 * - 输出：`SessionSummary | null`。null 表示"还没有可用摘要"，不是错误：新会话
 *   没攒够轮次、或上一趟失败了，都是正常状态。
 * - 生命周期：无自有状态。缓存随会话存在 sidecar 里，进程内只有一趟生成中的
 *   去重集合（在 `summary-service` 里）。
 *
 * 范围边界（有意不包）：
 * - 不主动触发。轮次结束时的自动生成由宿主在 turn 收尾处调用 `generateAndStore`
 *   ——那是会话生命周期，不属于"读摘要"这条路由。
 * - 不改会话文件。摘要是派生物，永远写在旁边。
 */

import { collectTurns } from "../../session/summary-transcript";
import type { DaemonSessionHost } from "../session-host";
import {
	generateAndStore,
	peekSummary,
	type SummaryDeps,
	type SummarySession,
	transcriptPathForSession,
	transcriptSignature,
} from "../summary-service";
import type { DaemonService } from "./types";

export class SummaryService implements DaemonService {
	readonly key = "summaries";
	readonly routes = { "session.summary": "summary" } as const;

	constructor(
		private readonly host: Pick<DaemonSessionHost, "get"> & { summaryDir(): string },
		private readonly enabled: () => boolean,
	) {}

	#deps(): SummaryDeps {
		const dir = this.host.summaryDir();
		return {
			dir,
			enabled: this.enabled,
			signature: async sessionId => transcriptSignature(await transcriptPathForSession(sessionId)),
		};
	}

	async summary(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { sessionId?: unknown; generate?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
		if (!sessionId) return { error: "sessionId required" };
		const deps = this.#deps();
		if (p.generate !== true) {
			return peekSummary(deps, sessionId);
		}
		const live = this.host.get(sessionId);
		if (!live) return { error: "session not live" };
		const agent = live.agentSession;
		const session: SummarySession = {
			sessionId,
			snapshotEntries: () => agent.sessionManager.getEntries(),
			generateSummary: entries => agent.generateSessionSummary(collectTurns(entries)),
		};
		const result = await generateAndStore(deps, session, {
			forced: true,
			running: agent.isStreaming === true,
		});
		return result.summary;
	}
}

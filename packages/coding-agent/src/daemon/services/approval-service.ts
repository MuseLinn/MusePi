import type { ApprovalBridge } from "../approval-bridge";
import type { DaemonService } from "./types";

/**
 * ApprovalService — GUI 工具审批/询问应答面（L2 宿主服务，P1 抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `tool.approve` / `tool.deny`（按 sessionId+requestId 应答
 *   待审批工具调用，`note` 为操作者自由文本理由）、`session.askAnswer`
 *   （应答待询问卡片：select 一个选项 label / input 自定义文本 / null 取消）。
 * - 输出：对 ApprovalBridge 内 pending 表的 resolve（select promise 落定）；
 *   审批/询问卡片的**发布**不经本服务（创建与订阅者广播在宿主
 *   #adoptAgentSession 的 approval-request / ask-request 信封路径）。
 * - 生命周期：无自有状态——pending 表随 LiveSession 存活（approval-bridge
 *   实例由宿主在会话接线时创建并持有），本服务只按 sessionId 寻址应答；
 *   未知会话/未知请求均抛错（原语义）。
 *
 * 范围边界（有意不包，P1 纪律）：
 * - ApprovalBridge 的创建、setToolUIContext 注入与 approval-request /
 *   ask-request 信封扇出仍在 DaemonSessionHost（会话生命周期纠缠，
 *   属最后一刀 SessionService）。
 * - subscribe 时的未答 ask 重放、tray.state 的 pending 审批枚举原地保留。
 *
 * 从 server.ts 巨型 switch 的三个 case 原样搬移（P1 纪律：纯搬移不改
 * 行为，docs/review/0.5.0-m2-daemon-host-layering.md §5）。会话访问以
 * 结构接口注入（host access），保持服务对 DaemonSessionHost 无传递依赖、
 * 可单测。
 */

/** 活跃会话的审批相关切面（结构类型，避免 import DaemonSessionHost）。 */
export interface ApprovalLiveSession {
	approvals: ApprovalBridge;
}

export interface ApprovalServiceHostAccess {
	get(sessionId: string): ApprovalLiveSession | undefined;
	/** Every live session, for request-id-only answers (computer hand-off). */
	allSessions?(): Iterable<ApprovalLiveSession>;
	/** 审批账本（缺席时审计列表返回空，不抛错）。 */
	ledger?(): {
		list(limit?: number, sessionId?: string): unknown[];
		countByOutcome(sessionId: string): Record<string, number>;
	} | null;
}

export class ApprovalService implements DaemonService {
	readonly key = "approvals";
	readonly routes = {
		"session.askAnswer": "answer",
		"tool.approve": "approve",
		"tool.deny": "deny",
		"tool.allowForSession": "allowForSession",
		"tool.alwaysAllow": "alwaysAllow",
		"approval.audit": "audit",
		"approval.summary": "summary",
		"computer.handoffAnswer": "handoffAnswer",
	} as const;

	readonly #deps: ApprovalServiceHostAccess;

	constructor(deps: ApprovalServiceHostAccess) {
		this.#deps = deps;
	}

	/** RPC tool.approve：批准待审批工具调用。`note` = 操作者自由文本理由
	 *  （TUI ask-dialog "✎ note" parity），批准时仅记录（审批 label 契约
	 *  无它的位置——见 approval-bridge select 的 throw 路径）。 */
	approve(params: { sessionId: string; requestId: string; note?: string }): { ok: true } {
		const p = (params ?? {}) as { sessionId: string; requestId: string; note?: string };
		const live = this.#deps.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const note = typeof p.note === "string" && p.note.trim() ? p.note.trim() : undefined;
		if (!live.approvals.resolve(p.requestId, true, note)) throw new Error(`Unknown approval request: ${p.requestId}`);
		return { ok: true };
	}

	/** RPC tool.alwaysAllow：批准当前请求并持久化文件夹授权（#W360 item 1）。
	 *  两阶段在桥内完成（prepare→verify→settle→commit）；不可用时桥抛
	 *  coded 错误（bot/refused / bot/stale），卡仍留在屏上可普通应答。 */
	async alwaysAllow(params: { sessionId: string; requestId: string }): Promise<{ ok: true; dirs: string[] }> {
		const p = (params ?? {}) as { sessionId: string; requestId: string };
		const live = this.#deps.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const record = live.approvals.pending.get(p.requestId);
		const dirs = record?.alwaysAllow?.dirs ?? [];
		await live.approvals.resolveAlways(p.requestId);
		return { ok: true, dirs };
	}

	/** RPC tool.allowForSession：批准当前请求，并且本次会话不再询问这个工具。
	 *
	 *  会话级而不是持久化：这是对眼前这项工作的决定，不是长期策略；长期策略
	 *  的入口是 `tools.approvalMode`，两者混在一起会让一次点击悄悄放宽之后
	 *  所有会话。返回加入后的工具名，让界面能如实说明放宽了什么。 */
	allowForSession(params: { sessionId: string; requestId: string; tool?: string; note?: string }): {
		ok: true;
		tool: string;
	} {
		const p = (params ?? {}) as { sessionId: string; requestId: string; tool?: string; note?: string };
		const live = this.#deps.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const note = typeof p.note === "string" && p.note.trim() ? p.note.trim() : undefined;
		const pendingRecord = live.approvals.pending.get(p.requestId);
		const tool = p.tool ?? pendingRecord?.tool;
		if (!tool) throw new Error(`Unknown approval request: ${p.requestId}`);
		// Record the allowance BEFORE resolving, so the very next request for the
		// same tool already passes without a card.
		live.approvals.allowedTools.add(tool);
		if (pendingRecord && !live.approvals.resolve(p.requestId, true, note))
			throw new Error(`Unknown approval request: ${p.requestId}`);
		return { ok: true, tool };
	}

	/**
	 * RPC computer.handoffAnswer：把一单停在人的卡片上（`computer_handoff`
	 * 工具调用）的决定送回桥——done 是人做完了那一步并交还控制，decline
	 * （含超时同一路径）是没接手。sender bot 的对话回合在这一刻才继续。
	 */
	handoffAnswer(params: { requestId: string; decision?: string; sessionId?: string }): { ok: true } {
		const p = (params ?? {}) as { requestId: string; decision?: string; sessionId?: string };
		if (typeof p.requestId !== "string" || !p.requestId)
			throw new Error("computer.handoffAnswer: requestId is required");
		const decision = p.decision === "done" ? "done" : "decline";
		if (p.sessionId) {
			const live = this.#deps.get(p.sessionId);
			if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
			if (!live.approvals.resolveComputerHandoff(p.requestId, decision))
				throw new Error(`Unknown computer hand-off request: ${p.requestId}`);
			return { ok: true };
		}
		for (const live of this.#deps.allSessions?.() ?? []) {
			if (live.approvals.resolveComputerHandoff(p.requestId, decision)) return { ok: true };
		}
		throw new Error(`Unknown computer hand-off request: ${p.requestId}`);
	}

	/** RPC tool.deny：拒绝待审批工具调用，note 成为 agent 看到的拒绝理由。 */
	deny(params: { sessionId: string; requestId: string; note?: string }): { ok: true } {
		const p = (params ?? {}) as { sessionId: string; requestId: string; note?: string };
		const live = this.#deps.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const note = typeof p.note === "string" && p.note.trim() ? p.note.trim() : undefined;
		if (!live.approvals.resolve(p.requestId, false, note))
			throw new Error(`Unknown approval request: ${p.requestId}`);
		return { ok: true };
	}

	/** RPC session.askAnswer：应答待询问卡片（TUI ask parity）：select 模式
	 *  取一个选项 label，input 模式取自定义文本；null 取消。 */
	answer(params: { sessionId: string; requestId: string; answer: string | null }): { ok: true } {
		const p = (params ?? {}) as { sessionId: string; requestId: string; answer: string | null };
		const live = this.#deps.get(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		if (!live.approvals.resolveAsk(p.requestId, p.answer ?? null))
			throw new Error(`Unknown ask request: ${p.requestId}`);
		return { ok: true };
	}

	/**
	 * RPC approval.audit：读审批账本（新到旧）。
	 *
	 * 面板要回答的是"这次为什么没问我"，所以这条路由返回的是**终态记录**，
	 * 不是 pending 表——pending 是"还没定"，账本是"怎么定的"。
	 */
	audit(params: { sessionId?: string; limit?: number }): { records: unknown[] } {
		const p = (params ?? {}) as { sessionId?: string; limit?: number };
		const ledger = this.#deps.ledger?.();
		if (!ledger) return { records: [] };
		const limit = Math.max(1, Math.min(Number(p.limit) || 50, 200));
		return { records: ledger.list(limit, p.sessionId) };
	}

	/** RPC approval.summary：某会话按终态分组的计数（面板概览用，不必取回全部行）。 */
	summary(params: { sessionId: string }): { counts: Record<string, number> } {
		const p = (params ?? {}) as { sessionId: string };
		const ledger = this.#deps.ledger?.();
		if (!ledger) return { counts: {} };
		return { counts: ledger.countByOutcome(p.sessionId) };
	}
}

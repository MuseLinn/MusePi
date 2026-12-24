import type { OneTimeCodeAnswerParams } from "@musepi/pi-wire";
import { notifyOneTimeCodeSaved } from "../../secrets/agent-runtime";
import { getOneTimeCodeVault, normalizeOneTimeCode } from "../../secrets/one-time-code-vault";
import {
	type ApprovalMode,
	type ApprovalPolicy,
	normalizeApprovalPolicy,
	previewApprovalPolicy,
	type ResolvedApproval,
	type ToolTier,
} from "../../tools/approval";
import { resolveApprovalMode, resolveApprovalPolicies } from "../../tools/approval-mode";
import type { ApprovalBridge, PendingOneTimeCode } from "../approval-bridge";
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

/** Minimal structural view of Settings needed by `approval.rules.*` RPCs. */
export interface ApprovalRulesSettingsPort {
	get(key: "tools.approval" | "tools.approvalMode"): unknown;
	set(key: "tools.approval", value: Record<string, ApprovalPolicy>): Promise<void> | void;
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
	/** 全局配置访问，用于 `approval.rules.*` 读写 `tools.approval` 与读取 `tools.approvalMode`。 */
	settings?(): Promise<ApprovalRulesSettingsPort>;
}

export interface ApprovalRuleEntry {
	tool: string;
	policy: ApprovalPolicy;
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
		"approval.rules.list": "listRules",
		"approval.rules.set": "setRule",
		"approval.rules.remove": "removeRule",
		"approval.rules.preview": "previewRule",
		"computer.handoffAnswer": "handoffAnswer",
		"browser.handoffAnswer": "browserHandoffAnswer",
		"credential.useAnswer": "credentialUseAnswer",
		"code.answer": "codeAnswer",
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
		if (pendingRecord?.onceOnly) {
			throw Object.assign(
				new Error(`Tool "${tool}" requires one-time approval and cannot be allowed for the session`),
				{ code: "approval/once-only" },
			);
		}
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

	/**
	 * RPC code.answer：一次性验证码卡的应答。`save` 在 daemon 内存里绑定
	 * owner+origin 存好（值不入日志/结果/盘），`cancel` 清空；随后唤醒
	 * `request_one_time_code`。未知请求或无效验证码都明确报错，卡片保留。
	 */
	codeAnswer(params: OneTimeCodeAnswerParams): { ok: true } {
		const p = (params ?? {}) as Partial<OneTimeCodeAnswerParams>;
		if (typeof p.requestId !== "string" || !p.requestId) throw new Error("code.answer: requestId is required");
		if (p.action !== "save" && p.action !== "cancel")
			throw new Error('code.answer: action must be "save" or "cancel"');
		let live: ApprovalLiveSession | undefined;
		let record: PendingOneTimeCode | undefined;
		if (typeof p.sessionId === "string" && p.sessionId) {
			live = this.#deps.get(p.sessionId);
			if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
			record = live.approvals.pendingOneTimeCodes?.get(p.requestId);
		} else {
			for (const candidate of this.#deps.allSessions?.() ?? []) {
				const found = candidate.approvals.pendingOneTimeCodes?.get(p.requestId);
				if (found) {
					live = candidate;
					record = found;
					break;
				}
			}
		}
		if (!live || !record) throw new Error(`Unknown one-time-code request: ${p.requestId}`);
		const vault = getOneTimeCodeVault();
		if (p.action === "cancel") {
			vault.clear(record.ownerKey);
			if (live.approvals.resolveOneTimeCode?.(p.requestId, { status: "cancelled" }) !== true) {
				throw new Error(`Unknown one-time-code request: ${p.requestId}`);
			}
			return { ok: true };
		}
		let code: string;
		try {
			code = normalizeOneTimeCode(p.value);
		} catch (error) {
			throw new Error(error instanceof Error ? error.message : String(error));
		}
		let expiresAt: number;
		try {
			expiresAt = vault.issue(record.ownerKey, record.origin, code);
		} catch (error) {
			throw new Error(error instanceof Error ? error.message : String(error));
		}
		// Register the code for session output redaction from the moment it is stored.
		notifyOneTimeCodeSaved(code);
		if (live.approvals.resolveOneTimeCode?.(p.requestId, { status: "received", expiresAt }) !== true) {
			vault.clear(record.ownerKey);
			throw new Error(`Unknown one-time-code request: ${p.requestId}`);
		}
		return { ok: true };
	}

	/**
	 * RPC browser.handoffAnswer：浏览器接管卡的决定。done 是用户处理完并交还，
	 * decline（含超时）是跳过；会话回合在这之后继续。
	 */
	browserHandoffAnswer(params: { requestId: string; decision?: "done" | "decline"; sessionId?: string }): {
		ok: true;
	} {
		const p = (params ?? {}) as { requestId?: unknown; decision?: unknown; sessionId?: unknown };
		if (typeof p.requestId !== "string" || !p.requestId)
			throw new Error("browser.handoffAnswer: requestId is required");
		const decision = p.decision === "done" ? "done" : "decline";
		if (typeof p.sessionId === "string" && p.sessionId) {
			const live = this.#deps.get(p.sessionId);
			if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
			if (live.approvals.resolveBrowserHandoff?.(p.requestId, decision) !== true)
				throw new Error(`Unknown browser hand-off request: ${p.requestId}`);
			return { ok: true };
		}
		for (const live of this.#deps.allSessions?.() ?? []) {
			if (live.approvals.resolveBrowserHandoff?.(p.requestId, decision) === true) return { ok: true };
		}
		throw new Error(`Unknown browser hand-off request: ${p.requestId}`);
	}

	/**
	 * RPC credential.useAnswer：支付卡/联系人每次使用前的确认。`allow` 只对这一次
	 * 生效（没有“总是允许”）；`deny`（含超时）不改页面。卡片与填充都由工具与桥完成，
	 * 这里只结算等待中的确认请求。
	 */
	credentialUseAnswer(params: { requestId: string; decision?: "allow" | "deny"; sessionId?: string }): {
		ok: true;
	} {
		const p = (params ?? {}) as { requestId?: unknown; decision?: unknown; sessionId?: unknown };
		if (typeof p.requestId !== "string" || !p.requestId)
			throw new Error("credential.useAnswer: requestId is required");
		const decision = p.decision === "allow" ? "allow" : "deny";
		if (typeof p.sessionId === "string" && p.sessionId) {
			const live = this.#deps.get(p.sessionId);
			if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
			if (live.approvals.resolveCredentialUse?.(p.requestId, decision) !== true)
				throw new Error(`Unknown credential use request: ${p.requestId}`);
			return { ok: true };
		}
		for (const live of this.#deps.allSessions?.() ?? []) {
			if (live.approvals.resolveCredentialUse?.(p.requestId, decision) === true) return { ok: true };
		}
		throw new Error(`Unknown credential use request: ${p.requestId}`);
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

	async #requireSettings(): Promise<ApprovalRulesSettingsPort> {
		if (!this.#deps.settings) throw new Error("approval.rules: settings unavailable");
		return await this.#deps.settings();
	}

	#normalizedRules(raw: Record<string, unknown>): Record<string, ApprovalPolicy> {
		const out: Record<string, ApprovalPolicy> = {};
		for (const [key, value] of Object.entries(raw)) {
			const trimmed = key.trim();
			const policy = normalizeApprovalPolicy(value);
			if (trimmed && policy) out[trimmed] = policy;
		}
		return out;
	}

	#sortedEntries(rules: Record<string, ApprovalPolicy>): ApprovalRuleEntry[] {
		return Object.entries(rules)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([tool, policy]) => ({ tool, policy }));
	}

	/** RPC approval.rules.list：读取全局工具 Allow/Block/Prompt 规则与当前默认审批模式。 */
	async listRules(): Promise<{
		mode: ApprovalMode;
		rules: Record<string, ApprovalPolicy>;
		entries: ApprovalRuleEntry[];
	}> {
		const settings = await this.#requireSettings();
		const mode = resolveApprovalMode(settings as never).mode;
		const rules = this.#normalizedRules(resolveApprovalPolicies(settings as never));
		return { mode, rules, entries: this.#sortedEntries(rules) };
	}

	/** RPC approval.rules.set：设置或更新某工具（或 policyKey）的全局审批策略。 */
	async setRule(params: { tool: string; policy: ApprovalPolicy }): Promise<{
		ok: true;
		mode: ApprovalMode;
		rules: Record<string, ApprovalPolicy>;
		entries: ApprovalRuleEntry[];
	}> {
		const p = (params ?? {}) as { tool?: unknown; policy?: unknown };
		const tool = typeof p.tool === "string" ? p.tool.trim() : "";
		if (!tool) throw new Error("approval.rules.set: tool is required");
		const policy = normalizeApprovalPolicy(p.policy);
		if (!policy) throw new Error("approval.rules.set: policy must be 'allow', 'deny', or 'prompt'");
		const settings = await this.#requireSettings();
		const next = this.#normalizedRules(resolveApprovalPolicies(settings as never));
		next[tool] = policy;
		await settings.set("tools.approval", next);
		const mode = resolveApprovalMode(settings as never).mode;
		return { ok: true, mode, rules: next, entries: this.#sortedEntries(next) };
	}

	/** RPC approval.rules.remove：移除某工具的全局审批覆写规则，恢复按审批模式判定。 */
	async removeRule(params: { tool: string }): Promise<{
		ok: true;
		removed: boolean;
		mode: ApprovalMode;
		rules: Record<string, ApprovalPolicy>;
		entries: ApprovalRuleEntry[];
	}> {
		const p = (params ?? {}) as { tool?: unknown };
		const tool = typeof p.tool === "string" ? p.tool.trim() : "";
		if (!tool) throw new Error("approval.rules.remove: tool is required");
		const settings = await this.#requireSettings();
		const next = this.#normalizedRules(resolveApprovalPolicies(settings as never));
		const removed = Object.hasOwn(next, tool);
		if (removed) {
			delete next[tool];
			await settings.set("tools.approval", next);
		}
		const mode = resolveApprovalMode(settings as never).mode;
		return { ok: true, removed, mode, rules: next, entries: this.#sortedEntries(next) };
	}

	/** RPC approval.rules.preview：按运行时同一判定引擎预览指定工具在给定模式/禁用表下的最终策略。 */
	async previewRule(params: {
		tool: string;
		tier?: ToolTier;
		mode?: ApprovalMode;
		disabledTools?: string[];
		onceOnly?: boolean;
	}): Promise<{ tool: string; mode: ApprovalMode; resolved: ResolvedApproval }> {
		const p = (params ?? {}) as {
			tool?: unknown;
			tier?: unknown;
			mode?: unknown;
			disabledTools?: unknown;
			onceOnly?: unknown;
		};
		const tool = typeof p.tool === "string" ? p.tool.trim() : "";
		if (!tool) throw new Error("approval.rules.preview: tool is required");
		const settings = await this.#requireSettings();
		const mode =
			p.mode === "always-ask" || p.mode === "write" || p.mode === "review" || p.mode === "yolo"
				? p.mode
				: resolveApprovalMode(settings as never).mode;
		const tier: ToolTier = p.tier === "read" || p.tier === "write" || p.tier === "exec" ? p.tier : "exec";
		const disabledTools = Array.isArray(p.disabledTools)
			? p.disabledTools.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
			: undefined;
		const rules = this.#normalizedRules(resolveApprovalPolicies(settings as never));
		const resolved = previewApprovalPolicy({
			tool,
			tier,
			mode,
			userConfig: rules,
			...(disabledTools?.length ? { disabledTools } : {}),
			...(p.onceOnly === true ? { onceOnly: true } : {}),
		});
		return { tool, mode, resolved };
	}
}

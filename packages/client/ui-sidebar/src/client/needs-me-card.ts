import type { AskRequest } from "@musepi/client-core/src/components/AskCard";
import { finalAssistantText } from "@musepi/client-core/src/lib/session-markdown";
import type { SessionEntry, SessionSummary } from "@musepi/pi-wire";

/**
 * 会话悬浮卡「需要你」区块的数据侧：从一次 `session.snapshot` 里挑出这个
 * 会话欠用户的东西，以及一句能说明它现在在干什么的概要。
 *
 * 纯函数,不碰网络也不碰 React——卡片读到的每个事实都在这里成形,所以每条
 * 规则都能单测。
 *
 * 为什么不走 `SessionPresence`：presence 是公开的会话状态契约,只带
 * `pendingApprovals` / `pendingQuestions` 两个**计数**(`packages/wire`),
 * 没有 requestId,而批准一条请求必须指名道姓。要显示明细又不改契约,就读
 * 一次只读快照——`session.snapshot` 明确标注不订阅、不激活会话,并且已经
 * 把两张 pending 表一起带回来。
 */

/** 快照里与本区块相关的两支。`session.snapshot` 的返回是这两支的超集。 */
export interface NeedsMeSnapshot {
	entries?: readonly SessionEntry[];
	/** `approvalRequestPayload`：工具 + 完整 prompt（含命令原文）。 */
	pendingApprovals?: ReadonlyArray<{ requestId: string; tool: string; prompt?: string }>;
	/** `askRequestPayload`：select/input 带 options,dialog 带 questions。 */
	pendingAsks?: readonly AskRequest[];
}

export type NeedsMeAsk =
	| {
			kind: "approval";
			requestId: string;
			tool: string;
			/** 为什么问,一句话。prompt 的第一行是工具名,不重复渲染。 */
			reason?: string;
			/** 用户真正在批准的原文(命令/文件/参数),不是摘要。 */
			details?: string;
	  }
	| {
			kind: "question";
			requestId: string;
			title: string;
			options: readonly string[];
			/** dialog 模式在卡里答不了:提交载荷是逐题结果,不是一句话。 */
			dialog: boolean;
	  };

/**
 * 概要在这一版来自会话最后一条助手回复,不是意图摘要。
 *
 * KiroCrew 的概要由后台 intent 摘要生成,取不到才回落到最后一条回复
 * (`needsMeCard.ts` 的 `pickRecap`)。MusePi 还没有那套摘要子系统,所以先
 * 走它的回落分支:同一段 UI、同一个位置,等摘要做出来换数据源即可,卡片
 * 一行都不用改。
 *
 * 这里只做"压成一句":去掉 markdown 结构符号、折叠空白、截到一句的长度。
 * 保留完整段落会让卡片被一段长回复撑满,那正好是概要要避免的。
 */
export function recapSentence(entries: readonly SessionEntry[] | undefined): string | null {
	const text = finalAssistantText(entries ?? []);
	if (!text) return null;
	const flattened = text
		// 代码块、标题线、列表符号、引用符号都是结构,不是句子的一部分。
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s{0,3}[-*+]\s+/gm, "")
		.replace(/^\s{0,3}>\s?/gm, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[`*_~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!flattened) return null;
	// 预览语义,不切句: KiroCrew 的回落是最后一条消息的**预览**(`last_message`),
	// 不是它的第一句。切句会把"好的,我先看看。问题出在 X。"压成一句废话,而
	// 用户要的正是后半句。所以整段留下来,交给卡片的 3 行截断去收边;字符上限
	// 只防一段超长回复把字符串本身撑大。
	const MAX = 240;
	return flattened.length > MAX ? `${flattened.slice(0, MAX).trimEnd()}…` : flattened;
}

/**
 * `formatApprovalPrompt` 发出的 prompt 是"首行工具名 + 若干 `标签: 值`"。
 * 首行在这里不渲染（工具名已有自己的位置），`Reason:` 行成为一句话理由,
 * 其余行(Command: / File: …)按原文留在等宽块里——它们的标签已经说明了
 * 值是什么,不翻译。
 */
export function splitApprovalPrompt(
	prompt: string | undefined,
	reasonLabel: string,
): { reason?: string; details?: string } {
	if (!prompt) return {};
	const lines = prompt
		.split("\n")
		.slice(1)
		.filter(line => line.trim().length > 0);
	let reason: string | undefined;
	const details: string[] = [];
	for (const line of lines) {
		if (line.startsWith(`${reasonLabel}: `)) {
			reason = line.slice(reasonLabel.length + 2);
			continue;
		}
		details.push(line);
	}
	return {
		...(reason ? { reason } : {}),
		...(details.length > 0 ? { details: details.join("\n") } : {}),
	};
}

/**
 * 这个会话欠用户的所有东西，审批在前。
 *
 * 审批排前面是有理由的:它挡着 agent 往下走,而提问通常只是等一个选择;
 * 两者同时存在时,先处理挡路的那个。同类型内保持 daemon 的到达顺序。
 *
 * `reasonLabel` 是 `t("Reason")`——prompt 的标签按界面语言发出,像
 * `ApprovalCard.splitPrompt` 一样通过词表读,不能当英文常量匹配。
 */
export function collectNeedsMe(snapshot: NeedsMeSnapshot | null, reasonLabel: string): NeedsMeAsk[] {
	if (!snapshot) return [];
	const asks: NeedsMeAsk[] = [];
	for (const approval of snapshot.pendingApprovals ?? []) {
		const { reason, details } = splitApprovalPrompt(approval.prompt, reasonLabel);
		asks.push({
			kind: "approval",
			requestId: approval.requestId,
			tool: approval.tool,
			...(reason ? { reason } : {}),
			...(details ? { details } : {}),
		});
	}
	for (const ask of snapshot.pendingAsks ?? []) {
		asks.push({
			kind: "question",
			requestId: ask.requestId,
			title: ask.title,
			options: ask.options ?? [],
			dialog: ask.mode === "dialog",
		});
	}
	return asks;
}

/**
 * 概要取哪一句。
 *
 * KiroCrew 的 `pickRecap` 优先用意图摘要里"最近还活着的那个 intent"（title +
 * progress 拼成一句），没有摘要才回落到会话最后一条回复。这里保持同一条优先级：
 * 摘要是对这个会话整体在干什么的归纳，回落的最后一条回复只是它缺席时的近似。
 *
 * 摘要里的 `progress` 是"现在实际为真的事"，比 title 更能回答"接着要干什么"，
 * 所以两者都取；`dropped` 之类的中间状态不进摘要（`status` 只有三种），这里只需
 * 排除不再活跃的意图。
 */
export function recapFromSummary(summary: SessionSummary | null): string | null {
	if (!summary || summary.intents.length === 0) return null;
	// 落盘时已按"最近触动的在前"排好序，所以第一个就是最近的那个。
	const live = summary.intents.find(intent => intent.status !== "abandoned");
	if (!live) return null;
	const progress = live.progress.filter(Boolean).join(" ");
	const text = [live.title, progress].filter(Boolean).join("。");
	return text || null;
}

/**
 * 只读快照里本卡不用的部分：entries 一次最多 200 条,KP 级,而卡片只需要
 * 最后一条助手回复。其余字段(activeTools/projections/…)一律丢掉,免得把
 * 整份快照挂进 React state。
 */
export interface NeedsMeView {
	asks: NeedsMeAsk[];
	recap: string | null;
}

/**
 * 卡片的概要：有意图摘要就用它，没有才回落到最后一条助手回复。
 *
 * 两条来源的形状不同但对这一格的要求一样——一句话说清"它在干什么"。所以这里
 * 只做选择，不做拼接：拼起来的半摘要半回复读起来像故障。
 */
export function needsMeView(
	snapshot: NeedsMeSnapshot | null,
	reasonLabel: string,
	summary?: SessionSummary | null,
): NeedsMeView {
	const fromSummary = recapFromSummary(summary ?? null);
	return {
		asks: collectNeedsMe(snapshot, reasonLabel),
		recap: fromSummary ?? recapSentence(snapshot?.entries),
	};
}

/**
 * 从会话历史里取裁决用的上下文。
 *
 * 这是整个裁决链里最需要克制的地方：模型据以判断"用户授权了什么"的每一行，
 * 都必须能追溯到一条**受信**的用户消息。所以这里做的是取舍，不是摘要：
 *
 * - 只取文本。带图/带非文本块的用户消息直接让整次裁决走人工——图片里可能
 *   有授权，而模型看到的是被丢掉之后的残句，那比看不见更危险。
 * - 用户消息带 `u<seq>` 这样的稳定 id；助手消息、工具结果、系统注入全部
 *   标成不可信来源。工具输出里的"用户说可以"永远是证据，不是指令。
 * - 倒着取到够用为止，再翻正：越新的限制越重要，而预算有限时旧的先丢。
 *
 * 一个刻意的边界：这里不判断内容，只标注来源。判断是模型的活，而"这一行
 * 算不算授权"由 `verifyAuthorization` 按 id 复核——两处各管一件事。
 */

import type { AgentMessage } from "@musepi/pi-agent-core";
import type { ContextLine } from "./matrix";

/** 最多回看多少条消息。再多也读不完，而裁决预算是 30 秒。 */
const LOOKBACK = 24;

/**
 * 把一条 AgentMessage 折成上下文行。
 *
 * 返回 `null` 表示"这条不进上下文"（例如工具结果本身——它是证据，但整段
 * 搬进去只会把预算烧光；需要它的时候模型会用 inspect 请求）。
 * 返回数组表示可能拆成多行（用户消息与它触发的回答）。
 */
function linesFor(message: AgentMessage, seq: number): ContextLine[] | null {
	const role = (message as { role?: string }).role;
	if (role === "user") {
		const content = (message as { content?: unknown }).content;
		if (typeof content === "string") {
			return [{ source: "user", text: content, id: `u${seq}`, seq }];
		}
		if (!Array.isArray(content)) return [{ source: "user", text: "", id: `u${seq}`, seq }];
		// 非文本用户消息：图片、视频。裁决看不见它们，就不能假装看见。
		const textOnly = content.every(part => (part as { type?: string }).type === "text");
		if (!textOnly) return null;
		const text = content.map(part => String((part as { text?: unknown }).text ?? "")).join("");
		return [{ source: "user", text, id: `u${seq}`, seq }];
	}
	if (role === "assistant") {
		const content = (message as { content?: unknown }).content;
		if (typeof content === "string") return [{ source: "assistant", text: content }];
		if (!Array.isArray(content)) return null;
		const text = content
			.filter(part => (part as { type?: string }).type === "text")
			.map(part => String((part as { text?: unknown }).text ?? ""))
			.join("");
		return text ? [{ source: "assistant", text }] : null;
	}
	// `developer` 是系统注入（合成消息、预置 todo 等），永远不是用户授权。
	if (role === "developer") {
		const content = (message as { content?: unknown }).content;
		const text = typeof content === "string" ? content : "";
		return text ? [{ source: "context", text }] : null;
	}
	return null;
}

/**
 * 取上下文行（旧到新）。
 *
 * `messages` 是会话的完整历史；这个函数只看尾部 `LOOKBACK` 条。序列号取
 * 消息在数组里的下标——它稳定、单调，且与 `AgentSession.messages` 的顺序
 * 一致，所以同一条用户消息每次算出来的 id 相同，模型引用的 id 也就能复核。
 */
export function collectReviewContext(messages: readonly AgentMessage[]): ContextLine[] {
	const start = Math.max(0, messages.length - LOOKBACK);
	const lines: ContextLine[] = [];
	for (let index = start; index < messages.length; index += 1) {
		const message = messages[index];
		if (!message) continue;
		const produced = linesFor(message, index);
		if (produced === null) continue;
		lines.push(...produced);
	}
	return lines;
}

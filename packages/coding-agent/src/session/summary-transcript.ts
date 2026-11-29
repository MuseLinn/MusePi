import type { SessionEntry } from "../session/session-entries";

/**
 * 把一条会话的转录渲染成摘要提示词要读的形状。
 *
 * 两件事在这里做，别处不该再做：
 *
 * 1. **给用户发言编号。** 提示词整个"按意图切分"的框架都建立在"用户第 3 轮"
 *    这种引用上；模型看到的消息如果没有编号，它就只能猜，而猜出来的区间是
 *    错的——区间错了，"这个意图覆盖哪几轮"就全错。
 * 2. **有界。** 摘要是给"回来快速捡起来"用的，不是给"完整重放"用的。把整条
 *    转录塞进去既贵又会让模型淹在细节里，而细节恰恰是它该压掉的东西。
 *
 * 编码沿用 KiroCrew 的取舍：保留最近若干轮，超出的从头截断并明确标出截断
 * 位置——让模型知道"前面还有内容但你看不到"，比让它以为会话自此开始要好。
 */

/** 一次摘要最多读多少条文本消息（用户+助手合计）。 */
const MAX_MESSAGES = 160;
/** 每条消息最多保留多少字符。超长的工具输出对意图判断没有贡献。 */
const MAX_MESSAGE_CHARS = 2_000;
/** 渲染进提示词的转录总字符上限。 */
const MAX_TRANSCRIPT_CHARS = 60_000;

export interface Turn {
	role: "user" | "assistant";
	text: string;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(block => {
			if (!block || typeof block !== "object") return "";
			const b = block as { type?: string; text?: unknown };
			// 只取文本块。工具参数、图片、思考块对"这个人想干什么"没有贡献，
			// 而它们恰恰是最占体积的部分。
			return b.type === "text" && typeof b.text === "string" ? b.text : "";
		})
		.filter(Boolean)
		.join("\n");
}

/** 读得出来的对话轮次，按时间顺序。 */
export function collectTurns(entries: readonly SessionEntry[]): Turn[] {
	const turns: Turn[] = [];
	for (const entry of entries) {
		if (entry.type === "custom_message" && entry.display === false) continue;
		if (entry.type !== "message") continue;
		const role = entry.message?.role;
		if (role !== "user" && role !== "assistant") continue;
		const text = textOf(entry.message?.content).trim();
		if (!text) continue;
		turns.push({ role, text });
	}
	return turns;
}

/** 用户发言的轮数 —— 闸门判定用它，而不是消息总数。 */
export function countUserTurns(turns: readonly Turn[]): number {
	return turns.filter(t => t.role === "user").length;
}

function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	return `${text.slice(0, max).trimEnd()}…[truncated]`;
}

/**
 * 渲染成带编号的转录文本。
 *
 * 用户的每一轮带上 `[user turn N]`。助手消息不编号——提示词问的是"用户在追
 * 求什么"，助手是被追求过程的一部分，给它编号只会制造第二套坐标系。
 */
export function renderTranscript(turns: readonly Turn[]): string {
	if (turns.length === 0) return "(empty transcript)";
	// 先按条数截，再从头部丢弃到总字符预算之内：先保最近，因为"现在是什么
	// 状态"比"最早怎么开始的"更能回答"回来要接着干什么"。
	const windowed = turns.slice(-MAX_MESSAGES);
	let userTurn = countUserTurns(turns.slice(0, turns.length - windowed.length));
	const lines: string[] = [];
	let total = 0;
	for (let i = windowed.length - 1; i >= 0; i--) {
		const turn = windowed[i]!;
		if (turn.role === "user") userTurn++;
		const label = turn.role === "user" ? `[user turn ${userTurn}]` : "[assistant]";
		const line = `${label}\n${clip(turn.text, MAX_MESSAGE_CHARS)}`;
		if (total + line.length > MAX_TRANSCRIPT_CHARS) break;
		total += line.length + 2;
		lines.unshift(line);
	}
	if (lines.length < turns.length) {
		lines.unshift("[earlier turns omitted -- the transcript is longer than this window]");
	}
	return lines.join("\n\n");
}

import { describe, expect, it } from "bun:test";
import {
	collectNeedsMe,
	needsMeView,
	recapFromSummary,
	recapSentence,
	splitApprovalPrompt,
} from "@musepi/client-ui-sidebar/src/client/needs-me-card";
import type { SessionSummary } from "@musepi/pi-wire";

/**
 * 悬浮卡「需要你」区块的数据规则。
 *
 * 这些断言钉的是"卡里显示什么",不是实现细节:审批必须带用户真正在批准的
 * 原文,概要是从最后一条助手回复里压出来的一句,而不是整段回复。每一条都
 * 对应过一个真会出问题的地方——把命令截断会让人批错东西,把整段回复塞进
 * 概要把卡撑满。
 */

const reasonLabel = "原因";

function message(role: "user" | "assistant", text: string): never {
	return {
		type: "message",
		id: `${role}-1`,
		timestamp: new Date().toISOString(),
		message: { role, content: [{ type: "text", text }] },
	} as never;
}

describe("splitApprovalPrompt", () => {
	it("drops the tool line", () => {
		const prompt = ["Allow tool: bash", "Command: git status --short"].join("\n");
		const { reason, details } = splitApprovalPrompt(prompt, reasonLabel);
		// 首行是工具名——卡里已有自己的位置,重复渲染等于说两遍。
		expect(reason).toBeUndefined();
		expect(details).toBe("Command: git status --short");
	});

	it("lifts the Reason line out of the detail block", () => {
		const prompt = ["Allow tool: bash", `${reasonLabel}: 同步工作树`, "Command: git status"].join("\n");
		const split = splitApprovalPrompt(prompt, reasonLabel);
		expect(split.reason).toBe("同步工作树");
		expect(split.details).toBe("Command: git status");
	});

	it("reads the Reason label through the interface language, never as English", () => {
		const prompt = ["Allow tool: bash", "原因: 同步工作树", "Command: git status"].join("\n");
		const split = splitApprovalPrompt(prompt, reasonLabel);
		expect(split.reason).toBe("同步工作树");
		// A prompt whose labels are in another language keeps every line verbatim
		// rather than dropping the ones it cannot parse.
		const english = splitApprovalPrompt(["Allow tool: bash", "Reason: why"].join("\n"), reasonLabel);
		expect(english.reason).toBeUndefined();
		expect(english.details).toBe("Reason: why");
	});

	it("keeps the command body exactly as sent — indentation and all", () => {
		const command = "Command: git worktree add ../outline -b feat/outline\n  && bun install";
		const { details } = splitApprovalPrompt(["Allow tool: bash", command].join("\n"), reasonLabel);
		expect(details).toBe(command);
	});
});

describe("collectNeedsMe", () => {
	it("lists approvals before questions: the blocking ask comes first", () => {
		const asks = collectNeedsMe(
			{
				pendingApprovals: [{ requestId: "a1", tool: "bash", prompt: "Allow tool: bash" }],
				pendingAsks: [
					{
						requestId: "q1",
						title: "Which branch?",
						options: ["main", "dev"],
						multi: false,
						mode: "select",
						questions: null,
					},
				],
			},
			reasonLabel,
		);
		expect(asks.map(ask => ask.kind)).toEqual(["approval", "question"]);
	});

	it("marks a dialog ask as unanswerable in the card", () => {
		const asks = collectNeedsMe(
			{
				pendingAsks: [
					{ requestId: "q2", title: "Setup", options: null, multi: false, mode: "dialog", questions: [] },
				],
			},
			reasonLabel,
		);
		const [ask] = asks;
		expect(ask?.kind).toBe("question");
		if (ask?.kind === "question") {
			// 逐题结果不是一句话能提交的载荷,所以只能请用户打开会话。
			expect(ask.dialog).toBe(true);
			expect(ask.options).toEqual([]);
		}
	});

	it("returns nothing for a session that owes nothing", () => {
		expect(collectNeedsMe({ pendingApprovals: [], pendingAsks: [] }, reasonLabel)).toEqual([]);
		expect(collectNeedsMe(null, reasonLabel)).toEqual([]);
	});
});

describe("recapSentence", () => {
	it("keeps the whole reply as a preview, not just its first sentence", () => {
		const entries = [message("user", "do the thing"), message("assistant", "两件事都做完了。第二条大纲还在排队。")];
		// 预览语义:后半句往往才是用户要的信息,切掉它等于给出一句废话。
		expect(recapSentence(entries)).toBe("两件事都做完了。第二条大纲还在排队。");
	});

	it("strips markdown structure instead of showing it raw", () => {
		const entries = [message("assistant", "## 结论\n\n- 第一个完成\n- 第二个在跑")];
		const recap = recapSentence(entries);
		expect(recap).not.toContain("##");
		expect(recap).not.toContain("- ");
	});

	it("drops fenced code blocks: a recap is prose, not a patch", () => {
		const entries = [message("assistant", "改好了。\n\n```ts\nconst x = 1\n```\n\n测试通过。")];
		const recap = recapSentence(entries);
		expect(recap).not.toContain("const x");
	});

	it("has no recap before the assistant has said anything", () => {
		expect(recapSentence([message("user", "hi")]) === null).toBe(true);
		expect(recapSentence(undefined) === null).toBe(true);
	});

	it("caps a wall of text so the string itself cannot grow without bound", () => {
		const entries = [message("assistant", `${"很长的说明".repeat(80)}。`)];
		const recap = recapSentence(entries)!;
		// 卡片靠 3 行截断收边;这个上限只防一个几百字的回复把字符串撑大。
		expect(recap.length).toBeLessThanOrEqual(241);
		expect(recap.endsWith("…")).toBe(true);
	});
});

describe("needsMeView", () => {
	it("bundles both sections from one snapshot read", () => {
		const view = needsMeView(
			{
				entries: [message("assistant", "已经跑完了。")],
				pendingApprovals: [{ requestId: "a1", tool: "bash", prompt: "Allow tool: bash" }],
			},
			reasonLabel,
		);
		expect(view.asks).toHaveLength(1);
		expect(view.recap).toBe("已经跑完了。");
	});
});

describe("recap source priority", () => {
	const intent = (over: Partial<SessionSummary["intents"][number]> = {}) => ({
		title: "并行调研",
		initialIntent: "同时开两个聊天",
		progress: ["第一个已停止", "第二个在排队"],
		nextSteps: [],
		ranges: [[1, 4]] as [number, number][],
		status: "active" as const,
		verified: null,
		lastTouchedTurn: 4,
		originTurn: 1,
		...over,
	});

	it("prefers the intent summary over the last reply", () => {
		// 摘要是对整体的归纳，最后一条回复只是它缺席时的近似。
		const summary: SessionSummary = { intents: [intent()], constraints: [] };
		const view = needsMeView({ entries: [message("assistant", "好的。")] }, reasonLabel, summary);
		expect(view.recap).toBe("并行调研。第一个已停止 第二个在排队");
	});

	it("falls back to the last reply when there is no summary", () => {
		const view = needsMeView({ entries: [message("assistant", "只有这条回复。")] }, reasonLabel, null);
		expect(view.recap).toBe("只有这条回复。");
	});

	it("skips an abandoned intent and takes the newest live one", () => {
		// 已放弃的意图不该成为"这个会话在干什么"的答案。
		const summary: SessionSummary = {
			intents: [
				intent({ title: "放弃的那件", status: "abandoned" }),
				intent({ title: "还在做的", lastTouchedTurn: 3 }),
			],
			constraints: [],
		};
		expect(recapFromSummary(summary)).toBe("还在做的。第一个已停止 第二个在排队");
	});

	it("has no recap when every intent was abandoned", () => {
		expect(recapFromSummary({ intents: [intent({ status: "abandoned" })], constraints: [] }) === null).toBe(true);
	});

	it("does not stitch a summary and a reply together", () => {
		// 半摘要半回复读起来像故障，所以两条来源只做选择。
		const summary: SessionSummary = { intents: [], constraints: [] };
		const view = needsMeView({ entries: [message("assistant", "最后一句。")] }, reasonLabel, summary);
		expect(view.recap).toBe("最后一句。");
	});
});

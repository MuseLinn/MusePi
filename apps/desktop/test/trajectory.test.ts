import { describe, expect, it } from "bun:test";
import {
	buildTrajectory,
	buildTrajectoryTree,
	isTrajectoryEventInRange,
} from "@musepi/client-core/src/lib/trajectory-data";
import { layoutTurnMap } from "@musepi/client-core/src/lib/turn-map-layout";

// 会话轨迹视图(DSH Trajectory 参考吸收):entries → 事件时间线 + 统计。

function userEntry(ts: string, text: string): unknown {
	return { type: "message", timestamp: ts, message: { role: "user", content: [{ type: "text", text }] } };
}

function assistantEntry(
	ts: string,
	opts: {
		text?: string;
		toolName?: string;
		args?: unknown;
		toolId?: string;
		usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
		duration?: number;
		ttft?: number;
		stopReason?: string;
	},
): unknown {
	const content: unknown[] = [];
	if (opts.text) content.push({ type: "text", text: opts.text });
	if (opts.toolName) {
		content.push({
			type: "toolCall",
			id: opts.toolId ?? `call-${opts.toolName}`,
			name: opts.toolName,
			arguments: opts.args ?? {},
		});
	}
	const message: Record<string, unknown> = {
		role: "assistant",
		content,
		...(opts.stopReason ? { stopReason: opts.stopReason } : {}),
	};
	if (opts.usage) {
		message.usage = {
			input: opts.usage.input ?? 0,
			output: opts.usage.output ?? 0,
			cacheRead: opts.usage.cacheRead ?? 0,
			cacheWrite: opts.usage.cacheWrite ?? 0,
			totalTokens: (opts.usage.input ?? 0) + (opts.usage.output ?? 0),
		};
	}
	if (opts.duration !== undefined) message.duration = opts.duration;
	if (opts.ttft !== undefined) message.ttft = opts.ttft;
	return { type: "message", timestamp: ts, message };
}

function toolResultEntry(ts: string, toolCallId: string, text: string): unknown {
	return {
		type: "message",
		timestamp: ts,
		message: { role: "toolResult", toolCallId, content: [{ type: "text", text }] },
	};
}

describe("buildTrajectory", () => {
	it("image-only user message still produces a user event (the turn's anchor)", () => {
		// An image-only send has no text blocks; dropping its event left the
		// turn group starting at the assistant reply, so map/panel re-answer
		// anchors fell back to the turn END (continue-from semantics) instead
		// of the user→parent re-answer the row buttons promise.
		const entries = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-08-17T00:00:00.000Z",
				message: { role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-08-17T00:00:01.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "看见图了" }] },
			},
		];
		const { events } = buildTrajectory(entries);
		const userEv = events.find(e => e.kind === "user");
		expect(userEv?.entryId).toBe("u1");
		expect(userEv?.title).toContain("[Image]");
		const { turns } = buildTrajectoryTree(entries);
		expect(turns[0]?.events[0]?.kind).toBe("user");
		expect(turns[0]?.events[0]?.entryId).toBe("u1");
	});

	it("mid-turn advisor note merges into the user turn (no phantom turn, no skipped number)", () => {
		// Advisor steering mid-run (previous assistant still toolUse) belongs
		// to the user's turn: grouping it as its own turn left the user card
		// with zero replies and made the NEXT user turn number skip.
		const entries = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-08-17T00:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "do the thing" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-08-17T00:00:01.000Z",
				message: {
					role: "assistant",
					stopReason: "toolUse",
					content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
				},
			},
			{
				type: "message",
				id: "r1",
				parentId: "a1",
				timestamp: "2026-08-17T00:00:02.000Z",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "ok" }],
				},
			},
			{
				type: "custom_message",
				id: "adv1",
				parentId: "r1",
				timestamp: "2026-08-17T00:00:03.000Z",
				customType: "advisor",
				display: true,
				content: "<advisory>steer</advisory>",
				details: { notes: [{ note: "steer note" }] },
			},
			{
				type: "message",
				id: "a2",
				parentId: "adv1",
				timestamp: "2026-08-17T00:00:04.000Z",
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] },
			},
			{
				type: "message",
				id: "u2",
				parentId: "a2",
				timestamp: "2026-08-17T00:00:05.000Z",
				message: { role: "user", content: [{ type: "text", text: "next question" }] },
			},
			{
				type: "message",
				id: "a3",
				parentId: "u2",
				timestamp: "2026-08-17T00:00:06.000Z",
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "answer two" }] },
			},
		];
		const { events, stats } = buildTrajectory(entries);
		const advisorEv = events.find(e => e.kind === "advisor");
		expect(advisorEv === undefined).toBe(false);
		expect(advisorEv?.turn).toBe(1);
		expect(advisorEv?.pathTurnLabel).toBe("1");
		const { turns } = buildTrajectoryTree(entries);
		expect(turns.map(g => g.turn)).toEqual([1, 2]);
		expect(turns[0]?.events.some(e => e.kind === "advisor")).toBe(true);
		expect(turns[0]?.events.some(e => e.kind === "assistant")).toBe(true);
		expect(turns[1]?.events[0]?.pathTurnLabel).toBe("2");
		expect(stats.turns).toBe(2);
	});

	it("分支消息打 branch 标记;线性消息不带", () => {
		// 线性:user Q1 → assistant A1 → user Q2;分支:user Q2 的 parentId
		// 指向 Q1(重答场景)而非前驱 A1 → Q2 及其回复标记 branch。
		const entries = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-08-17T00:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "第一问" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-08-17T00:00:01.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "第一答" }] },
			},
			{
				type: "message",
				id: "u2",
				parentId: "a1",
				timestamp: "2026-08-17T00:00:02.000Z",
				message: { role: "user", content: [{ type: "text", text: "第二问" }] },
			},
			{
				type: "message",
				id: "a2",
				parentId: "u2",
				timestamp: "2026-08-17T00:00:03.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "第二答" }] },
			},
			// 分支点:重答 Q2 → 新分支 Q3(parentId 指向 u2,而非前驱 a2)。
			{
				type: "message",
				id: "u3",
				parentId: "u2",
				timestamp: "2026-08-17T00:00:04.000Z",
				message: { role: "user", content: [{ type: "text", text: "重答分支" }] },
			},
			{
				type: "message",
				id: "a3",
				parentId: "u3",
				timestamp: "2026-08-17T00:00:05.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "分支回复" }] },
			},
		];
		const { events } = buildTrajectory(entries);
		expect(events.filter(e => e.branch).map(e => e.title)).toEqual(["重答分支", "分支回复"]);
		expect(events.filter(e => !e.branch).map(e => e.title)).toEqual(["第一问", "第一答", "第二问", "第二答"]);
	});

	it("顾问笔记与消息共用分支口径:离活跃路径的顾问轮进分支车道,不落主干", () => {
		// The map decides branch-ness from `turn.events[0].branch`, so an advisor
		// event that omits the flag is drawn on the MAIN line. Only message events
		// used to carry it, which put an advisor note from a discarded branch on the
		// main line — actively misleading, not just less legible.
		const advisor = (id: string, parentId: string, ts: string): unknown => ({
			type: "custom_message",
			customType: "advisor",
			display: true,
			id,
			parentId,
			timestamp: ts,
			content: "<advisory>xml</advisory>",
			details: { notes: [{ note: "并发风险" }] },
		});
		const entries = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-08-17T00:00:00.000Z",
				message: { role: "user", content: [{ type: "text", text: "第一问" }] },
			},
			{
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-08-17T00:00:01.000Z",
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "第一答" }] },
			},
			advisor("adv1", "a1", "2026-08-17T00:00:02.000Z"),
		];
		// Active path = the user/assistant chain only, so the note is off it.
		const off = buildTrajectory(entries, new Set(["u1", "a1"]));
		expect(off.events.filter(e => e.branch).map(e => e.title)).toEqual(["并发风险"]);

		// Same note ON the path must not be flagged — guards over-flagging, which
		// would push every advisor turn into its own lane.
		const on = buildTrajectory(entries, new Set(["u1", "a1", "adv1"]));
		expect(on.events.filter(e => e.branch)).toHaveLength(0);

		// The consequence the reader sees: turn 2 (the advisor) gets a branch lane
		// while turn 1 stays on the main line.
		const { turns } = buildTrajectoryTree(entries, undefined, new Set(["u1", "a1"]));
		const layout = layoutTurnMap(turns);
		expect(layout.main.map(n => n.group.turn)).toEqual([1]);
		// 分叉点从第 1 轮发出,顾问轮进分支车道(不在主线列)。
		expect(layout.splits.map(s => s.source.group.turn)).toEqual([1]);
		expect(layout.nodes.filter(n => n.branch).map(n => n.group.turn)).toEqual([2]);
	});

	it("提取工具调用为 TOOL 事件并回填结果", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "调用 runtime_tool"),
			assistantEntry("2026-08-17T00:00:01.000Z", {
				toolName: "runtime_tool",
				args: { message: "hi" },
				toolId: "call-1",
			}),
			toolResultEntry("2026-08-17T00:00:02.000Z", "call-1", "runtime tool works"),
		];
		const { events, stats } = buildTrajectory(entries);
		expect(stats.calls).toBe(1);
		expect(stats.turns).toBe(1);
		expect(stats.durationSec).toBe(2);
		const tool = events.find(e => e.kind === "tool");
		expect(tool?.title).toBe("runtime_tool");
		expect(tool?.body).toContain("hi");
		expect(tool?.result).toBe("runtime tool works");
		expect(tool?.turn).toBe(1);
	});

	it("user 消息分 turn,assistant 文本/thinking 各成事件", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:01.000Z", { text: "回答一" }),
			userEntry("2026-08-17T00:00:02.000Z", "第二问"),
			assistantEntry("2026-08-17T00:00:03.000Z", { text: "回答二" }),
		];
		const { events, stats } = buildTrajectory(entries);
		expect(stats.turns).toBe(2);
		expect(stats.calls).toBe(0);
		expect(events.filter(e => e.kind === "user").length).toBe(2);
		expect(events.filter(e => e.kind === "assistant").length).toBe(2);
	});

	it("顾问(advisor)笔记各开一轮:display:true 计入轮数,display:false 不计", () => {
		// 与折叠/导航层同一 isTurnStart 口径(customType:"advisor" && display:true)。
		const advisorEntry = (ts: string, text: string, display: boolean): unknown => ({
			type: "custom_message",
			customType: "advisor",
			display,
			timestamp: ts,
			content: [{ type: "text", text }],
		});
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			// stopReason 必填:settled 回合的真实 wire 消息都带——顾问笔记落
			// 在已收尾回合之后才另开一轮(中途 steering 则并入用户回合)。
			assistantEntry("2026-08-17T00:00:01.000Z", { text: "回答一", stopReason: "stop" }),
			// display:false 的顾问笔记不开轮(与折叠/导航一致)。
			advisorEntry("2026-08-17T00:00:02.000Z", "静默提醒", false),
			advisorEntry("2026-08-17T00:00:03.000Z", "这里有并发风险", true),
			assistantEntry("2026-08-17T00:00:04.000Z", { text: "修复了并发问题", stopReason: "stop" }),
			userEntry("2026-08-17T00:00:05.000Z", "第二问"),
		];
		const { events, stats } = buildTrajectory(entries);
		// user ×2 + advisor(display) ×1 = 3 轮(旧口径 assistant 消息数 = 2,差数即顾问轮)。
		expect(stats.turns).toBe(3);
		const advisor = events.filter(e => e.kind === "advisor");
		expect(advisor).toHaveLength(1);
		expect(advisor[0]!.title).toBe("这里有并发风险");
		expect(advisor[0]!.turn).toBe(2);
		// 顾问轮后续的 assistant 事件归入该轮。
		expect(events.find(e => e.title === "修复了并发问题")?.turn).toBe(2);
	});

	it("无工具/无消息时统计为零且事件为空", () => {
		const { events, stats } = buildTrajectory([]);
		expect(events.length).toBe(0);
		expect(stats.calls).toBe(0);
		expect(stats.turns).toBe(0);
		expect(stats.durationSec).toBe(0);
	});

	it("模型与思考级别事件保留前后参数，并跨增量派生延续", () => {
		const first = buildTrajectory([
			{
				type: "model_change",
				id: "m1",
				parentId: null,
				timestamp: "2026-11-03T00:00:00.000Z",
				model: "openai/gpt-5",
				role: "default",
			},
		]);
		const second = buildTrajectory(
			[
				{
					type: "model_change",
					id: "m2",
					parentId: "m1",
					timestamp: "2026-11-03T00:00:01.000Z",
					model: "anthropic/claude-sonnet-4-5",
					role: "advisor",
				},
				{
					type: "thinking_level_change",
					id: "t1",
					parentId: "m2",
					timestamp: "2026-11-03T00:00:02.000Z",
					thinkingLevel: "high",
				},
			],
			undefined,
			{ init: first.finalState },
		);
		expect(second.events[0]?.body).toBe("model: openai/gpt-5 → anthropic/claude-sonnet-4-5\nrole: advisor");
		expect(second.events[1]?.body).toBe("thinkingLevel: high");
		const third = buildTrajectory(
			[
				{
					type: "thinking_level_change",
					id: "t2",
					parentId: "t1",
					timestamp: "2026-11-03T00:00:03.000Z",
					thinkingLevel: null,
				},
			],
			undefined,
			{ init: second.finalState },
		);
		expect(third.events[0]?.body).toBe("thinkingLevel: high → auto");
	});
});

describe("顾问卡(地图节点契约,实机回归 2026-09-27)", () => {
	function msg(id: string, parentId: string | null, ts: string, role: string, text: string): unknown {
		return {
			type: "message",
			id,
			parentId,
			timestamp: ts,
			message: { role, content: [{ type: "text", text }], ...(role === "assistant" ? { stopReason: "stop" } : {}) },
		};
	}
	function advisorEntry(id: string, parentId: string | null, ts: string, note: string): unknown {
		return {
			id,
			type: "custom_message",
			parentId,
			timestamp: ts,
			customType: "advisor",
			display: true,
			content: '<advisory severity="nit">raw xml</advisory>',
			details: { notes: [{ note, severity: "nit" }] },
		};
	}

	it("advisor 节点标题取 details.notes[].note 干净文本,不泄 <advisory> XML", () => {
		const entries = [
			msg("u1", null, "2026-09-26T10:00:00.000Z", "user", "提问"),
			advisorEntry("custom:1", "u1", "2026-09-26T10:00:05.000Z", "prefer a smaller diff"),
		];
		const { events } = buildTrajectory(entries);
		const advisor = events.find(e => e.kind === "advisor")!;
		expect(advisor.title).toBe("prefer a smaller diff");
		expect(advisor.title).not.toContain("<advisory");
	});

	it("多张顾问卡按 journal 序各开一轮;链断卡的展示编号回退 journal 序(不再全是 Turn 1)", () => {
		const entries = [
			msg("u1", null, "2026-09-26T10:00:00.000Z", "user", "提问"),
			msg("a1", "u1", "2026-09-26T10:00:01.000Z", "assistant", "回答"),
			// 正常链接的顾问卡:深度编号 = 2(user 轮深度 1 + 本卡)。
			advisorEntry("custom:2", "a1", "2026-09-26T10:00:10.000Z", "note two"),
			msg("a2", "custom:2", "2026-09-26T10:00:11.000Z", "assistant", "跟进"),
			// parentId=null 的漏网卡:不是首条可见条目,深度不可信 → 展示编号
			// 回退 journal 序(而不是塌成 "Turn 1")。
			advisorEntry("custom:3", null, "2026-09-26T10:00:20.000Z", "note three"),
		];
		const { turns } = buildTrajectoryTree(entries);
		const advisorTurns = turns.filter(g => g.events.some(e => e.kind === "advisor"));
		expect(advisorTurns).toHaveLength(2);
		expect(advisorTurns[0]!.displayTurn).toBe(2);
		expect(advisorTurns[1]!.displayTurn).toBe(advisorTurns[1]!.turn);
		expect(advisorTurns[0]!.turn).not.toBe(advisorTurns[1]!.turn);
	});
});

describe("buildTrajectory 活跃叶路径(activePath)", () => {
	// 用户场景:4 轮问答后撤回到第 2 轮发新消息 —— 新轮应是"第 3 轮"
	// (新分支深度),旧 3/4 轮是废弃分支;不提供 activePath 时保持旧
	// first-child 行为(新轮 = journal 追加序第 5 轮,即回归保护的 bug 形态)。
	function branchedSession(): unknown[] {
		const msg = (id: string, parentId: string | null, ts: string, role: string, text: string): unknown => ({
			type: "message",
			id,
			parentId,
			timestamp: ts,
			message: { role, content: [{ type: "text", text }] },
		});
		return [
			msg("u1", null, "2026-09-26T00:00:00.000Z", "user", "第一问"),
			msg("a1", "u1", "2026-09-26T00:00:01.000Z", "assistant", "回答一"),
			msg("u2", "a1", "2026-09-26T00:00:02.000Z", "user", "第二问"),
			msg("a2", "u2", "2026-09-26T00:00:03.000Z", "assistant", "回答二"),
			// 旧分支:原第 3、4 轮(branchAt 后废弃)。
			msg("u3", "a2", "2026-09-26T00:00:04.000Z", "user", "旧第三问"),
			msg("a3", "u3", "2026-09-26T00:00:05.000Z", "assistant", "旧回答三"),
			msg("u4", "a3", "2026-09-26T00:00:06.000Z", "user", "旧第四问"),
			msg("a4", "u4", "2026-09-26T00:00:07.000Z", "assistant", "旧回答四"),
			// 新主线:撤回第 2 轮后发送(branchAt → parentId = a2,追加在尾部)。
			msg("u3n", "a2", "2026-09-26T00:00:08.000Z", "user", "新第三问"),
			msg("a3n", "u3n", "2026-09-26T00:00:09.000Z", "assistant", "新回答三"),
		];
	}
	const activePath = new Set(["u1", "a1", "u2", "a2", "u3n", "a3n"]);

	it("主线/分支按活跃路径判定:旧链整体 branch,新主线轮不带 branch", () => {
		const { events } = buildTrajectory(branchedSession(), activePath);
		const branchTitles = events.filter(e => e.branch === true).map(e => e.title);
		expect(branchTitles).toEqual(["旧第三问", "旧回答三", "旧第四问", "旧回答四"]);
		const mainTitles = events.filter(e => e.branch !== true).map(e => e.title);
		expect(mainTitles).toEqual(["第一问", "回答一", "第二问", "回答二", "新第三问", "新回答三"]);
	});

	it("pathTurn = 树深度:新主线轮重新编号为第 3 轮(不是追加序第 5 轮)", () => {
		const { events } = buildTrajectory(branchedSession(), activePath);
		expect(events.find(e => e.title === "新第三问")?.turn).toBe(5); // journal 组键仍唯一
		expect(events.find(e => e.title === "新第三问")?.pathTurn).toBe(3);
		expect(events.find(e => e.title === "旧第三问")?.pathTurn).toBe(3); // 废弃分支同深度
		expect(events.find(e => e.title === "旧第四问")?.pathTurn).toBe(4);
		expect(events.find(e => e.title === "第二问")?.pathTurn).toBe(2);
	});

	it("stats.turns 只数主线轮(废弃分支不占当前会话轮数)", () => {
		const { stats } = buildTrajectory(branchedSession(), activePath);
		expect(stats.turns).toBe(3);
		// 无 activePath:旧 first-child 行为(journal 全量计数)。
		const legacy = buildTrajectory(branchedSession());
		expect(legacy.stats.turns).toBe(5);
	});

	it("buildTrajectoryTree:组展示编号 displayTurn = 新分支深度", () => {
		const { turns } = buildTrajectoryTree(branchedSession(), undefined, activePath);
		// 组键(journal 序)唯一:1,2,3(旧),4(旧),5(新)。
		expect(turns.map(g => g.turn)).toEqual([1, 2, 3, 4, 5]);
		// 展示编号:新主线轮 = 3;旧分支轮保留各自深度编号。
		expect(turns.map(g => g.displayTurn)).toEqual([1, 2, 3, 4, 3]);
		// 主线判定喂给布局:旧 3/4 轮组首事件带 branch,新轮不带。
		expect(turns[2]!.events[0]!.branch).toBe(true);
		expect(turns[4]!.events[0]!.branch).not.toBe(true);
	});

	it("组展示标签 displayTurnLabel = 深度 + 同父兄弟序:撤回后同深度的旧轮与新轮区分 3-1 / 3-2", () => {
		const { turns } = buildTrajectoryTree(branchedSession(), undefined, activePath);
		// u3(旧第三问,先创建)= 3-1;u3n(新第三问)= 3-2;独子轮无前缀;
		// 旧第四问挂在新第三问下,深度 4 无兄弟 → 纯 "4"。
		expect(turns.map(g => g.displayTurnLabel)).toEqual(["1", "2", "3-1", "4", "3-2"]);
		// 组内事件同标签(assistant 事件跟随其 user 轮)。
		expect(turns[4]!.events.every(e => e.pathTurnLabel === "3-2")).toBe(true);
	});

	it("会话序言(parentless 非消息)不破坏深度链:实机会话拓扑编号 1 / 2-1 / 2-2", () => {
		// 实机回归(2026-10-01,会话 01a0f81b):视图以 parentless 的
		// model_change/thinking_level_change 序言开头,首条 user 消息不
		// 是首条目 —— 旧"parentless 非首条 = 假根"规则把整条链判断,
		// pathTurn/标签全丢,地图回退错误的 journal 序编号(Turn 3)。
		const prologue = (id: string, ts: string): unknown => ({
			type: "model_change",
			id,
			parentId: null,
			timestamp: ts,
		});
		const msg = (id: string, parentId: string | null, ts: string, role: string, text: string): unknown => ({
			type: "message",
			id,
			parentId,
			timestamp: ts,
			message: { role, content: [{ type: "text", text }] },
		});
		const entries = [
			prologue("model_change:1", "2026-10-01T15:36:00.000Z"),
			prologue("tlc-2", "2026-10-01T15:36:01.000Z"),
			msg("u1", null, "2026-10-01T15:36:02.000Z", "user", "hello？"),
			msg("a1", "u1", "2026-10-01T15:36:03.000Z", "assistant", "你好！"),
			msg("u2", "a1", "2026-10-01T15:36:04.000Z", "user", "你可以做什么"),
			msg("a2", "u2", "2026-10-01T15:36:05.000Z", "assistant", "我可以帮你…"),
			// 撤回第 2 轮重发:与 u2 兄弟(同挂 a1)。
			msg("u2n", "a1", "2026-10-01T15:36:06.000Z", "user", "再说一遍"),
			msg("a2n", "u2n", "2026-10-01T15:36:07.000Z", "assistant", "你好！"),
		];
		const path = new Set(["u1", "a1", "u2n", "a2n"]);
		const { turns } = buildTrajectoryTree(entries, undefined, path);
		// 序言自成 turn=0 组(轨迹视图保留;地图布局会滤掉)。消息组:
		// 组键(journal 序)= 1,2(旧),3(新);展示编号 = 树深度;
		// 展示标签 = 深度 + 同父兄弟序。
		expect(turns.map(g => g.turn)).toEqual([0, 1, 2, 3]);
		expect(turns.map(g => g.displayTurn)).toEqual([0, 1, 2, 2]);
		// 序言组无轮标签(渲染层回退 displayTurn);消息组标签正确。
		expect(turns.map(g => g.displayTurnLabel)).toEqual([undefined, "1", "2-1", "2-2"]);
	});

	it("线性会话无兄弟轮:标签 = 纯深度,不加 -1 后缀", () => {
		const msg = (id: string, parentId: string | null, ts: string, role: string, text: string): unknown => ({
			type: "message",
			id,
			parentId,
			timestamp: ts,
			message: { role, content: [{ type: "text", text }] },
		});
		const entries = [
			msg("u1", null, "2026-09-26T00:00:00.000Z", "user", "一问"),
			msg("a1", "u1", "2026-09-26T00:00:01.000Z", "assistant", "一答"),
			msg("u2", "a1", "2026-09-26T00:00:02.000Z", "user", "二问"),
			msg("a2", "u2", "2026-09-26T00:00:03.000Z", "assistant", "二答"),
		];
		const { turns } = buildTrajectoryTree(entries);
		expect(turns.map(g => g.displayTurnLabel)).toEqual(["1", "2"]);
	});

	it("空 activePath(撤回过根)回退旧 first-child 行为,不误标全分支", () => {
		// first-child 链跟随先追加的旧分支 → 旧 3/4 轮算主线,新轮被标 branch。
		const { events } = buildTrajectory(branchedSession(), new Set());
		expect(events.filter(e => e.branch === true).map(e => e.title)).toEqual(["新第三问", "新回答三"]);
	});
});

describe("buildTrajectoryTree", () => {
	it("按 turn 分组且组内保持事件顺序", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:01.000Z", { text: "回答一", toolName: "runtime_tool", toolId: "call-1" }),
			toolResultEntry("2026-08-17T00:00:02.000Z", "call-1", "ok"),
			userEntry("2026-08-17T00:00:03.000Z", "第二问"),
			assistantEntry("2026-08-17T00:00:04.000Z", { text: "回答二" }),
		];
		const { turns, stats } = buildTrajectoryTree(entries);
		expect(turns).toHaveLength(2);
		expect(stats.turns).toBe(2);
		expect(stats.calls).toBe(1);
		// Turn 1: user → assistant(tool call) → toolResult backfill;组内顺序 = 事件序。
		expect(turns[0]!.turn).toBe(1);
		expect(turns[0]!.firstTs).toBe("2026-08-17T00:00:00.000Z");
		expect(turns[0]!.events.map(e => e.kind)).toEqual(["user", "tool", "assistant"]);
		expect(turns[0]!.events[1]?.result).toBe("ok");
		// Turn 2: user + assistant。
		expect(turns[1]!.turn).toBe(2);
		expect(turns[1]!.firstTs).toBe("2026-08-17T00:00:03.000Z");
		expect(turns[1]!.events.map(e => e.kind)).toEqual(["user", "assistant"]);
	});

	it("无事件时返回空 turns", () => {
		const { turns, stats } = buildTrajectoryTree([]);
		expect(turns).toHaveLength(0);
		expect(stats.calls).toBe(0);
		expect(stats.turns).toBe(0);
	});
});

describe("轨迹时序字段(Overview 时间轴数据源)", () => {
	it("事件带数值时间戳 tsMs,树按 turn 展开 startMs/endMs", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:05.000Z", { text: "回答一" }),
			userEntry("2026-08-17T00:00:10.000Z", "第二问"),
			assistantEntry("2026-08-17T00:00:12.000Z", { text: "回答二" }),
		];
		const { turns } = buildTrajectoryTree(entries);
		const t1 = turns[0]!;
		const t2 = turns[1]!;
		expect(t1.startMs).toBe(Date.parse("2026-08-17T00:00:00.000Z"));
		expect(t1.endMs).toBe(Date.parse("2026-08-17T00:00:05.000Z"));
		expect(t2.startMs).toBe(Date.parse("2026-08-17T00:00:10.000Z"));
		expect(t2.endMs).toBe(Date.parse("2026-08-17T00:00:12.000Z"));
		// 无 roundDurations 时不虚构回合时长。
		expect(t1.roundDurationMs).toBeUndefined();
		// 事件自身的 tsMs 用于区间判定。
		expect(turns.flatMap(g => g.events).every(e => e.tsMs !== undefined)).toBe(true);
	});

	it("roundDurations(Map 形态)命中 assistant 锚后闭合回合:endMs = start + duration", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:08.000Z", { text: "回答一" }),
			userEntry("2026-08-17T00:00:20.000Z", "第二问"),
			assistantEntry("2026-08-17T00:00:28.000Z", { text: "回答二" }),
		];
		const anchor1 = Date.parse("2026-08-17T00:00:08.000Z");
		const anchor2 = Date.parse("2026-08-17T00:00:28.000Z");
		const roundDurations = new Map<number, number>([
			[anchor1, 8_000], // 回合1:0s 开始,8s 处结束(末事件恰在 8s)
			[anchor2, 8_000],
		]);
		const { turns } = buildTrajectoryTree(entries, roundDurations);
		const t1 = turns[0]!;
		const t2 = turns[1]!;
		expect(t1.roundDurationMs).toBe(8_000);
		expect(t1.endMs).toBe(t1.startMs! + t1.roundDurationMs!);
		expect(t2.roundDurationMs).toBe(8_000);
		expect(t2.endMs).toBe(t2.startMs! + t2.roundDurationMs!);
		// 未命中(如该轮还在跑)的 turn 不闭合。
		const { turns: live } = buildTrajectoryTree(entries, new Map([[anchor1, 8_000]]));
		expect(live[1]!.roundDurationMs).toBeUndefined();
	});

	it("turn 起点锚(startMs 键)直接命中,pre-anchor assistant 键回退仍可读", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:02.000Z", { text: "回答一" }),
		];
		const startMs = Date.parse("2026-08-17T00:00:00.000Z");
		const assistantMs = Date.parse("2026-08-17T00:00:02.000Z");
		// 当前锚:turn 起点(materialized-view agent_end 记录键)。
		expect(buildTrajectoryTree(entries, new Map([[startMs, 6_000]])).turns[0]!.roundDurationMs).toBe(6_000);
		// pre-anchor 快照:组内首条 assistant ts 键,回退命中。
		expect(buildTrajectoryTree(entries, new Map([[assistantMs, 7_000]])).turns[0]!.roundDurationMs).toBe(7_000);
	});

	it("被污染的时长(吞掉空闲的 200h)不得把 endMs 撑出组内最后事件", () => {
		// 实机回归:时长锚污染把 Overview 时间域撑到 200h+(时钟只报时分秒,
		// 读成同一天的两个时刻)。钳制:endMs 不超过组内最后事件时刻。
		const entries = [
			userEntry("2026-09-26T13:18:13.000Z", "提问"),
			assistantEntry("2026-09-26T13:18:20.000Z", { text: "回答" }),
		];
		const startMs = Date.parse("2026-09-26T13:18:13.000Z");
		const lastEventMs = Date.parse("2026-09-26T13:18:20.000Z");
		const { turns } = buildTrajectoryTree(entries, new Map([[startMs, 200 * 3600_000]]));
		expect(turns[0]!.roundDurationMs).toBe(200 * 3600_000);
		expect(turns[0]!.endMs).toBe(lastEventMs);
	});

	it("roundDurations 接受持久化 [ms, ms][] 形态", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:02.000Z", { text: "回答一" }),
		];
		const anchor = Date.parse("2026-08-17T00:00:02.000Z");
		const { turns } = buildTrajectoryTree(entries, [[anchor, 7_000]] as const);
		expect(turns[0]!.roundDurationMs).toBe(7_000);
	});

	it("isTrajectoryEventInRange:区间闭合判定,无 tsMs 的事件永不命中", () => {
		expect(isTrajectoryEventInRange({ tsMs: 1_000 } as never, 0, 2_000)).toBe(true);
		expect(isTrajectoryEventInRange({ tsMs: 1_000 } as never, 1_000, 1_000)).toBe(true);
		expect(isTrajectoryEventInRange({ tsMs: 1_000 } as never, 2_000, 3_000)).toBe(false);
		expect(isTrajectoryEventInRange({} as never, 0, 3_000)).toBe(false);
	});

	it("settled assistant 消息提取 usage/duration/ttft(检视器数据,与 transcript usage 行同源)", () => {
		const entries = [
			userEntry("2026-08-17T00:00:00.000Z", "第一问"),
			assistantEntry("2026-08-17T00:00:02.000Z", {
				text: "回答一",
				usage: { input: 1_234, output: 567, cacheRead: 890, cacheWrite: 45 },
				duration: 8_500,
				ttft: 320,
			}),
			assistantEntry("2026-08-17T00:00:05.000Z", { text: "回答二" }),
		];
		const { turns } = buildTrajectoryTree(entries);
		const settled = turns[0]!.events.find(e => e.kind === "assistant")!;
		expect(settled.usage).toEqual({
			input: 1_234,
			output: 567,
			cacheRead: 890,
			cacheWrite: 45,
			totalTokens: 1_801,
		});
		expect(settled.durationMs).toBe(8_500);
		expect(settled.ttftMs).toBe(320);
		// 未 settled 的 assistant 事件不带统计(undefined,不虚构)。
		const unsettled = turns[0]!.events.filter(e => e.kind === "assistant")[1]!;
		expect(unsettled.usage).toBeUndefined();
		expect(unsettled.durationMs).toBeUndefined();
		expect(unsettled.ttftMs).toBeUndefined();
	});
});

describe("history-window identity and complete entry topology", () => {
	const msg = (id: string, parentId: string | null, role: string, text: string, second: number): unknown => ({
		type: "message",
		id,
		parentId,
		timestamp: new Date(second * 1000).toISOString(),
		message: { role, content: [{ type: "text", text }] },
	});
	const advisor = (id: string, parentId: string, second: number): unknown => ({
		type: "custom_message",
		customType: "advisor",
		display: true,
		id,
		parentId,
		timestamp: new Date(second * 1000).toISOString(),
		details: { notes: [{ note: "keep the chain" }] },
	});

	it("keeps advisor-linked messages on the main chain without an active-path hint", () => {
		const entries = [
			msg("u1", null, "user", "one", 1),
			msg("a1", "u1", "assistant", "answer", 2),
			advisor("adv1", "a1", 3),
			msg("a2", "adv1", "assistant", "follow-up", 4),
			msg("u2", "a2", "user", "two", 5),
		];
		const { events } = buildTrajectory(entries);
		expect(events.filter(e => e.branch).map(e => e.entryId)).toEqual([]);
	});

	it("keeps event and turn identity stable when older history is prepended", () => {
		const tail = [msg("u2", "a1", "user", "two", 3), msg("a2", "u2", "assistant", "second", 4)];
		const older = [msg("u1", null, "user", "one", 1), msg("a1", "u1", "assistant", "first", 2)];
		const before = buildTrajectoryTree(tail).turns[0]!;
		const after = buildTrajectoryTree([...older, ...tail]).turns.find(g => g.events[0]?.entryId === "u2")!;
		expect(after.events.map(e => e.id)).toEqual(before.events.map(e => e.id));
		expect(after).toMatchObject({ id: "u2" });
	});

	it("records the real parent turn for branches below another branch", () => {
		const entries = [
			msg("u1", null, "user", "root", 1),
			msg("a1", "u1", "assistant", "root answer", 2),
			msg("u2", "a1", "user", "old branch", 3),
			msg("a2", "u2", "assistant", "old answer", 4),
			msg("u3", "a2", "user", "nested branch", 5),
		];
		const { events } = buildTrajectory(entries);
		expect(events.find(e => e.entryId === "u3")).toMatchObject({ parentTurnId: "u2" });
	});
});

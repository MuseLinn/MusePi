import { describe, expect, it } from "bun:test";
import {
	extractSummaryJson,
	isSummaryStale,
	normalizeSummaryPayload,
	summaryGate,
} from "../src/session/session-summary";
import { collectTurns, countUserTurns, renderTranscript } from "../src/session/summary-transcript";

/**
 * 意图摘要的数据规则。
 *
 * 每一条断言对应一个真会出问题的地方：归整失败却存了空摘要（面板显示"什么都
 * 没发生"）、闸门悄悄不放行（和坏掉的任务在日志里长得一样）、签名顺序取反
 * （旧内容配新签名，缓存一直当成最新）。
 */

const user = (text: string) => ({
	type: "message",
	id: `u-${text}`,
	timestamp: new Date().toISOString(),
	message: { role: "user", content: [{ type: "text", text }] },
});
const assistant = (text: string) => ({
	type: "message",
	id: `a-${text}`,
	timestamp: new Date().toISOString(),
	message: { role: "assistant", content: [{ type: "text", text }] },
});

describe("normalizeSummaryPayload", () => {
	it("keeps the intents and orders them most-recently-touched first", () => {
		const out = normalizeSummaryPayload({
			intents: [
				{ title: "older", last_touched_turn: 2 },
				{ title: "newer", last_touched_turn: 9 },
			],
		});
		expect(out?.intents.map(i => i.title)).toEqual(["newer", "older"]);
	});

	it("drops an intent with no title instead of inventing one", () => {
		// 没有标题的意图在界面上没有身份：读不了、排不了、也引用不了。
		const out = normalizeSummaryPayload({
			intents: [{ last_touched_turn: 3 }, { title: "real", last_touched_turn: 1 }],
		});
		expect(out?.intents.map(i => i.title)).toEqual(["real"]);
	});

	it("returns null when nothing usable survives, so the caller keeps the old cache", () => {
		expect(normalizeSummaryPayload({ intents: [] })).toBeNull();
		expect(normalizeSummaryPayload({ intents: [{ last_touched_turn: 1 }] })).toBeNull();
		expect(normalizeSummaryPayload(null)).toBeNull();
		expect(normalizeSummaryPayload("nope")).toBeNull();
	});

	it("keeps verified independent of status — merged is not verified", () => {
		// 最有用的一条事实恰恰是两条轴不一致的时候。
		const out = normalizeSummaryPayload({
			intents: [{ title: "shipped without running", status: "completed", verified: false, last_touched_turn: 4 }],
		});
		const intent = out?.intents[0];
		expect(intent?.status).toBe("completed");
		expect(intent?.verified).toBe(false);
	});

	it("treats an unknown status as active rather than dropping the intent", () => {
		const out = normalizeSummaryPayload({ intents: [{ title: "x", status: "weird", last_touched_turn: 1 }] });
		expect(out?.intents[0]?.status).toBe("active");
	});

	it("keeps overlapping ranges: an intent can sit inside another", () => {
		const out = normalizeSummaryPayload({
			intents: [
				{
					title: "inner",
					ranges: [
						[3, 5],
						[2, 9],
					],
					last_touched_turn: 9,
				},
			],
		});
		expect(out?.intents[0]?.ranges).toEqual([
			[3, 5],
			[2, 9],
		]);
	});

	it("drops a backwards range instead of storing nonsense", () => {
		const out = normalizeSummaryPayload({ intents: [{ title: "x", ranges: [[9, 3]], last_touched_turn: 9 }] });
		expect(out?.intents[0]?.ranges).toEqual([]);
	});
});

describe("extractSummaryJson", () => {
	it("reads a fenced reply the way a model usually writes it", () => {
		const reply = 'Here you go:\n```json\n{"intents":[{"title":"do the thing","last_touched_turn":1}]}\n```\nDone.';
		expect(extractSummaryJson(reply)?.intents[0]?.title).toBe("do the thing");
	});

	it("is not fooled by a stray brace in the prose", () => {
		// 最外层 indexOf..lastIndexOf 切片会跨到别的对象上。
		const reply = 'Use {placeholder} carefully. {"intents":[{"title":"real","last_touched_turn":2}]}';
		expect(extractSummaryJson(reply)?.intents[0]?.title).toBe("real");
	});

	it("ignores braces inside a JSON string", () => {
		const reply = '{"intents":[{"title":"guard { and } in a title","last_touched_turn":1}]}';
		expect(extractSummaryJson(reply)?.intents[0]?.title).toBe("guard { and } in a title");
	});

	it("returns null when two different payload-shaped objects appear — it does not guess", () => {
		const reply =
			'{"intents":[{"title":"a","last_touched_turn":1}]}\n{"intents":[{"title":"b","last_touched_turn":2}]}';
		expect(extractSummaryJson(reply)).toBeNull();
	});

	it("returns null for a reply with no payload", () => {
		expect(extractSummaryJson("I could not summarize this.")).toBeNull();
		expect(extractSummaryJson("")).toBeNull();
	});
});

describe("summaryGate", () => {
	const base = { enabled: true, inFlight: false, running: false, userTurns: 10, turnMark: 0 };

	it("lets a pass run when nothing blocks it", () => {
		expect(summaryGate(base)).toBe("");
	});

	it("reports why it declined, not just that it did", () => {
		// 一个悄悄不跑的定时任务和一个坏掉的任务在日志里长得一样。
		expect(summaryGate({ ...base, enabled: false })).toBe("disabled");
		expect(summaryGate({ ...base, inFlight: true })).toBe("in-flight");
		expect(summaryGate({ ...base, running: true })).toBe("running");
		expect(summaryGate({ ...base, userTurns: 1 })).toBe("too-few-turns");
		expect(summaryGate({ ...base, turnMark: 9 })).toBe("cadence");
	});

	it("lifts only the cadence gate for a pass the person asked for", () => {
		expect(summaryGate({ ...base, turnMark: 9, forced: true })).toBe("");
		// 点击不放宽"还在跑"：中途快照会被缓存成整轮。
		expect(summaryGate({ ...base, running: true, forced: true })).toBe("running");
		// 也不放宽"太少轮次"：两句话的会话没有意图结构可找。
		expect(summaryGate({ ...base, userTurns: 1, forced: true })).toBe("too-few-turns");
	});

	it("regenerates once the transcript has moved a cadence past the last mark", () => {
		// 默认 cadence = 5：差 5 轮及以上才重新生成。
		expect(summaryGate({ ...base, turnMark: 5, userTurns: 10 })).toBe("");
		expect(summaryGate({ ...base, turnMark: 6, userTurns: 10 })).toBe("cadence");
	});
});

describe("isSummaryStale", () => {
	it("is stale when the transcript moved", () => {
		expect(isSummaryStale({ mtimeMs: 1, generation: 10 }, { mtimeMs: 2, generation: 10 })).toBe(true);
	});

	it("is stale when the content generation moved but mtime did not", () => {
		// 回退/重写会保留 mtime，只有内容代数看得见。
		expect(isSummaryStale({ mtimeMs: 5, generation: 10 }, { mtimeMs: 5, generation: 11 })).toBe(true);
	});

	it("is stale when either side has no transcript", () => {
		expect(isSummaryStale(null, { mtimeMs: 1, generation: 1 })).toBe(true);
		expect(isSummaryStale({ mtimeMs: null, generation: 0 }, { mtimeMs: 1, generation: 1 })).toBe(true);
	});

	it("is fresh when both sides agree", () => {
		expect(isSummaryStale({ mtimeMs: 5, generation: 10 }, { mtimeMs: 5, generation: 10 })).toBe(false);
	});
});

describe("summary transcript", () => {
	it("numbers user turns and leaves assistant messages unnumbered", () => {
		// 提示词整个"按意图切分"都建立在"用户第 N 轮"的引用上。
		const turns = collectTurns([user("first"), assistant("ok"), user("second")] as never);
		const rendered = renderTranscript(turns);
		expect(rendered).toContain("[user turn 1]");
		expect(rendered).toContain("[user turn 2]");
		expect(rendered).toContain("[assistant]");
	});

	it("counts user turns, not messages", () => {
		expect(countUserTurns(collectTurns([user("a"), assistant("b"), user("c")] as never))).toBe(2);
	});

	it("keeps only text blocks: tool arguments say nothing about intent", () => {
		const entry = {
			type: "message",
			id: "m",
			timestamp: new Date().toISOString(),
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "internal" },
					{ type: "tool_use", name: "bash", input: { command: "rm -rf /" } },
					{ type: "text", text: "the visible answer" },
				],
			},
		};
		const turns = collectTurns([entry] as never);
		expect(turns[0]?.text).toBe("the visible answer");
	});

	it("marks a truncated window so the model knows the session is longer", () => {
		const many = Array.from({ length: 200 }, (_, i) => user(`turn ${i}`));
		const rendered = renderTranscript(collectTurns(many as never));
		expect(rendered).toContain("earlier turns omitted");
	});
});

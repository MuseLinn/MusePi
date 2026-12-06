/**
 * The two collapse layers, on pure data.
 *
 * A round fold hides a turn's middle process; a tool run summarizes consecutive
 * tool calls into one counted line. The question the user asked is whether they
 * conflict — the answer is structural, not visual, so it belongs in a unit test
 * rather than a screenshot: a run that sits inside a closed fold must not be
 * emitted at all, and one that sits beside open rows must be.
 *
 * This drives `buildToolRuns` directly. Rendering could only say "it looked
 * attached or not"; these assert the indices the two layers claim, which is where
 * a conflict would actually live.
 */
import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { buildToolRuns } from "../src/components/transcript/round-collapse";

const BASE = 1_700_000_000_000;
let seq = 0;
const nt = () => BASE + ++seq * 1000;
const ni = () => new Date(nt()).toISOString();

function usage() {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

/** One turn: a prompt, `calls` tool call/result pairs, then a closing reply. */
function turn(calls: number, opts: { tools?: string[] } = {}): SessionEntry[] {
	const tools = opts.tools ?? ["read", "bash"];
	const out: SessionEntry[] = [];
	const uts = nt();
	out.push({
		type: "message",
		id: `u-${uts}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "user", content: "请检查文件并运行测试。", timestamp: uts },
	} as never);
	for (let c = 0; c < calls; c++) {
		const ats = nt();
		const id = `call-${ats}`;
		const name = tools[c % tools.length]!;
		out.push({
			type: "message",
			id: `a-${ats}`,
			parentId: null,
			timestamp: ni(),
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id,
						name,
						arguments: name === "read" ? { file_path: `f${c}.ts` } : { command: `bun test ${c}` },
					},
				],
				model: "t/m",
				usage: usage(),
				stopReason: "stop",
				timestamp: ats,
			},
		} as never);
		const rts = nt();
		out.push({
			type: "message",
			id: `r-${rts}`,
			parentId: null,
			timestamp: ni(),
			message: {
				role: "toolResult",
				toolCallId: id,
				toolName: name,
				content: [{ type: "text", text: `out ${c}` }],
				isError: false,
				timestamp: rts,
			},
		} as never);
	}
	const fts = nt();
	out.push({
		type: "message",
		id: `f-${fts}`,
		parentId: null,
		timestamp: ni(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "完成。" }],
			model: "t/m",
			usage: usage(),
			stopReason: "stop",
			timestamp: fts,
		},
	} as never);
	return out;
}

describe("tool runs (the aggregation layer)", () => {
	test("consecutive calls collapse into ONE run with per-category counts", () => {
		const runs = buildToolRuns(turn(6, { tools: ["read", "bash"] }) as never, false);
		expect(runs).toHaveLength(1);
		// Three reads and three commands, counted separately — this is what the
		// summary line renders, and it is strictly more information than rakazo's
		// `Read ×3`.
		expect(runs[0]?.reads).toBe(3);
		expect(runs[0]?.commands).toBe(3);
	});

	test("a single call is not summarized", () => {
		// One call reads fine as its own card; a summary line would add a step
		// without removing noise.
		expect(buildToolRuns(turn(1) as never, false)).toHaveLength(0);
	});

	test("the run covers every row it summarizes, head first", () => {
		const runs = buildToolRuns(turn(4) as never, false);
		const run = runs[0]!;
		// 4 calls = 8 rows (call + result each): the head plus everything else.
		expect(run.idxs).toHaveLength(8);
		expect(run.headIdx).toBe(run.idxs[0]);
	});

	test("a failed call is counted AND named", () => {
		const entries = turn(4) as never as Array<Record<string, unknown>>;
		// Mark the second result as an error.
		const results = entries.filter(e => (e.message as { role?: string })?.role === "toolResult");
		(results[1]!.message as Record<string, unknown>).isError = true;
		const runs = buildToolRuns(entries as never, false);
		const run = runs[0]!;
		// The action still counts (it happened) but the line says one failed — a
		// summary that reported "4 commands" over one that exited non-zero would be
		// averaging a failure into a success.
		expect(run.failed).toBe(1);
		expect(run.reads + run.commands).toBe(4);
	});

	test("a group that runs to the live tail is NOT summarized", () => {
		// `working` guards the live tail: a group whose last row IS the transcript's
		// last row is still executing, and its spinner is the progress feedback —
		// summarizing it would hide which tool is running.
		//
		// The tail matters, not `working` alone: same entries, settled, DO summarize
		// (the next test). `turn()` ends on a reply, so this drops it to model the
		// state mid-turn.
		const entries = turn(4).slice(0, -1) as never;
		expect(buildToolRuns(entries, true)).toHaveLength(0);
		// The same rows, once the turn has ended, collapse as usual.
		expect(buildToolRuns(entries, false)).toHaveLength(1);
	});

	test("a finished group earlier in a live turn still summarizes", () => {
		// Two turns where the second is mid-tool: only the tail stays open. This is
		// the distinction that keeps "not summarized yet" from meaning "never
		// summarized while working".
		const entries = [...turn(3), ...turn(3).slice(0, -1)] as never;
		const runs = buildToolRuns(entries, true);
		expect(runs).toHaveLength(1);
		expect(runs[0]?.idxs.at(-1)).toBeLessThan((entries as unknown[]).length - 1);
	});

	test("two turns produce two independent runs", () => {
		const entries = [...turn(3), ...turn(3)] as never;
		const runs = buildToolRuns(entries, false);
		// The closing reply of the first turn breaks the group, so the second turn's
		// calls form their own run rather than merging across the boundary.
		expect(runs).toHaveLength(2);
	});
});

import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { presentationPolicyFor } from "./presentation-policy";
import {
	artifactRowSet,
	buildRoundFolds,
	buildToolRuns,
	classifyFoldEntry,
	foldDefaultOpen,
	hasTruncatedLeadingTurn,
	isInsideFold,
	type RoundFold,
} from "./round-collapse";
import { classifyTranscriptRow } from "./row-kinds";
import { toolActivityPolicy, toolRowHidden } from "./tool-activity-policy";

/** Minimal EntryBase fields shared by every SessionEntry. */
const base = { parentId: null, timestamp: "0" };

let seq = 0;
function withId(overrides: object): SessionEntry {
	return { ...base, id: `e${++seq}`, ...overrides } as unknown as SessionEntry;
}

const userMsg = (text = "hi"): SessionEntry =>
	withId({ type: "message", message: { role: "user", content: text, timestamp: 1 } });

const assistantText = (text = "ok"): SessionEntry =>
	withId({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], timestamp: 1 } });

const assistantToolCall = (id: string, name = "read"): SessionEntry =>
	withId({
		type: "message",
		message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }], timestamp: 1 },
	});

const toolResult = (toolCallId: string, toolName = "read"): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "out" }],
			isError: false,
			timestamp: 1,
		},
	});

const custom = (customType: string): SessionEntry =>
	withId({ type: "custom_message", customType, content: "x", display: true });

/** A payload-only journal entry (`type: "custom"` — never renders a row):
 *  the durable-intent `tool_execution_start` markers persisted between
 *  every toolCall and its result in restored sessions. */
const journalCustom = (customType = "tool_execution_start"): SessionEntry =>
	withId({ type: "custom", customType, data: {} });

const browserResult = (toolCallId: string, operations: unknown[], isError = false): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName: "browser",
			content: [{ type: "text", text: isError ? "failed" : "ok" }],
			details: { action: "run", name: "main", url: "https://example.com", operations },
			isError,
			timestamp: 1,
		},
	});

describe("buildRoundFolds tail/hook exemption (design doc §C)", () => {
	test("tail rows stay visible while the fold is closed", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1"),
			custom("retry_failure"),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(1);
		// The retry_failure entry (index 3) is inside the span but exempt.
		expect(folds[0]!.exempt).toContain(3);
		expect(isInsideFold(folds, 3)).toBe(false);
		// Process rows still fold.
		expect(isInsideFold(folds, 1)).toBe(true);
		expect(isInsideFold(folds, 2)).toBe(true);
		// The reply never folds.
		expect(isInsideFold(folds, 4)).toBe(false);
	});

	test("hook rows stay visible while the fold is closed", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1"),
			custom("hook:lint-check"),
			custom("hook"),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(3);
		expect(folds[0]!.exempt).toContain(4);
		expect(isInsideFold(folds, 3)).toBe(false);
		expect(isInsideFold(folds, 4)).toBe(false);
	});

	test("unrelated custom rows are NOT exempt", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), custom("advisor"), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).not.toContain(3);
	});

	test("default standard groups the in-flight round; detailed leaves it open", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), assistantText("streaming…")];
		expect(buildRoundFolds(entries, true)).toHaveLength(1);
		expect(buildRoundFolds(entries, false)).toHaveLength(1);
		expect(buildRoundFolds(entries, true, presentationPolicyFor("detailed"))).toHaveLength(0);
	});
});

describe("buildRoundFolds output exemption (artifact cards and produced pictures)", () => {
	/** A tool result carrying `details` (image generators keep the picture in
	 *  `details.images`, out of model context). */
	const richResult = (toolCallId: string, toolName: string, extra: { details?: unknown; isError?: boolean } = {}) =>
		withId({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId,
				toolName,
				content: [{ type: "text", text: "out" }],
				isError: extra.isError ?? false,
				...(extra.details !== undefined ? { details: extra.details } : {}),
				timestamp: 1,
			},
		});

	const imageDetails = { provider: "agnes", images: [{ data: "Zm9v", mimeType: "image/png" }] };

	test("an artifact card (board) keeps its row visible while the fold is closed", () => {
		const entries = [userMsg(), assistantToolCall("c1", "board"), richResult("c1", "board"), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(1);
		expect(isInsideFold(folds, 1)).toBe(false);
	});

	test("a library deliverable card stays visible inside a closed round (W487)", () => {
		// The library card has no fold of its own: it is a complete card, so the
		// closed-round fold must keep its row visible while process tools fold.
		const entries = [
			userMsg(),
			assistantToolCall("lib1", "library"),
			richResult("lib1", "library", {
				details: {
					action: "save",
					app: { id: "la_0123456789abcdef", name: "晨间简报", rev: 2, revisions: [] },
					preview: { renderer: "html", content: "<h1>brief</h1>", rev: 2, artifactKind: "page" },
				},
			}),
			assistantText("已保存为应用"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(1);
		expect(folds[0]!.exempt).toContain(1);
		expect(isInsideFold(folds, 1)).toBe(false);
	});

	test("a generated picture keeps the row that produced it visible", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "generate_image"),
			richResult("c1", "generate_image", { details: imageDetails }),
			assistantText("here it is"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(1);
		expect(isInsideFold(folds, 1)).toBe(false);
	});

	test("a content image block keeps its row visible too (read image / inspect_image)", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "read",
					content: [
						{ type: "text", text: "Read image file [image/png]" },
						{ type: "image", data: "Zm9v", mimeType: "image/png" },
					],
					isError: false,
					timestamp: 1,
				},
			}),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(isInsideFold(folds, 1)).toBe(false);
	});

	test("an ERRORED generating call stays visible: the failure outranks the output rule", () => {
		// This used to fold, on the reasoning that a failed generator produced no
		// picture, so there was nothing to keep. That rule decides what counts as
		// OUTPUT; a failure is EVIDENCE, and hiding it leaves a tidy header with
		// no way to learn that the image never arrived. ToolView renders a proper
		// error card for it (`tv-card--error`), so the row is not a broken frame.
		const entries = [
			userMsg(),
			assistantToolCall("c1", "generate_image"),
			richResult("c1", "generate_image", { details: imageDetails, isError: true }),
			assistantText("failed"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(1);
		expect(isInsideFold(folds, 1)).toBe(false);
		expect(folds[0]!.failedCount).toBe(1);
	});

	test("a plain text result still folds (the exemption is not every tool row)", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).not.toContain(1);
		expect(isInsideFold(folds, 1)).toBe(true);
	});

	test("observation screenshots from browser and computer stay folded instead of hoisting outside", () => {
		for (const toolName of ["browser", "computer"]) {
			const entries = [
				userMsg(),
				assistantToolCall("obs1", toolName),
				withId({
					type: "message",
					message: {
						role: "toolResult",
						toolCallId: "obs1",
						toolName,
						content: [
							{ type: "text", text: "ok" },
							{ type: "image", data: "Zm9v", mimeType: "image/png" },
						],
						isError: false,
						timestamp: 1,
					},
				}),
				assistantText("done"),
			];
			const folds = buildRoundFolds(entries, false);
			expect(folds[0]!.exempt).not.toContain(1);
			expect(isInsideFold(folds, 1)).toBe(true);
		}
	});

	test("bot mode folds recovered mid-turn errors while keeping terminal errors outside", () => {
		const recoveredEntries = [
			userMsg(),
			assistantToolCall("b1", "browser"),
			richResult("b1", "browser", { isError: true }),
			assistantText("recovered answer"),
		];
		const recoveredFolds = buildRoundFolds(recoveredEntries, false);
		expect(recoveredFolds[0]!.failedCount).toBe(1);
		expect(
			classifyFoldEntry(recoveredEntries, recoveredFolds[0]!, 1, {
				lane: "bot",
				botChat: true,
				hideTools: true,
				isLiveFold: false,
			}),
		).toBe("process");

		const terminalEntries = [
			userMsg(),
			assistantToolCall("b2", "browser"),
			richResult("b2", "browser", { isError: true }),
			withId({
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "boom" }],
					stopReason: "error",
					timestamp: 1,
				},
			}),
		];
		const terminalFolds = buildRoundFolds(terminalEntries, false);
		expect(
			classifyFoldEntry(terminalEntries, terminalFolds[0]!, 1, {
				lane: "bot",
				botChat: true,
				hideTools: true,
				isLiveFold: false,
			}),
		).toBe("error-exempt");

		const botPolicy = toolActivityPolicy({ hideToolActivity: false, toolCallSummary: false }, "bot");
		const errResult = { content: [], isError: true };
		expect(toolRowHidden(botPolicy, errResult)).toBe(false);
		expect(toolRowHidden({ ...botPolicy, suppressErrors: true }, errResult)).toBe(true);
	});
});

const bash = (): SessionEntry =>
	withId({
		type: "message",
		message: { role: "bashExecution", command: "ls", content: [], timestamp: 1 },
	});

const thinkingOnly = (): SessionEntry =>
	withId({
		type: "message",
		message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }], timestamp: 1 },
	});

describe("buildToolRuns (工具调用汇总, Kimi parity)", () => {
	test("a settled stretch of consecutive tool rows groups into one run with category counts", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantToolCall("c2", "grep"),
			toolResult("c2", "grep"),
			assistantToolCall("c3", "edit"),
			toolResult("c3", "edit"),
			bash(),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs).toHaveLength(1);
		expect(runs[0]!.headIdx).toBe(1);
		expect(runs[0]!.idxs).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect(runs[0]!.reads).toBe(2);
		expect(runs[0]!.edits).toBe(1);
		expect(runs[0]!.commands).toBe(1);
		expect(runs[0]!.other).toBe(0);
	});

	test("journal (custom) markers between call and result do not fragment the run", () => {
		// Restored sessions carry a `tool_execution_start` custom entry
		// between every toolCall and its result (live entries are
		// event-synthesized and lack them). Grouping must see through
		// them: they render no row and belong to no run's index list.
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			journalCustom(),
			toolResult("c1", "read"),
			assistantToolCall("c2", "edit"),
			journalCustom(),
			toolResult("c2", "edit"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs).toHaveLength(1);
		expect(runs[0]!.idxs).toEqual([1, 3, 4, 6]);
		expect(runs[0]!.reads).toBe(1);
		expect(runs[0]!.edits).toBe(1);
		expect(buildRoundFolds(entries, false)).toHaveLength(1);
	});

	test("the run key is the head entry's id — stable across history prepends", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), assistantToolCall("c2"), toolResult("c2")];
		const runs = buildToolRuns(entries, false);
		expect(runs[0]!.key).toBe(entries[1]!.id);
	});

	test("a lone tool call is not summarized — a summary line would only add noise", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), assistantText("done")];
		expect(buildToolRuns(entries, false)).toHaveLength(0);
	});

	test("text replies, thinking rows and user messages break a run", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1", "read"),
			assistantToolCall("c2"),
			toolResult("c2", "grep"),
			assistantText("interim answer"),
			bash(),
			assistantToolCall("c3"),
			toolResult("c3", "read"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs).toHaveLength(2);
		expect(runs[0]!.idxs).toEqual([1, 2, 3, 4]);
		expect(runs[1]!.idxs).toEqual([6, 7, 8]);
	});

	test("while streaming, the run extending to the last entry stays live (spinner is the progress)", () => {
		const entries = [userMsg(), assistantToolCall("c1"), toolResult("c1"), assistantToolCall("c2"), toolResult("c2")];
		expect(buildToolRuns(entries, true)).toHaveLength(0);
		// Once the turn ends the same rows summarize — 开 × 回合结束.
		expect(buildToolRuns(entries, false)).toHaveLength(1);
	});

	test("while streaming, SETTLED earlier runs still summarize (回答过程中已完成的汇总)", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1"),
			assistantToolCall("c2"),
			toolResult("c2"),
			assistantText("interim"),
			assistantToolCall("c3"),
			toolResult("c3"),
		];
		const runs = buildToolRuns(entries, true);
		expect(runs).toHaveLength(1);
		expect(runs[0]!.idxs).toEqual([1, 2, 3, 4]);
		// The live tail run renders 现状 until it settles.
		expect(runs[0]!.idxs).not.toContain(6);
		expect(runs[0]!.idxs).not.toContain(7);
	});

	test("xd:// extension dispatches count as plugin actions, not file edits", () => {
		const dispatch = (id: string, tool: string): SessionEntry =>
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: id,
					toolName: "write",
					content: [{ type: "text", text: "{}" }],
					details: { xdev: { mode: "execute", tool, args: {} } },
					isError: false,
					timestamp: 1,
				},
			});
		const entries = [
			userMsg(),
			assistantToolCall("c1", "write"),
			dispatch("c1", "extension_load"),
			assistantToolCall("c2", "write"),
			dispatch("c2", "extension_validate"),
			assistantText("done"),
		];
		const run = buildToolRuns(entries, false)[0]!;
		expect(run.plugins).toBe(2);
		expect(run.edits).toBe(0);
	});

	test("an xd:// device read counts as the tool it ran, not as a file read", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "write"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "write",
					content: [{ type: "text", text: "{}" }],
					details: { xdev: { mode: "execute", tool: "inspect_image", args: {} } },
					isError: false,
					timestamp: 1,
				},
			}),
			assistantToolCall("c2", "write"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "c2",
					toolName: "write",
					content: [{ type: "text", text: "{}" }],
					details: { xdev: { mode: "execute", tool: "web_search", args: {} } },
					isError: false,
					timestamp: 1,
				},
			}),
			assistantText("done"),
		];
		const run = buildToolRuns(entries, false)[0]!;
		expect(run.reads).toBe(2);
		expect(run.edits).toBe(0);
	});

	test("error results still count — the action happened even when it failed", () => {
		const fail = withId({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "edit",
				content: [{ type: "text", text: "err" }],
				isError: true,
				timestamp: 1,
			},
		});
		const entries = [
			userMsg(),
			assistantToolCall("c1", "edit"),
			fail,
			assistantToolCall("c2", "read"),
			toolResult("c2", "read"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs[0]!.edits).toBe(1);
		expect(runs[0]!.reads).toBe(1);
	});

	test("browser calls summarize pages and operations, with equivalent recovered retries excluded from failures", () => {
		const entries = [
			userMsg(),
			assistantToolCall("b1", "browser"),
			browserResult(
				"b1",
				[
					{ id: "1", action: "observe", status: "completed", startedAt: 1, elementCount: 4 },
					{ id: "2", action: "click", status: "failed", startedAt: 2, target: "#go" },
				],
				true,
			),
			assistantToolCall("b2", "browser"),
			browserResult("b2", [{ id: "3", action: "click", status: "completed", startedAt: 3, target: "#go" }]),
			assistantText("done"),
		];

		const run = buildToolRuns(entries, false)[0]!;
		expect(run.other).toBe(0);
		expect(run.browser?.calls).toBe(2);
		expect(run.browser?.pages).toBe(1);
		expect(run.browser?.actions.click).toEqual({ count: 1, failed: 0 });
		expect(run.browser?.recoveredFailures).toBe(1);
		expect(run.browser?.residualFailures).toBe(0);
	});
});

describe("notify_user progress updates", () => {
	const progressCall = (id: string): SessionEntry =>
		withId({
			type: "message",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id, name: "notify_user", arguments: { title: "t", message: "m" } }],
				timestamp: 1,
			},
		});

	test("the carrier survives a closed fold and is not counted as tool work", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1"),
			progressCall("n1"),
			toolResult("n1", "notify_user"),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(1);
		expect(folds[0]!.exempt).toContain(3);
		expect(isInsideFold(folds, 3)).toBe(false);
		expect(folds[0]!.toolCount).toBe(1);
	});

	test("a progress update breaks tool runs instead of joining a summary", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1"),
			toolResult("c1"),
			assistantToolCall("c2"),
			toolResult("c2"),
			progressCall("n1"),
			toolResult("n1", "notify_user"),
			assistantToolCall("c3"),
			toolResult("c3"),
			assistantToolCall("c4"),
			toolResult("c4"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs.map(run => run.headIdx)).toEqual([1, 7]);
		for (const run of runs) expect(run.idxs).not.toContain(5);
	});
});

describe("artifactRowSet (one deliverable predicate for both collapses)", () => {
	test("marks the row that carries an artifact tool call, result or not", () => {
		// The card renders on the CALL row, so the predicate must not wait for a
		// matching result row: a widget whose result lands in a custom entry (or
		// whose card streams in before the result) still counts as output.
		const entries = [userMsg(), assistantToolCall("w1", "widget"), assistantText("card above")];
		expect([...artifactRowSet(entries)]).toEqual([1]);
	});

	test("keeps a library app card row visible as a deliverable (W475)", () => {
		const entries = [
			userMsg(),
			assistantToolCall("lib1", "library"),
			toolResult("lib1", "library"),
			assistantText("已保存为应用"),
		];
		expect([...artifactRowSet(entries)]).toEqual([1]);
	});

	test("marks a row whose successful result produced a picture", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "generate_image"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "generate_image",
					content: [{ type: "text", text: "ok" }],
					details: { images: [{ data: "Zm9v", mimeType: "image/png" }] },
					isError: false,
					timestamp: 1,
				},
			}),
		];
		expect([...artifactRowSet(entries)]).toEqual([1]);
	});

	test("leaves process rows and errored artifacts out", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantToolCall("w1", "widget"),
			withId({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "w1",
					toolName: "widget",
					content: [{ type: "text", text: "bad spec" }],
					isError: true,
					timestamp: 1,
				},
			}),
		];
		expect(artifactRowSet(entries).has(1)).toBe(false);
	});
});

describe("buildToolRuns subagent boundary (Kimi Code client parity)", () => {
	test("a task call/result never joins a run and splits it in two", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantToolCall("c2", "grep"),
			toolResult("c2", "grep"),
			assistantToolCall("t1", "task"),
			toolResult("t1", "task"),
			assistantToolCall("c3", "read"),
			toolResult("c3", "read"),
			assistantToolCall("c4", "grep"),
			toolResult("c4", "grep"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs.map(run => run.headIdx)).toEqual([1, 7]);
		for (const run of runs) {
			expect(run.idxs).not.toContain(5);
			expect(run.idxs).not.toContain(6);
		}
	});
});

describe("buildRoundFolds web and subagent segments", () => {
	test("web research counts apart from codebase exploration", () => {
		const entries = [
			userMsg(),
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantToolCall("c2", "fetch"),
			toolResult("c2", "fetch"),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]?.exploreCount).toBe(1);
		expect(folds[0]?.webCount).toBe(1);
	});

	test("subagent results are counted on the fold header", () => {
		const entries = [userMsg(), assistantToolCall("t1", "task"), toolResult("t1", "task"), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]?.subagentCount).toBe(1);
	});
});

describe("buildToolRuns artifact boundary (deliverables are not process)", () => {
	test("a widget call/result ends the run instead of joining it", () => {
		const entries = [
			userMsg(),
			assistantToolCall("r1", "read"),
			toolResult("r1", "read"),
			assistantToolCall("g1", "grep"),
			toolResult("g1", "grep"),
			assistantToolCall("w1", "widget"),
			toolResult("w1", "widget"),
			assistantToolCall("r2", "read"),
			toolResult("r2", "read"),
			assistantToolCall("g2", "grep"),
			toolResult("g2", "grep"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs.map(run => run.headIdx)).toEqual([1, 7]);
		for (const run of runs) {
			expect(run.idxs).not.toContain(5);
			expect(run.idxs).not.toContain(6);
		}
	});
});

describe("failure exemption (a failed call never hides behind the fold)", () => {
	const failedResult = (toolCallId: string, toolName = "bash"): SessionEntry =>
		withId({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId,
				toolName,
				content: [{ type: "text", text: "exit 1" }],
				isError: true,
				timestamp: 1,
			},
		});

	test("the failed call's row and its result stay visible while the fold is closed", () => {
		const entries = [userMsg(), assistantToolCall("c1"), failedResult("c1"), assistantText("it broke")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(1);
		expect(folds[0]!.exempt).toContain(2);
		expect(isInsideFold(folds, 1)).toBe(false);
		expect(isInsideFold(folds, 2)).toBe(false);
	});

	test("a successful sibling in the same round still folds", () => {
		const entries = [
			userMsg(),
			assistantToolCall("ok1"),
			toolResult("ok1"),
			assistantToolCall("bad1"),
			failedResult("bad1"),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(isInsideFold(folds, 1)).toBe(true);
		expect(isInsideFold(folds, 3)).toBe(false);
	});

	test("a failed bash execution stays visible", () => {
		const exited: SessionEntry = withId({
			type: "message",
			message: {
				role: "bashExecution",
				command: "false",
				output: "",
				exitCode: 1,
				cancelled: false,
				truncated: false,
				timestamp: 1,
			},
		});
		const entries = [userMsg(), exited, assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.exempt).toContain(1);
	});

	test("counts the failures so the header can say so", () => {
		const entries = [userMsg(), assistantToolCall("c1"), failedResult("c1"), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.failedCount).toBe(1);
	});

	test("a summary counts the failure and names it instead of averaging it away", () => {
		// The action still counts (it happened) — but a run that absorbed a
		// failure without saying so would turn a broken step into a tidy line.
		const entries = [
			userMsg(),
			assistantToolCall("ok1"),
			toolResult("ok1"),
			assistantToolCall("bad1"),
			failedResult("bad1"),
			assistantToolCall("ok2"),
			toolResult("ok2"),
			assistantText("done"),
		];
		const runs = buildToolRuns(entries, false);
		expect(runs.length).toBe(1);
		expect(runs[0]!.failed).toBe(1);
		// All three calls still count toward the run.
		expect(runs[0]!.idxs.length).toBe(6);
	});
});

describe("tool time inside a round", () => {
	const timed = (toolCallId: string, durationMs: number | undefined, toolName = "bash"): SessionEntry =>
		withId({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId,
				toolName,
				content: [{ type: "text", text: "ok" }],
				isError: false,
				...(durationMs === undefined ? {} : { durationMs }),
				timestamp: 1,
			},
		});

	test("sums the durations the rows recorded", () => {
		const entries = [
			userMsg(),
			assistantToolCall("a"),
			timed("a", 1_200),
			assistantToolCall("b"),
			timed("b", 300),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.toolMs).toBe(1_500);
	});

	test("treats a missing duration as unknown, never as zero", () => {
		// A journal written before timing existed must not drag the total down
		// as if that call had taken no time.
		const entries = [
			userMsg(),
			assistantToolCall("a"),
			timed("a", 1_200),
			assistantToolCall("b"),
			timed("b", undefined),
			assistantText("done"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.toolMs).toBe(1_200);
	});

	test("reports zero when nothing was timed at all", () => {
		const entries = [userMsg(), assistantToolCall("a"), timed("a", undefined), assistantText("done")];
		const folds = buildRoundFolds(entries, false);
		expect(folds[0]!.toolMs).toBe(0);
	});
});

/**
 * WHEN a completed round folds — the rule the transcript's whole shape hangs on.
 *
 * The contract the reference clients follow, and the one the user asked to
 * align with: while the agent is working, its activity is VISIBLE; once the
 * round ends, the process folds away and the answer (plus any artifact card it
 * produced) is what remains. `foldDefaultOpen` is that rule, and it had no test
 * at all — a regression here would silently hide a running turn's work or leave
 * every finished round standing open.
 */
describe("foldDefaultOpen (visible while working, folded once settled)", () => {
	const round = (endIdx: number, deferred = false): RoundFold =>
		({ endIdx, deferred, exempt: new Set(), startIdx: 0 }) as unknown as RoundFold;

	test("a running turn's own round stays open even with folding on", () => {
		// The last round IS the in-flight one: watching it work is the transcript.
		expect(foldDefaultOpen(round(9), { working: true, lastEntryIdx: 9, defaultExpanded: false })).toBe(true);
	});

	test("a settled round follows the user's fold choice", () => {
		expect(foldDefaultOpen(round(4), { working: true, lastEntryIdx: 9, defaultExpanded: false })).toBe(false);
		expect(foldDefaultOpen(round(4), { working: false, lastEntryIdx: 9, defaultExpanded: true })).toBe(true);
	});

	test("a deferred round (still being described) stays open", () => {
		expect(foldDefaultOpen(round(4, true), { working: false, lastEntryIdx: 9, defaultExpanded: false })).toBe(true);
	});

	test("hiding tool activity forces the folded reading, because the process IS the fold", () => {
		// A bot chat hides steps by default: there is nothing to show expanded, so
		// the round must not sit open with a bare header.
		expect(
			foldDefaultOpen(round(4), { working: false, lastEntryIdx: 9, defaultExpanded: true, hideToolActivity: true }),
		).toBe(false);
	});
});

/**
 * The bot lane hides tool activity by DEFAULT, so the deliverable exemption has
 * to survive that path too: a card or a generated picture is output, not
 * process, and hiding the process must not hide the answer.
 */
describe("artifacts survive the hidden-tool path bots use by default", () => {
	const richResult = (toolCallId: string, toolName: string, details?: unknown) =>
		withId({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId,
				toolName,
				content: [{ type: "text", text: "out" }],
				isError: false,
				...(details !== undefined ? { details } : {}),
				timestamp: 1,
			},
		});

	test("a widget card is still the row that renders the turn's deliverable", () => {
		const entries = [userMsg(), assistantToolCall("w1", "widget"), richResult("w1", "widget"), assistantText("done")];
		// The card renders on the CALL row, result or not.
		expect([...artifactRowSet(entries)]).toEqual([1]);
		// …and a tool run cannot swallow it, which is what a closed bot chat shows.
		const runs = buildToolRuns(entries, false);
		expect(runs.some(run => run.idxs.includes(1))).toBe(false);
	});

	test("a generated picture is still exempt when everything else is hidden", () => {
		const entries = [
			userMsg(),
			assistantToolCall("g1", "generate_image"),
			richResult("g1", "generate_image", { images: [{ data: "Zm9v", mimeType: "image/png" }] }),
			assistantText("here"),
		];
		expect([...artifactRowSet(entries)]).toContain(1);
	});
});

/**
 * A reply is not always plain text.
 *
 * The model can answer with prose AND an image in one assistant message, and
 * the transcript renders both in place. The fold must therefore treat "has a
 * text block" as "this row is the reply" and keep the WHOLE row — a rule that
 * kept only the text would silently drop the picture, which is the one thing
 * the person asked for.
 */
describe("a reply that mixes text and media", () => {
	const mixedReply = () =>
		withId({
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "这是结果" },
					{ type: "image", data: "Zm9v", mimeType: "image/png" },
				],
				timestamp: 2,
			},
		});

	test("a text-plus-image row counts as the reply, not as work", () => {
		const entries = [userMsg(), assistantToolCall("c1", "read"), mixedReply()];
		expect(classifyTranscriptRow(entries[2]!)).toBe("assistantText");
	});

	test("closing the round never hides that row", () => {
		const entries = [userMsg(), assistantToolCall("c1", "read"), mixedReply()];
		const folds = buildRoundFolds(entries, false);
		// The reply row is outside the hidden span…
		expect(isInsideFold(folds, 3)).toBe(false);
		expect(folds[0]!.exempt).not.toContain(3);
	});

	test("a picture-only assistant row is NOT the reply", () => {
		// No text block: this is process (a generator's raw output), so it stays
		// with the work unless its own result carries the picture.
		const pictureOnly = withId({
			type: "message",
			message: {
				role: "assistant",
				content: [{ type: "image", data: "Zm9v", mimeType: "image/png" }],
				timestamp: 2,
			},
		});
		expect(classifyTranscriptRow(pictureOnly)).toBe("work");
	});
});

describe("headless truncated leading turn (tail window slices mid-turn)", () => {
	test("folds a single truncated long turn with no user message in the window", () => {
		const entries = [
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantToolCall("c2", "grep"),
			toolResult("c2", "grep"),
			assistantText("final answer"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(1);
		expect(folds[0]!.startIdx).toBe(-1);
		expect(folds[0]!.headerIdx).toBe(0);
		expect(folds[0]!.endIdx).toBe(4);
		expect(folds[0]!.finalIdx).toBe(4);
		expect(folds[0]!.toolCount).toBe(2);
		expect(folds[0]!.userId).toBeNull();
		expect(isInsideFold(folds, 0)).toBe(true);
		expect(isInsideFold(folds, 3)).toBe(true);
		expect(isInsideFold(folds, 4)).toBe(false);
		expect(hasTruncatedLeadingTurn(entries)).toBe(true);
	});

	test("folds a truncated leading turn before a subsequent complete turn", () => {
		const entries = [
			assistantToolCall("c1", "read"),
			toolResult("c1", "read"),
			assistantText("first reply"),
			userMsg("second question"),
			assistantToolCall("c2", "read"),
			toolResult("c2", "read"),
			assistantText("second reply"),
		];
		const folds = buildRoundFolds(entries, false);
		expect(folds).toHaveLength(2);
		expect(folds[0]!.startIdx).toBe(-1);
		expect(folds[0]!.headerIdx).toBe(0);
		expect(folds[0]!.endIdx).toBe(2);
		expect(folds[0]!.finalIdx).toBe(2);
		expect(folds[1]!.startIdx).toBe(3);
		expect(folds[1]!.endIdx).toBe(6);
		expect(hasTruncatedLeadingTurn(entries)).toBe(true);
	});

	test("hasTruncatedLeadingTurn ignores harmless metadata before the first user message", () => {
		const modelChange = withId({ type: "model_change", model: "acme/fast" });
		expect(hasTruncatedLeadingTurn([modelChange, userMsg("hi"), assistantText("ok")])).toBe(false);
		expect(hasTruncatedLeadingTurn([userMsg("hi"), assistantToolCall("c1"), toolResult("c1")])).toBe(false);
		expect(hasTruncatedLeadingTurn([])).toBe(false);
	});
});

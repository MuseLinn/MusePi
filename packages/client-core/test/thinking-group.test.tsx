import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Transcript } from "../src/components/transcript/Transcript";
import { ThinkingGroup } from "../src/components/transcript/transcript-content";
import { t } from "../src/i18n/index.js";

function usage() {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function user(id: string): never {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-01-01T00:00:01Z",
		message: { role: "user", content: "do the work", timestamp: 1 },
	} as never;
}

function assistant(
	id: string,
	blocks: Array<Record<string, unknown>>,
	timestamp: number,
	duration?: number,
	stopReason: "stop" | "toolUse" = "toolUse",
): never {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(timestamp).toISOString(),
		message: {
			role: "assistant",
			content: blocks,
			model: "test/model",
			usage: usage(),
			stopReason,
			timestamp,
			...(duration !== undefined ? { duration } : {}),
		},
	} as never;
}

function toolResult(id: string, callId: string, isError = false): never {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-01-01T00:00:02Z",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName: "bash",
			content: [{ type: "text", text: isError ? "failed" : "ok" }],
			isError,
			timestamp: 2,
		},
	} as never;
}

function render(entries: unknown[], working = false): string {
	return renderToStaticMarkup(
		<Transcript
			entries={entries as never}
			branchEntries={entries as never}
			stream={null}
			streamDone={!working}
			activeTools={new Map()}
			working={working}
			sessionKey="w466-thinking-group"
			lane="bot"
			botChat
			hideBotToolActivity={false}
			onOpenTrace={() => {}}
			defaultRoundFoldExpanded
		/>,
	);
}

const threeThoughts = [
	user("u1"),
	assistant(
		"a1",
		[
			{ type: "thinking", thinking: "first thought" },
			{ type: "toolCall", id: "c1", name: "bash", arguments: {} },
		],
		2_000,
		5_500,
	),
	toolResult("r1", "c1"),
	assistant(
		"a2",
		[
			{ type: "thinking", thinking: "second thought" },
			{ type: "toolCall", id: "c2", name: "read", arguments: {} },
		],
		3_000,
		8_700,
	),
	toolResult("r2", "c2", true),
	assistant(
		"a3",
		[
			{ type: "thinking", thinking: "third thought" },
			{ type: "text", text: "done" },
		],
		4_000,
		4_000,
		"stop",
	),
];

describe("ThinkingGroup (W466)", () => {
	it("summarizes count and total duration with a compact expandable fold", () => {
		const html = renderToStaticMarkup(
			<ThinkingGroup
				group={{
					id: "g1",
					count: 3,
					totalMs: 18_200,
					items: [
						{ key: "a", text: "one", durationMs: 5_500 },
						{ key: "b", text: "two", durationMs: 8_700 },
						{ key: "c", text: "three", durationMs: 4_000 },
					],
				}}
			/>,
		);
		expect(html).toContain("data-thinking-group");
		expect(html).toContain('data-count="3"');
		expect(html).toContain('data-open="false"');
		expect(html).toContain('aria-expanded="false"');
		expect(html).toMatch(/×3/);
		expect(html).toMatch(/18\.2s/);
		expect(html).toContain("tr-think-group-label");
		// Collapsed by default: FoldRegion keeps the body unmounted until open.
		expect(html).toContain("fold-region");
		expect(html).not.toContain("tr-think-group-item");
	});

	it("marks an in-progress group in words as well as keeping the count", () => {
		const html = renderToStaticMarkup(
			<ThinkingGroup
				group={{
					id: "g2",
					count: 2,
					totalMs: 5_500,
					inProgress: true,
					items: [
						{ key: "a", text: "settled", durationMs: 5_500 },
						{ key: "b", text: "still going", streaming: true },
					],
				}}
			/>,
		);
		expect(html).toContain(t("transcript.thinkingInProgress"));
		expect(html).toContain('data-open="false"');
		// Same label shape as the settled group; the group exposes how many
		// thoughts are in flight via data-count and the in-progress word.
		expect(html).toContain('data-count="2"');
	});
});

describe("Transcript thinking grouping (W466)", () => {
	it("collapses several rounds' reasoning into one group and hides per-message thought rows", () => {
		const html = render(threeThoughts);
		expect(html.match(/data-thinking-group/g)?.length).toBe(1);
		expect(html).toMatch(/×(3)/);
		expect(html).toMatch(/思考过程|Thinking/);
		// Group header is the only thinking head; each original message's own
		// ThinkingBlock was suppressed.
		expect(html.match(/class="tr-think-head[ "]/g)?.length).toBe(1);
		// The activity summary row and the real answer remain untouched.
		expect(html).toContain("tr-round-fold");
		expect(html).toContain("tr-round-fold-failed");
		expect(html).toContain("done");
	});

	it("keeps a single reasoning row in its original ThinkingBlock form (no group)", () => {
		const single = [
			user("u1"),
			assistant(
				"a1",
				[
					{ type: "thinking", thinking: "only one" },
					{ type: "toolCall", id: "c1", name: "bash", arguments: {} },
				],
				2_000,
				5_500,
			),
			toolResult("r1", "c1"),
			assistant("a2", [{ type: "text", text: "done" }], 3_000, 1_000, "stop"),
		];
		const html = render(single);
		expect(html).not.toContain("data-thinking-group");
		expect(html.match(/class="tr-think-head[ "]/g)?.length).toBe(1);
		expect(html).toContain("tr-think-label");
	});

	it("uses the same grouped shape while streaming and marks it in progress", () => {
		const running = threeThoughts.slice(0, 4);
		running.push(assistant("a3", [{ type: "thinking", thinking: "still reasoning", streaming: true }], 4_000, 1_500));
		const html = render(running, true);
		expect(html.match(/data-thinking-group/g)?.length).toBe(1);
		expect(html).toMatch(/×3/);
		expect(html).toContain(t("transcript.thinkingInProgress"));
		// Same compact closed shape while streaming as when settled; the label
		// carries the in-progress state and the count.
		expect(html).toContain('data-open="false"');
	});

	it("separates thinking groups per user turn", () => {
		const twoTurns = [
			...threeThoughts,
			user("u2"),
			assistant(
				"b1",
				[
					{ type: "thinking", thinking: "turn2 one" },
					{ type: "toolCall", id: "d1", name: "bash", arguments: {} },
				],
				5_000,
				1_000,
			),
			toolResult("d2", "d1"),
			assistant(
				"b2",
				[
					{ type: "thinking", thinking: "turn2 two" },
					{ type: "text", text: "second done" },
				],
				6_000,
				2_000,
				"stop",
			),
		];
		const html = render(twoTurns);
		expect(html.match(/data-thinking-group/g)?.length).toBe(2);
	});
});

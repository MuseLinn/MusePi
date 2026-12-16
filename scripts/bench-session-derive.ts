/**
 * Cold derivation bench for session switching (#W382 step 2, baseline
 * snapshot #W406): times the transcript derivation faces over synthetic
 * journals. Standalone script (not run in CI):
 * `bun scripts/bench-session-derive.ts`.
 * Warmup run discarded; medians of 7 reported per size.
 */

import type { SessionEntry } from "@musepi/pi-wire";
import { deriveTurnsUncached } from "../packages/client-core/src/components/transcript/turn-derive";
import { collectTurnReviews } from "../packages/client-core/src/components/transcript/turn-files";

function buildEntries(turns: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	let seq = 0;
	const id = () => `e${++seq}`;
	for (let t = 0; t < turns; t++) {
		out.push({
			type: "message",
			id: id(),
			parentId: null,
			timestamp: `2026-01-01T00:${String(t % 60).padStart(2, "0")}:00.000Z`,
			message: { role: "user", timestamp: t * 1000, content: `question ${t} with some prose to render` },
		} as unknown as SessionEntry);
		out.push({
			type: "message",
			id: id(),
			parentId: null,
			timestamp: `2026-01-01T00:${String(t % 60).padStart(2, "0")}:01.000Z`,
			message: {
				role: "assistant",
				timestamp: t * 1000 + 1,
				content: [
					{ type: "text", text: `answer ${t} ` + "prose ".repeat(30) },
					{ type: "toolCall", id: `c${t}`, name: "edit", arguments: { content: `[src/f${t}.ts]` } },
				],
			},
		} as unknown as SessionEntry);
		out.push({
			type: "message",
			id: id(),
			parentId: null,
			timestamp: `2026-01-01T00:${String(t % 60).padStart(2, "0")}:02.000Z`,
			message: {
				role: "toolResult",
				toolCallId: `c${t}`,
				toolName: "edit",
				content: [{ type: "text", text: "ok" }],
				details: { path: `src/f${t}.ts`, diff: "@@ -1 +1 @@\n-a\n+b\n" },
				isError: false,
				timestamp: t * 1000 + 2,
			},
		} as unknown as SessionEntry);
	}
	return out;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

for (const turns of [500, 2000, 2667]) {
	const entries = buildEntries(turns);
	deriveTurnsUncached(entries, false);
	collectTurnReviews(entries);
	const deriveRuns: number[] = [];
	const reviewRuns: number[] = [];
	for (let i = 0; i < 7; i++) {
		let t0 = performance.now();
		deriveTurnsUncached(entries, false);
		deriveRuns.push(performance.now() - t0);
		t0 = performance.now();
		collectTurnReviews(entries);
		reviewRuns.push(performance.now() - t0);
	}
	console.log(
		`entries=${entries.length} deriveTurnsUncached median=${median(deriveRuns).toFixed(2)}ms runs=[${deriveRuns.map(v => v.toFixed(1)).join(",")}] collectTurnReviews median=${median(reviewRuns).toFixed(2)}ms runs=[${reviewRuns.map(v => v.toFixed(1)).join(",")}]`,
	);
}

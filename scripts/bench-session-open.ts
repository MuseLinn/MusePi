/**
 * Daemon session-open bench (#W417 tail): the GUI open path is
 * session.resume -> host.snapshot({ tailEntries: 200 }) -> ViewStore
 * .loadTail, which string-scans the persisted snapshot blob and parses
 * only the retained tail. Compares that against the whole-blob fallback
 * (ViewStore.load) at synthetic journal sizes. Standalone script (not run
 * in CI): `bun scripts/bench-session-open.ts`. Warmup discarded; medians
 * of 7 reported per size. DB lives in the OS temp dir, never the agent dir.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ViewStore } from "../packages/coding-agent/src/daemon/view-store";

function entry(i: number): unknown {
	const role = i % 2 === 0 ? "user" : "assistant";
	return {
		type: "message",
		id: `e${i}`,
		parentId: i === 0 ? null : `e${i - 1}`,
		timestamp: `2026-12-11T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
		message: {
			role,
			content: role === "user" ? `question ${i} with some prose` : `answer ${i} ` + "prose ".repeat(30),
			...(role === "assistant" ? { timestamp: i } : {}),
		},
	};
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

function bench(label: string, fn: () => unknown): void {
	fn(); // warmup
	const runs: number[] = [];
	for (let i = 0; i < 7; i++) {
		const t0 = performance.now();
		fn();
		runs.push(performance.now() - t0);
	}
	console.log(`${label} median=${median(runs).toFixed(2)}ms runs=[${runs.map(r => r.toFixed(1)).join(",")}]`);
}

function heavyEntry(i: number): unknown {
	const base = entry(i) as { message: Record<string, unknown> };
	if ((base.message.role as string) === "assistant") {
		base.message.content = [
			{ type: "text", text: `answer ${i} ` + "prose ".repeat(30) },
			{ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command: "build" } },
		];
		base.message.details = { output: 'log line with [brackets] and "quotes"\n'.repeat(40) };
	}
	return base;
}

for (const turns of [2667, 14000]) {
	const entries = Array.from({ length: turns * 3 }, (_, i) => entry(i));
	const dbPath = join(mkdtempSync(join(tmpdir(), "bench-session-open-")), "views.db");
	const store = new ViewStore(dbPath);
	store.upsert(
		"s1",
		{
			header: { type: "session", id: "s1", timestamp: "2026-12-11T00:00:00.000Z", cwd: "/w" },
			entries,
			state: { cwd: "/w", isStreaming: false },
			agents: [],
			cursor: entries.length,
		} as never,
		null,
		{ force: true },
	);
	console.log(`entries=${entries.length}`);
	bench("  loadTail(200) [GUI open]", () => store.loadTail("s1", 200));
	bench("  load() whole blob [fallback]", () => store.load("s1"));
}

{
	const entries = Array.from({ length: 8001 }, (_, i) => heavyEntry(i));
	const dbPath = join(mkdtempSync(join(tmpdir(), "bench-session-open-heavy-")), "views.db");
	const store = new ViewStore(dbPath);
	store.upsert(
		"s1",
		{
			header: { type: "session", id: "s1", timestamp: "2026-12-11T00:00:00.000Z", cwd: "/w" },
			entries,
			state: { cwd: "/w", isStreaming: false },
			agents: [],
			cursor: entries.length,
		} as never,
		null,
		{ force: true },
	);
	console.log(`heavy entries=${entries.length} blobMB=${(JSON.stringify(entries).length / 1e6).toFixed(1)}`);
	bench("  loadTail(200) [GUI open]", () => store.loadTail("s1", 200));
	bench("  load() whole blob [fallback]", () => store.load("s1"));
}

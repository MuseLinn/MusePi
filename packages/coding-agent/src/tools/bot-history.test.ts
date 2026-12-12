import { describe, expect, it } from "bun:test";
import { type BotHistoryDeps, type BotHistoryMessage, createBotHistoryTool } from "./bot-history";

const hit = (seq: number, role: string, content: string, timestamp: number): BotHistoryMessage => ({
	seq,
	role,
	content,
	timestamp,
});

function fakeDeps(): BotHistoryDeps {
	const bySession: Record<string, BotHistoryMessage[]> = {
		s1: [
			hit(1, "user", "deploy on friday was risky", 1000),
			hit(2, "assistant", "agreed, friday deploys stay banned", 2000),
		],
		s2: [hit(1, "user", "resume the deploy topic", 3000)],
	};
	return {
		parts: () => [
			{ index: 1, sessionId: "s1", current: false },
			{ index: 2, sessionId: "s2", current: true },
		],
		search: (sessionId, query, limit) =>
			(bySession[sessionId] ?? []).filter(h => h.content.includes(query)).slice(0, limit),
		browse: (sessionId, limit, tail) => {
			const rows = [...(bySession[sessionId] ?? [])];
			return tail ? rows.slice(-limit) : rows.slice(0, limit);
		},
	};
}

async function run(deps: BotHistoryDeps, params: Record<string, unknown>) {
	const tool = createBotHistoryTool(deps);
	const result = await tool.execute("call-1", params as never, undefined, {} as never);
	const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
	return JSON.parse(text) as Record<string, unknown>;
}

describe("bot_history tool", () => {
	it("searches across parts, newest first, labeled by part", async () => {
		const out = await run(fakeDeps(), { query: "deploy" });
		expect(out.ok).toBe(true);
		expect(out.mode).toBe("search");
		const hits = out.hits as Array<{ part: number; current: boolean; content: string }>;
		expect(hits.map(h => h.part)).toEqual([2, 1, 1]);
		expect(hits[0]?.current).toBe(true);
		expect(hits[1]?.content).toContain("friday deploys stay banned");
		expect(hits[2]?.content).toContain("deploy on friday was risky");
	});

	it("browses the current part by default, newest-tail first in reading order", async () => {
		const out = await run(fakeDeps(), {});
		expect(out.mode).toBe("browse");
		expect((out.browsing as { part: number }).part).toBe(2);
		const rows = out.rows as Array<{ content: string }>;
		expect(rows.map(r => r.content)).toEqual(["resume the deploy topic"]);
	});

	it("browses an archived part by number and refuses unknown parts", async () => {
		const out = await run(fakeDeps(), { part: 1 });
		expect((out.browsing as { part: number }).part).toBe(1);
		const bad = await run(fakeDeps(), { part: 9 });
		expect(bad.ok).toBe(false);
		expect(String(bad.error)).toContain("parts 1..2");
	});

	it("reports no parts yet instead of failing", async () => {
		const deps: BotHistoryDeps = { parts: () => [], search: () => [], browse: () => [] };
		const out = await run(deps, { query: "anything" });
		expect(out.ok).toBe(false);
	});
});

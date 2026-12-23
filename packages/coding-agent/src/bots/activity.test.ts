import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActivitySessionEntry, aggregateBotActivity } from "./activity";
import { finishHelper, reserveHelper, stopBotHelper } from "./helpers/store";
import { writeBot } from "./store";
import { createBotWork, updateBotWork } from "./work";

let agentDir = "";

beforeAll(() => {
	agentDir = join(tmpdir(), `musepi-bot-activity-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(agentDir, { recursive: true });
	writeBot({ id: "hagen", name: "Hagen", currentSessionId: "sess-cur", parts: ["sess-old"] }, agentDir);
	writeBot({ id: "ling", name: "缪灵" }, agentDir);
});

afterAll(() => {
	rmSync(agentDir, { recursive: true, force: true });
});

describe("aggregateBotActivity", () => {
	it("aggregates all 5 sources, separates running from history, deduplicates, filters, and paginates", () => {
		const base = 1_766_000_000_000;

		// 1. Helpers (1 running, 1 stopped)
		const hRun = reserveHelper(
			{ callId: "c1", name: "Docs Scout", task: "Check release notes", botId: "hagen", parentSessionId: "sess-cur" },
			agentDir,
			base + 5000,
		);
		expect(hRun.ok).toBe(true);
		const hDone = reserveHelper(
			{ callId: "c2", name: "Bench Helper", task: "Run timing probe", botId: "hagen", parentSessionId: "sess-cur" },
			agentDir,
			base + 1000,
		);
		if (hDone.ok) finishHelper(hDone.record.id, "completed", "Median 42ms", agentDir, base + 2000);
		const hStop = reserveHelper(
			{ callId: "c3", name: "Cancel Helper", task: "Long scrape", botId: "hagen", parentSessionId: "sess-cur" },
			agentDir,
			base + 1200,
		);
		if (hStop.ok) stopBotHelper(hStop.record.id, agentDir, base + 1500);

		// 2. Works (1 done, 1 cancelled)
		const w1 = createBotWork({ fromBotId: "hagen", toBotId: "ling", task: "Draft summary" }, agentDir, base + 3000);
		updateBotWork(w1.id, { status: "done", reply: "Draft ready" }, agentDir, base + 3500);
		const w2 = createBotWork({ fromBotId: "ling", toBotId: "hagen", task: "Old check" }, agentDir, base + 500);
		updateBotWork(w2.id, { status: "cancelled" }, agentDir, base + 600);

		// 3. Routines
		const routines = [
			{
				id: "cron-1",
				name: "Daily Digest",
				enabled: true,
				triggers: [],
				prompt: "Summarize PRs",
				cwd: "/tmp",
				botId: "hagen",
				state: { createdAt: base },
			},
		] as const;
		const routineRuns = [
			{
				id: "run-1",
				taskId: "cron-1",
				startedAt: base + 4000,
				finishedAt: base + 4200,
				status: "success" as const,
				summary: "3 PRs merged today",
			},
		];

		// 4 & 5. Turns + outbound channel receipt across current + rolled part
		const sessionEntries: Record<string, ActivitySessionEntry[]> = {
			"sess-cur": [
				{
					id: "u1",
					type: "message",
					message: { role: "user", content: "Send release email", timestamp: base + 4500 },
				},
				{
					id: "a1",
					type: "message",
					message: {
						role: "assistant",
						content: [
							{
								type: "toolCall",
								id: "tc-mail",
								name: "mail_send",
								arguments: { subject: "v0.8.5 Launch", to: "team@example.com" },
							},
							{ type: "text", text: "Email sent to team@example.com." },
						],
						stopReason: "stop",
						timestamp: base + 4800,
					},
				},
				{
					id: "tr-mail",
					type: "message",
					message: {
						role: "toolResult",
						toolCallId: "tc-mail",
						toolName: "mail_send",
						content: [{ type: "text", text: "Queued message id=msg-42" }],
						isError: false,
						timestamp: base + 4700,
						durationMs: 180,
					},
				},
			],
			"sess-old": [
				{
					id: "u-old",
					type: "message",
					message: { role: "user", content: "Previous part question", timestamp: base + 100 },
				},
				{
					id: "a-old",
					type: "message",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "Previous part answer." }],
						stopReason: "stop",
						timestamp: base + 200,
					},
				},
			],
		};

		const full = aggregateBotActivity(
			{ botId: "hagen" },
			{
				agentDir,
				listAllRoutines: () => routines as never,
				listAllRoutineRuns: () => routineRuns,
				botSessionIds: () => ["sess-cur", "sess-cur"], // duplicate session id must deduplicate
				readSessionEntries: sid => sessionEntries[sid] ?? [],
			},
		);

		// Pinned running group holds ONLY the active helper
		expect(full.running.map(item => item.kind)).toEqual(["helper"]);
		expect(full.running[0]?.helperId).toBe(hRun.ok ? hRun.record.id : "");

		// All 5 kinds represented across running + items
		const kinds = new Set([...full.running, ...full.items].map(item => item.kind));
		expect(kinds).toEqual(new Set(["helper", "work", "routine", "turn", "channel"]));

		// Strictly descending timestamps in history
		for (let i = 1; i < full.items.length; i++) {
			expect(full.items[i - 1]!.timestamp).toBeGreaterThanOrEqual(full.items[i]!.timestamp);
		}

		// Unique IDs
		const ids = full.items.map(item => item.id);
		expect(new Set(ids).size).toBe(ids.length);

		// Routine "success" maps to "completed"
		const routineItem = full.items.find(item => item.id === "routine:run-1");
		expect(routineItem?.status).toBe("completed");

		// Cancelled work maps to stopped; routeLabel resolves names
		const cancelledWork = full.items.find(item => item.id === `work:${w2.id}`);
		expect(cancelledWork?.status).toBe("stopped");
		expect(cancelledWork?.routeLabel).toBe("缪灵 → Hagen");

		// Kind filter
		const onlyChannels = aggregateBotActivity(
			{ botId: "hagen", kinds: ["channel"] },
			{
				agentDir,
				readSessionEntries: sid => sessionEntries[sid] ?? [],
			},
		);
		expect(onlyChannels.running).toHaveLength(0);
		expect(onlyChannels.items).toHaveLength(1);
		expect(onlyChannels.items[0]?.title).toContain("v0.8.5 Launch");

		// Pagination with limit + beforeTimestamp
		const page1 = aggregateBotActivity(
			{ botId: "hagen", limit: 2 },
			{
				agentDir,
				listAllRoutines: () => routines as never,
				listAllRoutineRuns: () => routineRuns,
				readSessionEntries: sid => sessionEntries[sid] ?? [],
			},
		);
		expect(page1.items).toHaveLength(2);
		expect(page1.nextBeforeTimestamp).toBe(page1.items[1]!.timestamp);

		const page2 = aggregateBotActivity(
			{ botId: "hagen", limit: 2, beforeTimestamp: page1.nextBeforeTimestamp },
			{
				agentDir,
				listAllRoutines: () => routines as never,
				listAllRoutineRuns: () => routineRuns,
				readSessionEntries: sid => sessionEntries[sid] ?? [],
			},
		);
		expect(page2.items.length).toBeGreaterThan(0);
		expect(page2.items[0]!.timestamp).toBeLessThan(page1.nextBeforeTimestamp!);
	});
});

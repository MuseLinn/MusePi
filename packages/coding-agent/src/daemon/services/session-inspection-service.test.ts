import { describe, expect, it } from "bun:test";
import { type ContextUsageProjection, deriveWindowStats, type SessionEntry, type WindowStats } from "@musepi/pi-wire";
import { contextUsageProjectionDefinition, SessionProjectionRegistry } from "../../session/session-projections";
import { SessionInspectionService } from "./session-inspection-service";

/**
 * Non-live fallbacks (opencode-style pure reads): opening a history
 * session must not require activation just to answer thinking/context
 * status — the GUI fires both reads on every open.
 */

function sampleHistoryEntries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: new Date(1000).toISOString(),
			message: { role: "user", content: "inspect", timestamp: 1000 },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: new Date(2000).toISOString(),
			message: {
				role: "assistant",
				provider: "prov",
				model: "m1",
				content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }],
				usage: { input: 100, output: 60, cacheRead: 20, cacheWrite: 0, totalTokens: 180, cost: { total: 0.02 } },
				stopReason: "toolUse",
				duration: 2500,
				ttft: 500,
				timestamp: 2000,
			},
		},
		{
			type: "message",
			id: "r1",
			parentId: "a1",
			timestamp: new Date(5500).toISOString(),
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "read",
				content: [],
				isError: false,
				timestamp: 5500,
			},
		},
	] as unknown as SessionEntry[];
}

function serviceWith(
	snapshotState: Record<string, unknown>,
	opts?: {
		entries?: readonly SessionEntry[];
		projection?: Record<string, unknown> | null;
		snapshotImpl?: () => Promise<unknown>;
	},
) {
	let snapshotCalls = 0;
	const entries = opts?.entries ?? [];
	const hasExplicitProjection = opts !== undefined && "projection" in opts;
	const projection = hasExplicitProjection
		? opts.projection
		: { model: "p/m1", tokens: 42, contextWindow: 200, percent: 21 };
	const host = {
		get: () => undefined,
		snapshot: async () => {
			snapshotCalls += 1;
			if (opts?.snapshotImpl) return opts.snapshotImpl();
			return { state: snapshotState, entries };
		},
		projectionsSnapshot: () => (projection ? { values: { contextUsage: projection }, seq: 0 } : undefined),
	};
	return { svc: new SessionInspectionService(host as never), snapshotCalls: () => snapshotCalls };
}

describe("SessionInspectionService non-live fallbacks", () => {
	it("thinkingInfo answers level/model from persisted snapshot state", async () => {
		const { svc } = serviceWith({
			model: { id: "m1", provider: "p", api: "openai-completions" },
			thinkingLevel: "high",
		});
		const info = (await svc.thinkingInfo({ sessionId: "s1" })) as {
			level?: string;
			auto?: boolean;
			model?: { id?: string } | null;
		};
		expect(info.level).toBe("high");
		expect(info.auto).toBe(false);
		expect(info.model?.id).toBe("m1");
	});

	it("contextUsage returns persisted projection with windowStats directly without rescanning snapshot", async () => {
		const persistedWindowStats: WindowStats = {
			turns: 2,
			steps: 3,
			llmMs: 4200,
			toolMs: 1800,
			ttftMs: 900,
			ttftSteps: 2,
			decodeMs: 2100,
			decodeTokens: 210,
		};
		const { svc, snapshotCalls } = serviceWith(
			{},
			{
				projection: {
					model: "p/m1",
					tokens: 42,
					contextWindow: 200,
					percent: 21,
					windowStats: persistedWindowStats,
				},
			},
		);
		const usage = (await svc.contextUsage({ sessionId: "s1" })) as ContextUsageProjection | null;
		expect(usage?.tokens).toBe(42);
		expect(usage?.contextWindow).toBe(200);
		expect(usage?.windowStats).toEqual(persistedWindowStats);
		expect(snapshotCalls()).toBe(0);
	});

	it("contextUsage backfills windowStats from persisted entries for a legacy projection lacking windowStats", async () => {
		const entries = sampleHistoryEntries();
		const { svc, snapshotCalls } = serviceWith(
			{},
			{
				entries,
				projection: { model: "p/m1", tokens: 42, contextWindow: 200, percent: 21 },
			},
		);
		const usage = (await svc.contextUsage({ sessionId: "s1" })) as ContextUsageProjection | null;
		expect(usage?.tokens).toBe(42);
		expect(usage?.contextWindow).toBe(200);
		expect(usage?.windowStats).toEqual(deriveWindowStats(entries));
		expect(usage?.windowStats).toEqual({
			turns: 1,
			steps: 1,
			llmMs: 2500,
			toolMs: 3500,
			ttftMs: 500,
			ttftSteps: 1,
			decodeMs: 2000,
			decodeTokens: 60,
		});
		expect(snapshotCalls()).toBe(1);
	});

	it("contextUsage returns the legacy projection intact if cold snapshot read fails", async () => {
		const { svc } = serviceWith(
			{},
			{
				projection: { model: "p/m1", tokens: 42, contextWindow: 200, percent: 21 },
				snapshotImpl: async () => {
					throw new Error("disk unavailable");
				},
			},
		);
		const usage = (await svc.contextUsage({ sessionId: "s1" })) as Partial<ContextUsageProjection> | null;
		expect(usage).toEqual({ model: "p/m1", tokens: 42, contextWindow: 200, percent: 21 });
	});

	it("contextUsage seeds and returns windowStats when cold-read snapshot populates SessionProjectionRegistry", async () => {
		const entries = sampleHistoryEntries();
		const registry = new SessionProjectionRegistry();
		registry.register(contextUsageProjectionDefinition);
		const host = {
			get: () => undefined,
			snapshot: async (sessionId: string) => {
				registry.seedIfAbsent(sessionId, { entries });
				return { state: {}, entries };
			},
			projectionsSnapshot: (sessionId: string) => registry.snapshot(sessionId),
		};
		const svc = new SessionInspectionService(host as never);

		const usage = (await svc.contextUsage({ sessionId: "s-hist" })) as ContextUsageProjection | null;
		expect(usage?.model).toBe("prov/m1");
		expect(usage?.tokens).toBe(120);
		expect(usage?.usage.totalTokens).toBe(180);
		expect(usage?.windowStats).toEqual(deriveWindowStats(entries));
	});

	it("contextUsage folds snapshot entries directly when projection is unseeded (tail-windowed / JSONL history)", async () => {
		const entries = sampleHistoryEntries();
		const { svc } = serviceWith(
			{ model: { id: "m1", provider: "prov", contextWindow: 1000 } },
			{ entries, projection: null },
		);

		const usage = (await svc.contextUsage({ sessionId: "s-long" })) as ContextUsageProjection | null;
		expect(usage?.model).toBe("prov/m1");
		expect(usage?.tokens).toBe(120);
		expect(usage?.contextWindow).toBe(1000);
		expect(usage?.percent).toBe(12);
		expect(usage?.windowStats).toEqual(deriveWindowStats(entries));
	});

	it("contextUsage returns null when unseeded history has no entries", async () => {
		const { svc } = serviceWith({}, { entries: [], projection: null });
		expect(await svc.contextUsage({ sessionId: "s-empty" })).toBeNull();
	});

	it("contextUsageProjectionDefinition folds live message_end timing incrementally without double-counting retries", () => {
		const registry = new SessionProjectionRegistry();
		registry.register(contextUsageProjectionDefinition);
		registry.seed("s-live", { entries: [] });

		registry.applyEvent("s-live", {
			type: "message_end",
			message: { role: "user", content: "hi", timestamp: 1000 },
		} as never);
		const assistantMessage = {
			role: "assistant",
			provider: "prov",
			model: "m1",
			content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }],
			usage: { input: 50, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 90, cost: { total: 0.01 } },
			stopReason: "toolUse",
			duration: 1500,
			ttft: 300,
			timestamp: 2000,
		};
		registry.applyEvent("s-live", { type: "message_end", message: assistantMessage } as never);
		// Re-emitting the same assistant timestamp must not double-count steps or timings.
		expect(registry.applyEvent("s-live", { type: "message_end", message: assistantMessage } as never)).toEqual([]);
		registry.applyEvent("s-live", {
			type: "message_end",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [],
				isError: false,
				timestamp: 4500,
			},
		} as never);

		const view = registry.snapshot("s-live")?.values.contextUsage as ContextUsageProjection;
		expect(view.windowStats).toEqual({
			turns: 1,
			steps: 1,
			llmMs: 1500,
			toolMs: 2500,
			ttftMs: 300,
			ttftSteps: 1,
			decodeMs: 1200,
			decodeTokens: 40,
		});
	});
});

import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

const daemon = isolateDaemonDirForTest("live-budget-daemon-", import.meta.dir, "live budget diagnostics");
void daemon;
const { DaemonSessionHost } = await import("../../src/daemon/session-host");

type LiveBudgetMemorySample = import("../../src/daemon/live-budget").LiveBudgetMemorySample;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function isolatedHost(options?: ConstructorParameters<typeof DaemonSessionHost>[0]) {
	const configRoot = await isolateConfigRootForTest("live-budget-config-");
	const agentDir = await isolateAgentDirForTest("live-budget-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	return new DaemonSessionHost(options);
}

describe("DaemonSessionHost live-budget diagnostics", () => {
	it("scans through the injected sampler, expands/contracts with hysteresis, and reports diagnostics", async () => {
		const base: LiveBudgetMemorySample = {
			rss: 256 * MiB,
			heapUsed: 64 * MiB,
			external: 16 * MiB,
			arrayBuffers: 4 * MiB,
			heapLimit: 2 * GiB,
			systemTotal: 16 * GiB,
			systemFree: 8 * GiB,
		};
		let sample: LiveBudgetMemorySample | null = { ...base };
		const host = await isolatedHost({ liveBudget: { sample: () => sample } });

		const initial = host.liveBudgetDiagnostics();
		expect(initial).toMatchObject({
			liveCount: 0,
			budget: 8,
			action: null,
			pressure: null,
			pressureDetail: null,
			memory: null,
			highPressureStreak: 0,
			lastSampleAt: null,
			recentEvictions: [],
		});
		expect(initial.policy).toEqual({
			floor: 2,
			base: 8,
			ceiling: 24,
			lowPressure: 0.55,
			highPressure: 0.8,
			expandStep: 4,
			contractConfirmations: 2,
			rssShareOfSystem: 0.25,
			minRssBudgetBytes: 512 * MiB,
			maxRssBudgetBytes: 4 * GiB,
		});
		expect(initial.limits).toEqual({ idleTimeoutMs: 30 * 60 * 1000, scanIntervalMs: 60 * 1000 });

		// Low pressure expands the old 8 to 12 and surfaces the raw counters.
		const low = host.scanIdleSessions(1_000);
		expect(low.budget).toBe(12);
		expect(low.action).toBe("expand");
		expect(low.pressure).toBeCloseTo(0.0625);
		expect(low.memory).toMatchObject({
			rss: 256 * MiB,
			heapUsed: 64 * MiB,
			external: 16 * MiB,
			arrayBuffers: 4 * MiB,
			heapLimit: 2 * GiB,
			systemTotal: 16 * GiB,
			systemFree: 8 * GiB,
			rssBudgetBytes: 4 * GiB,
		});
		expect(low.lastSampleAt).toBe(1_000);

		// Dead band holds the expedited budget.
		sample = { ...base, rss: 4 * GiB * 0.65 };
		const mid = host.scanIdleSessions(2_000);
		expect(mid.budget).toBe(12);
		expect(mid.action).toBe("hold");
		expect(mid.highPressureStreak).toBe(0);

		// High pressure needs two consecutive scans before contracting to the floor.
		sample = { ...base, rss: 4 * GiB * 0.85 };
		const highOne = host.scanIdleSessions(3_000);
		expect(highOne.budget).toBe(12);
		expect(highOne.action).toBe("hold");
		expect(highOne.highPressureStreak).toBe(1);

		const highTwo = host.scanIdleSessions(4_000);
		expect(highTwo.budget).toBe(2);
		expect(highTwo.action).toBe("contract");
		expect(highTwo.highPressureStreak).toBe(2);
		expect(host.liveBudgetDiagnostics().budget).toBe(2);

		// Missing metrics hold the previous budget (fallback, never crash).
		sample = null;
		const fallback = host.scanIdleSessions(5_000);
		expect(fallback.budget).toBe(2);
		expect(fallback.action).toBe("fallback");
		expect(fallback.pressure).toBeNull();
		expect(fallback.memory).toBeNull();
	}, 30_000);

	it("catches a throwing sampler and falls back to the base budget", async () => {
		const host = await isolatedHost({
			liveBudget: {
				sample: () => {
					throw new Error("sampler exploded");
				},
			},
		});
		const failed = host.scanIdleSessions(123);
		expect(failed.liveCount).toBe(0);
		expect(failed.budget).toBe(8);
		expect(failed.action).toBe("fallback");
		expect(failed.pressure).toBeNull();
		expect(failed.lastSampleAt).toBe(123);
		expect(failed.recentEvictions).toEqual([]);
	}, 30_000);

	it("budget eviction disposes only the live runtime and keeps the session snapshot resumable", async () => {
		const configRoot = await isolateConfigRootForTest("live-budget-config-");
		const agentDir = await isolateAgentDirForTest("live-budget-agent-");
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "live-budget-cwd-"));
		const base: LiveBudgetMemorySample = {
			rss: 256 * MiB,
			heapUsed: 64 * MiB,
			heapLimit: 2 * GiB,
			systemTotal: 16 * GiB,
			systemFree: 8 * GiB,
		};
		const sample: LiveBudgetMemorySample | null = { ...base, rss: 4 * GiB * 0.85 };
		const host = new DaemonSessionHost({
			cwd,
			liveBudget: {
				sample: () => sample,
				policy: { floor: 1, base: 2, ceiling: 3, expandStep: 1, contractConfirmations: 1 },
			},
		});
		cleanups.push(async () => {
			await host.dispose();
			fs.rmSync(cwd, { recursive: true, force: true });
			await restoreAgentDirForTest(agentDir);
			await restoreConfigRootForTest(configRoot);
		});
		fs.writeFileSync(
			path.join(agentDir, "models.yml"),
			`providers:\n  mock:\n    baseUrl: http://127.0.0.1\n    apiKey: test-key\n    api: openai-completions\n    models:\n      - id: mock-model\n        name: Mock Model\n        reasoning: false\n        input: [text]\n        supportsTools: true\n        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }\n        contextWindow: 128000\n        maxTokens: 4096\n`,
		);
		const ids: string[] = [];
		for (let i = 0; i < 2; i++) {
			const { sessionId } = await host.createSession({ cwd, modelPattern: "mock/mock-model" });
			ids.push(sessionId);
		}
		const now = Date.now();
		for (let i = 0; i < ids.length; i++) {
			const live = host.get(ids[i]!);
			if (!live) throw new Error(`expected live session ${ids[i]}`);
			live.autoTitle = false;
			// Seed one assistant entry so the SDK transcript is flushed to disk
			// (without an assistant session persistence stays deferred).
			live.agentSession.sessionManager.appendMessage({
				role: "assistant",
				content: [{ type: "text", text: "seed" }],
				api: "openai-completions",
				provider: "mock",
				model: "mock-model",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: now - (30 - i * 10) * 1000,
			} as never);
			await live.agentSession.sessionManager.flush();
			// ids[0] is the oldest, ids[1] the newest.
			live.lastActivity = now - (30 - i * 10) * 1000;
		}
		const diagnostics = host.scanIdleSessions(now);
		expect(diagnostics.budget).toBe(1);
		expect(diagnostics.liveCount).toBe(1);
		expect(host.get(ids[0]!)).toBeUndefined();
		expect(host.get(ids[1]!)).toBeDefined();
		expect(diagnostics.recentEvictions.map(record => [record.sessionId, record.reason, record.budget])).toEqual([
			[ids[0], "live-budget", 1],
		]);

		// The evicted session is snapshot-only history and can be activated again;
		// the budget scan never deletes its journal / snapshot / SDK transcript.
		const snapshot = await host.snapshot(ids[0]!);
		expect(snapshot).toBeTruthy();
		expect(Array.isArray(snapshot.entries)).toBe(true);
		const resumed = await host.activate(ids[0]!);
		expect(resumed.sessionId).toBe(ids[0]);
		expect(host.get(ids[0]!)).toBe(resumed);
	}, 60_000);
});

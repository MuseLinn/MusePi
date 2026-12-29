import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";

isolateDaemonDirForTest("session-inspection-history-", import.meta.dir, "historical session model and thinking tests");

const { DaemonSessionHost } = await import("../../src/daemon/session-host");
const { SessionInspectionService } = await import("../../src/daemon/services/session-inspection-service");
const { computeDefaultSessionDir } = await import("../../src/session/session-paths");
const { FileSessionStorage } = await import("../../src/session/session-storage");
const { isolateAgentDirForTest, restoreAgentDirForTest } = await import("../helpers/isolate-agent-dir");

const AGNES_MODEL = {
	id: "agnes-3.0-flash",
	name: "Agnes 3.0 Flash",
	provider: "agnes-global",
	api: "openai-completions",
	reasoning: true,
	thinking: {
		mode: "effort",
		efforts: ["minimal", "low", "medium", "high"],
		defaultLevel: "medium",
	},
	input: ["text"],
	contextWindow: 524300,
	maxTokens: 8192,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	baseUrl: "https://example.invalid",
};

const DEEPSEEK_MODEL = {
	id: "deepseek-v4.1-flash",
	name: "DeepSeek V4.1 Flash",
	provider: "magpie",
	api: "openai-completions",
	reasoning: true,
	thinking: {
		mode: "effort",
		efforts: ["low", "high", "max"],
		defaultLevel: "high",
	},
	input: ["text"],
	contextWindow: 1_000_000,
	maxTokens: 8192,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	baseUrl: "https://example.invalid",
};

function writeJsonlSession(
	cwd: string,
	sessionId: string,
	records: readonly Record<string, unknown>[],
	headerExtra: Record<string, unknown> = {},
): string {
	const dir = computeDefaultSessionDir(cwd, new FileSessionStorage());
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `2026-12-29T00-00-00-000Z_${sessionId}.jsonl`);
	const header = {
		type: "session",
		id: sessionId,
		timestamp: "2026-12-29T00:00:00.000Z",
		cwd,
		...headerExtra,
	};
	fs.writeFileSync(file, `${[header, ...records].map(r => JSON.stringify(r)).join("\n")}\n`, "utf8");
	return file;
}

describe("SessionInspectionService historical thinkingInfo", () => {
	test("resolves real catalog efforts for stripped wire state.model", async () => {
		const svc = new SessionInspectionService({
			get: () => undefined,
			projectionsSnapshot: () => undefined,
			snapshot: async () =>
				({
					header: { type: "session", id: "s1", timestamp: "", cwd: "/tmp" },
					state: {
						isStreaming: false,
						queuedMessageCount: 0,
						cwd: "/tmp",
						participants: [],
						// Stripped wire shape: no reasoning / thinking metadata.
						model: { id: "agnes-3.0-flash", provider: "agnes-global", name: "agnes-3.0-flash" },
						thinkingLevel: "high",
					},
					entries: [],
					agents: [],
					cursor: 0,
				}) as never,
			ensureRegistry: async () => ({ getAvailable: () => [AGNES_MODEL, DEEPSEEK_MODEL] }) as never,
		});

		const info = (await svc.thinkingInfo({ sessionId: "s1" })) as {
			level?: string;
			efforts: string[];
			model: { id: string; name: string; provider?: string } | null;
		};
		expect(info.model).toEqual({
			id: "agnes-3.0-flash",
			name: "Agnes 3.0 Flash",
			provider: "agnes-global",
		});
		expect(info.efforts).toEqual(["minimal", "low", "medium", "high"]);
		expect(info.level).toBe("high");
	});

	test("header.model and header.thinkingLevel override stale state (including explicit off)", async () => {
		const svc = new SessionInspectionService({
			get: () => undefined,
			projectionsSnapshot: () => undefined,
			snapshot: async () =>
				({
					header: {
						type: "session",
						id: "s2",
						timestamp: "",
						cwd: "/tmp",
						model: "magpie/deepseek-v4.1-flash",
						thinkingLevel: "off",
					},
					state: {
						isStreaming: false,
						queuedMessageCount: 0,
						cwd: "/tmp",
						participants: [],
						model: { id: "agnes-3.0-flash", provider: "agnes-global", name: "Agnes 3.0 Flash" },
						thinkingLevel: "high",
					},
					entries: [],
					agents: [],
					cursor: 0,
				}) as never,
			ensureRegistry: async () => ({ getAvailable: () => [AGNES_MODEL, DEEPSEEK_MODEL] }) as never,
		});

		const info = (await svc.thinkingInfo({ sessionId: "s2" })) as {
			level?: string;
			auto: boolean;
			efforts: string[];
			model: { id: string; name: string; provider?: string } | null;
		};
		expect(info.model).toEqual({
			id: "deepseek-v4.1-flash",
			name: "DeepSeek V4.1 Flash",
			provider: "magpie",
		});
		expect(info.efforts).toEqual(["low", "high", "max"]);
		expect(info.level).toBeUndefined();
		expect(info.auto).toBe(false);
	});

	test("falls back to catalog defaultLevel only when no explicit override or thinking_level_change exists", async () => {
		const svc = new SessionInspectionService({
			get: () => undefined,
			projectionsSnapshot: () => undefined,
			snapshot: async () =>
				({
					header: { type: "session", id: "s3", timestamp: "", cwd: "/tmp" },
					state: {
						isStreaming: false,
						queuedMessageCount: 0,
						cwd: "/tmp",
						participants: [],
						model: { id: "agnes-3.0-flash", provider: "agnes-global", name: "agnes-3.0-flash" },
					},
					entries: [],
					agents: [],
					cursor: 0,
				}) as never,
			ensureRegistry: async () => ({ getAvailable: () => [AGNES_MODEL] }) as never,
		});

		const info = (await svc.thinkingInfo({ sessionId: "s3" })) as {
			level?: string;
			efforts: string[];
		};
		expect(info.efforts).toEqual(["minimal", "low", "medium", "high"]);
		expect(info.level).toBe("medium");
	});
});

describe("DaemonSessionHost.ensurePersistedHeaderPatch", () => {
	test("hydrates JSONL-only session, persists model/thinking overrides, and preserves them across snapshots", async () => {
		const isolatedAgentDir = await isolateAgentDirForTest("inspection-history-");
		let host: InstanceType<typeof DaemonSessionHost> | undefined;
		try {
			const sessionId = "01a2b776-88b7-729a-afed-ae5cfdec44ea";
			const t0 = Date.parse("2026-12-29T00:00:00.000Z");
			writeJsonlSession(isolatedAgentDir, sessionId, [
				{
					type: "model_change",
					id: "m1",
					parentId: null,
					timestamp: new Date(t0).toISOString(),
					model: "agnes-global/agnes-3.0-flash",
					role: "default",
				},
				{
					type: "thinking_level_change",
					id: "t1",
					parentId: "m1",
					timestamp: new Date(t0 + 100).toISOString(),
					thinkingLevel: "medium",
				},
				{
					type: "message",
					id: "a1",
					parentId: "t1",
					timestamp: new Date(t0 + 200).toISOString(),
					message: {
						role: "assistant",
						provider: "agnes-global",
						model: "agnes-3.0-flash",
						content: [{ type: "text", text: "ready" }],
						timestamp: t0 + 200,
					},
				},
			]);

			host = new DaemonSessionHost({ cwd: isolatedAgentDir });
			const patchedModel = await host.ensurePersistedHeaderPatch(sessionId, {
				model: "magpie/deepseek-v4.1-flash",
				modelMeta: {
					id: "deepseek-v4.1-flash",
					name: "DeepSeek V4.1 Flash",
					provider: "magpie",
					contextWindow: 1_000_000,
				},
			});
			expect(patchedModel).toBe(true);

			const patchedThinking = await host.ensurePersistedHeaderPatch(sessionId, {
				thinkingLevel: "high",
			});
			expect(patchedThinking).toBe(true);

			const snapHigh = await host.snapshot(sessionId);
			expect((snapHigh.header as { model?: string; thinkingLevel?: string }).model).toBe(
				"magpie/deepseek-v4.1-flash",
			);
			expect((snapHigh.header as { thinkingLevel?: string }).thinkingLevel).toBe("high");
			expect(
				(
					snapHigh.state as {
						model?: { id?: string; provider?: string; name?: string; contextWindow?: number };
					}
				).model,
			).toEqual({
				provider: "magpie",
				id: "deepseek-v4.1-flash",
				name: "DeepSeek V4.1 Flash",
				contextWindow: 1_000_000,
			});
			expect((snapHigh.state as { thinkingLevel?: string }).thinkingLevel).toBe("high");

			const patchedOff = await host.ensurePersistedHeaderPatch(sessionId, { thinkingLevel: "off" });
			expect(patchedOff).toBe(true);

			const snapOff = await host.snapshot(sessionId);
			expect((snapOff.header as { thinkingLevel?: string }).thinkingLevel).toBe("off");
			expect((snapOff.state as { thinkingLevel?: string }).thinkingLevel).toBeUndefined();

			// Unknown session still returns false cleanly.
			expect(
				await host.ensurePersistedHeaderPatch("00000000-0000-0000-0000-000000000000", { thinkingLevel: "low" }),
			).toBe(false);
		} finally {
			await restoreAgentDirForTest(isolatedAgentDir);
		}
	});
});

/**
 * End-to-end local-agent wiring: a bot bound to a custom ACP agent must create
 * a session with the synthetic `local/<engineId>` model, keep its header, and
 * route prompts to its own driver process (no cross-talk between sessions).
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { YAML } from "bun";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

// session-host freezes its journal/socket dirs at import; isolate them first.
isolateDaemonDirForTest("local-agent-daemon-", import.meta.dir, "local agent session tests");
const { DaemonSessionHost } = await import("../../src/daemon/session-host");
const { BotService } = await import("../../src/daemon/services/bot-service");

const FIXTURE = path.join(import.meta.dir, "../fixtures/fake-acp-agent.ts");

interface AssistantText {
	role: string;
	content: Array<{ type?: string; text?: string }> | string;
}

function assistantTexts(live: { agentSession: { sessionManager: { getBranch(): unknown[] } } }): string {
	const branch = live.agentSession.sessionManager.getBranch() as Array<{ type?: string; message?: AssistantText }>;
	const texts: string[] = [];
	for (const entry of branch) {
		const message = entry.message ?? (entry as unknown as AssistantText);
		if (message?.role !== "assistant") continue;
		if (typeof message.content === "string") texts.push(message.content);
		else if (Array.isArray(message.content)) {
			for (const part of message.content) {
				if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
			}
		}
	}
	return texts.join("");
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(settings: Record<string, unknown>, bots: Array<Record<string, unknown>>) {
	const configRoot = await isolateConfigRootForTest("local-agent-config-");
	const agentDir = await isolateAgentDirForTest("local-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	await fsp.mkdir(agentDir, { recursive: true });
	// Current Settings storage (what LocalAgentsService writes): nested keys.
	const yamlSettings: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(settings)) {
		const [head, ...rest] = key.split(".");
		if (rest.length === 0) {
			yamlSettings[head!] = value;
		} else {
			const existing = yamlSettings[head!];
			const container = (existing ?? {}) as Record<string, unknown>;
			yamlSettings[head!] = container;
			container[rest.join(".")] = value;
		}
	}
	await fsp.writeFile(path.join(agentDir, "config.yml"), YAML.stringify(yamlSettings));
	const botsService = new BotService(agentDir);
	for (const bot of bots) botsService.upsert(bot);
	const host = new DaemonSessionHost({ cwd: agentDir });
	cleanups.push(() => {
		host.dispose();
	});
	return { host, agentDir, botsService };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	return await Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
	]);
}

describe("local agent runtime wiring", () => {
	test("a bot bound to a custom ACP agent gets its local model, header model, and streamed reply", async () => {
		const { host } = await setup(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FIXTURE],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "model-select" },
					},
				],
			},
			// Enumerated model selection rides the route: `local:<engine>/<model>`.
			[{ id: "fakebot", name: "Fake Bot", engine: "local:custom-fake/m-fast", permission: "yolo" }],
		);
		const { sessionId } = await host.createSession({ botId: "fakebot" });
		const live = host.get(sessionId);
		if (!live) throw new Error("bound session did not stay live");
		const localModel = live.agentSession.model;
		expect(localModel?.provider).toBe("local");
		expect(localModel?.id).toBe("custom-fake");
		expect(localModel?.api).toBe("local-acp");
		const rows = await host.knownSessions();
		const row = rows.find(candidate => candidate.sessionId === sessionId) as { model?: string | null } | undefined;
		expect(row?.model).toBe("local/custom-fake");
		await withTimeout(live.agentSession.prompt("hello"), 30_000, "prompt");
		const text = assistantTexts(live);
		expect(text).toContain("echo:hello");
		// Headless sessions have no approval UI, so the fake agent's
		// permission request resolves cancelled; the turn still completes.
		expect(text).toMatch(/perm:(allow-once|cancelled)/);
		// The selected model in the route reached the driver's config option.
		expect(text).toContain("model:m-fast");
	}, 90_000);

	test("two sessions bound to the same local engine run their own driver processes (no cross-talk)", async () => {
		const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), "local-agent-ws-"));
		cleanups.push(() => fsp.rm(workspace, { recursive: true, force: true }));
		const { host } = await setup(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FIXTURE],
						kind: "acp",
						env: { FAKE_ACP_REPORT_PID: "1" },
					},
				],
			},
			[
				{ id: "fa", name: "Bot A", engine: "local:custom-fake", permission: "yolo" },
				{ id: "fb", name: "Bot B", engine: "local:custom-fake", permission: "yolo" },
			],
		);
		const a = host.get((await host.createSession({ botId: "fa" })).sessionId)!;
		const b = host.get((await host.createSession({ botId: "fb" })).sessionId)!;
		await withTimeout(a.agentSession.prompt("from-a"), 30_000, "prompt a");
		await withTimeout(b.agentSession.prompt("from-b"), 30_000, "prompt b");
		const pa = /pid:(\d+)/.exec(assistantTexts(a))?.[1];
		const pb = /pid:(\d+)/.exec(assistantTexts(b))?.[1];
		expect(pa).toBeDefined();
		expect(pb).toBeDefined();
		// Correct routing spawns one driver per session; sharing the
		// process-global "latest deps" closure sends both prompts to one pid.
		expect(pa).not.toBe(pb);
		expect(assistantTexts(a)).not.toContain("from-b");
		expect(assistantTexts(b)).not.toContain("from-a");
	}, 120_000);

	test("a bound local bot's effort reaches the ACP session and updates live (W522)", async () => {
		const { host, botsService } = await setup(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FIXTURE],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "model-effort" },
					},
				],
			},
			[
				{
					id: "effortbot",
					name: "Effort Bot",
					engine: "local:custom-fake/m-fast",
					effort: "high",
					permission: "yolo",
				},
			],
		);
		const live = host.get((await host.createSession({ botId: "effortbot" })).sessionId)!;
		await withTimeout(live.agentSession.prompt("one"), 30_000, "prompt one");
		expect(assistantTexts(live)).toContain("model:m-fast");
		expect(assistantTexts(live)).toContain("effort:high");

		// Saving a new effort updates the already-open session's live config
		// option through refreshBotSessionModel (bot.upsert's hook).
		botsService.upsert({
			id: "effortbot",
			name: "Effort Bot",
			engine: "local:custom-fake/m-fast",
			effort: "low",
			permission: "yolo",
		});
		await host.refreshBotSessionModel("effortbot");
		await withTimeout(live.agentSession.prompt("two"), 30_000, "prompt two");
		expect(assistantTexts(live)).toContain("effort:low");
	}, 120_000);

	test("a local ACP turn reports usage, timing, context window and cache/cost into session.contextUsage (W533)", async () => {
		const { host } = await setup(
			{
				"localAgents.custom": [
					{
						id: "custom-fake",
						name: "Fake ACP",
						command: "bun",
						args: ["run", FIXTURE],
						kind: "acp",
						env: { FAKE_ACP_SCENARIO: "usage" },
					},
				],
			},
			[{ id: "usagebot", name: "Usage Bot", engine: "local:custom-fake", permission: "yolo" }],
		);
		const { sessionId } = await host.createSession({ botId: "usagebot" });
		const live = host.get(sessionId);
		if (!live) throw new Error("bound session did not stay live");
		await withTimeout(live.agentSession.prompt("hello"), 30_000, "prompt");
		expect(assistantTexts(live)).toContain("echo:hello");

		const branch = live.agentSession.sessionManager.getBranch() as Array<{
			type?: string;
			message?: Record<string, unknown>;
		}>;
		const lastAssistant = [...branch]
			.reverse()
			.find(entry => entry.type === "message" && entry.message?.role === "assistant")?.message as
			| {
					usage?: Record<string, unknown> & { cost?: { total?: number } };
					duration?: number;
					ttft?: number;
					contextWindow?: number;
					contextSnapshot?: { promptTokens?: number };
			  }
			| undefined;
		expect(lastAssistant?.usage?.input).toBe(1000);
		expect(lastAssistant?.usage?.output).toBe(300);
		expect(lastAssistant?.usage?.cacheRead).toBe(200);
		expect(lastAssistant?.usage?.cacheWrite).toBe(50);
		expect(lastAssistant?.usage?.contextTokens).toBe(9000);
		// The anchored prompt base is `usage_update.used`, not the prompt buckets.
		expect(lastAssistant?.contextSnapshot?.promptTokens).toBe(9000);
		expect(lastAssistant?.usage?.cost?.total).toBeCloseTo(0.0123, 6);
		expect(lastAssistant?.contextWindow).toBe(128000);
		expect(typeof lastAssistant?.duration).toBe("number");
		expect(typeof lastAssistant?.ttft).toBe("number");
		expect(live.agentSession.model?.contextWindow).toBe(128000);

		const stats = live.agentSession.getSessionStats();
		expect(stats.tokens).toMatchObject({ input: 1000, output: 300, cacheRead: 200, cacheWrite: 50, total: 1550 });
		expect(stats.cost).toBeCloseTo(0.0123, 6);
		expect(stats.contextUsage?.tokens).toBeGreaterThanOrEqual(9000);
		expect(stats.contextUsage?.tokens).toBeLessThanOrEqual(128000);
		expect(stats.contextUsage?.contextWindow).toBe(128000);
		expect(stats.contextUsage?.percent).toBeCloseTo(((stats.contextUsage?.tokens ?? 0) / 128000) * 100, 5);

		const breakdown = live.agentSession.getContextBreakdown();
		expect(breakdown?.anchored).toBe(true);
		expect(breakdown?.usedTokens).toBe(stats.contextUsage?.tokens);
		expect(breakdown?.usedTokens).toBeGreaterThanOrEqual(9000);
		expect(breakdown?.contextWindow).toBe(128000);

		const { SessionInspectionService } = await import("../../src/daemon/services/session-inspection-service");
		const svc = new SessionInspectionService(host as never);
		const cu = (await svc.contextUsage({ sessionId })) as {
			tokens?: number;
			contextWindow?: number;
			model?: string;
			usage?: { input?: number; output?: number; cacheRead?: number; cost?: number; cacheHitRate?: number | null };
			windowStats?: {
				llmMs?: number;
				ttftMs?: number;
				ttftSteps?: number;
				decodeMs?: number;
				decodeTokens?: number;
				steps?: number;
			};
		};
		expect(cu.tokens).toBe(stats.contextUsage?.tokens);
		expect(cu.tokens).toBeGreaterThanOrEqual(9000);
		expect(cu.contextWindow).toBe(128000);
		expect(cu.model).toBe("local/custom-fake");
		expect(cu.usage?.input).toBe(1000);
		expect(cu.usage?.output).toBe(300);
		expect(cu.usage?.cacheRead).toBe(200);
		expect(cu.usage?.cacheHitRate).toBeCloseTo((200 / (200 + 50 + 1000)) * 100, 5);
		expect(cu.usage?.cost).toBeCloseTo(0.0123, 6);
		expect(cu.windowStats?.steps).toBe(1);
		expect(cu.windowStats?.ttftSteps).toBe(1);
		expect(cu.windowStats?.llmMs).toBeGreaterThanOrEqual(40);
		expect(cu.windowStats?.decodeTokens).toBe(300);
		expect(cu.windowStats?.decodeMs).toBeGreaterThan(0);
	}, 90_000);
});

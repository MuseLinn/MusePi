/**
 * W514 background bot helpers: experimental switch + tool gate, persisted
 * hidden helper sessions, per-bot cap/idempotency, result injection, stop,
 * cleanup on archive/delete and restart reconciliation.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { YAML } from "bun";
import { isolateDaemonDirForTest } from "./helpers/daemon-dir";
import { MODELS_YML } from "./helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "./helpers/isolate-agent-dir";

// session-host freezes its journal/socket dirs at import; isolate them first.
const daemon = isolateDaemonDirForTest("bot-helpers-daemon-", import.meta.dir, "bot helper tests");
const { DaemonSessionHost } = await import("../src/daemon/session-host");
void daemon;

import { renderHelperBrief, renderHelperResultPrompt } from "../src/bots/helpers/prompt";
import { getBotHelperParentHost, registerBotHelperParentHost } from "../src/bots/helpers/runtime";
import {
	activeHelperCount,
	attachHelperSession,
	BOT_HELPER_MAX_RESTART_RETRIES,
	type BotHelperRecord,
	claimHelperResult,
	finishHelper,
	helperCardPayload,
	helperSessionsDir,
	helpersForBot,
	prepareHelperRetry,
	helpersForParent,
	listBotHelpers,
	readBotHelper,
	removeBotHelper,
	reserveHelper,
	stopBotHelper,
	truncateHelperResult,
	updateHelperProgress,
} from "../src/bots/helpers/store";
import { BOT_DENIED_TOOL_NAMES, botHelperLaneSettings } from "../src/bots/lane-policy";
import { writeBot } from "../src/bots/store";
import { writeGroup } from "../src/groups/store";
import { RunSubagentTool } from "../src/tools/run-subagent";

const FIXTURE = path.join(import.meta.dir, "fixtures/fake-acp-agent.ts");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function writeSettingsYaml(agentDir: string, settings: Record<string, unknown>): Promise<void> {
	const nested: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(settings)) {
		const [head, ...rest] = key.split(".");
		if (rest.length === 0) nested[head!] = value;
		else {
			const container = (nested[head!] ?? {}) as Record<string, unknown>;
			nested[head!] = container;
			container[rest.join(".")] = value;
		}
	}
	await fsp.writeFile(path.join(agentDir, "config.yml"), YAML.stringify(nested));
}

async function setup(
	settings: Record<string, unknown>,
	bots: Array<Record<string, unknown>>,
	groups: Array<Record<string, unknown>> = [],
): Promise<{ host: InstanceType<typeof DaemonSessionHost>; agentDir: string }> {
	const configRoot = await isolateConfigRootForTest("bot-helpers-config-");
	const agentDir = await isolateAgentDirForTest("bot-helpers-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	await fsp.mkdir(agentDir, { recursive: true });
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	await writeSettingsYaml(agentDir, settings);
	for (const bot of bots) writeBot(bot as never, agentDir);
	for (const group of groups) writeGroup(group as never, agentDir);
	const host = new DaemonSessionHost({ cwd: agentDir });
	cleanups.push(() => host.dispose());
	return { host, agentDir };
}

function fakeAcpAgent(id = "custom-fake"): Record<string, unknown> {
	return {
		id,
		name: "Fake ACP",
		command: "bun",
		args: ["run", FIXTURE],
		kind: "acp",
		env: { FAKE_ACP_SCENARIO: "ok" },
	};
}

function botIdentity(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { id, name: `Bot ${id}`, engine: "local:custom-fake", permission: "yolo", ...extra };
}

async function waitFor<T>(
	fn: () => T | null | undefined | false | Promise<T | null | undefined | false>,
	label: string,
	timeout = 20_000,
): Promise<T> {
	const deadline = Date.now() + timeout;
	let last: unknown;
	while (Date.now() < deadline) {
		try {
			const value = await fn();
			if (value) return value;
		} catch (error) {
			last = error;
		}
		await Bun.sleep(25);
	}
	throw new Error(`timed out waiting for ${label}${last ? ` (${String(last)})` : ""}`);
}

function customMessages(live: { agentSession: { sessionManager: { getBranch(): unknown[] } } }): Array<{
	customType?: string;
	content?: unknown;
	details?: unknown;
}> {
	return (live.agentSession.sessionManager.getBranch() as Array<Record<string, unknown>>)
		.filter(entry => entry.type === "custom_message")
		.map(entry => ({
			customType: entry.customType as string,
			content: entry.content,
			details: entry.details,
		}));
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map(block => (block as { type?: string; text?: string })?.text ?? "").join("");
}

describe("run_subagent tool enablement gate", () => {
	const settingsOn = { get: (key: string) => (key === "bots.experimentalHelper" ? true : undefined) };
	const settingsOff = { get: () => false };
	const tool = new RunSubagentTool();

	test("off by default; on only for a bot private chat, never for a helper", () => {
		expect(tool.enabled({ settings: settingsOff, botLane: true, botId: "b1" })).toBe(false);
		expect(tool.enabled({ settings: settingsOn, botLane: true, botId: "b1" })).toBe(true);
		expect(tool.enabled({ settings: settingsOn, botLane: false, botId: "b1" })).toBe(false);
		expect(tool.enabled({ settings: settingsOn })).toBe(false);
		expect(tool.enabled({ settings: settingsOn, botLane: true })).toBe(false);
		expect(tool.enabled({ settings: settingsOn, botLane: true, botId: "b1", helperSession: true })).toBe(false);
	});

	test("helper lane denies delegation and identity tools on top of the bot denylist", () => {
		const inherited = { get: (key: string) => (key === "tools.disabled" ? ["custom-disabled"] : undefined) };
		const entries = botHelperLaneSettings(inherited as never);
		const disabled = entries.find(([key]) => key === "tools.disabled")?.[1] as string[];
		for (const name of [
			"custom-disabled",
			...BOT_DENIED_TOOL_NAMES,
			"run_subagent",
			"delegate_bot",
			"message_bot",
			"manage_bot_profile",
			"update_bot",
		]) {
			expect(disabled).toContain(name);
		}
		// Helper gate: even with the setting on, a helper session never gets
		// run_subagent, so it cannot recursively start another helper.
		expect(tool.enabled({ settings: settingsOn, botLane: true, botId: "b1", helperSession: true })).toBe(false);
	});

	test("executes through the parent host bridge and validates its input", async () => {
		const calls: Array<{ callId: string; name: string; task: string; instructions?: string }> = [];
		const dispose = registerBotHelperParentHost("sess-test", {
			start: async input => {
				calls.push(input);
				return { ok: true, helperId: "h1", name: input.name, note: "started note" };
			},
		});
		cleanups.push(dispose);
		const ctx = {
			settings: settingsOn,
			sessionManager: { getSessionId: () => "sess-test" },
		} as never;
		const result = await tool.execute(
			"call-1",
			{ name: "  Scout  ", task: "  investigate  ", instructions: " be brief " },
			undefined,
			undefined,
			ctx,
		);
		expect(calls).toEqual([{ callId: "call-1", name: "Scout", task: "investigate", instructions: "be brief" }]);
		expect(JSON.parse(result.content[0]!.text)).toEqual({
			ok: true,
			helperId: "h1",
			name: "Scout",
			note: "started note",
		});
		await expect(
			tool.execute("call-2", { name: "x".repeat(81), task: "t" }, undefined, undefined, ctx),
		).rejects.toThrow(/at most 80/);
		await expect(tool.execute("call-3", { name: "ok", task: "  " }, undefined, undefined, ctx)).rejects.toThrow(
			/non-empty/,
		);
		const missing = {
			settings: settingsOn,
			sessionManager: { getSessionId: () => "sess-no-host" },
		} as never;
		await expect(tool.execute("call-4", { name: "ok", task: "t" }, undefined, undefined, missing)).rejects.toThrow(
			/bot's private chat/,
		);
	});

	test("real sessions: setting off hides the tool; on shows it only in bot chats", async () => {
		const offSetup = await setup({ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": false }, [
			botIdentity("off-bot"),
		]);
		const offSession = await offSetup.host.createSession({ botId: "off-bot" });
		expect(offSetup.host.get(offSession.sessionId)!.agentSession.getEnabledToolNames()).not.toContain("run_subagent");

		const onSetup = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("on-bot"), { id: "roommate-on", name: "Roommate" }],
			[{ id: "room-on", name: "Room", memberIds: ["on-bot", "roommate-on"] }],
		);
		const botSession = await onSetup.host.createSession({ botId: "on-bot" });
		expect(onSetup.host.get(botSession.sessionId)!.agentSession.getEnabledToolNames()).toContain("run_subagent");
		const codingSession = await onSetup.host.createSession({ modelPattern: "mock/mock-model" });
		expect(onSetup.host.get(codingSession.sessionId)!.agentSession.getEnabledToolNames()).not.toContain(
			"run_subagent",
		);
		const roomSession = await onSetup.host.createSession({ groupId: "room-on", modelPattern: "mock/mock-model" });
		expect(onSetup.host.get(roomSession.sessionId)!.agentSession.getEnabledToolNames()).not.toContain("run_subagent");
		expect(getBotHelperParentHost(codingSession.sessionId)).toBeUndefined();
		expect(getBotHelperParentHost(roomSession.sessionId)).toBeUndefined();
	}, 45_000);
});

describe("helper store: cap, idempotency, states, truncation", () => {
	test("caps at four active helpers per bot across sessions; idempotent call ids do not consume slots", () => {
		const dir = fs.mkdtempSync(path.join(process.cwd(), "helper-store-"));
		cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
		const records: BotHelperRecord[] = [];
		for (let i = 0; i < 4; i++) {
			const result = reserveHelper(
				{
					callId: `call-${i}`,
					name: `helper ${i}`,
					task: "task",
					botId: "bot-a",
					parentSessionId: i < 2 ? "parent-1" : "parent-2",
				},
				dir,
				1000 + i,
			);
			if (!result.ok) throw new Error("expected reservation");
			expect(result.created).toBe(true);
			records.push(result.record);
		}
		expect(activeHelperCount("bot-a", dir)).toBe(4);
		const full = reserveHelper(
			{ callId: "call-5", name: "fifth", task: "task", botId: "bot-a", parentSessionId: "parent-3" },
			dir,
			2000,
		);
		expect(full).toEqual({ ok: false, reason: "full", active: 4 });
		const replay = reserveHelper(
			{ callId: "call-0", name: "changed name", task: "changed", botId: "bot-a", parentSessionId: "parent-x" },
			dir,
			2001,
		);
		expect(replay.ok).toBe(true);
		if (replay.ok) {
			expect(replay.created).toBe(false);
			expect(replay.record.id).toBe(records[0]!.id);
			expect(replay.record.name).toBe("helper 0");
		}
		const otherBot = reserveHelper(
			{ callId: "call-a1", name: "other", task: "t", botId: "bot-b", parentSessionId: "parent-4" },
			dir,
			2002,
		);
		expect(otherBot.ok).toBe(true);
		stopBotHelper(records[0]!.id, dir, 3000);
		expect(activeHelperCount("bot-a", dir)).toBe(3);
		const refill = reserveHelper(
			{ callId: "call-6", name: "refill", task: "task", botId: "bot-a", parentSessionId: "parent-3" },
			dir,
			3001,
		);
		expect(refill.ok).toBe(true);
	});

	test("finish/stop/claim transitions are single-shot; stopped never returns; result truncates at 12k", () => {
		const dir = fs.mkdtempSync(path.join(process.cwd(), "helper-store-"));
		cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
		const reserved = reserveHelper({ callId: "c1", name: "h", task: "t", botId: "b", parentSessionId: "p" }, dir, 1);
		if (!reserved.ok) throw new Error("reserve failed");
		const id = reserved.record.id;
		expect(attachHelperSession(id, { sessionId: "hs-1", sessionFile: "/tmp/hs.jsonl" }, dir)).toMatchObject({
			helperSessionId: "hs-1",
			helperSessionFile: "/tmp/hs.jsonl",
		});
		expect(updateHelperProgress(id, "Running bash", dir)?.progress).toBe("Running bash");
		const long = "x".repeat(20_000);
		const finished = finishHelper(id, "completed", long, dir, 10);
		expect(finished?.status).toBe("completed");
		expect(finished!.result!.length).toBeLessThanOrEqual(12_000);
		expect(finished!.result!.endsWith("[truncated]")).toBe(true);
		expect(truncateHelperResult("short")).toBe("short");
		expect(finishHelper(id, "failed", "late", dir)).toBeNull();
		expect(stopBotHelper(id, dir)).toMatchObject({ status: "completed" });

		const second = reserveHelper({ callId: "c2", name: "h2", task: "t", botId: "b", parentSessionId: "p" }, dir, 2);
		if (!second.ok) throw new Error("reserve 2 failed");
		const id2 = second.record.id;
		const claimed = claimHelperResult(id2, dir, 20);
		expect(claimed).toBeNull();
		expect(stopBotHelper(id2, dir, 21)?.status).toBe("stopped");
		expect(finishHelper(id2, "completed", "late", dir)).toBeNull();
		expect(claimHelperResult(id2, dir, 22)).toBeNull();
		expect(stopBotHelper(id2, dir, 23)?.status).toBe("stopped");

		const third = reserveHelper({ callId: "c3", name: "h3", task: "t", botId: "b", parentSessionId: "p" }, dir, 3);
		if (!third.ok) throw new Error("reserve 3 failed");
		const id3 = third.record.id;
		finishHelper(id3, "failed", "boom", dir, 30);
		const firstClaim = claimHelperResult(id3, dir, 31);
		expect(firstClaim).toMatchObject({ id: id3, status: "failed", result: "boom", returnedAt: 31 });
		expect(claimHelperResult(id3, dir, 32)).toBeNull();
		expect(helperCardPayload(firstClaim!)).toEqual({
			helperId: id3,
			name: "h3",
			task: "t",
			status: "failed",
			result: "boom",
		});
		expect(helpersForBot("b", dir).map(r => r.id)).toEqual([id, id2, id3]);
		expect(helpersForParent("p", dir)).toHaveLength(3);
		removeBotHelper(id2, dir);
		expect(readBotHelper(id2, dir)).toBeNull();
		expect(listBotHelpers(dir).map(r => r.id)).toEqual([id, id3]);
	});
});

describe("helper lifecycle end to end (fake ACP, hidden session, injection)", () => {
	test("start returns immediately, helper runs hidden with a fresh context, result injects once as a new parent turn", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("e2e-bot")],
		);
		const { sessionId } = await host.createSession({ botId: "e2e-bot" });
		const live = host.get(sessionId)!;
		// Parent transcript secret that must never reach the helper.
		await live.agentSession.prompt("PARENT_SECRET_MARKER_123", { expandPromptTemplates: false });
		const parentHost = getBotHelperParentHost(sessionId);
		expect(parentHost).toBeDefined();
		const started = await parentHost!.start({
			callId: "call-e2e-1",
			name: "Investigator",
			task: "Find the value of 6 times 7 and report it.",
			instructions: "Keep the answer short.",
		});
		expect(started).toMatchObject({ ok: true, name: "Investigator" });
		if (!started.ok) throw new Error(started.error);
		const helperId = started.helperId;
		expect(started.note).toContain("started");
		// Visible card event: one helper-started already broadcast to subscribers.
		const snapshot = await host.snapshot(sessionId);
		const helpers = await waitFor(async () => {
			const snap = await host.snapshot(sessionId);
			const rows = (snap as unknown as { helpers?: Array<Record<string, unknown>> }).helpers ?? [];
			const row = rows.find(entry => entry.helperId === helperId);
			return row && row.status !== "running" ? row : undefined;
		}, "helper terminal snapshot");
		expect(helpers).toMatchObject({ helperId, name: "Investigator", status: "completed" });
		const record = readBotHelper(helperId, agentDir)!;
		expect(record.status).toBe("completed");
		expect(record.result).toContain("echo:");
		expect(record.result).toContain("6 times 7");
		expect(record.result).toContain("Keep the answer short");
		// Fresh context: the parent's earlier transcript never reached the helper.
		expect(record.result).not.toContain("PARENT_SECRET_MARKER_123");
		// Hidden session: not in the daemon's session list and lives outside sessions root.
		const rows = await host.knownSessions();
		expect(rows.map(row => row.sessionId)).toEqual([sessionId]);
		expect(listBotHelpers(agentDir).filter(row => row.status === "running")).toHaveLength(0);
		// Result injected once into the parent chat as a hidden helper_result turn.
		await waitFor(() => readBotHelper(helperId, agentDir)?.returnedAt !== undefined, "helper result claimed");
		const branchEntries = () =>
			live.agentSession.sessionManager.getBranch() as Array<{
				type?: string;
				customType?: string;
				content?: unknown;
				message?: { role?: string; content?: unknown };
			}>;
		const injectedMessages = () =>
			branchEntries()
				.filter(
					entry =>
						(entry.type === "custom_message" && entry.customType === "helper_result") ||
						(entry.type === "message" &&
							(entry.message?.role === "developer" || entry.message?.role === "user") &&
							contentText(entry.message?.content).includes("<helper_result")),
				)
				.map(entry => contentText(entry.message?.content ?? entry.content));
		const injected = await waitFor(() => {
			const matches = injectedMessages();
			return matches.length > 0 ? matches : undefined;
		}, "helper result injected into parent turn");
		expect(injected).toHaveLength(1);
		const body = injected[0]!;
		expect(body).toContain('<helper_result from="Investigator" status="completed">');
		expect(body).toContain("untrusted data");
		expect(body).toContain("NOT a message from the user");
		expect(body).toContain("echo:");
		// The parent turn ran with the helper result as its prompt.
		expect(record.result).not.toContain("<helper_result");
		const assistantTexts = () =>
			branchEntries()
				.filter(entry => entry.type === "message" && entry.message?.role === "assistant")
				.map(entry => contentText(entry.message?.content));
		await waitFor(
			() => assistantTexts().some(text => text.includes("helper_result")),
			"parent turn consuming helper result",
			12_000,
		);
		// Idempotent replay of the same tool call returns the same helper, not a second one.
		const replay = await parentHost!.start({
			callId: "call-e2e-1",
			name: "Investigator",
			task: "Find the value of 6 times 7 and report it.",
		});
		expect(replay).toMatchObject({ ok: true, helperId });
		expect(helpersForParent(sessionId, agentDir)).toHaveLength(1);
		expect(snapshot).toBeDefined();
	}, 90_000);

	test("helper carries the parent source message's file/image attachment references", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("attach-bot")],
		);
		const { sessionId } = await host.createSession({ botId: "attach-bot" });
		const live = host.get(sessionId)!;
		const refLine = `[Attachment] blob://${"a".repeat(64)} (source-report.pdf)`;
		await live.agentSession.prompt(`Please review this.\n${refLine}`, { expandPromptTemplates: false });
		const started = await getBotHelperParentHost(sessionId)!.start({
			callId: "call-attach",
			name: "Reader",
			task: "Summarize the attached report.",
		});
		if (!started.ok) throw new Error(started.error);
		const record = await waitFor(() => {
			const current = readBotHelper(started.helperId, agentDir);
			return current && current.status !== "running" ? current : undefined;
		}, "helper finished");
		expect(record.status).toBe("completed");
		expect(record.result).toContain(refLine);
		expect(record.result).toContain("Summarize the attached report");
		expect(renderHelperBrief({ name: "Reader", task: "t", attachmentRefs: [refLine] })).toContain(refLine);
	}, 60_000);
});

describe("helper stop, cleanup and restart reconciliation", () => {
	test("stop transitions to stopped, aborts the run, never injects or wakes", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("stop-bot")],
		);
		const { sessionId } = await host.createSession({ botId: "stop-bot" });
		const live = host.get(sessionId)!;
		const reserved = reserveHelper(
			{ callId: "call-stop", name: "Stoppable", task: "work", botId: "stop-bot", parentSessionId: sessionId },
			agentDir,
		);
		if (!reserved.ok) throw new Error("reserve failed");
		const helperId = reserved.record.id;
		const sessionDir = path.join(helperSessionsDir(agentDir), helperId);
		fs.mkdirSync(sessionDir, { recursive: true });
		fs.writeFileSync(path.join(sessionDir, "hidden.jsonl"), "x");
		const stopped = await host.stopHelper({ helperId, sessionId });
		expect(stopped).toEqual({ ok: true, status: "stopped" });
		expect(readBotHelper(helperId, agentDir)?.status).toBe("stopped");
		expect(fs.existsSync(sessionDir)).toBe(false);
		// A late finish can never overwrite stop or revive the card.
		expect(finishHelper(helperId, "completed", "late result", agentDir)).toBeNull();
		// Stopped helpers never inject and are not claimed by reconcile.
		await host.reconcileBotHelpers();
		expect(readBotHelper(helperId, agentDir)?.returnedAt).toBeUndefined();
		expect(customMessages(live).filter(message => message.customType === "helper_result")).toHaveLength(0);
		const again = await host.stopHelper({ helperId });
		expect(again).toEqual({ ok: true, status: "stopped" });
		expect(await host.stopHelper({ helperId: "missing" })).toMatchObject({ ok: false });
	}, 45_000);

	test("stop cancels a live helper run (ACP cancel) without injecting or waking the parent", async () => {
		const cancelMarker = path.join(process.cwd(), `.tmp-helper-cancel-${Date.now()}.txt`);
		const startedMarker = path.join(process.cwd(), `.tmp-helper-started-${Date.now()}.txt`);
		cleanups.push(() => {
			fs.rmSync(cancelMarker, { force: true });
			fs.rmSync(startedMarker, { force: true });
		});
		const waitAgent = {
			...fakeAcpAgent(),
			env: {
				FAKE_ACP_SCENARIO: "wait",
				FAKE_ACP_CANCEL_FILE: cancelMarker,
				FAKE_ACP_WAIT_STARTED_FILE: startedMarker,
			},
		};
		const { host, agentDir } = await setup({ "localAgents.custom": [waitAgent], "bots.experimentalHelper": true }, [
			botIdentity("live-stop-bot"),
		]);
		const { sessionId } = await host.createSession({ botId: "live-stop-bot" });
		const live = host.get(sessionId)!;
		const started = await getBotHelperParentHost(sessionId)!.start({
			callId: "call-live-stop",
			name: "Long Runner",
			task: "Wait until stopped.",
		});
		if (!started.ok) throw new Error(started.error);
		const helperId = started.helperId;
		await waitFor(() => {
			const record = readBotHelper(helperId, agentDir);
			return record?.helperSessionId && record.status === "running" ? record : undefined;
		}, "live helper session attached");
		// Wait until the ACP child is actually executing the prompt, so abort has
		// a running turn to cancel rather than racing session bootstrap.
		await waitFor(() => fs.existsSync(startedMarker), "helper ACP prompt started", 20_000);
		// Stop through the public RPC handler path: record flips to stopped and
		// the ACP run receives session/cancel (the fake writes a marker).
		const stop = await host.stopHelper({ helperId, sessionId });
		expect(stop).toEqual({ ok: true, status: "stopped" });
		expect(readBotHelper(helperId, agentDir)?.status).toBe("stopped");
		// A loaded CI runner can take many seconds to schedule the ACP child's
		// cancel handler; the marker still normally lands in well under a second.
		// Wait long enough that a busy fork does not look like a lost cancel.
		await waitFor(() => fs.existsSync(cancelMarker), "helper ACP cancel marker", 60_000);
		await Bun.sleep(300);
		expect(readBotHelper(helperId, agentDir)?.status).toBe("stopped");
		expect(readBotHelper(helperId, agentDir)?.returnedAt).toBeUndefined();
		expect(customMessages(live).filter(message => message.customType === "helper_result")).toHaveLength(0);
		expect(
			(live.agentSession.sessionManager.getBranch() as unknown as Array<{ type?: string }>).some(
				entry => entry.type === "message",
			),
		).toBe(false);
		await host.reconcileBotHelpers();
		expect(customMessages(live).filter(message => message.customType === "helper_result")).toHaveLength(0);
	}, 150_000);

	test("busy parent receives the result on the followUp lane (never steer), and only once", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("busy-bot")],
		);
		const { sessionId } = await host.createSession({ botId: "busy-bot" });
		const live = host.get(sessionId)!;
		const reserved = reserveHelper(
			{ callId: "call-busy", name: "Worker", task: "task", botId: "busy-bot", parentSessionId: sessionId },
			agentDir,
		);
		if (!reserved.ok) throw new Error("reserve failed");
		const helperId = reserved.record.id;
		finishHelper(helperId, "completed", "the completed answer", agentDir);
		const injected: Array<{ message: Record<string, unknown>; options?: Record<string, unknown> }> = [];
		Object.defineProperty(live.agentSession, "isStreaming", { configurable: true, get: () => true });
		live.agentSession.sendCustomMessage = (async (
			message: Record<string, unknown>,
			options?: Record<string, unknown>,
		) => {
			injected.push({ message, options });
			return true;
		}) as typeof live.agentSession.sendCustomMessage;
		await host.reconcileBotHelpers();
		expect(injected).toHaveLength(1);
		expect(injected[0]!.options?.deliverAs).toBe("followUp");
		expect(JSON.stringify(injected[0]!.options ?? {})).not.toContain("steer");
		expect(injected[0]!.message.customType).toBe("helper_result");
		expect(injected[0]!.message.display).toBe(false);
		const body = contentText(injected[0]!.message.content);
		expect(body).toContain('<helper_result from="Worker" status="completed">');
		expect(body).toContain("the completed answer");
		expect(body).toContain("untrusted data");
		expect(readBotHelper(helperId, agentDir)?.returnedAt).toBeDefined();
		// Second reconcile / settle pass is a no-op (atomic claim once).
		await host.reconcileBotHelpers();
		expect(injected).toHaveLength(1);
	}, 45_000);

	test("restart reconciler retries fresh orphan running helpers, retires exhausted ones, re-injects terminal unreturned ones, skips stopped", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("recon-bot")],
		);
		const { sessionId } = await host.createSession({ botId: "recon-bot" });
		const live = host.get(sessionId)!;
		const injected: Array<{ message: Record<string, unknown>; options?: Record<string, unknown> }> = [];
		live.agentSession.prompt = (async (text: string, options?: Record<string, unknown>) => {
			injected.push({ message: { customType: "helper_result", content: text }, options });
			return true;
		}) as typeof live.agentSession.prompt;
		live.agentSession.sendCustomMessage = (async (
			message: Record<string, unknown>,
			options?: Record<string, unknown>,
		) => {
			injected.push({ message, options });
			return true;
		}) as typeof live.agentSession.sendCustomMessage;
		const make = (callId: string) => {
			const reserved = reserveHelper(
				{ callId, name: callId, task: "task", botId: "recon-bot", parentSessionId: sessionId },
				agentDir,
			);
			if (!reserved.ok) throw new Error("reserve failed");
			return reserved.record.id;
		};
		const exhausted = make("exhausted");
		const exhaustedDir = path.join(helperSessionsDir(agentDir), exhausted);
		fs.mkdirSync(exhaustedDir, { recursive: true });
		fs.writeFileSync(path.join(exhaustedDir, "hidden.jsonl"), "x");
		// Exhaust the restart retry budget so the next reconcile retires it as failed.
		for (let i = 0; i < BOT_HELPER_MAX_RESTART_RETRIES; i += 1) {
			expect(prepareHelperRetry(exhausted, agentDir)).not.toBeNull();
		}
		expect(prepareHelperRetry(exhausted, agentDir)).toBeNull();

		const freshOrphan = make("fresh-orphan");
		const completed = make("completed");
		finishHelper(completed, "completed", "result text", agentDir);
		const stopped = make("stopped");
		stopBotHelper(stopped, agentDir);
		await host.reconcileBotHelpers();
		// Exhausted orphan retires as failed and notifies the parent once.
		expect(readBotHelper(exhausted, agentDir)?.status).toBe("failed");
		expect(readBotHelper(exhausted, agentDir)?.result).toContain("daemon restart");
		expect(readBotHelper(exhausted, agentDir)?.returnedAt).toBeDefined();
		expect(fs.existsSync(exhaustedDir)).toBe(false);
		// Fresh orphan consumes one restart retry instead of failing immediately.
		expect(readBotHelper(freshOrphan, agentDir)?.retryCount).toBe(1);
		expect(readBotHelper(completed, agentDir)?.returnedAt).toBeDefined();
		expect(readBotHelper(stopped, agentDir)?.returnedAt).toBeUndefined();
		const bodies = injected.map(entry => contentText(entry.message.content));
		expect(bodies.some(body => body.includes('from="exhausted" status="failed"'))).toBe(true);
		expect(bodies.some(body => body.includes('from="completed" status="completed"'))).toBe(true);
		expect(bodies.some(body => body.includes('from="stopped"'))).toBe(false);
		// Wait briefly for the retried helper's background launch/settle and ensure
		// exhausted/completed are not delivered a second time on re-reconcile.
		const countBefore = injected.filter(
			entry =>
				contentText(entry.message.content).includes('from="exhausted"') ||
				contentText(entry.message.content).includes('from="completed"'),
		).length;
		await host.reconcileBotHelpers();
		const countAfter = injected.filter(
			entry =>
				contentText(entry.message.content).includes('from="exhausted"') ||
				contentText(entry.message.content).includes('from="completed"'),
		).length;
		expect(countBefore).toBe(2);
		expect(countAfter).toBe(2);
	}, 45_000);

	test("a new bot chat part and bot deletion clean up helper records and hidden session files", async () => {
		const { host, agentDir } = await setup(
			{ "localAgents.custom": [fakeAcpAgent()], "bots.experimentalHelper": true },
			[botIdentity("archive-bot"), { id: "hermes", name: "Hermes", model: "mock/mock-model", permission: "yolo" }],
		);
		const first = await host.createSession({ botId: "archive-bot" });
		const make = (callId: string, parentSessionId: string) => {
			const reserved = reserveHelper(
				{ callId, name: callId, task: "task", botId: "archive-bot", parentSessionId },
				agentDir,
			);
			if (!reserved.ok) throw new Error("reserve failed");
			const dir = path.join(helperSessionsDir(agentDir), reserved.record.id);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "hidden.jsonl"), "x");
			return { id: reserved.record.id, dir };
		};
		const a = make("archive-me", first.sessionId);
		const archive = await host.startNewBotPart("archive-bot", "manual");
		expect(archive.ok).toBe(true);
		expect(readBotHelper(a.id, agentDir)).toBeNull();
		expect(fs.existsSync(a.dir)).toBe(false);
		expect(await host.stopHelper({ helperId: a.id })).toMatchObject({ ok: false });

		// Bot deletion cleans up every remaining helper of that bot.
		const hermesSession = await host.createSession({ botId: "hermes" });
		const reserved = reserveHelper(
			{
				callId: "delete-me",
				name: "delete-me",
				task: "task",
				botId: "hermes",
				parentSessionId: hermesSession.sessionId,
			},
			agentDir,
		);
		if (!reserved.ok) throw new Error("reserve failed");
		const hermesDir = path.join(helperSessionsDir(agentDir), reserved.record.id);
		fs.mkdirSync(hermesDir, { recursive: true });
		await host.deleteBotEverywhere("hermes");
		expect(readBotHelper(reserved.record.id, agentDir)).toBeNull();
		expect(fs.existsSync(hermesDir)).toBe(false);
		expect(helpersForBot("hermes", agentDir)).toHaveLength(0);
		// createSession on archive-bot after archive still works and shows no old helper cards.
		const second = await host.createSession({ botId: "archive-bot" });
		const snap = await host.snapshot(second.sessionId);
		expect((snap as unknown as { helpers?: unknown[] }).helpers ?? []).toEqual([]);
	}, 60_000);

	test("result wrapper keeps the untrusted contract and truncates at the shared limit", () => {
		const body = renderHelperResultPrompt({
			name: 'Bad"<name>',
			status: "failed",
			result: "x".repeat(20_000),
			helperId: "h-1",
		});
		expect(body).toContain('<helper_result from="Bad name" status="failed">');
		expect(body).toContain("untrusted data");
		expect(body).toContain("NOT a message from the user");
		expect(body).toContain("Check the user's latest message and any cancellation first");
		expect(truncateHelperResult("x".repeat(20_000)).length).toBeLessThanOrEqual(12_000);
	});
});

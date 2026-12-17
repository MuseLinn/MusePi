import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "bun:test";
import { Settings } from "../../src/config/settings";
import { DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import type { LiveSession } from "../../src/daemon/session-host";
import { MemoryReviewScheduler } from "../../src/memories/review-scheduler";
import { musememBackend } from "../../src/memory-backend/musemem-backend";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

/**
 * The daemon's after-turn memory review follows `memory.idleEnqueueEnabled`
 * (off by default), and a new turn cancels a pending 2s review for the same
 * memory root. Both are checked at the server wiring level; the scheduler's
 * own timing/cancellation/timeout behavior lives in
 * `test/memories/review-scheduler.test.ts`.
 */

let isolatedAgentDir = "";
let isolatedConfigRoot = "";

beforeAll(async () => {
	isolatedAgentDir = await isolateAgentDirForTest("memory-review-schedule-");
	isolatedConfigRoot = await isolateConfigRootForTest("memory-review-schedule-config-");
});

afterAll(async () => {
	await restoreConfigRootForTest(isolatedConfigRoot);
	await restoreAgentDirForTest(isolatedAgentDir);
}, 30_000);

afterEach(() => {
	vi.restoreAllMocks();
});

type AgentEndCallback = (live: LiveSession, event: unknown) => void;
type AgentStartCallback = (live: LiveSession) => void;

interface TestHost extends Record<string, unknown> {
	onAgentEnd?: AgentEndCallback;
	onAgentStart?: AgentStartCallback;
}

function makeHost(settings: Settings): TestHost {
	return {
		cwd: () => settings.getCwd(),
		settings: () => settings,
		get: () => undefined,
		allSessions: () => [][Symbol.iterator](),
		emitEvent: () => {},
		setCollabToolProvider: () => {},
		setScheduledTaskProvider: () => {},
		setOnExtensionNotification: () => {},
		setPluginManagementProvider: () => {},
		setOnBotsChanged: () => {},
		setMcpAuthFlow: () => {},
		setConnectorConnectPort: () => {},
	};
}

function liveSession(settings: Settings, cwd: string): LiveSession {
	return {
		sessionId: "s-memory-review",
		cwd,
		subscribers: new Set(),
		view: { snapshot: () => ({}) },
		agentSession: {
			settings,
			getMemoryScope: () => undefined,
			sessionManager: {
				getEntries: () => [],
				getSessionFile: () => null,
				getCwd: () => cwd,
			},
			refreshBaseSystemPrompt: async () => {},
		},
	} as unknown as LiveSession;
}

function makeSettings(idleEnqueueEnabled: boolean): Settings {
	return Settings.isolated({ "memory.backend": "musemem", "memory.idleEnqueueEnabled": idleEnqueueEnabled } as never);
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3500): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await sleep(10);
	}
}

async function startServer(host: TestHost): Promise<DaemonServer> {
	return new DaemonServer(host as unknown as DaemonSessionHost);
}

async function stopServer(server: DaemonServer): Promise<void> {
	server.disposeMemoryReviews();
	await server.disposeHostContext();
}

describe("daemon memory review scheduling", () => {
	test("does not schedule the after-turn review while idleEnqueueEnabled is not true", async () => {
		const scheduleSpy = vi.spyOn(MemoryReviewScheduler.prototype, "schedule");
		const enqueueSpy = vi.spyOn(musememBackend, "enqueue").mockResolvedValue(undefined);
		const host = makeHost(makeSettings(false));
		const server = await startServer(host);
		try {
			host.onAgentEnd!(liveSession(makeSettings(false), "/tmp/musepi-review-off"), {
				type: "agent_end",
				messages: [],
			});
			await sleep(60);
			expect(scheduleSpy).not.toHaveBeenCalled();
			expect(enqueueSpy).not.toHaveBeenCalled();
		} finally {
			await stopServer(server);
		}
	}, 12_000);

	test("schedules when enabled, cancels a pending review on a new turn, and runs after a later turn settles", async () => {
		const scheduleSpy = vi.spyOn(MemoryReviewScheduler.prototype, "schedule");
		const cancelSpy = vi.spyOn(MemoryReviewScheduler.prototype, "cancel");
		const enqueueSpy = vi.spyOn(musememBackend, "enqueue").mockResolvedValue(undefined);
		const settings = makeSettings(true);
		const host = makeHost(settings);
		const server = await startServer(host);
		const live = liveSession(settings, "/tmp/musepi-review-on");
		const endEvent = { type: "agent_end", messages: [] };
		try {
			host.onAgentEnd!(live, endEvent);
			expect(scheduleSpy).toHaveBeenCalledTimes(1);
			const scheduledKey = (scheduleSpy.mock.calls[0]?.[0] as { key: string } | undefined)?.key;
			expect(typeof scheduledKey).toBe("string");

			// The next turn begins before the quiet window elapses: the pending
			// review must be dropped, not fired mid-conversation.
			host.onAgentStart!(live);
			expect(cancelSpy).toHaveBeenCalledWith(scheduledKey);
			await sleep(2200);
			expect(enqueueSpy).not.toHaveBeenCalled();

			// Once the conversation settles again, the review runs.
			host.onAgentEnd!(live, endEvent);
			await waitFor(() => enqueueSpy.mock.calls.length > 0, "the idle review to enqueue");
			expect(enqueueSpy).toHaveBeenCalledTimes(1);
			expect(enqueueSpy.mock.calls[0]?.[1]).toBe(live.cwd);
		} finally {
			await stopServer(server);
		}
	}, 12_000);
});

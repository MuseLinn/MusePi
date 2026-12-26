import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathIsWithin } from "@musepi/pi-utils";
import type { SessionStreamEvent } from "@musepi/sdk";
import { clearMemoryActivityListenersForTests, reportMemoryActivity } from "../../src/memory-backend/activity";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import { MODELS_YML } from "../helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

const daemon = isolateDaemonDirForTest("memory-activity-daemon-", import.meta.dir, "memory-activity stream tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../../src/daemon/session-host");
const { daemonDir } = daemon;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	clearMemoryActivityListenersForTests();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createHostWithTwoSessions() {
	if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside ${daemonDir}`);
	}
	const configRoot = await isolateConfigRootForTest("memory-activity-config-");
	const agentDir = await isolateAgentDirForTest("memory-activity-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "memory-activity-cwd-"));
	cleanups.push(() => fs.promises.rm(cwd, { recursive: true, force: true }));

	const host = new DaemonSessionHost({ cwd });
	cleanups.push(() => host.dispose());

	const first = await host.createSession({ modelPattern: "mock/mock-model" });
	const second = await host.createSession({ modelPattern: "mock/mock-model" });
	const liveA = host.get(first.sessionId);
	const liveB = host.get(second.sessionId);
	if (!liveA || !liveB) throw new Error("expected two live sessions");
	return { sessionA: first.sessionId, liveA, liveB };
}

describe("DaemonSessionHost memory-activity stream forwarding", () => {
	it("scopes session-owned notices, fans out unscoped notices, isolates throwing subscribers, and unsubscribes on dispose", async () => {
		const { sessionA, liveA, liveB } = await createHostWithTwoSessions();
		const receivedA: SessionStreamEvent[] = [];
		const receivedB: SessionStreamEvent[] = [];

		liveA.subscribers.set("sub-a", event => {
			if (event.kind === "memory-activity") receivedA.push(event);
		});
		liveB.subscribers.set("sub-b-throw", () => {
			throw new Error("socket closed");
		});
		liveB.subscribers.set("sub-b", event => {
			if (event.kind === "memory-activity") receivedB.push(event);
		});

		reportMemoryActivity({
			kind: "learned",
			backend: "musemem",
			scope: "bot",
			count: 1,
			sessionId: sessionA,
		});

		expect(receivedA).toHaveLength(1);
		expect(receivedB).toHaveLength(0);
		expect(receivedA[0]).toMatchObject({
			kind: "memory-activity",
			seq: 0,
			payload: {
				kind: "learned",
				backend: "musemem",
				scope: "bot",
				count: 1,
			},
		});
		if (receivedA[0]?.kind !== "memory-activity") throw new Error("expected memory-activity envelope");
		expect(typeof receivedA[0].payload.at).toBe("number");

		reportMemoryActivity({
			kind: "consolidated",
			backend: "musemem",
			scope: "project",
		});

		expect(receivedA).toHaveLength(2);
		expect(receivedB).toHaveLength(1);
		if (receivedB[0]?.kind !== "memory-activity") throw new Error("expected memory-activity envelope");
		expect(receivedB[0].payload).toMatchObject({
			kind: "consolidated",
			backend: "musemem",
			scope: "project",
		});
		expect("count" in receivedB[0].payload).toBe(false);

		liveA.dispose();
		reportMemoryActivity({
			kind: "cleared",
			backend: "musemem",
			scope: "group",
			count: 2,
		});

		expect(receivedA).toHaveLength(2);
		expect(receivedB).toHaveLength(2);
		expect(receivedB[1]).toMatchObject({
			kind: "memory-activity",
			seq: 0,
			payload: {
				kind: "cleared",
				backend: "musemem",
				scope: "group",
				count: 2,
			},
		});
	}, 30_000);
});

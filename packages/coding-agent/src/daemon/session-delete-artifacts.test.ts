import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, getSessionsDir, pathIsWithin } from "@musepi/pi-utils";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import { compressFileToZst } from "../session/session-compression";
import { AgentsService } from "./services/agents-service";
import type { DaemonSessionHost as DaemonHost } from "./session-host";

// session-host freezes JOURNAL_DIR at import, so isolate the daemon dir before loading it.
const daemon = isolateDaemonDirForTest("delete-artifacts-daemon-", import.meta.dir, "session delete artifact tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("./session-host");
const { daemonDir } = daemon;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostForTest(): Promise<{ host: DaemonHost; agentDir: string; cwd: string }> {
	if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside isolated daemon dir ${daemonDir}.`);
	}
	const configRoot = await isolateConfigRootForTest("delete-artifacts-config-");
	const agentDir = await isolateAgentDirForTest("delete-artifacts-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "delete-artifacts-cwd-"));
	cleanups.push(() => fs.promises.rm(cwd, { recursive: true, force: true }));
	const host = new DaemonSessionHost({ cwd });
	cleanups.push(() => host.dispose());
	return { host, agentDir, cwd };
}

function sessionJsonl(id: string, cwd: string, extraPad = false): string {
	const lines = [
		JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd }),
		JSON.stringify({
			type: "message",
			message: { role: "assistant", content: extraPad ? [{ type: "text", text: "pad ".repeat(200) }] : [] },
		}),
	];
	return `${lines.join("\n")}\n`;
}

async function exists(target: string): Promise<boolean> {
	return fs.promises.stat(target).then(
		() => true,
		() => false,
	);
}

describe("DaemonSessionHost.deleteSession artifact cleanup", () => {
	it("removes plain .jsonl, compressed .jsonl.zst, cascaded depth-3 subagent, and their artifact dirs without touching siblings", async () => {
		const { host, agentDir, cwd } = await hostForTest();
		const projectDir = path.join(getSessionsDir(agentDir), "test-proj");
		await fs.promises.mkdir(projectDir, { recursive: true });

		// 1. Plain session + sibling artifacts dir with spill log
		const plainId = "plain-session-1";
		const plainBase = path.join(projectDir, `2026-01-01T00-00-00-000Z_${plainId}`);
		await Bun.write(`${plainBase}.jsonl`, sessionJsonl(plainId, cwd));
		await fs.promises.mkdir(plainBase, { recursive: true });
		await Bun.write(path.join(plainBase, "0.bash.log"), "spill output");

		// 2. Compressed .jsonl.zst session + sibling artifacts dir
		const zstId = "zst-session-2";
		const zstBase = path.join(projectDir, `2026-01-02T00-00-00-000Z_${zstId}`);
		await Bun.write(`${zstBase}.jsonl`, sessionJsonl(zstId, cwd, true));
		await compressFileToZst(`${zstBase}.jsonl`, { minBytes: 64 });
		await fs.promises.mkdir(zstBase, { recursive: true });
		await Bun.write(path.join(zstBase, "1.read.log"), "compressed session spill");

		// 3. Parent + depth-3 compressed subagent .jsonl.zst + subagent artifacts dir
		const parentId = "parent-session-3";
		const parentBase = path.join(projectDir, `2026-01-03T00-00-00-000Z_${parentId}`);
		await Bun.write(`${parentBase}.jsonl`, sessionJsonl(parentId, cwd));
		await fs.promises.mkdir(parentBase, { recursive: true });
		const subId = "sub-session-3";
		const subBase = path.join(parentBase, `2026-01-03T00-01-00-000Z_${subId}`);
		await Bun.write(`${subBase}.jsonl`, sessionJsonl(subId, cwd, true));
		await compressFileToZst(`${subBase}.jsonl`, { minBytes: 64 });
		await fs.promises.mkdir(subBase, { recursive: true });
		await Bun.write(path.join(subBase, "0.eval.log"), "subagent spill");

		// 4. Unrelated sibling session + artifacts dir
		const keepId = "keep-session-4";
		const keepBase = path.join(projectDir, `2026-01-04T00-00-00-000Z_${keepId}`);
		await Bun.write(`${keepBase}.jsonl`, sessionJsonl(keepId, cwd));
		await fs.promises.mkdir(keepBase, { recursive: true });
		await Bun.write(path.join(keepBase, "0.bash.log"), "keep me");

		await host.deleteSession(plainId);
		await host.deleteSession(zstId);
		await host.deleteSession(parentId);

		expect(await exists(`${plainBase}.jsonl`)).toBe(false);
		expect(await exists(plainBase)).toBe(false);
		expect(await exists(`${zstBase}.jsonl.zst`)).toBe(false);
		expect(await exists(zstBase)).toBe(false);
		expect(await exists(`${parentBase}.jsonl`)).toBe(false);
		expect(await exists(`${subBase}.jsonl.zst`)).toBe(false);
		expect(await exists(subBase)).toBe(false);
		expect(await exists(parentBase)).toBe(false);

		expect(await exists(`${keepBase}.jsonl`)).toBe(true);
		expect(await exists(keepBase)).toBe(true);
		expect(await exists(path.join(keepBase, "0.bash.log"))).toBe(true);
	});

	it("knownSessions preserves compressed .jsonl.zst idle sessions and AgentsService.transcript reads compressed subagents", async () => {
		const { host, agentDir, cwd } = await hostForTest();
		const projectDir = path.join(getSessionsDir(agentDir), "test-proj");
		await fs.promises.mkdir(projectDir, { recursive: true });

		const parentId = "compressed-parent-1";
		const parentBase = path.join(projectDir, `2026-01-05T00-00-00-000Z_${parentId}`);
		await Bun.write(`${parentBase}.jsonl`, sessionJsonl(parentId, cwd, true));
		await compressFileToZst(`${parentBase}.jsonl`, { minBytes: 64 });

		await fs.promises.mkdir(parentBase, { recursive: true });
		const subId = "compressed-sub-1";
		const subFile = path.join(parentBase, `${subId}.jsonl`);
		const subPayload = sessionJsonl(subId, cwd, true);
		await Bun.write(subFile, subPayload);
		await compressFileToZst(subFile, { minBytes: 64 });

		const rows = await host.knownSessions();
		expect(rows.some(row => row.sessionId === parentId)).toBe(true);

		const agentsService = new AgentsService(host);
		const transcript = await agentsService.transcript({
			agentId: subId,
			parentSessionId: parentId,
			fromByte: 0,
		});
		expect(transcript.error).toBeUndefined();
		expect(transcript.text).toBe(subPayload);
		expect(transcript.newSize).toBe(Buffer.byteLength(subPayload));
	});
});

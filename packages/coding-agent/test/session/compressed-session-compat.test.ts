import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectSubSessions } from "@musepi/pi-coding-agent/export/html";
import { hasResolvableTranscript } from "@musepi/pi-coding-agent/internal-urls/registry-helpers";
import { AgentRegistry } from "@musepi/pi-coding-agent/registry/agent-registry";
import { registerPersistedSubagents } from "@musepi/pi-coding-agent/registry/persisted-agents";
import { importedRecord, loadImportLedger, recordImportedSession } from "@musepi/pi-coding-agent/session/import-ledger";
import { compressFileToZst, readTranscriptChunk } from "@musepi/pi-coding-agent/session/session-compression";
import { readTerminalBreadcrumbEntry } from "@musepi/pi-coding-agent/session/session-paths";
import { AgentOutputManager } from "@musepi/pi-coding-agent/task/output-manager";
import { getTerminalSessionsDir } from "@musepi/pi-utils";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

const tempDirs: string[] = [];
const registeredIds: string[] = [];
let configRoot: string | undefined;
let agentDir: string | undefined;
let savedZellijPane: string | undefined;
let savedZellijSession: string | undefined;

function makeTempDir(prefix = "musepi-zst-compat-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeSessionLines(id: string, extraText = "payload ".repeat(200)): string {
	return `${[
		JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" }),
		JSON.stringify({
			type: "session_init",
			id: "init-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:01.000Z",
			agent: "reviewer",
			task: "# Target\nCheck compressed transcript compatibility",
		}),
		JSON.stringify({
			type: "message",
			id: "m-1",
			parentId: "init-1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "assistant",
				provider: "test",
				model: "m",
				stopReason: "stop",
				content: [{ type: "text", text: extraText }],
				usage: {
					input: 10,
					output: 20,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 30,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			},
		}),
	].join("\n")}\n`;
}

beforeEach(async () => {
	savedZellijPane = process.env.ZELLIJ_PANE_ID;
	savedZellijSession = process.env.ZELLIJ_SESSION_NAME;
	configRoot = await isolateConfigRootForTest("zst-compat-config-");
	agentDir = await isolateAgentDirForTest("zst-compat-agent-");
});

afterEach(async () => {
	const registry = AgentRegistry.global();
	for (const id of registeredIds.splice(0)) registry.unregister(id);
	if (savedZellijPane === undefined) delete process.env.ZELLIJ_PANE_ID;
	else process.env.ZELLIJ_PANE_ID = savedZellijPane;
	if (savedZellijSession === undefined) delete process.env.ZELLIJ_SESSION_NAME;
	else process.env.ZELLIJ_SESSION_NAME = savedZellijSession;
	if (agentDir) await restoreAgentDirForTest(agentDir);
	if (configRoot) await restoreConfigRootForTest(configRoot);
	agentDir = undefined;
	configRoot = undefined;
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("compressed session compatibility", () => {
	it("readTranscriptChunk paginates plain and .jsonl.zst transcripts, enforces cap, and reports ENOENT", async () => {
		const dir = makeTempDir();
		const plain = path.join(dir, "plain.jsonl");
		const compressed = path.join(dir, "cold.jsonl");
		const content = `${JSON.stringify({ n: 1, pad: "a".repeat(40) })}\n${JSON.stringify({ n: 2, pad: "b".repeat(40) })}\n${JSON.stringify({ n: 3, pad: "c".repeat(40) })}\n`;
		await Bun.write(plain, content);
		await Bun.write(compressed, content);
		await compressFileToZst(compressed, { minBytes: 32 });
		expect(fs.existsSync(compressed)).toBe(false);
		expect(fs.existsSync(`${compressed}.zst`)).toBe(true);

		for (const target of [plain, compressed]) {
			const first = await readTranscriptChunk(target, 0, 80);
			expect(first.ok).toBe(true);
			if (!first.ok) continue;
			expect(first.text.endsWith("\n")).toBe(true);
			expect(JSON.parse(first.text.trim())).toEqual({ n: 1, pad: "a".repeat(40) });

			const rest = await readTranscriptChunk(target, first.newSize, 4096);
			expect(rest.ok).toBe(true);
			if (!rest.ok) continue;
			expect(first.text + rest.text).toBe(content);
			expect(rest.newSize).toBe(Buffer.byteLength(content));

			const atEof = await readTranscriptChunk(target, rest.newSize, 4096);
			expect(atEof).toEqual({ ok: true, text: "", newSize: Buffer.byteLength(content) });

			const tooLarge = await readTranscriptChunk(target, 0, 10);
			expect(tooLarge.ok).toBe(false);
			if (!tooLarge.ok) expect(tooLarge.reason).toBe("entry_too_large");
		}

		const missing = await readTranscriptChunk(path.join(dir, "missing.jsonl"), 0, 1024);
		expect(missing.ok).toBe(false);
		if (!missing.ok) {
			expect(missing.reason).toBe("error");
			expect(missing.error).toContain("ENOENT");
		}
	});

	it("importedRecord preserves entries whose session file is compressed to .jsonl.zst", async () => {
		const dir = makeTempDir();
		const sessionFile = path.join(dir, "imported.jsonl");
		await Bun.write(sessionFile, makeSessionLines("imp-1"));
		await compressFileToZst(sessionFile, { minBytes: 32 });
		await recordImportedSession(
			{ source: "claude", sourceId: "src-1", sessionId: "imp-1", sessionFile, importedAt: 1 },
			dir,
		);
		const ledger = await loadImportLedger(dir);
		expect(importedRecord(ledger, "claude", "src-1")?.sessionId).toBe("imp-1");
	});

	it("readTerminalBreadcrumbEntry resolves compressed .jsonl.zst breadcrumb targets", async () => {
		const dir = makeTempDir();
		const sessionFile = path.join(dir, "crumb.jsonl");
		await Bun.write(sessionFile, makeSessionLines("crumb-1"));
		await compressFileToZst(sessionFile, { minBytes: 32 });

		delete process.env.ZELLIJ_SESSION_NAME;
		process.env.ZELLIJ_PANE_ID = "zst-compat-pane";
		const terminalDir = getTerminalSessionsDir();
		await fs.promises.mkdir(terminalDir, { recursive: true });
		await Bun.write(path.join(terminalDir, "zellij-zst-compat-pane"), `${dir}\n${sessionFile}\n`);

		const entry = await readTerminalBreadcrumbEntry();
		expect(entry).toEqual({ cwd: dir, sessionFile, exists: true, fresh: false });
	});

	it("collectSubSessions loads compressed .jsonl.zst subagents and deduplicates plain + .zst", async () => {
		const dir = makeTempDir();
		const parent = path.join(dir, "parent.jsonl");
		const artDir = path.join(dir, "parent");
		await fs.promises.mkdir(artDir, { recursive: true });

		const coldSub = path.join(artDir, "ColdSub.jsonl");
		await Bun.write(coldSub, makeSessionLines("cold-sub"));
		await compressFileToZst(coldSub, { minBytes: 32 });

		const dupSub = path.join(artDir, "DupSub.jsonl");
		await Bun.write(dupSub, makeSessionLines("dup-sub"));
		await Bun.write(`${dupSub}.zst`, await Bun.zstdCompress(Buffer.from(makeSessionLines("dup-sub"))));

		const subs = await collectSubSessions(`${parent}.zst`);
		expect(Object.keys(subs).sort()).toEqual(["ColdSub", "DupSub"]);
		expect(subs.ColdSub?.header?.id).toBe("cold-sub");
		expect(subs.DupSub?.header?.id).toBe("dup-sub");
	});

	it("registerPersistedSubagents registers compressed subagents/advisors and discovers .md.zst outputs", async () => {
		const dir = makeTempDir();
		const parent = path.join(dir, "parent.jsonl");
		const artDir = path.join(dir, "parent");
		await fs.promises.mkdir(artDir, { recursive: true });

		const sub = path.join(artDir, "ZstWorker.jsonl");
		await Bun.write(sub, makeSessionLines("zst-worker"));
		await compressFileToZst(sub, { minBytes: 32 });
		const subOutput = path.join(artDir, "ZstWorker.md");
		await Bun.write(subOutput, "worker report\n".repeat(120));
		await compressFileToZst(subOutput, { minBytes: 32 });

		const advisor = path.join(artDir, "__advisor.jsonl");
		await Bun.write(advisor, makeSessionLines("advisor-1"));
		await compressFileToZst(advisor, { minBytes: 32 });

		const registry = AgentRegistry.global();
		registeredIds.push("ZstWorker", "Main/advisor");
		await registerPersistedSubagents(registry, `${parent}.zst`);

		const workerRef = registry.get("ZstWorker");
		expect(workerRef?.sessionFile).toBe(sub);
		expect(workerRef?.history?.outputPath).toBe(`${subOutput}.zst`);
		const advisorRef = registry.get("Main/advisor");
		expect(advisorRef?.kind).toBe("advisor");
		expect(advisorRef?.sessionFile).toBe(advisor);
	});

	it("hasResolvableTranscript returns true when a parked ref's sessionFile is compressed as .jsonl.zst", async () => {
		const dir = makeTempDir();
		const sub = path.join(dir, "ParkedZst.jsonl");
		await Bun.write(sub, makeSessionLines("parked-zst"));
		await compressFileToZst(sub, { minBytes: 32 });

		const registry = AgentRegistry.global();
		registeredIds.push("ParkedZst");
		registry.register({
			id: "ParkedZst",
			displayName: "ParkedZst",
			kind: "sub",
			session: null,
			sessionFile: sub,
			status: "parked",
		});

		expect(await hasResolvableTranscript("ParkedZst")).toBe(true);
	});

	it("AgentOutputManager reserves IDs from compressed .jsonl.zst and .md.zst files", async () => {
		const dir = makeTempDir();
		await Bun.write(path.join(dir, "Reviewer.jsonl.zst"), "zst");
		await Bun.write(path.join(dir, "Auditor.md.zst"), "zst");

		const mgr = new AgentOutputManager(() => dir);
		expect(await mgr.allocate("Reviewer")).toBe("Reviewer-2");
		expect(await mgr.allocate("Auditor")).toBe("Auditor-2");
	});
});

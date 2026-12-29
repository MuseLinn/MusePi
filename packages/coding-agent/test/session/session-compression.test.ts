import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { readTranscriptSessionId, resolveSubagentTranscript } from "../../src/daemon/subagent-transcripts";
import { readRpcSubagentTranscript } from "../../src/modes/rpc/rpc-subagents";
import {
	compressedPathOf,
	compressFileToZst,
	materializePlainFile,
	readMaybeCompressedSlices,
	readMaybeCompressedText,
} from "../../src/session/session-compression";
import { loadSessionFile, visitEntriesFromFileStream } from "../../src/session/session-loader";
import { copySessionArtifacts, SessionManager } from "../../src/session/session-manager";
import { FileSessionStorage } from "../../src/session/session-storage";
import { serializeTitleSlot } from "../../src/session/session-title-slot";
import { readSubagentAgentName, resetSubagentAgentNameCache } from "../../src/session/subagent-agent-name";

let tempDir: string;

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-zstd-"));
	resetSubagentAgentNameCache();
});

afterEach(async () => {
	await fs.rm(tempDir, { recursive: true, force: true });
});

function sampleSessionContent(id: string, repeat = 120): string {
	const slot = serializeTitleSlot({ title: `Title ${id}`, source: "user", updatedAt: "2026-01-01T00:00:00.000Z" });
	const header = JSON.stringify({
		type: "session",
		version: 3,
		id,
		timestamp: "2026-01-01T00:00:00.000Z",
		cwd: tempDir,
	});
	const init = JSON.stringify({ type: "session_init", agent: "sonic", systemPrompt: "x".repeat(512) });
	const user = JSON.stringify({
		type: "message",
		id: "m1",
		message: { role: "user", content: `hello world ${"lorem ipsum ".repeat(repeat)}` },
	});
	const assistant = JSON.stringify({
		type: "message",
		id: "m2",
		message: { role: "assistant", content: [{ type: "text", text: "done" }] },
	});
	return `${slot}${header}\n${init}\n${user}\n${assistant}\n`;
}

describe("session-compression", () => {
	test("compresses cold file in place while preserving mtime and round-trips transparently", async () => {
		const file = path.join(tempDir, "session-a.jsonl");
		const content = sampleSessionContent("session-a");
		await Bun.write(file, content);
		const oldTime = new Date("2026-02-01T12:00:00.000Z");
		await fs.utimes(file, oldTime, oldTime);

		const res = await compressFileToZst(file, { level: 9, minBytes: 128 });
		expect(res.skipped).toBe(false);
		expect(res.compressedBytes).toBeLessThan(res.rawBytes);
		expect(await Bun.file(file).exists()).toBe(false);
		expect(await Bun.file(res.compressedPath).exists()).toBe(true);

		const compressedStat = await fs.stat(res.compressedPath);
		expect(Math.abs(compressedStat.mtimeMs - oldTime.getTime())).toBeLessThan(1000);
		expect(await readMaybeCompressedText(file)).toBe(content);

		const [head, tail] = await readMaybeCompressedSlices(file, 128, 128);
		expect(head.length).toBe(128);
		expect(tail.length).toBe(128);
		expect(head).toBe(content.slice(0, 128));
		expect(tail).toBe(content.slice(-128));

		const materialized = await materializePlainFile(file);
		expect(materialized).toBe(true);
		expect(await Bun.file(file).exists()).toBe(true);
		expect(await Bun.file(res.compressedPath).exists()).toBe(false);
		expect(await Bun.file(file).text()).toBe(content);
		const restoredStat = await fs.stat(file);
		expect(Math.abs(restoredStat.mtimeMs - oldTime.getTime())).toBeLessThan(1000);
	});

	test("skips files smaller than minBytes or incompressible payloads", async () => {
		const tiny = path.join(tempDir, "tiny.jsonl");
		await Bun.write(tiny, "hi\n");
		const skippedSmall = await compressFileToZst(tiny, { minBytes: 1024 });
		expect(skippedSmall.skipped).toBe(true);
		expect(await Bun.file(tiny).exists()).toBe(true);
	});

	test("FileSessionStorage exposes compressed .jsonl.zst transparently and materializes on write", async () => {
		const storage = new FileSessionStorage();
		const sessionFile = path.join(tempDir, "store.jsonl");
		const content = sampleSessionContent("store");
		await Bun.write(sessionFile, content);
		await compressFileToZst(sessionFile, { minBytes: 64 });

		expect(storage.existsSync(sessionFile)).toBe(true);
		expect(await storage.exists(sessionFile)).toBe(true);
		expect(storage.listFilesSync(tempDir, "*.jsonl")).toEqual([sessionFile]);
		expect(storage.statSync(sessionFile).size).toBeGreaterThan(0);
		expect(await storage.readText(sessionFile)).toBe(content);

		await storage.updateSessionTitle(sessionFile, {
			title: "Renamed Title",
			source: "user",
			updatedAt: "2026-03-01T00:00:00.000Z",
		});
		expect(await Bun.file(sessionFile).exists()).toBe(true);
		expect(await Bun.file(compressedPathOf(sessionFile)).exists()).toBe(false);
		expect(await storage.readText(sessionFile)).toContain("Renamed Title");

		await compressFileToZst(sessionFile, { minBytes: 64 });
		const writer = storage.openWriter(sessionFile, { flags: "a" });
		await writer.append(
			`${JSON.stringify({ type: "message", id: "m3", message: { role: "user", content: "next" } })}\n`,
		);
		await writer.close();
		expect(await Bun.file(sessionFile).exists()).toBe(true);
		expect(await Bun.file(compressedPathOf(sessionFile)).exists()).toBe(false);
		expect(await storage.readText(sessionFile)).toContain('"m3"');

		await compressFileToZst(sessionFile, { minBytes: 64 });
		const renamed = path.join(tempDir, "store-renamed.jsonl");
		await storage.rename(sessionFile, renamed);
		expect(await Bun.file(compressedPathOf(renamed)).exists()).toBe(true);
		expect(await Bun.file(compressedPathOf(sessionFile)).exists()).toBe(false);

		const artifactsDir = renamed.slice(0, -6);
		await fs.mkdir(artifactsDir, { recursive: true });
		await Bun.write(path.join(artifactsDir, "0.bash.log.zst"), await Bun.zstdCompress(Buffer.from("out")));
		await storage.deleteSessionWithArtifacts(renamed);
		expect(storage.existsSync(renamed)).toBe(false);
		expect(await fs.stat(artifactsDir).catch(() => null)).toBeNull();
	});

	test("session-loader, subagent helpers, and SessionManager.moveTo support .jsonl.zst", async () => {
		const sessionDir = path.join(tempDir, "proj-a");
		const nextSessionDir = path.join(tempDir, "proj-b");
		await fs.mkdir(sessionDir, { recursive: true });
		await fs.mkdir(nextSessionDir, { recursive: true });

		const sessionFile = path.join(sessionDir, "2026-01-01T00-00-00_parent1.jsonl");
		await Bun.write(sessionFile, sampleSessionContent("parent1"));
		const artifactsDir = sessionFile.slice(0, -6);
		await fs.mkdir(artifactsDir, { recursive: true });
		const subFile = path.join(artifactsDir, "Sonic.jsonl");
		await Bun.write(subFile, sampleSessionContent("sub-child-1"));

		await compressFileToZst(sessionFile, { minBytes: 64 });
		await compressFileToZst(subFile, { minBytes: 64 });

		const loaded = await loadSessionFile(sessionFile);
		expect(loaded.entries.length).toBeGreaterThanOrEqual(4);
		expect(loaded.entries[0]?.type).toBe("session");

		const visited: string[] = [];
		await visitEntriesFromFileStream(sessionFile, entry => {
			visited.push(entry.type);
		});
		expect(visited).toContain("session");
		expect(visited).toContain("message");

		expect(await readSubagentAgentName(subFile)).toBe("sonic");
		expect(await resolveSubagentTranscript(sessionFile, "sub-child-1")).toBe(subFile);
		expect(await readTranscriptSessionId(subFile)).toBe("sub-child-1");

		const manager = await SessionManager.open(sessionFile);
		const newCwd = path.join(tempDir, "new-cwd");
		await manager.moveTo(newCwd, nextSessionDir);
		const movedPath = manager.getSessionFile();
		expect(movedPath).toBe(path.join(nextSessionDir, "2026-01-01T00-00-00_parent1.jsonl"));
		expect(await Bun.file(movedPath!).exists()).toBe(true);
		expect(await Bun.file(compressedPathOf(movedPath!)).exists()).toBe(false);
		expect(await Bun.file(compressedPathOf(sessionFile)).exists()).toBe(false);
		expect(manager.getCwd()).toBe(newCwd);
		await manager.close();
	});

	test("readRpcSubagentTranscript paginates and resets .jsonl.zst transcripts cleanly", async () => {
		const file = path.join(tempDir, "rpc-sub.jsonl");
		const content = sampleSessionContent("rpc-sub", 40);
		await Bun.write(file, content);
		await compressFileToZst(file, { minBytes: 64 });

		const full = await readRpcSubagentTranscript(file, 0);
		expect(full.reset).toBe(false);
		expect(full.entries.length).toBeGreaterThanOrEqual(4);
		expect(full.nextByte).toBe(Buffer.byteLength(content, "utf8"));

		const titleSlotEnd = content.indexOf("\n") + 1;
		const headerEnd = content.indexOf("\n", titleSlotEnd) + 1;
		const paged = await readRpcSubagentTranscript(file, headerEnd);
		expect(paged.reset).toBe(false);
		expect(paged.entries.length).toBe(full.entries.length - 1);

		const overshot = await readRpcSubagentTranscript(file, full.nextByte + 1024);
		expect(overshot.reset).toBe(true);
		expect(overshot.entries.length).toBe(full.entries.length);
	});

	test("copySessionArtifacts hardlinks immutable artifacts and copies nested transcripts, and FileSessionStorage accepts direct .jsonl.zst paths", async () => {
		const srcSession = path.join(tempDir, "src-parent.jsonl");
		const dstSession = path.join(tempDir, "dst-parent.jsonl");
		const srcArt = srcSession.slice(0, -6);
		const dstArt = dstSession.slice(0, -6);
		await fs.mkdir(srcArt, { recursive: true });
		await Bun.write(path.join(srcArt, "0.bash.log"), "immutable log");
		await Bun.write(path.join(srcArt, "child.jsonl"), '{"type":"session","id":"c"}\n');

		await copySessionArtifacts(`${srcSession}.zst`, dstSession);
		expect((await fs.stat(path.join(dstArt, "0.bash.log"))).ino).toBe(
			(await fs.stat(path.join(srcArt, "0.bash.log"))).ino,
		);
		expect((await fs.stat(path.join(dstArt, "child.jsonl"))).ino).not.toBe(
			(await fs.stat(path.join(srcArt, "child.jsonl"))).ino,
		);

		const storage = new FileSessionStorage();
		const target = path.join(tempDir, "direct-zst.jsonl");
		const content = sampleSessionContent("direct-zst");
		await Bun.write(target, content);
		await compressFileToZst(target, { minBytes: 64 });
		const directZst = compressedPathOf(target);

		expect(storage.existsSync(directZst)).toBe(true);
		expect(await storage.exists(directZst)).toBe(true);
		expect(await storage.readText(directZst)).toBe(content);
		const [head] = await storage.readTextSlices(directZst, 64, 0);
		expect(head).toBe(content.slice(0, 64));
	});
});

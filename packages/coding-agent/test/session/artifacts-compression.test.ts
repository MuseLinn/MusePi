import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AgentProtocolHandler } from "../../src/internal-urls/agent-protocol";
import { ArtifactProtocolHandler } from "../../src/internal-urls/artifact-protocol";
import { parseInternalUrl } from "../../src/internal-urls/parse";
import { registerArtifactsDir } from "../../src/internal-urls/registry-helpers";
import { ArtifactManager, copyArtifactsDirPreferHardlink } from "../../src/session/artifacts";
import { compressFileToZst } from "../../src/session/session-compression";

let tempDir: string;
const disposers: Array<() => void> = [];

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifacts-zst-"));
});

afterEach(async () => {
	for (const dispose of disposers.splice(0)) dispose();
	await fs.rm(tempDir, { recursive: true, force: true });
});

describe("artifact compression and hardlink fork", () => {
	test("ArtifactManager continues numeric IDs past compressed .log.zst files", async () => {
		const dir = path.join(tempDir, "session-art");
		await fs.mkdir(dir, { recursive: true });
		const logPath = path.join(dir, "4.bash.log");
		await Bun.write(logPath, "output line\n".repeat(100));
		await compressFileToZst(logPath, { minBytes: 64 });

		const manager = new ArtifactManager(dir);
		const nextId = await manager.save("fresh output", "bash");
		expect(nextId).toBe("5");
		expect(await manager.getPath("4")).toBe(path.join(dir, "4.bash.log.zst"));
	});

	test("ArtifactProtocolHandler decompresses .log.zst inline and materializes on pathOnly", async () => {
		const dir = path.join(tempDir, "art-proto");
		await fs.mkdir(dir, { recursive: true });
		const logPath = path.join(dir, "2.bash.log");
		const payload = "artifact payload line\n".repeat(80);
		await Bun.write(logPath, payload);
		await compressFileToZst(logPath, { minBytes: 64 });

		disposers.push(registerArtifactsDir(dir));
		const handler = new ArtifactProtocolHandler();

		const inline = await handler.resolve(parseInternalUrl("artifact://2"));
		expect(inline.content).toBe(payload);
		expect(await Bun.file(logPath).exists()).toBe(false);

		const pathOnly = await handler.resolve(parseInternalUrl("artifact://2"), { pathOnly: true });
		expect(pathOnly.sourcePath).toBe(logPath);
		expect(pathOnly.size).toBe(Buffer.byteLength(payload, "utf-8"));
		expect(await Bun.file(logPath).exists()).toBe(true);
		expect(await Bun.file(logPath).text()).toBe(payload);
	});

	test("AgentProtocolHandler reads and completes .md.zst outputs", async () => {
		const dir = path.join(tempDir, "agent-proto");
		await fs.mkdir(dir, { recursive: true });
		const mdPath = path.join(dir, "Reviewer.md");
		const payload = `{"verdict":"ok","notes":"${"clean ".repeat(60)}"}`;
		await Bun.write(mdPath, payload);
		await compressFileToZst(mdPath, { minBytes: 64 });

		disposers.push(registerArtifactsDir(dir));
		const handler = new AgentProtocolHandler();

		const completions = await handler.complete();
		expect(completions.map(c => c.value)).toContain("Reviewer");

		const resolved = await handler.resolve(parseInternalUrl("agent://Reviewer?q=.verdict"));
		expect(resolved.contentType).toBe("application/json");
		expect(JSON.parse(resolved.content)).toBe("ok");
	});

	test("copyArtifactsDirPreferHardlink hardlinks immutable artifacts and copies transcripts", async () => {
		const src = path.join(tempDir, "src");
		const dst = path.join(tempDir, "dst");
		await fs.mkdir(path.join(src, "nested"), { recursive: true });
		const logFile = path.join(src, "0.bash.log");
		const mdZst = path.join(src, "Agent.md.zst");
		const subJsonl = path.join(src, "nested", "child.jsonl");
		await Bun.write(logFile, "log-bytes");
		await Bun.write(mdZst, await Bun.zstdCompress(Buffer.from("agent-notes".repeat(20))));
		await Bun.write(subJsonl, '{"type":"session","id":"child"}\n');

		await copyArtifactsDirPreferHardlink(src, dst);

		const srcLogStat = await fs.stat(logFile);
		const dstLogStat = await fs.stat(path.join(dst, "0.bash.log"));
		expect(dstLogStat.ino).toBe(srcLogStat.ino);

		const srcMdStat = await fs.stat(mdZst);
		const dstMdStat = await fs.stat(path.join(dst, "Agent.md.zst"));
		expect(dstMdStat.ino).toBe(srcMdStat.ino);

		const srcJsonlStat = await fs.stat(subJsonl);
		const dstJsonlStat = await fs.stat(path.join(dst, "nested", "child.jsonl"));
		expect(dstJsonlStat.ino).not.toBe(srcJsonlStat.ino);
	});
});

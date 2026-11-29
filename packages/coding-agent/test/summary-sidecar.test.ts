import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionSummary } from "@musepi/pi-wire";
import { readSummarySidecar, summarySidecarPath, writeSummarySidecar } from "../src/daemon/summary-sidecar";

/**
 * 摘要 sidecar 的读写与守卫。
 *
 * 重点是那条**写前重比签名**：读转录与写结果之间又落进来一条消息时，这份摘要
 * 是对着旧转录生成的，写下去就会被缓存当成最新。这是整套缓存唯一能自证新鲜的
 * 地方，所以它必须失败得干脆。
 */

const dirs: string[] = [];

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-summary-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const summary: SessionSummary = {
	intents: [
		{
			title: "并行调研",
			initialIntent: "同时开两个聊天",
			progress: ["第一个已停止"],
			nextSteps: [],
			ranges: [[1, 3]],
			status: "active",
			verified: null,
			lastTouchedTurn: 3,
			originTurn: 1,
		},
	],
	constraints: [],
};

describe("summary sidecar", () => {
	it("round-trips a summary with its signature and turn mark", async () => {
		const dir = tempDir();
		const sig = { mtimeMs: 100, generation: 200 };
		const wrote = await writeSummarySidecar("s1", dir, { summary, signature: sig, generatedAt: 5, turnMark: 3 }, sig);
		expect(wrote).toBe(true);
		const back = await readSummarySidecar("s1", dir);
		expect(back?.summary.intents[0]?.title).toBe("并行调研");
		expect(back?.turnMark).toBe(3);
	});

	it("refuses to write when the transcript moved during generation", async () => {
		const dir = tempDir();
		const generatedFor = { mtimeMs: 100, generation: 200 };
		const now = { mtimeMs: 150, generation: 200 };
		const wrote = await writeSummarySidecar(
			"s1",
			dir,
			{ summary, signature: generatedFor, generatedAt: 5, turnMark: 3 },
			now,
		);
		// 拒绝写入，而不是写一份会被当成最新的旧摘要。
		expect(wrote).toBe(false);
		expect(await readSummarySidecar("s1", dir)).toBeNull();
	});

	it("refuses to write when the content generation moved but mtime did not", async () => {
		const dir = tempDir();
		const generatedFor = { mtimeMs: 100, generation: 200 };
		const now = { mtimeMs: 100, generation: 201 };
		expect(
			await writeSummarySidecar("s1", dir, { summary, signature: generatedFor, generatedAt: 5, turnMark: 3 }, now),
		).toBe(false);
	});

	it("treats a missing or corrupt sidecar as no summary, never as an error", async () => {
		const dir = tempDir();
		expect(await readSummarySidecar("absent", dir)).toBeNull();
		fs.writeFileSync(summarySidecarPath("broken", dir), "{not json");
		// 一份摘要读不出来绝不能让会话打不开。
		expect(await readSummarySidecar("broken", dir)).toBeNull();
	});

	it("rejects a file whose shape is wrong", async () => {
		const dir = tempDir();
		fs.writeFileSync(summarySidecarPath("shape", dir), JSON.stringify({ summary: { nope: true }, signature: {} }));
		expect(await readSummarySidecar("shape", dir)).toBeNull();
	});
});

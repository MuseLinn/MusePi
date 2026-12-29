import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getSessionEntry, listSessionFiles, parseSessionFile } from "../src/parser";

let tempDir: string;

beforeEach(async () => {
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-stats-zst-"));
});

afterEach(async () => {
	await fs.rm(tempDir, { recursive: true, force: true });
});

describe("stats parser zstd support", () => {
	test("lists, parses, and looks up entries in .jsonl.zst transcripts", async () => {
		const projectDir = path.join(tempDir, "--work--demo--");
		await fs.mkdir(projectDir, { recursive: true });
		const canonical = path.join(projectDir, "1700000000000_s1.jsonl");
		const content = `${[
			JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z" }),
			JSON.stringify({
				type: "message",
				id: "u1",
				timestamp: "2026-01-01T00:00:01.000Z",
				message: { role: "user", content: "hello" },
			}),
			JSON.stringify({
				type: "message",
				id: "a1",
				parentId: "u1",
				timestamp: "2026-01-01T00:00:02.000Z",
				message: {
					role: "assistant",
					model: "claude-sonnet-4",
					provider: "anthropic",
					api: "anthropic-messages",
					stopReason: "stop",
					content: [{ type: "text", text: "ok" }],
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 15,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				},
			}),
		].join("\n")}\n`;

		await Bun.write(`${canonical}.zst`, await Bun.zstdCompress(Buffer.from(content), { level: 9 }));

		const files = await listSessionFiles(projectDir);
		expect(files).toEqual([canonical]);

		const parsed = await parseSessionFile(canonical, 0);
		expect(parsed.stats).toHaveLength(1);
		expect(parsed.userStats).toHaveLength(1);
		expect(parsed.newOffset).toBe(Buffer.byteLength(content, "utf-8"));

		const incremental = await parseSessionFile(canonical, parsed.newOffset);
		expect(incremental.stats).toHaveLength(0);
		expect(incremental.userStats).toHaveLength(0);

		const entry = await getSessionEntry(canonical, "a1");
		expect(entry && "id" in entry ? entry.id : null).toBe("a1");
	});
});

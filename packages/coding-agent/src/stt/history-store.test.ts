/** Dictation history store contracts: append/list/prune/delete against a temp JSONL file. */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	appendSttHistoryEntry,
	clearSttHistory,
	deleteSttHistoryEntry,
	listSttHistoryEntries,
	type SttHistoryDraft,
} from "./history-store";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

async function tempFile(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-stt-history-"));
	dirs.push(dir);
	return path.join(dir, "stt-history.jsonl");
}

function draft(finalText: string, extra: Partial<SttHistoryDraft> = {}): SttHistoryDraft {
	return {
		rawText: `raw:${finalText}`,
		finalText,
		replacedCount: 0,
		cleaned: false,
		enhanced: false,
		processingMs: 12,
		audioSeconds: 3,
		modelKey: "balanced",
		source: "composer",
		...extra,
	};
}

describe("stt history store", () => {
	test("append assigns id/ts and list returns newest first", async () => {
		const file = await tempFile();
		const first = await appendSttHistoryEntry(file, draft("第一句"), 7, 1_000);
		const second = await appendSttHistoryEntry(file, draft("第二句"), 7, 2_000);
		expect(first?.id).toBeTruthy();
		expect(second?.ts).toBe(2_000);
		const listed = await listSttHistoryEntries(file, { retentionDays: 7, now: 3_000 });
		expect(listed.map(entry => entry.finalText)).toEqual(["第二句", "第一句"]);
	});

	test("empty final text stores nothing", async () => {
		const file = await tempFile();
		expect(await appendSttHistoryEntry(file, draft("  "), 7)).toBeNull();
		expect(await listSttHistoryEntries(file, { retentionDays: 7 })).toEqual([]);
	});

	test("retention prunes expired entries on list and append; 0 keeps forever", async () => {
		const file = await tempFile();
		const day = 86_400_000;
		await appendSttHistoryEntry(file, draft("旧"), 0, 0);
		await appendSttHistoryEntry(file, draft("新"), 0, 8 * day);
		expect((await listSttHistoryEntries(file, { retentionDays: 7, now: 8 * day })).map(e => e.finalText)).toEqual([
			"新",
		]);
		expect((await listSttHistoryEntries(file, { retentionDays: 0, now: 8 * day })).map(e => e.finalText)).toEqual([
			"新",
			"旧",
		]);
	});

	test("query matches raw and final text case-insensitively", async () => {
		const file = await tempFile();
		await appendSttHistoryEntry(file, draft("Deploy Cordis", { rawText: "扣子聘部署" }), 7, 1_000);
		await appendSttHistoryEntry(file, draft("晚饭吃什么"), 7, 2_000);
		expect(
			(await listSttHistoryEntries(file, { query: "cordis", retentionDays: 7, now: 3_000 })).map(e => e.finalText),
		).toEqual(["Deploy Cordis"]);
		expect((await listSttHistoryEntries(file, { query: "扣子", retentionDays: 7, now: 3_000 })).length).toBe(1);
		expect((await listSttHistoryEntries(file, { query: "不存在", retentionDays: 7, now: 3_000 })).length).toBe(0);
	});

	test("corrupt lines are skipped, valid entries survive", async () => {
		const file = await tempFile();
		await appendSttHistoryEntry(file, draft("完好"), 7, 1_000);
		await fs.appendFile(file, "{not json\n\n", "utf8");
		const listed = await listSttHistoryEntries(file, { retentionDays: 7, now: 2_000 });
		expect(listed.map(entry => entry.finalText)).toEqual(["完好"]);
	});

	test("delete removes one entry, clear empties the store", async () => {
		const file = await tempFile();
		const kept = await appendSttHistoryEntry(file, draft("保留"), 7, 1_000);
		const gone = await appendSttHistoryEntry(file, draft("删除"), 7, 2_000);
		expect(await deleteSttHistoryEntry(file, gone?.id ?? "")).toBe(true);
		expect(await deleteSttHistoryEntry(file, gone?.id ?? "")).toBe(false);
		const remaining = await listSttHistoryEntries(file, { retentionDays: 7, now: 3_000 });
		expect(remaining.length).toBe(1);
		expect(remaining.map(entry => entry.id)).toEqual(kept ? [kept.id] : []);
		await clearSttHistory(file);
		expect((await listSttHistoryEntries(file, { retentionDays: 0 })).length).toBe(0);
	});

	test("malformed draft fields are coerced instead of stored raw", async () => {
		const file = await tempFile();
		const stored = await appendSttHistoryEntry(
			file,
			draft("文本", { replacedCount: "x" as never, cleaned: 1 as never, processingMs: undefined as never }),
			7,
			1_000,
		);
		expect(stored?.replacedCount).toBe(0);
		expect(stored?.cleaned).toBe(false);
		expect(stored?.processingMs).toBe(0);
	});
});

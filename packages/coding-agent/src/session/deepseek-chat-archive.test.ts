import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import { DEFAULT_DEEPSEEK_CHAT_LIMITS, extractDeepseekChatExport } from "./deepseek-chat-archive";
import { DeepseekChatImportError, type DeepseekChatImportFailureReason } from "./deepseek-chat-format";

const INDEX = JSON.stringify([{ id: "c1", inserted_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" }]);

function writeZip(entries: Record<string, Uint8Array>): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-zip-"));
	cleanup.push(dir);
	const file = path.join(dir, "deepseek_data-test.zip");
	fs.writeFileSync(file, zipSync(entries));
	return file;
}

const cleanup: string[] = [];

afterEach(() => {
	for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function expectReason(
	promise: Promise<unknown>,
	reason: DeepseekChatImportFailureReason,
): Promise<void> {
	try {
		await promise;
		throw new Error("should have thrown");
	} catch (error) {
		expect(error).toBeInstanceOf(DeepseekChatImportError);
		expect((error as DeepseekChatImportError).reason).toBe(reason);
	}
}

describe("extractDeepseekChatExport", () => {
	it("extracts wanted entries and reports the index", async () => {
		const file = writeZip({
			"manifest.json": strToU8(JSON.stringify({ export_format_version: 3 })),
			"chat_session_index.json": strToU8(INDEX),
			"chat_sessions/c1.json": strToU8("{}"),
			"user.json": strToU8('{"secret":true}'),
			"chat_sessions/c1_files/pic.png": new Uint8Array([1, 2, 3]),
			"chat_sessions/c1_files/notes.txt": strToU8("skip me"),
		});
		const extracted = await extractDeepseekChatExport(file);
		cleanup.push(extracted.dir);
		expect(extracted.totalConversations).toBe(1);
		expect(extracted.rows[0]?.id).toBe("c1");
		expect(fs.existsSync(path.join(extracted.dir, "chat_sessions/c1.json"))).toBe(true);
		expect(fs.existsSync(path.join(extracted.dir, "user.json"))).toBe(false);
		expect(fs.existsSync(path.join(extracted.dir, "chat_sessions/c1_files/pic.png"))).toBe(true);
		expect(fs.existsSync(path.join(extracted.dir, "chat_sessions/c1_files/notes.txt"))).toBe(false);
	});

	it("rejects a missing manifest and a wrong version", async () => {
		const noManifest = writeZip({ "chat_session_index.json": strToU8(INDEX) });
		await expectReason(extractDeepseekChatExport(noManifest), "missing-manifest");

		const wrongVersion = writeZip({
			"manifest.json": strToU8(JSON.stringify({ export_format_version: 2 })),
			"chat_session_index.json": strToU8(INDEX),
		});
		await expectReason(extractDeepseekChatExport(wrongVersion), "unsupported-version");
	});

	it("rejects an oversize entry and a traversal entry", async () => {
		const oversize = writeZip({
			"manifest.json": strToU8(JSON.stringify({ export_format_version: 3 })),
			"chat_session_index.json": strToU8(INDEX),
			"chat_sessions/c1.json": strToU8("x".repeat(64)),
		});
		await expectReason(
			extractDeepseekChatExport(oversize, { ...DEFAULT_DEEPSEEK_CHAT_LIMITS, maxEntryBytes: 16 }),
			"too-large",
		);

		const traversal = writeZip({
			"manifest.json": strToU8(JSON.stringify({ export_format_version: 3 })),
			"chat_session_index.json": strToU8(INDEX),
			"../evil.json": strToU8("{}"),
		});
		await expectReason(extractDeepseekChatExport(traversal), "unreadable-archive");
	});

	it("rejects garbage bytes as an unreadable archive", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-zip-"));
		cleanup.push(dir);
		const file = path.join(dir, "junk.zip");
		fs.writeFileSync(file, "not a zip at all");
		await expectReason(extractDeepseekChatExport(file), "unreadable-archive");
	});
});

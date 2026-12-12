import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	convertConversation,
	DeepseekChatImportError,
	type ExportConversationFile,
	parseConversationFile,
	parseExportIndex,
	parseExportManifest,
	selectBranch,
} from "./deepseek-chat-format";
import { DeepseekChatStore } from "./deepseek-chat-store";
import { persistForeignSession } from "./foreign-session-import";

function conversation(overrides: Partial<ExportConversationFile> = {}): ExportConversationFile {
	return {
		id: "conv1",
		title: "你好世界",
		insertedAt: "2026-12-01T00:00:00Z",
		messages: [
			{
				id: 1,
				parentId: null,
				role: "USER",
				status: "FINISHED",
				insertedAt: "2026-12-01T01:00:00Z",
				fragments: [{ type: "REQUEST", content: "今天几号？" }],
			},
			{
				id: 2,
				parentId: 1,
				role: "ASSISTANT",
				status: "FINISHED",
				insertedAt: "2026-12-01T01:00:05Z",
				fragments: [
					{ type: "THINK", content: "想一下", elapsed_secs: 2 },
					{ type: "RESPONSE", content: "今天是周一。" },
				],
			},
		],
		...overrides,
	};
}

function converter() {
	let counter = 0;
	return { createId: () => `id-${++counter}` };
}

describe("deepseek chat export format", () => {
	it("validates the manifest and names a wrong version", () => {
		expect(parseExportManifest({ export_format_version: 3 })).toBe(3);
		try {
			parseExportManifest({ export_format_version: 2 });
			throw new Error("should have thrown");
		} catch (error) {
			expect(error).toBeInstanceOf(DeepseekChatImportError);
			expect((error as DeepseekChatImportError).reason).toBe("unsupported-version");
		}
		expect(() => parseExportManifest({ nope: true })).toThrow();
	});

	it("parses index rows to epoch milliseconds", () => {
		const rows = parseExportIndex([
			{ id: "a", inserted_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" },
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.updatedAt).toBe(Date.parse("2026-01-02T00:00:00Z"));
		expect(() => parseExportIndex([{ id: "a", inserted_at: "x", updated_at: "2026-01-02T00:00:00Z" }])).toThrow();
	});

	it("selects the current branch and rejects broken trees", () => {
		const file = parseConversationFile({
			id: "c",
			title: null,
			current_message_id: 3,
			inserted_at: "2026-01-01T00:00:00Z",
			messages: [
				{
					id: 1,
					parent_id: null,
					role: "USER",
					status: "FINISHED",
					inserted_at: "2026-01-01T00:00:00Z",
					fragments: [],
				},
				{
					id: 2,
					parent_id: 1,
					role: "ASSISTANT",
					status: "FINISHED",
					inserted_at: "2026-01-01T00:00:00Z",
					fragments: [],
				},
				{
					id: 3,
					parent_id: 2,
					role: "USER",
					status: "FINISHED",
					inserted_at: "2026-01-01T00:00:00Z",
					fragments: [],
				},
				{
					id: 4,
					parent_id: 2,
					role: "USER",
					status: "FINISHED",
					inserted_at: "2026-01-01T00:00:00Z",
					fragments: [],
				},
			],
		});
		expect(selectBranch(file).map(m => m.id)).toEqual([1, 2, 3]);

		const broken = parseConversationFile({
			id: "c",
			title: null,
			inserted_at: "2026-01-01T00:00:00Z",
			messages: [
				{
					id: 1,
					parent_id: 9,
					role: "USER",
					status: "FINISHED",
					inserted_at: "2026-01-01T00:00:00Z",
					fragments: [],
				},
			],
		});
		expect(() => selectBranch(broken)).toThrow(/does not exist/);
	});

	it("converts thinking, text and search/open calls in fragment order", async () => {
		const file = conversation({
			messages: [
				{
					id: 1,
					parentId: null,
					role: "USER",
					status: "FINISHED",
					insertedAt: "2026-12-01T01:00:00Z",
					fragments: [{ type: "REQUEST", content: "查一下天气并打开页面" }],
				},
				{
					id: 2,
					parentId: 1,
					role: "ASSISTANT",
					status: "FINISHED",
					insertedAt: "2026-12-01T01:00:05Z",
					fragments: [
						{ type: "THINK", content: "先搜" },
						{
							type: "TOOL_SEARCH",
							queries: ["北京天气"],
							results: [{ url: "https://example.com/wx", title: "天气", snippet: "晴" }],
							status: "FINISHED",
						},
						{ type: "TOOL_OPEN", status: "FINISHED", url: "https://example.com/wx", title: "天气页" },
						{ type: "READ_LINK", results: [{ url: "https://example.com/a", title: "甲" }] },
						{ type: "RESPONSE", content: "晴天。" },
					],
				},
			],
		});
		const converted = await convertConversation(file, converter());
		expect(converted.title).toBe("你好世界");
		expect(converted.messages.map(m => m.role)).toEqual(["user", "assistant", "toolResult", "toolResult"]);
		const assistant = converted.messages[1];
		expect(assistant?.role).toBe("assistant");
		if (assistant?.role !== "assistant") throw new Error("expected assistant");
		expect(assistant.provider).toBe("deepseek-chat-export");
		expect(assistant.content.map(b => b.type)).toEqual(["thinking", "text", "text", "toolCall", "toolCall"]);
		const searchResult = converted.messages[2];
		if (searchResult?.role !== "toolResult") throw new Error("expected toolResult");
		expect(searchResult.toolName).toBe("web_search");
		expect(searchResult.isError).toBe(false);
		expect(JSON.stringify(searchResult.details)).toContain("https://example.com/wx");
		const openResult = converted.messages[3];
		if (openResult?.role !== "toolResult") throw new Error("expected toolResult");
		expect(openResult.toolName).toBe("web_fetch");
		expect(JSON.stringify(openResult.content)).toContain("not included in the DeepSeek chat export");
	});

	it("drops content-filtered pairs and errors unfinished replies", async () => {
		const file = conversation({
			messages: [
				{
					id: 1,
					parentId: null,
					role: "USER",
					status: "FINISHED",
					insertedAt: "2026-12-01T01:00:00Z",
					fragments: [{ type: "REQUEST", content: "被过滤的问题" }],
				},
				{
					id: 2,
					parentId: 1,
					role: "ASSISTANT",
					status: "CONTENT_FILTER",
					insertedAt: "2026-12-01T01:00:05Z",
					fragments: [{ type: "RESPONSE", content: "被撤回" }],
				},
				{
					id: 3,
					parentId: 2,
					role: "USER",
					status: "FINISHED",
					insertedAt: "2026-12-01T02:00:00Z",
					fragments: [{ type: "REQUEST", content: "正常问题" }],
				},
				{
					id: 4,
					parentId: 3,
					role: "ASSISTANT",
					status: "FAILED",
					insertedAt: "2026-12-01T02:00:05Z",
					fragments: [{ type: "RESPONSE", content: "没写完" }],
				},
			],
		});
		const converted = await convertConversation(file, converter());
		expect(converted.messages).toHaveLength(2);
		const errored = converted.messages[1];
		if (errored?.role !== "assistant") throw new Error("expected assistant error");
		expect(errored.stopReason).toBe("error");
		expect(errored.errorMessage).toContain("DEEPSEEK_EXPORT_FAILED");
		expect(errored.content).toEqual([]);
	});

	it("embeds saved images and notes the rest as attachments", async () => {
		const file = conversation({
			messages: [
				{
					id: 1,
					parentId: null,
					role: "USER",
					status: "FINISHED",
					insertedAt: "2026-12-01T01:00:00Z",
					fragments: [
						{ type: "REQUEST", content: "看图" },
						{
							type: "FILE",
							files: [
								{
									id: "f1",
									file_name: "a.png",
									file_size: 3,
									is_image: true,
									export_path: "chat_sessions/c_files/a.png",
								},
								{ id: "f2", file_name: "b.pdf", file_size: 10, is_image: false, export_path: null },
							],
						},
					],
				},
			],
		});
		const converted = await convertConversation(file, {
			...converter(),
			readImage: async exportPath =>
				exportPath.endsWith("a.png") ? { dataBase64: "QUJD", mimeType: "image/png" } : undefined,
		});
		const user = converted.messages[0];
		if (user?.role !== "user") throw new Error("expected user");
		const content = user.content as Array<{ type: string; text?: string }>;
		expect(content[0]?.type).toBe("image");
		expect(JSON.stringify(content)).toContain("b.pdf");
	});
});

describe("DeepseekChatStore", () => {
	let dir: string;
	let workspace: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-store-"));
		workspace = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-ws-"));
		fs.mkdirSync(path.join(dir, "chat_sessions"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "chat_session_index.json"),
			JSON.stringify([
				{ id: "old", inserted_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z" },
				{ id: "new", inserted_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" },
			]),
		);
		for (const id of ["old", "new"]) {
			fs.writeFileSync(
				path.join(dir, "chat_sessions", `${id}.json`),
				JSON.stringify({
					id,
					title: `标题 ${id}`,
					inserted_at: "2026-12-01T00:00:00Z",
					messages: [
						{
							id: 1,
							parent_id: null,
							role: "USER",
							status: "FINISHED",
							inserted_at: "2026-12-01T01:00:00Z",
							fragments: [{ type: "REQUEST", content: "问题" }],
						},
						{
							id: 2,
							parent_id: 1,
							role: "ASSISTANT",
							status: "FINISHED",
							inserted_at: "2026-12-01T01:00:05Z",
							fragments: [{ type: "RESPONSE", content: "回答" }],
						},
					],
				}),
			);
		}
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		fs.rmSync(workspace, { recursive: true, force: true });
	});

	it("lists newest first and caps the count", async () => {
		const store = new DeepseekChatStore(dir, { maxSessions: 1 });
		const listed = await store.list();
		expect(listed.map(info => info.id)).toEqual(["new"]);
		expect(listed[0]?.cwd).toBe("");
	});

	it("loads a conversation and persists it under the fallback workspace", async () => {
		const store = new DeepseekChatStore(dir);
		const [first] = await store.list();
		if (!first) throw new Error("expected one listed conversation");
		const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-sessions-"));
		try {
			const imported = await persistForeignSession(store, first, {
				fallbackCwd: workspace,
				sessionDir,
			});
			expect(imported.getCwd()).toBe(workspace);
			const entries = imported.getEntries();
			const messages = entries.filter(entry => entry.type === "message");
			expect(messages).toHaveLength(2);
		} finally {
			fs.rmSync(sessionDir, { recursive: true, force: true });
		}
	});
});

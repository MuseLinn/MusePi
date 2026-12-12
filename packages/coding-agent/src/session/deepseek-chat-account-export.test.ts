import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	createDeepseekChatAccountClient,
	type DeepseekChatAccountClient,
	type DeepseekChatExportTask,
	downloadAccountExport,
} from "./deepseek-chat-account-export";
import { DEFAULT_DEEPSEEK_CHAT_LIMITS } from "./deepseek-chat-archive";
import { DeepseekChatImportError } from "./deepseek-chat-format";

const staged: string[] = [];
afterEach(() => {
	for (const file of staged.splice(0)) fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stubFetch(handler: (url: string) => Response): typeof fetch {
	return (async (input: string | URL | Request) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return handler(url);
	}) as typeof fetch;
}

describe("createDeepseekChatAccountClient", () => {
	it("maps export outcomes and rejects a stale credential", async () => {
		const created = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com",
			token: "tok",
			fetchFn: stubFetch(() => jsonResponse({ code: 0, data: { biz_code: 0, biz_data: null } })),
		});
		expect(await created.requestExport(new AbortController().signal)).toBe("created");

		const exists = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com/",
			token: "tok",
			fetchFn: stubFetch(() => jsonResponse({ code: 0, data: 2 })),
		});
		expect(await exists.requestExport(new AbortController().signal)).toBe("exists");

		const stale = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com",
			token: "tok",
			fetchFn: stubFetch(() => jsonResponse({ code: 401 }, 401)),
		});
		await expect(stale.requestExport(new AbortController().signal)).rejects.toMatchObject({
			reason: "signed-out",
		});
	});

	it("parses export tasks and rejects an unfetchable download link", async () => {
		const running = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com",
			token: "tok",
			fetchFn: stubFetch(() => jsonResponse({ code: 0, data: { status: "PENDING" } })),
		});
		expect(await running.readExport(new AbortController().signal)).toEqual({ status: "running" });

		const finished = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com",
			token: "tok",
			fetchFn: stubFetch(() =>
				jsonResponse({
					code: 0,
					data: {
						status: "FINISHED",
						history_download_url: "https://cdn.example.com/x.zip",
						exported_at: 1765000000,
					},
				}),
			),
		});
		expect(await finished.readExport(new AbortController().signal)).toEqual({
			status: "finished",
			downloadUrl: "https://cdn.example.com/x.zip",
			exportedAt: 1765000000000,
		});

		const bogus = createDeepseekChatAccountClient({
			origin: "https://chat.deepseek.com",
			token: "tok",
			fetchFn: stubFetch(() =>
				jsonResponse({
					code: 0,
					data: { status: "FINISHED", history_download_url: "http://evil.example.com/x.zip", exported_at: 1 },
				}),
			),
		});
		await expect(bogus.readExport(new AbortController().signal)).rejects.toMatchObject({
			reason: "account-request-failed",
		});
	});
});

function stubClient(
	tasks: DeepseekChatExportTask[],
	outcome: "created" | "exists" = "created",
): DeepseekChatAccountClient {
	let reads = 0;
	return {
		requestExport: async () => outcome,
		readExport: async () => tasks[Math.min(reads++, tasks.length - 1)] as DeepseekChatExportTask,
	};
}

const zipFetch = stubFetch(() => new Response(new Uint8Array([80, 75, 3, 4, 9, 9]), { status: 200 }));

describe("downloadAccountExport", () => {
	it("downloads a finished export and reports reuse", async () => {
		const client = stubClient(
			[{ status: "finished", downloadUrl: "https://cdn.example.com/x.zip", exportedAt: 1765000000000 }],
			"exists",
		);
		const result = await downloadAccountExport(
			client,
			{ limits: DEFAULT_DEEPSEEK_CHAT_LIMITS, fetchFn: zipFetch },
			new AbortController().signal,
		);
		staged.push(result.archivePath);
		expect(result.reused).toBe(true);
		expect(result.exportedAt).toBe(1765000000000);
		expect(fs.readFileSync(result.archivePath).byteLength).toBe(6);
	});

	it("re-requests once after a failed task", async () => {
		const client = stubClient([
			{ status: "failed" },
			{ status: "finished", downloadUrl: "https://cdn.example.com/x.zip", exportedAt: 5 },
		]);
		const result = await downloadAccountExport(
			client,
			{ limits: DEFAULT_DEEPSEEK_CHAT_LIMITS, fetchFn: zipFetch, pollIntervalMs: 1 },
			new AbortController().signal,
		);
		staged.push(result.archivePath);
		expect(result.reused).toBe(false);
	});

	it("fails a second failed task as export-failed", async () => {
		const client = stubClient([{ status: "failed" }]);
		await expect(
			downloadAccountExport(
				client,
				{ limits: DEFAULT_DEEPSEEK_CHAT_LIMITS, fetchFn: zipFetch, pollIntervalMs: 1 },
				new AbortController().signal,
			),
		).rejects.toMatchObject({ reason: "export-failed" });
	});

	it("times out a task that never finishes", async () => {
		const client = stubClient([{ status: "running" }]);
		await expect(
			downloadAccountExport(
				client,
				{ limits: DEFAULT_DEEPSEEK_CHAT_LIMITS, fetchFn: zipFetch, pollIntervalMs: 1, waitTimeoutMs: 5 },
				new AbortController().signal,
			),
		).rejects.toBeInstanceOf(DeepseekChatImportError);
	});
});

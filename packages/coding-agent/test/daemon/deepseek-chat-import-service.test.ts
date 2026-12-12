import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import {
	type DeepseekChatImportJobState,
	DeepseekChatImportService,
} from "../../src/daemon/services/deepseek-chat-import-service";

function conversationFile(id: string, bad = false): Uint8Array {
	return strToU8(
		JSON.stringify({
			id,
			title: `对话 ${id}`,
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
					fragments: bad ? [{ type: "TOOL_SEARCH", results: [] }] : [{ type: "RESPONSE", content: "回答" }],
				},
			],
		}),
	);
}

function exportZip(ids: readonly string[], badIds: readonly string[] = []): Uint8Array {
	const entries: Record<string, Uint8Array> = {
		"manifest.json": strToU8(JSON.stringify({ export_format_version: 3 })),
		"chat_session_index.json": strToU8(
			JSON.stringify(
				ids.map((id, i) => ({
					id,
					inserted_at: "2026-12-01T00:00:00Z",
					updated_at: `2026-12-0${i + 2}T00:00:00Z`,
				})),
			),
		),
	};
	for (const id of ids) entries[`chat_sessions/${id}.json`] = conversationFile(id, badIds.includes(id));
	return zipSync(entries);
}

async function pollDone(service: DeepseekChatImportService, jobId: string): Promise<DeepseekChatImportJobState> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const state = service.status({ jobId });
		if (state.state !== "running") return state;
		if (Date.now() > deadline) throw new Error("import job did not settle");
		await new Promise(resolve => setTimeout(resolve, 15));
	}
}

describe("DeepseekChatImportService", () => {
	let root: string;
	let workspace: string;
	let sessionDir: string;

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-deepseek-svc-"));
		workspace = path.join(root, "ws");
		sessionDir = path.join(root, "sessions");
		fs.mkdirSync(workspace, { recursive: true });
		fs.mkdirSync(sessionDir, { recursive: true });
	});

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function service(
		overrides: Partial<ConstructorParameters<typeof DeepseekChatImportService>[0]> = {},
	): DeepseekChatImportService {
		return new DeepseekChatImportService({
			hostCwd: () => workspace,
			accountToken: () => undefined,
			sessionDir,
			...overrides,
		});
	}

	it("reports limits and refuses account import without a token", async () => {
		const svc = service();
		expect(svc.limits().accountAvailable).toBe(false);
		expect(svc.limits().maxSessions).toBe(1000);
		await expect(svc.importAccount({})).rejects.toMatchObject({ reason: "signed-out" });
	});

	it("refuses a missing workspace before starting a job", async () => {
		const svc = service();
		const zipPath = path.join(root, "deepseek_data.zip");
		fs.writeFileSync(zipPath, exportZip(["a"]));
		await expect(svc.importFile({ path: zipPath, cwd: path.join(root, "nope") })).rejects.toMatchObject({
			reason: "workspace-not-found",
		});
	});

	it("imports a ZIP export, skipping a malformed conversation", async () => {
		const svc = service();
		const zipPath = path.join(root, "deepseek_data.zip");
		fs.writeFileSync(zipPath, exportZip(["good1", "bad", "good2"], ["bad"]));
		const { jobId } = await svc.importFile({ path: zipPath });
		const state = await pollDone(svc, jobId);
		expect(state.state).toBe("done");
		expect(state.result).toMatchObject({ imported: 2, failed: 1, listed: 3 });
		// Imported sessions landed in the isolated session store.
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const name of fs.readdirSync(dir)) {
				const full = path.join(dir, name);
				if (fs.statSync(full).isDirectory()) walk(full);
				else files.push(full);
			}
		};
		walk(sessionDir);
		expect(files.length).toBeGreaterThanOrEqual(2);
	});

	it("imports from the account through the export endpoints", async () => {
		const zip = exportZip(["acct1"]);
		const fetchFn = (async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("/chat_history/export")) {
				return new Response(JSON.stringify({ code: 0, data: { biz_code: 2, biz_data: null } }));
			}
			if (url.includes("/chat_history/download")) {
				return new Response(
					JSON.stringify({
						code: 0,
						data: {
							biz_code: 0,
							biz_data: {
								status: "FINISHED",
								history_download_url: "https://cdn.example.com/deepseek_data.zip",
								exported_at: 1765000000,
							},
						},
					}),
				);
			}
			return new Response(zip, { status: 200 });
		}) as typeof fetch;
		const svc = service({ accountToken: () => "tok", accountFetch: fetchFn });
		expect(svc.limits().accountAvailable).toBe(true);
		const { jobId } = await svc.importAccount({});
		const state = await pollDone(svc, jobId);
		expect(state.state).toBe("done");
		expect(state.result?.imported).toBe(1);
		expect(state.result?.reusedExportAt).toBe(1765000000000);
	});

	it("refuses a second job while one runs and cancels it", async () => {
		const hangingFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
			return await new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					const error = new Error("aborted");
					error.name = "AbortError";
					reject(error);
				});
			});
		}) as typeof fetch;
		const svc = service({ accountToken: () => "tok", accountFetch: hangingFetch });
		const { jobId } = await svc.importAccount({});
		expect(svc.status({ jobId }).state).toBe("running");
		const zipPath = path.join(root, "deepseek_data.zip");
		fs.writeFileSync(zipPath, exportZip(["a"]));
		await expect(svc.importFile({ path: zipPath })).rejects.toMatchObject({ reason: "busy" });
		svc.cancel({ jobId });
		const state = await pollDone(svc, jobId);
		expect(state.state).toBe("cancelled");
	});
});

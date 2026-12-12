import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { DeepseekChatLimits } from "./deepseek-chat-archive";
import { DeepseekChatImportError } from "./deepseek-chat-format";

/**
 * Account source of a DeepSeek chat import: ask the signed-in account to
 * export its chat history, follow the export task until the server finishes
 * it, and download the ZIP into a staging file. The state machine mirrors
 * the reference importer's: a refused re-export downloads the export that
 * already exists, a failed/missing task is requested once more, and cancelling
 * the wait never cancels the server-side export.
 *
 * The credential is the DeepSeek *website* account token (the one
 * chat.deepseek.com itself uses), resolved by the daemon service from
 * `MUSEPI_DEEPSEEK_CHAT_TOKEN`; an API key for platform.deepseek.com does not
 * authorize these endpoints.
 */

/** One read of the server-side export task. */
export type DeepseekChatExportTask =
	| { readonly status: "queued" | "running" | "failed" | "none" | "expired" | "no-chat-user" }
	| { readonly status: "finished"; readonly downloadUrl: string; readonly exportedAt: number };

/** The account operations an account import calls. */
export interface DeepseekChatAccountClient {
	/** Ask the server to start an export: created, or it refused because one exists. */
	requestExport(signal: AbortSignal): Promise<"created" | "exists" | "no-chat-user">;
	/** Read the latest export task. */
	readExport(signal: AbortSignal): Promise<DeepseekChatExportTask>;
}

export interface DeepseekChatAccountClientOptions {
	/** API origin serving the export endpoints. */
	readonly origin: string;
	/** Website account token, sent as a bearer credential. */
	readonly token: string;
	readonly fetchFn?: typeof fetch;
}

const EXPORT_OUTCOMES: ReadonlyMap<number, "created" | "exists" | "no-chat-user"> = new Map([
	[0, "created"],
	[2, "exists"],
	[1, "no-chat-user"],
]);

const DOWNLOAD_OUTCOMES: ReadonlyMap<number, DeepseekChatExportTask> = new Map([
	[1, { status: "no-chat-user" }],
	[2, { status: "none" }],
	[3, { status: "expired" }],
]);

const REQUEST_TIMEOUT_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Unpack one business answer. Two envelopes exist in the wild: the wrapped
 * `{code, data:{biz_code, biz_data}}` and the direct `{code, data}` the web
 * API returns; both reduce to one (bizCode, bizData) pair.
 */
function businessAnswer(body: unknown): { bizCode: number; bizData: unknown } {
	if (!isRecord(body) || typeof body.code !== "number") {
		throw new DeepseekChatImportError("account-request-failed", "account export answer is malformed");
	}
	const data = body.data;
	if (isRecord(data) && typeof data.biz_code === "number") {
		return { bizCode: data.biz_code, bizData: data.biz_data };
	}
	if (typeof data === "number") return { bizCode: data, bizData: undefined };
	return { bizCode: body.code, bizData: data };
}

/** A download link the host may fetch: HTTPS, or loopback HTTP for local mocks. */
function fetchableDownloadUrl(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.username !== "" || url.password !== "") return false;
	const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
	return url.protocol === "https:" || (loopback && url.protocol === "http:");
}

async function withTimeout(signal: AbortSignal, run: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	const onAbort = () => controller.abort();
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		return await run(controller.signal);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
	}
}

/** Build the account client for one captured website token. */
export function createDeepseekChatAccountClient(options: DeepseekChatAccountClientOptions): DeepseekChatAccountClient {
	const origin = options.origin.replace(/\/+$/, "");
	const fetchFn = options.fetchFn ?? fetch;
	const headers = {
		authorization: `Bearer ${options.token}`,
		accept: "application/json",
	};

	const get = async (route: string, signal: AbortSignal): Promise<{ bizCode: number; bizData: unknown }> => {
		let response: Response;
		try {
			response = await withTimeout(signal, s =>
				fetchFn(`${origin}${route}`, { method: "GET", headers, signal: s, redirect: "error" }),
			);
		} catch (error) {
			if (signal.aborted) throw error;
			throw new DeepseekChatImportError("account-request-failed", "account export request failed");
		}
		if (response.status === 401 || response.status === 403) {
			throw new DeepseekChatImportError("signed-out", "the DeepSeek account credential is no longer valid");
		}
		if (!response.ok) {
			throw new DeepseekChatImportError(
				"account-request-failed",
				`account export request answered HTTP ${response.status}`,
			);
		}
		let body: unknown;
		try {
			body = (await response.json()) as unknown;
		} catch {
			throw new DeepseekChatImportError("account-request-failed", "account export answer is not JSON");
		}
		return businessAnswer(body);
	};

	return {
		async requestExport(signal) {
			const { bizCode } = await get("/api/v0/chat_history/export", signal);
			const outcome = EXPORT_OUTCOMES.get(bizCode);
			if (outcome === undefined) {
				throw new DeepseekChatImportError(
					"account-request-failed",
					`account export request answered business code ${bizCode}`,
				);
			}
			return outcome;
		},
		async readExport(signal) {
			const { bizCode, bizData } = await get("/api/v0/chat_history/download", signal);
			if (bizCode !== 0) {
				const task = DOWNLOAD_OUTCOMES.get(bizCode);
				if (task === undefined) {
					throw new DeepseekChatImportError(
						"account-request-failed",
						`account export read answered business code ${bizCode}`,
					);
				}
				return task;
			}
			if (!isRecord(bizData) || typeof bizData.status !== "string") {
				throw new DeepseekChatImportError("account-request-failed", "account export task is malformed");
			}
			switch (bizData.status) {
				case "INIT":
					return { status: "queued" };
				case "PENDING":
					return { status: "running" };
				case "FAILED":
					return { status: "failed" };
				case "FINISHED": {
					const url = bizData.history_download_url;
					const exportedAt = bizData.exported_at;
					if (typeof url !== "string" || typeof exportedAt !== "number" || !fetchableDownloadUrl(url)) {
						throw new DeepseekChatImportError(
							"account-request-failed",
							"account export finished without a fetchable download link",
						);
					}
					return { status: "finished", downloadUrl: url, exportedAt: exportedAt * 1000 };
				}
				default:
					throw new DeepseekChatImportError(
						"account-request-failed",
						`account export task has unknown status ${JSON.stringify(bizData.status)}`,
					);
			}
		},
	};
}

export interface DownloadAccountExportOptions {
	readonly limits: DeepseekChatLimits;
	readonly pollIntervalMs?: number;
	readonly waitTimeoutMs?: number;
	readonly fetchFn?: typeof fetch;
	readonly onState?: (state: "requesting" | "waiting" | "downloading") => void;
	readonly onDownload?: (receivedBytes: number, totalBytes: number | null) => void;
}

/** A downloaded account export staged on disk. */
export interface DownloadedAccountExport {
	/** Staged ZIP file; the caller removes it. */
	readonly archivePath: string;
	/** When the server finished the export, epoch ms. */
	readonly exportedAt: number;
	/** Whether the server refused a new export and this one was reused. */
	readonly reused: boolean;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			const error = new Error("DeepSeek chat import cancelled");
			error.name = "AbortError";
			reject(error);
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

async function downloadToStagingFile(
	url: string,
	limits: DeepseekChatLimits,
	signal: AbortSignal,
	fetchFn: typeof fetch,
	onDownload?: (receivedBytes: number, totalBytes: number | null) => void,
): Promise<string> {
	let response: Response;
	try {
		response = await fetchFn(url, { method: "GET", signal, redirect: "follow" });
	} catch (error) {
		if (signal.aborted) throw error;
		throw new DeepseekChatImportError("download-failed", "account export download failed");
	}
	if (!response.ok || response.body === null) {
		throw new DeepseekChatImportError("download-failed", `account export download answered HTTP ${response.status}`);
	}
	const declared = Number(response.headers.get("content-length") ?? "");
	const totalBytes = Number.isSafeInteger(declared) && declared > 0 ? declared : null;
	if (totalBytes !== null && totalBytes > limits.maxUploadBytes) {
		throw new DeepseekChatImportError(
			"too-large",
			`account export is ${totalBytes} bytes, over the ${limits.maxUploadBytes} byte limit`,
		);
	}
	let archivePath: string;
	try {
		archivePath = path.join(
			await fsp.mkdtemp(path.join(os.tmpdir(), "musepi-deepseek-export-")),
			"deepseek_data.zip",
		);
	} catch {
		throw new DeepseekChatImportError("staging-failed", "cannot create the export staging directory");
	}
	const stream = fs.createWriteStream(archivePath);
	let received = 0;
	try {
		const reader = response.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			received += value.byteLength;
			if (received > limits.maxUploadBytes) {
				throw new DeepseekChatImportError(
					"too-large",
					`account export exceeds the ${limits.maxUploadBytes} byte limit`,
				);
			}
			if (!stream.write(value)) {
				await new Promise<void>(resolve => stream.once("drain", resolve));
			}
			onDownload?.(received, totalBytes);
		}
		stream.end();
		await new Promise<void>((resolve, reject) => {
			stream.on("finish", resolve);
			stream.on("error", reject);
		});
	} catch (error) {
		stream.destroy();
		await fsp.rm(path.dirname(archivePath), { recursive: true, force: true }).catch(() => {});
		if (error instanceof DeepseekChatImportError) throw error;
		if (signal.aborted) throw error;
		throw new DeepseekChatImportError("download-failed", "account export download failed while writing");
	}
	return archivePath;
}

/**
 * Obtain the signed-in account's chat-history export ZIP. Each call first asks
 * for a new export; a server refusing because it has a recent one downloads
 * that one instead. A failed or vanished task is requested once more.
 */
export async function downloadAccountExport(
	client: DeepseekChatAccountClient,
	options: DownloadAccountExportOptions,
	signal: AbortSignal,
): Promise<DownloadedAccountExport> {
	const pollIntervalMs = options.pollIntervalMs ?? 3000;
	const waitTimeoutMs = options.waitTimeoutMs ?? 30 * 60 * 1000;
	const fetchFn = options.fetchFn ?? fetch;
	const deadline = Date.now() + waitTimeoutMs;
	let reused = false;
	let requestedAgain = false;

	for (;;) {
		options.onState?.("requesting");
		const outcome = await client.requestExport(signal);
		if (outcome === "no-chat-user") {
			throw new DeepseekChatImportError("no-chat-account", "the signed-in account has never used DeepSeek chat");
		}
		if (outcome === "exists") reused = true;

		for (;;) {
			// The task may already be finished (the reused-export case).
			const task = await client.readExport(signal);
			switch (task.status) {
				case "no-chat-user":
					throw new DeepseekChatImportError(
						"no-chat-account",
						"the signed-in account has never used DeepSeek chat",
					);
				case "failed":
				case "none":
				case "expired":
					if (requestedAgain) {
						throw new DeepseekChatImportError("export-failed", "the server could not write the chat export");
					}
					requestedAgain = true;
					reused = false;
					break;
				case "queued":
				case "running":
					if (Date.now() >= deadline) {
						throw new DeepseekChatImportError(
							"export-timeout",
							"the server did not finish the chat export in time; a later import continues the same export",
						);
					}
					options.onState?.("waiting");
					await delay(pollIntervalMs, signal);
					continue;
				case "finished": {
					options.onState?.("downloading");
					const archivePath = await downloadToStagingFile(
						task.downloadUrl,
						options.limits,
						signal,
						fetchFn,
						options.onDownload,
					);
					return { archivePath, exportedAt: task.exportedAt, reused };
				}
			}
			break;
		}
	}
}

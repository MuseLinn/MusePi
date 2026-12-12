import type {
	AssistantMessage,
	ImageContent,
	TextContent,
	ThinkingContent,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "@musepi/pi-ai";
import { isRecord } from "@musepi/pi-utils";

/**
 * DeepSeek 官网聊天导出（`deepseek_data-*.zip`，export_format_version 3）的
 * 格式校验与会话转换。形状对齐参考实现（dsh `deepseek-chat-import`），落到
 * MusePi 的消息模型：USER 开一轮，ASSISTANT 的 THINK/RESPONSE 成思考与正文，
 * TOOL_SEARCH / TOOL_OPEN 重放为 web_search / web_fetch 调用卡，READ_LINK
 * 并入正文；内容过滤撤回的问答整组略去，未完成/模板/空回复只留提问并以
 * 错误行结束。本文件只做纯转换，图片字节经注入的读取器取得。
 */

/** Provider/model recorded on every imported assistant message. */
export const IMPORTED_MODEL_SOURCE = { provider: "deepseek-chat-export", model: "deepseek-chat-export" } as const;

/** The only `manifest.json` format version this importer reads. */
export const SUPPORTED_EXPORT_FORMAT_VERSION = 3;

/** Default title cap in UTF-8 bytes; mirrors the session-title budget. */
export const DEFAULT_MAX_TITLE_BYTES = 80;

/** Archive-level failure reasons, named for the import dialog to localize. */
export type DeepseekChatImportFailureReason =
	| "too-large"
	| "unreadable-archive"
	| "missing-manifest"
	| "missing-index"
	| "unsupported-version"
	| "no-conversations"
	| "workspace-not-found"
	| "busy"
	| "signed-out"
	| "no-chat-account"
	| "account-request-failed"
	| "export-failed"
	| "export-timeout"
	| "download-failed"
	| "staging-failed";

/** An archive-level defect: nothing is written when one of these throws. */
export class DeepseekChatImportError extends Error {
	readonly reason: DeepseekChatImportFailureReason;

	constructor(reason: DeepseekChatImportFailureReason, message: string) {
		super(message);
		this.name = "DeepseekChatImportError";
		this.reason = reason;
	}
}

/** One conversation file is defective; the import skips it and counts it. */
export class DeepseekChatConversationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DeepseekChatConversationError";
	}
}

/** One validated conversation index row. */
export interface ExportIndexRow {
	readonly id: string;
	readonly insertedAt: number;
	readonly updatedAt: number;
}

/** One validated message-tree node. */
export interface ExportMessage {
	readonly id: number;
	readonly parentId: number | null;
	readonly role: "USER" | "ASSISTANT";
	readonly status: string;
	readonly insertedAt: string;
	readonly fragments: readonly unknown[];
}

/** One validated conversation file. */
export interface ExportConversationFile {
	readonly id: string;
	readonly title: string | null;
	readonly currentMessageId?: number | null;
	readonly insertedAt: string;
	readonly messages: readonly ExportMessage[];
}

/** One `FILE` fragment entry. */
export interface ExportFileEntry {
	readonly id: string;
	readonly fileName: string;
	readonly fileSize: number;
	readonly isImage: boolean;
	readonly exportPath: string | null;
}

/** A fragment type the importer maps, with its fields validated. */
export type KnownFragment =
	| { readonly type: "REQUEST"; readonly content: string }
	| { readonly type: "RESPONSE"; readonly content: string }
	| { readonly type: "THINK"; readonly content: string; readonly elapsedSecs?: number }
	| { readonly type: "TEMPLATE_RESPONSE"; readonly content: string }
	| {
			readonly type: "TOOL_SEARCH";
			readonly queries: readonly string[];
			readonly results: readonly ExportSearchResult[];
			readonly status?: string;
	  }
	| {
			readonly type: "TOOL_OPEN";
			readonly status: string;
			readonly url: string | null;
			readonly title?: string | null;
	  }
	| { readonly type: "TOOL_FIND" }
	| { readonly type: "TOOL_IMAGE_SEARCH" }
	| { readonly type: "PARTIAL_FILE_READ" }
	| { readonly type: "TIP"; readonly content: string }
	| {
			readonly type: "READ_LINK";
			readonly results: readonly { readonly url?: string | null; readonly title?: string | null }[];
	  }
	| { readonly type: "FILE"; readonly files: readonly ExportFileEntry[] };

/** One `TOOL_SEARCH` result. */
export interface ExportSearchResult {
	readonly url: string;
	readonly title?: string | null;
	readonly snippet?: string | null;
	readonly publishedAt?: string | null;
}

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const KNOWN_FRAGMENT_TYPES: ReadonlySet<string> = new Set([
	"REQUEST",
	"RESPONSE",
	"THINK",
	"TEMPLATE_RESPONSE",
	"TOOL_SEARCH",
	"TOOL_OPEN",
	"TOOL_FIND",
	"READ_LINK",
	"TOOL_IMAGE_SEARCH",
	"PARTIAL_FILE_READ",
	"REQUEST",
	"TIP",
	"FILE",
]);

/** Parse an RFC 3339 timestamp to epoch ms; undefined when invalid. */
export function parseExportTime(value: string): number | undefined {
	const time = Date.parse(value);
	return Number.isSafeInteger(time) && time >= 0 ? time : undefined;
}

function fail(message: string): never {
	throw new DeepseekChatImportError("unreadable-archive", message);
}

function reqString(record: Record<string, unknown>, key: string, where: string): string {
	const value = record[key];
	if (typeof value !== "string") fail(`${where}: field ${key} must be a string`);
	return value as string;
}

function optString(record: Record<string, unknown>, key: string): string | null | undefined {
	const value = record[key];
	if (value === undefined || value === null) return value;
	if (typeof value !== "string") fail(`field ${key} must be a string when present`);
	return value;
}

/** Validate `manifest.json`; a wrong version is its own failure reason. */
export function parseExportManifest(value: unknown): number {
	if (!isRecord(value)) fail("manifest.json is not an object");
	const version = value.export_format_version;
	if (typeof version !== "number") fail("manifest.json: export_format_version must be a number");
	if (version !== SUPPORTED_EXPORT_FORMAT_VERSION) {
		throw new DeepseekChatImportError(
			"unsupported-version",
			`export format version ${version} is not supported (expected ${SUPPORTED_EXPORT_FORMAT_VERSION})`,
		);
	}
	return version;
}

/** Validate `chat_session_index.json` rows; timestamps become epoch ms. */
export function parseExportIndex(value: unknown): ExportIndexRow[] {
	if (!Array.isArray(value)) fail("chat_session_index.json is not an array");
	return value.map((row, index) => {
		if (!isRecord(row)) fail(`chat_session_index.json[${index}] is not an object`);
		const id = reqString(row, "id", `chat_session_index.json[${index}]`);
		if (id.length === 0) fail(`chat_session_index.json[${index}]: id is empty`);
		const insertedAt = parseExportTime(reqString(row, "inserted_at", `chat_session_index.json[${index}]`));
		const updatedAt = parseExportTime(reqString(row, "updated_at", `chat_session_index.json[${index}]`));
		if (insertedAt === undefined || updatedAt === undefined) {
			fail(`chat_session_index.json[${index}]: invalid timestamp`);
		}
		return { id, insertedAt: insertedAt as number, updatedAt: updatedAt as number };
	});
}

function parseFileEntry(value: unknown): ExportFileEntry {
	if (!isRecord(value)) fail("FILE fragment entry is not an object");
	const fileSize = value.file_size;
	return {
		id: reqString(value, "id", "FILE entry"),
		fileName: reqString(value, "file_name", "FILE entry"),
		fileSize: typeof fileSize === "number" && Number.isInteger(fileSize) && fileSize >= 0 ? fileSize : 0,
		isImage: value.is_image === true,
		exportPath: typeof value.export_path === "string" ? value.export_path : null,
	};
}

/**
 * Validate one fragment whose type the importer maps. Unknown types return
 * undefined (ignored); a mapped type with a malformed field throws a
 * conversation error so the whole conversation is skipped, never half-read.
 */
export function parseKnownFragment(envelope: unknown): KnownFragment | undefined {
	if (!isRecord(envelope) || typeof envelope.type !== "string") {
		throw new DeepseekChatConversationError("fragment envelope is malformed");
	}
	if (!KNOWN_FRAGMENT_TYPES.has(envelope.type)) return undefined;
	const bad = (field: string): never => {
		throw new DeepseekChatConversationError(`fragment ${envelope.type} field ${field} is malformed`);
	};
	const text = (field = "content"): string => {
		const value = envelope[field];
		if (typeof value !== "string") bad(field);
		return value as string;
	};
	switch (envelope.type) {
		case "REQUEST":
			return { type: "REQUEST", content: text() };
		case "RESPONSE":
			return { type: "RESPONSE", content: text() };
		case "THINK": {
			const elapsed = envelope.elapsed_secs;
			return {
				type: "THINK",
				content: text(),
				elapsedSecs: typeof elapsed === "number" && elapsed >= 0 ? elapsed : undefined,
			};
		}
		case "TEMPLATE_RESPONSE":
			return { type: "TEMPLATE_RESPONSE", content: text() };
		case "TIP":
			return { type: "TIP", content: text() };
		case "TOOL_FIND":
			return { type: "TOOL_FIND" };
		case "TOOL_IMAGE_SEARCH":
			return { type: "TOOL_IMAGE_SEARCH" };
		case "PARTIAL_FILE_READ":
			return { type: "PARTIAL_FILE_READ" };
		case "TOOL_SEARCH": {
			if (!Array.isArray(envelope.queries) || !envelope.queries.every(q => typeof q === "string")) bad("queries");
			if (!Array.isArray(envelope.results)) bad("results");
			const results: ExportSearchResult[] = [];
			for (const result of envelope.results as unknown[]) {
				const record = isRecord(result) ? result : undefined;
				const url = record?.url;
				if (!record || typeof url !== "string") bad("results");
				results.push({
					url: url as string,
					title: optString(record as Record<string, unknown>, "title"),
					snippet: optString(record as Record<string, unknown>, "snippet"),
					publishedAt: optString(record as Record<string, unknown>, "published_at"),
				});
			}
			return {
				type: "TOOL_SEARCH",
				queries: envelope.queries as string[],
				results,
				status: typeof envelope.status === "string" ? envelope.status : undefined,
			};
		}
		case "TOOL_OPEN":
			return {
				type: "TOOL_OPEN",
				status: typeof envelope.status === "string" ? envelope.status : bad("status"),
				url: typeof envelope.url === "string" ? envelope.url : null,
				title: optString(envelope, "title"),
			};
		case "READ_LINK": {
			if (!Array.isArray(envelope.results)) bad("results");
			const results: { url?: string | null; title?: string | null }[] = [];
			for (const result of envelope.results as unknown[]) {
				if (!isRecord(result)) bad("results");
				const record = result as Record<string, unknown>;
				results.push({ url: optString(record, "url"), title: optString(record, "title") });
			}
			return { type: "READ_LINK", results };
		}
		case "FILE": {
			if (!Array.isArray(envelope.files)) bad("files");
			return { type: "FILE", files: (envelope.files as unknown[]).map(parseFileEntry) };
		}
		default:
			return undefined;
	}
}

/** Validate one `chat_sessions/{id}.json` conversation file. */
export function parseConversationFile(value: unknown): ExportConversationFile {
	if (!isRecord(value)) throw new DeepseekChatConversationError("conversation file is not an object");
	const id = value.id;
	if (typeof id !== "string" || id.length === 0) {
		throw new DeepseekChatConversationError("conversation id is missing");
	}
	const title = value.title;
	if (title !== null && title !== undefined && typeof title !== "string") {
		throw new DeepseekChatConversationError("conversation title is malformed");
	}
	const insertedAt = value.inserted_at;
	if (typeof insertedAt !== "string") throw new DeepseekChatConversationError("conversation inserted_at is missing");
	if (!Array.isArray(value.messages)) throw new DeepseekChatConversationError("conversation messages are missing");
	const messages: ExportMessage[] = [];
	for (const raw of value.messages as unknown[]) {
		if (!isRecord(raw)) throw new DeepseekChatConversationError("conversation message is not an object");
		const mid = raw.id;
		const parentId = raw.parent_id;
		if (typeof mid !== "number" || !Number.isInteger(mid) || mid < 0) {
			throw new DeepseekChatConversationError("conversation message id is malformed");
		}
		if (parentId !== null && (typeof parentId !== "number" || !Number.isInteger(parentId) || parentId < 0)) {
			throw new DeepseekChatConversationError(`message ${mid} parent_id is malformed`);
		}
		if (raw.role !== "USER" && raw.role !== "ASSISTANT") {
			throw new DeepseekChatConversationError(`message ${mid} role is malformed`);
		}
		if (typeof raw.status !== "string" || typeof raw.inserted_at !== "string" || !Array.isArray(raw.fragments)) {
			throw new DeepseekChatConversationError(`message ${mid} envelope is malformed`);
		}
		messages.push({
			id: mid,
			parentId,
			role: raw.role,
			status: raw.status,
			insertedAt: raw.inserted_at,
			fragments: raw.fragments as unknown[],
		});
	}
	const current = value.current_message_id;
	return {
		id,
		title: typeof title === "string" ? title : null,
		currentMessageId: typeof current === "number" && Number.isInteger(current) && current >= 0 ? current : null,
		insertedAt,
		messages,
	};
}

/**
 * Select the imported branch: the path from the root to `current_message_id`,
 * or to the greatest message id when that field is absent/null/unknown.
 */
export function selectBranch(file: ExportConversationFile): readonly ExportMessage[] {
	const byId = new Map<number, ExportMessage>();
	let newest: ExportMessage | undefined;
	for (const message of file.messages) {
		if (byId.has(message.id)) throw new DeepseekChatConversationError(`duplicate message id ${message.id}`);
		byId.set(message.id, message);
		if (newest === undefined || message.id > newest.id) newest = message;
	}
	if (newest === undefined) throw new DeepseekChatConversationError("conversation has no messages");
	const current = file.currentMessageId;
	const selected = current === null || current === undefined ? undefined : byId.get(current);
	const chain: ExportMessage[] = [];
	let message = selected ?? newest;
	for (;;) {
		if (chain.length >= byId.size) {
			throw new DeepseekChatConversationError(`message ${message.id} is part of a parent cycle`);
		}
		chain.push(message);
		if (message.parentId === null) return chain.reverse();
		const parent = byId.get(message.parentId);
		if (parent === undefined) {
			throw new DeepseekChatConversationError(`message parent ${message.parentId} does not exist`);
		}
		message = parent;
	}
}

/** Read the time of one message as epoch milliseconds. */
export function messageTime(message: ExportMessage): number {
	const time = parseExportTime(message.insertedAt);
	if (time === undefined) throw new DeepseekChatConversationError(`message ${message.id} has an invalid inserted_at`);
	return time;
}

/** Collapse whitespace and truncate a title to a UTF-8 byte budget. */
export function normalizeExportTitle(title: string, maxTitleBytes: number): string {
	const collapsed = title.replace(/\s+/gu, " ").trim();
	if (collapsed.length === 0) return "";
	const encoder = new TextEncoder();
	let out = "";
	for (const char of collapsed) {
		if (encoder.encode(char).length + encoder.encode(out).length > maxTitleBytes) break;
		out += char;
	}
	return out.trim();
}

/** One saved image read from the archive, ready to embed. */
export interface ExportImageBytes {
	readonly dataBase64: string;
	readonly mimeType: string;
}

/** Conversion inputs: id minting and image reads. */
export interface ConvertConversationOptions {
	readonly createId: () => string;
	readonly maxTitleBytes?: number;
	/** Read one exported image by its archive path; undefined leaves a file note. */
	readonly readImage?: (exportPath: string) => Promise<ExportImageBytes | undefined>;
}

/** One converted conversation, in MusePi message order. */
export interface ConvertedConversation {
	readonly title: string | null;
	readonly createdAt: number;
	readonly messages: readonly (UserMessage | AssistantMessage | ToolResultMessage)[];
}

const UNFINISHED_STATUS_CODES: ReadonlyMap<string, string> = new Map([
	["FAILED", "DEEPSEEK_EXPORT_FAILED"],
	["TIMEOUT", "DEEPSEEK_EXPORT_TIMEOUT"],
	["CONTEXT_LENGTH_EXCEEDED", "DEEPSEEK_EXPORT_CONTEXT_LENGTH_EXCEEDED"],
	["INCOMPLETE", "DEEPSEEK_EXPORT_INCOMPLETE"],
	["WIP", "DEEPSEEK_EXPORT_WIP"],
]);

function nonEmpty(value: string | null | undefined): string | undefined {
	return value === null || value === undefined || value.trim().length === 0 ? undefined : value;
}

function fragmentsOf(message: ExportMessage): KnownFragment[] {
	const fragments: KnownFragment[] = [];
	for (const [index, envelope] of message.fragments.entries()) {
		let fragment: KnownFragment | undefined;
		try {
			fragment = parseKnownFragment(envelope);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new DeepseekChatConversationError(
				`message ${message.id} fragment ${index} (${isRecord(envelope) ? String(envelope.type) : "malformed"}) is malformed: ${detail}`,
			);
		}
		if (fragment !== undefined) fragments.push(fragment);
	}
	return fragments;
}

/** The leaf of an exported file name without control characters. */
function fileDisplayName(name: string): string {
	const leaf = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
	const clean = leaf.replace(/[\u0000-\u001f\u007f]/gu, "").trim();
	return clean.length === 0 ? "file" : clean;
}

function linkLines(results: readonly { url?: string | null; title?: string | null }[]): string | undefined {
	const lines: string[] = [];
	for (const result of results) {
		const url = nonEmpty(result.url);
		const title = nonEmpty(result.title);
		if (url !== undefined) lines.push(`[${title ?? url}](${url})`);
		else if (title !== undefined) lines.push(title);
	}
	return lines.length === 0 ? undefined : lines.join("\n");
}

interface PendingCall {
	readonly call: ToolCall;
	readonly resultText: string;
	readonly isError: boolean;
	readonly details?: unknown;
}

function searchCall(id: string, fragment: Extract<KnownFragment, { type: "TOOL_SEARCH" }>): PendingCall | undefined {
	const queries = fragment.queries.filter(query => query.trim().length > 0);
	const call: ToolCall = {
		type: "toolCall",
		id,
		name: "web_search",
		arguments: { query: queries[0] ?? "" },
	};
	if (fragment.status === "FAILED") {
		return { call, resultText: "Error: the export records this search as failed.", isError: true };
	}
	if (queries.length === 0) return undefined;
	const sources = fragment.results.map(source => {
		const title = nonEmpty(source.title);
		const snippet = nonEmpty(source.snippet);
		const publishedAt = nonEmpty(source.publishedAt);
		return {
			url: source.url,
			...(title === undefined ? {} : { title }),
			...(snippet === undefined ? {} : { snippet }),
			...(publishedAt === undefined ? {} : { publishedAt }),
		};
	});
	const lines = sources.map((source, i) => {
		const title = source.title ?? source.url;
		const snippet = source.snippet ? ` — ${source.snippet}` : "";
		return `${i + 1}. [${title}](${source.url})${snippet}`;
	});
	const resultText = [
		queries.length > 1 ? `Queries: ${queries.join(" / ")}` : null,
		`${sources.length} ${sources.length === 1 ? "source" : "sources"}`,
		...lines,
	]
		.filter((line): line is string => line !== null)
		.join("\n");
	return {
		call,
		resultText,
		isError: false,
		details: { response: { provider: IMPORTED_MODEL_SOURCE.provider, sources } },
	};
}

function openCall(id: string, fragment: Extract<KnownFragment, { type: "TOOL_OPEN" }>, url: string): PendingCall {
	const call: ToolCall = { type: "toolCall", id, name: "web_fetch", arguments: { url } };
	if (fragment.status !== "FINISHED") {
		return { call, resultText: "Error: the page could not be opened.", isError: true };
	}
	const title = nonEmpty(fragment.title);
	const notice = "The page content is not included in the DeepSeek chat export.";
	return {
		call,
		resultText: title === undefined ? notice : `${title}\n\n${notice}`,
		isError: false,
	};
}

/**
 * Convert one conversation into MusePi messages. A reply that is templated,
 * unfinished, or empty becomes an error assistant message (the question is
 * kept, the reply never enters model context as content); a content-filtered
 * question is dropped together with its reply.
 */
export async function convertConversation(
	file: ExportConversationFile,
	options: ConvertConversationOptions,
): Promise<ConvertedConversation> {
	const chain = selectBranch(file);
	const maxTitleBytes = options.maxTitleBytes ?? DEFAULT_MAX_TITLE_BYTES;
	const normalizedTitle = file.title === null ? "" : normalizeExportTitle(file.title, maxTitleBytes);
	const title = normalizedTitle.length === 0 ? null : normalizedTitle;
	let lastTime = 0;
	const at = (time: number): number => {
		lastTime = Math.max(lastTime, time);
		return lastTime;
	};
	const messages: (UserMessage | AssistantMessage | ToolResultMessage)[] = [];
	let turns = 0;
	let withdrawn = 0;

	const userMessageFor = async (message: ExportMessage): Promise<UserMessage> => {
		const timestamp = at(messageTime(message));
		const texts: string[] = [];
		const images: ImageContent[] = [];
		const notes: string[] = [];
		for (const fragment of fragmentsOf(message)) {
			if (fragment.type === "REQUEST") {
				texts.push(fragment.content);
			} else if (fragment.type === "FILE") {
				for (const entry of fragment.files) {
					const image =
						entry.isImage && entry.exportPath !== null ? await options.readImage?.(entry.exportPath) : undefined;
					if (image !== undefined) {
						images.push({ type: "image", data: image.dataBase64, mimeType: image.mimeType });
					} else {
						notes.push(
							`[附件: ${fileDisplayName(entry.fileName)}（${entry.fileSize} 字节，内容不在导出包中或无法读取）]`,
						);
					}
				}
			}
		}
		const text = [...texts, ...notes].join("\n");
		const content: (TextContent | ImageContent)[] = [...images];
		if (text.trim().length > 0) content.push({ type: "text", text });
		else if (content.length === 0) content.push({ type: "text", text: "" });
		return { role: "user", content, timestamp };
	};

	for (let index = 0; index < chain.length; index++) {
		const user = chain[index] as ExportMessage;
		if (user.role !== "USER") continue;
		const next = chain[index + 1];
		const reply = next?.role === "ASSISTANT" ? next : undefined;
		if (reply !== undefined) index++;
		if (reply?.status === "CONTENT_FILTER") {
			withdrawn++;
			continue;
		}
		turns++;
		messages.push(await userMessageFor(user));
		if (reply === undefined) continue;

		const timestamp = at(messageTime(reply));
		const content: (TextContent | ThinkingContent | ToolCall)[] = [];
		const calls: PendingCall[] = [];
		let template: string | undefined;
		for (const fragment of fragmentsOf(reply)) {
			switch (fragment.type) {
				case "THINK":
					if (fragment.content.length > 0) content.push({ type: "thinking", thinking: fragment.content });
					break;
				case "RESPONSE":
					if (fragment.content.length > 0) content.push({ type: "text", text: fragment.content });
					break;
				case "TOOL_SEARCH": {
					if (fragment.status === "WIP") break;
					const call = searchCall(options.createId(), fragment);
					if (call !== undefined) calls.push(call);
					break;
				}
				case "TOOL_OPEN": {
					const url = nonEmpty(fragment.url);
					if (fragment.status === "WIP" || url === undefined) break;
					calls.push(openCall(options.createId(), fragment, url));
					break;
				}
				case "READ_LINK": {
					const text = linkLines(fragment.results);
					if (text !== undefined) content.push({ type: "text", text });
					break;
				}
				case "TEMPLATE_RESPONSE":
					template ??= fragment.content;
					break;
				default:
					break;
			}
		}

		const excluded =
			template !== undefined
				? { code: "DEEPSEEK_EXPORT_TEMPLATE_RESPONSE", message: template }
				: reply.status !== "FINISHED"
					? {
							code: UNFINISHED_STATUS_CODES.get(reply.status) ?? "DEEPSEEK_EXPORT_UNFINISHED_REPLY",
							message: `The original reply ended with status ${JSON.stringify(reply.status)} and is excluded from the model context.`,
						}
					: content.length === 0 && calls.length === 0
						? { code: "DEEPSEEK_EXPORT_EMPTY_REPLY", message: "The original reply has no importable content." }
						: undefined;

		if (excluded !== undefined) {
			const errorMessage: AssistantMessage = {
				role: "assistant",
				content: [],
				api: IMPORTED_MODEL_SOURCE.provider,
				provider: IMPORTED_MODEL_SOURCE.provider,
				model: IMPORTED_MODEL_SOURCE.model,
				usage: EMPTY_USAGE,
				stopReason: "error",
				errorMessage: `${excluded.code}: ${excluded.message}`,
				timestamp,
			};
			messages.push(errorMessage);
			continue;
		}

		const allContent = [...content, ...calls.map(call => call.call)];
		const assistant: AssistantMessage = {
			role: "assistant",
			content: allContent,
			api: IMPORTED_MODEL_SOURCE.provider,
			provider: IMPORTED_MODEL_SOURCE.provider,
			model: IMPORTED_MODEL_SOURCE.model,
			usage: EMPTY_USAGE,
			stopReason: "stop",
			timestamp,
		};
		messages.push(assistant);
		for (const call of calls) {
			const result: ToolResultMessage = {
				role: "toolResult",
				toolCallId: call.call.id,
				toolName: call.call.name,
				content: [{ type: "text", text: call.resultText }],
				isError: call.isError,
				...(call.details === undefined ? {} : { details: call.details }),
				timestamp,
			};
			messages.push(result);
		}
	}

	if (turns === 0) {
		throw new DeepseekChatConversationError(
			withdrawn === 0
				? "conversation has no user message"
				: "every question of the conversation was withdrawn by content filtering",
		);
	}
	return { title, createdAt: (messages[0] as UserMessage).timestamp, messages };
}

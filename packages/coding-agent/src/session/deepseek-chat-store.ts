import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent } from "@musepi/pi-utils";
import {
	convertConversation,
	DEFAULT_MAX_TITLE_BYTES,
	DeepseekChatConversationError,
	DeepseekChatImportError,
	type ExportIndexRow,
	parseConversationFile,
	parseExportIndex,
} from "./deepseek-chat-format";
import type { ForeignSessionInfo, ForeignSessionStore } from "./foreign-session-store";
import type { SessionMessageEntry } from "./session-entries";
import { SessionManager } from "./session-manager";

/**
 * One extracted DeepSeek chat export as a foreign-session store: the index
 * selects conversations (newest `updated_at` first, capped), each
 * `chat_sessions/{id}.json` converts through `deepseek-chat-format`.
 *
 * DeepSeek chats carry no workspace, so listed rows have an empty cwd and
 * the importer's `fallbackCwd` (the workspace chosen in the dialog) becomes
 * the session's directory. The bare descriptor in `foreign-session-sources`
 * constructs this store over an empty directory — the picker never lists it;
 * the import service constructs it over its staging extraction.
 */

/** Default cap on conversations one import writes, newest first. */
export const DEFAULT_DEEPSEEK_CHAT_MAX_SESSIONS = 1000;

/** Largest image embedded from an export, in bytes (above it: a file note). */
export const MAX_DEEPSEEK_CHAT_IMAGE_BYTES = 8 * 1024 * 1024;

const IMAGE_MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".webp", "image/webp"],
	[".gif", "image/gif"],
]);

export interface DeepseekChatStoreOptions {
	readonly maxSessions?: number;
	readonly maxTitleBytes?: number;
}

export class DeepseekChatStore implements ForeignSessionStore {
	readonly source = "deepseek" as const;

	readonly #dir: string;
	readonly #maxSessions: number;
	readonly #maxTitleBytes: number;

	constructor(dir: string, options?: DeepseekChatStoreOptions) {
		this.#dir = dir;
		this.#maxSessions = options?.maxSessions ?? DEFAULT_DEEPSEEK_CHAT_MAX_SESSIONS;
		this.#maxTitleBytes = options?.maxTitleBytes ?? DEFAULT_MAX_TITLE_BYTES;
	}

	/** The extraction directory this store reads. */
	get dir(): string {
		return this.#dir;
	}

	/** Rank index rows newest first (updated, then inserted, then id), capped. */
	static rankRows(rows: readonly ExportIndexRow[], maxSessions: number): ExportIndexRow[] {
		return [...rows]
			.sort(
				(a, b) =>
					b.updatedAt - a.updatedAt || b.insertedAt - a.insertedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
			)
			.slice(0, Math.max(0, maxSessions));
	}

	async #readIndex(): Promise<ExportIndexRow[]> {
		let raw: string;
		try {
			raw = await fs.readFile(path.join(this.#dir, "chat_session_index.json"), "utf8");
		} catch {
			throw new DeepseekChatImportError("missing-index", "export archive has no chat_session_index.json");
		}
		try {
			return parseExportIndex(JSON.parse(raw) as unknown);
		} catch (error) {
			if (error instanceof DeepseekChatImportError) throw error;
			throw new DeepseekChatImportError("unreadable-archive", "chat_session_index.json is not valid JSON");
		}
	}

	/** Lists the conversations this import would write, newest first. */
	async list(): Promise<ForeignSessionInfo[]> {
		const rows = DeepseekChatStore.rankRows(await this.#readIndex(), this.#maxSessions);
		return rows.map(row => ({
			source: this.source,
			id: row.id,
			path: path.join(this.#dir, "chat_sessions", `${row.id}.json`),
			cwd: "",
			created: new Date(row.insertedAt),
			modified: new Date(row.updatedAt),
		}));
	}

	async #readImage(exportPath: string): Promise<{ dataBase64: string; mimeType: string } | undefined> {
		const mimeType = IMAGE_MEDIA_TYPES.get(path.extname(exportPath).toLowerCase());
		if (mimeType === undefined) return undefined;
		// The export path is archive-controlled: keep reads inside the extraction.
		const resolved = path.resolve(this.#dir, exportPath);
		const root = path.resolve(this.#dir);
		if (resolved !== root && !resolved.startsWith(root + path.sep)) return undefined;
		try {
			const bytes = await fs.readFile(resolved);
			if (bytes.byteLength > MAX_DEEPSEEK_CHAT_IMAGE_BYTES) return undefined;
			return { dataBase64: bytes.toString("base64"), mimeType };
		} catch (error) {
			if (isEnoent(error)) return undefined;
			throw error;
		}
	}

	/** Converts one exported conversation into a non-persistent MusePi session. */
	async load(info: ForeignSessionInfo): Promise<SessionManager> {
		if (info.source !== this.source) {
			throw new DeepseekChatConversationError(`Cannot load ${info.source} session with DeepseekChatStore`);
		}
		let file: ReturnType<typeof parseConversationFile>;
		try {
			const raw = await fs.readFile(info.path, "utf8");
			file = parseConversationFile(JSON.parse(raw) as unknown);
		} catch (error) {
			if (error instanceof DeepseekChatConversationError) throw error;
			const detail = error instanceof Error ? error.message : String(error);
			throw new DeepseekChatConversationError(`Unable to read DeepSeek conversation ${info.id}: ${detail}`);
		}
		let counter = 0;
		const converted = await convertConversation(file, {
			createId: () => `deepseek-${info.id}-m${++counter}`,
			maxTitleBytes: this.#maxTitleBytes,
			readImage: exportPath => this.#readImage(exportPath),
		});
		const manager = SessionManager.inMemory("");
		let parentId: string | null = null;
		converted.messages.forEach((message, index) => {
			const id = `deepseek-${info.id}-${index + 1}`;
			const entry: SessionMessageEntry = {
				type: "message",
				id,
				parentId,
				timestamp: new Date(message.timestamp).toISOString(),
				message,
			};
			manager.ingestReplicatedEntry(entry);
			parentId = id;
		});
		if (converted.title !== null) await manager.setSessionName(converted.title, "user");
		return manager;
	}
}

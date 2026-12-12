import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import {
	DeepseekChatImportError,
	type ExportIndexRow,
	parseExportIndex,
	parseExportManifest,
} from "./deepseek-chat-format";

/**
 * Staging extraction of one DeepSeek chat export ZIP. The archive streams
 * entry by entry (never whole in memory): only the manifest, the index,
 * conversation JSON and exported images land on disk, each under the entry
 * byte cap and all of them under one aggregate cap. A corrupt archive, a
 * traversal entry, or a duplicated manifest/index aborts the whole import
 * before anything is written as a session.
 */

export interface DeepseekChatLimits {
	/** Maximum number of Sessions to write, newest first. */
	readonly maxSessions: number;
	/** Largest accepted archive file, in bytes. */
	readonly maxUploadBytes: number;
	/** Largest declared uncompressed size of one archive entry. */
	readonly maxEntryBytes: number;
	/** Largest UTF-8 size of an imported title. */
	readonly maxTitleBytes: number;
	/** Largest aggregate extracted size across wanted entries. */
	readonly maxExtractedBytes: number;
}

/** Defaults mirroring the reference importer's limits. */
export const DEFAULT_DEEPSEEK_CHAT_LIMITS: DeepseekChatLimits = {
	maxSessions: 1000,
	maxUploadBytes: 5 * 1024 * 1024 * 1024,
	maxEntryBytes: 256 * 1024 * 1024,
	maxTitleBytes: 80,
	maxExtractedBytes: 2 * 1024 * 1024 * 1024,
};

/** One extracted export, ready for `DeepseekChatStore`. */
export interface ExtractedDeepseekChatExport {
	/** Staging directory holding the extracted entries; caller removes it. */
	readonly dir: string;
	/** Validated index rows in archive order (the store ranks them). */
	readonly rows: readonly ExportIndexRow[];
	/** Total conversations the index lists, before the store's cap. */
	readonly totalConversations: number;
}

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function isWantedEntry(name: string): boolean {
	if (name === "manifest.json" || name === "chat_session_index.json") return true;
	if (/^chat_sessions\/[^/]+\.json$/u.test(name)) return true;
	if (/^chat_sessions\/[^/]+_files\/[^/]+$/u.test(name)) {
		return IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase());
	}
	return false;
}

function normalizeEntryName(raw: string): string {
	const name = raw.replace(/\\/g, "/").replace(/^\/+/, "");
	if (name.split("/").includes("..")) {
		throw new DeepseekChatImportError("unreadable-archive", `archive entry escapes the staging directory: ${raw}`);
	}
	return name;
}

function abortError(): Error {
	const error = new Error("DeepSeek chat import cancelled");
	error.name = "AbortError";
	return error;
}

/**
 * Extract one export ZIP at `archivePath` into a fresh staging directory.
 * @throws {DeepseekChatImportError} too-large / unreadable-archive /
 *   missing-manifest / missing-index / unsupported-version / no-conversations.
 */
export async function extractDeepseekChatExport(
	archivePath: string,
	limits: DeepseekChatLimits = DEFAULT_DEEPSEEK_CHAT_LIMITS,
	signal?: AbortSignal,
): Promise<ExtractedDeepseekChatExport> {
	let size: number;
	try {
		size = (await fsp.stat(archivePath)).size;
	} catch {
		throw new DeepseekChatImportError("unreadable-archive", `export archive is not readable: ${archivePath}`);
	}
	if (size > limits.maxUploadBytes) {
		throw new DeepseekChatImportError(
			"too-large",
			`export archive is ${size} bytes, over the ${limits.maxUploadBytes} byte limit`,
		);
	}

	// A ZIP starts with a local-file-header (or empty-archive) signature;
	// anything else never reaches the unzipper as an archive at all.
	const head = Buffer.alloc(4);
	const handle = await fsp.open(archivePath, "r");
	try {
		await handle.read(head, 0, 4, 0);
	} finally {
		await handle.close();
	}
	if (!(head[0] === 0x50 && head[1] === 0x4b)) {
		throw new DeepseekChatImportError("unreadable-archive", "export archive is not a ZIP file");
	}

	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "musepi-deepseek-chat-"));
	const seenSpecial = new Set<string>();
	let extractedBytes = 0;
	let failure: Error | undefined;
	const streams: fs.WriteStream[] = [];

	try {
		const unzip = new Unzip();
		unzip.register(UnzipInflate);
		unzip.register(UnzipPassThrough);
		unzip.onfile = file => {
			if (failure) return;
			let name: string;
			try {
				name = normalizeEntryName(file.name);
			} catch (error) {
				failure = error as Error;
				return;
			}
			if (name === "" || name.endsWith("/")) return;
			if (!isWantedEntry(name)) return;
			if (name === "manifest.json" || name === "chat_session_index.json") {
				if (seenSpecial.has(name)) {
					failure = new DeepseekChatImportError("unreadable-archive", `archive carries ${name} twice`);
					return;
				}
				seenSpecial.add(name);
			}
			if (file.originalSize !== undefined && file.originalSize > limits.maxEntryBytes) {
				failure = new DeepseekChatImportError(
					"too-large",
					`archive entry ${name} declares ${file.originalSize} bytes, over the ${limits.maxEntryBytes} byte entry limit`,
				);
				return;
			}
			const target = path.join(dir, name);
			try {
				fs.mkdirSync(path.dirname(target), { recursive: true });
			} catch {
				failure = new DeepseekChatImportError("unreadable-archive", `cannot create staging directory for ${name}`);
				return;
			}
			const entryBytes = { value: 0 };
			let stream: fs.WriteStream | undefined;
			file.ondata = (error, data, final) => {
				if (error) {
					failure ??= new DeepseekChatImportError("unreadable-archive", `archive entry ${name} is corrupt`);
					return;
				}
				if (data.byteLength > 0) {
					entryBytes.value += data.byteLength;
					extractedBytes += data.byteLength;
					if (entryBytes.value > limits.maxEntryBytes) {
						failure ??= new DeepseekChatImportError(
							"too-large",
							`archive entry ${name} exceeds the ${limits.maxEntryBytes} byte entry limit`,
						);
						return;
					}
					if (extractedBytes > limits.maxExtractedBytes) {
						failure ??= new DeepseekChatImportError(
							"too-large",
							`extracted export exceeds the ${limits.maxExtractedBytes} byte limit`,
						);
						return;
					}
					if (!stream) {
						stream = fs.createWriteStream(target);
						streams.push(stream);
					}
					stream.write(data);
				}
				if (final) stream?.end();
			};
			try {
				file.start();
			} catch {
				failure ??= new DeepseekChatImportError(
					"unreadable-archive",
					`archive entry ${name} uses an unsupported compression`,
				);
			}
		};

		const input = fs.createReadStream(archivePath);
		try {
			for await (const chunk of input) {
				if (signal?.aborted) throw abortError();
				if (failure) throw failure;
				unzip.push(chunk as Uint8Array);
			}
			if (signal?.aborted) throw abortError();
			unzip.push(new Uint8Array(0), true);
		} catch (error) {
			if (failure) throw failure;
			if (error instanceof DeepseekChatImportError) throw error;
			if (signal?.aborted) throw abortError();
			const detail = error instanceof Error ? error.message : String(error);
			throw new DeepseekChatImportError("unreadable-archive", `export archive cannot be read: ${detail}`);
		} finally {
			input.destroy();
		}
		if (failure) throw failure;
		// Entry streams end on their final chunk; wait for every flush to land.
		await Promise.all(
			streams.map(
				stream =>
					new Promise<void>(resolve => {
						if (stream.writableFinished) resolve();
						else stream.on("finish", resolve);
					}),
			),
		);

		const parseJsonEntry = async (
			name: string,
			missingReason: "missing-manifest" | "missing-index",
		): Promise<unknown> => {
			let raw: string;
			try {
				raw = await fsp.readFile(path.join(dir, name), "utf8");
			} catch {
				throw new DeepseekChatImportError(missingReason, `export archive has no ${name}`);
			}
			try {
				return JSON.parse(raw) as unknown;
			} catch {
				throw new DeepseekChatImportError("unreadable-archive", `${name} is not valid JSON`);
			}
		};
		parseExportManifest(await parseJsonEntry("manifest.json", "missing-manifest"));
		const rows = parseExportIndex(await parseJsonEntry("chat_session_index.json", "missing-index"));
		if (rows.length === 0) {
			throw new DeepseekChatImportError("no-conversations", "export archive lists no conversations");
		}
		return { dir, rows, totalConversations: rows.length };
	} catch (error) {
		for (const stream of streams) stream.destroy();
		await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

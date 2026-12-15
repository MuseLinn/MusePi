/**
 * Backup zip direct path (#W346): one `musepi.package` v1 JSON document
 * inside a plain zip, so a bot's setup travels as a single file instead of
 * the copy/paste prompt round-trip. The zip is a container, not a format:
 * the entry carries the exact document `parseBotPackage` already
 * validates conservatively (credential-shaped keys and newer versions
 * refuse the whole package there), so the zip layer adds only transport
 * safety — path-traversal and extra-entry refusal, entry-count and
 * uncompressed-size caps enforced while streaming (declared sizes are
 * never trusted; actual inflated bytes are counted as they arrive).
 *
 * No password layer: OMB's full-install backup is encrypted, but this
 * path carries one bot's text package (the same caliber as the paste
 * import), and a fake password affordance would promise protection it
 * does not provide. Keep the file private like any export.
 */
import { strFromU8, strToU8, Unzip, UnzipInflate, UnzipPassThrough, zipSync } from "fflate";
import { BOT_PACKAGE_FORMAT, BOT_PACKAGE_VERSION } from "./bot-identity";

/** The single data entry a backup zip carries. */
export const BACKUP_ZIP_ENTRY = "musepi-package.json";
/** Compressed input ceiling (the file picker reads the whole archive). */
export const BACKUP_ZIP_MAX_COMPRESSED_BYTES = 32 * 1024 * 1024;
/** Total uncompressed ceiling across entries (zip-bomb guard). */
export const BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
/** Entry ceiling, directory entries included. */
export const BACKUP_ZIP_MAX_ENTRIES = 64;

/** The daemon `bot.exportPackage` result shape this module wraps. */
export interface BotPackageExport {
	identity: Record<string, unknown>;
	persona: { identity: string; soul: string; user: string };
	skills: Array<{ name: string; description?: string; instructions: string }>;
	routines: Array<Record<string, unknown>>;
}

/**
 * Wrap a daemon export into the `musepi.package` v1 envelope
 * `parseBotPackage` reads back. Persona fields travel as `memories`
 * (the v1 spelling); empty persona parts are omitted by the parser.
 */
export function backupPackageObject(exported: BotPackageExport): Record<string, unknown> {
	return {
		format: BOT_PACKAGE_FORMAT,
		version: BOT_PACKAGE_VERSION,
		bot: exported.identity,
		memories: exported.persona,
		skills: exported.skills,
		routines: exported.routines,
	};
}

/** Serialize one package object into the single-entry backup zip. */
export function buildBackupZip(pkg: unknown): Uint8Array {
	return zipSync({ [BACKUP_ZIP_ENTRY]: strToU8(JSON.stringify(pkg)) }, { level: 6 });
}

/** Export-shaped convenience: daemon export result → backup zip bytes. */
export function backupZipFromExport(exported: BotPackageExport): Uint8Array {
	return buildBackupZip(backupPackageObject(exported));
}

/** `musepi-backup-<name>.zip`, name slugged to a portable file name. */
export function backupZipFileName(botName: string): string {
	const slug = botName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return `musepi-backup-${slug || "bot"}.zip`;
}

function isTraversalName(name: string): boolean {
	if (name.startsWith("/") || name.startsWith("\\") || /^[a-zA-Z]:/.test(name)) return true;
	return name.split(/[\\/]/).some(segment => segment === "..");
}

function concat(chunks: Uint8Array[]): Uint8Array {
	const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

/**
 * Safely unpack a backup zip and return its parsed package document.
 * Refuses (throws) on: oversized input, too many entries, declared or
 * actual uncompressed size over the cap, any traversal-shaped entry
 * name, zero or multiple data entries, a data entry not named
 * {@link BACKUP_ZIP_ENTRY}, or non-JSON content. Directory entries are
 * tolerated (and still traversal-checked) but carry no data.
 */
export function readBackupZip(bytes: Uint8Array): unknown {
	if (bytes.byteLength > BACKUP_ZIP_MAX_COMPRESSED_BYTES) {
		throw new Error(
			`Backup file is too large (${bytes.byteLength} bytes; limit ${BACKUP_ZIP_MAX_COMPRESSED_BYTES}).`,
		);
	}
	let entryCount = 0;
	let dataEntries = 0;
	let inflatedTotal = 0;
	const payloadChunks: Uint8Array[] = [];
	const fail = (message: string): never => {
		throw new Error(message);
	};
	const unzip = new Unzip(stream => {
		entryCount += 1;
		if (entryCount > BACKUP_ZIP_MAX_ENTRIES)
			fail(`Backup carries too many entries (limit ${BACKUP_ZIP_MAX_ENTRIES}).`);
		const name = stream.name;
		if (isTraversalName(name)) fail(`Backup entry has an unsafe path: ${name}`);
		if (name.endsWith("/")) return;
		dataEntries += 1;
		if (dataEntries > 1) fail("Backup carries more than one data file; expected exactly one musepi-package.json.");
		if (name.split(/[\\/]/).pop() !== BACKUP_ZIP_ENTRY) {
			fail(`Backup data entry must be named ${BACKUP_ZIP_ENTRY} (found ${name}).`);
		}
		const declaredSize = stream.originalSize ?? 0;
		if (declaredSize > BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES) {
			fail(
				`Backup entry ${name} declares ${declaredSize} uncompressed bytes (limit ${BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES}).`,
			);
		}
		stream.ondata = (err, chunk, final) => {
			if (err) fail(err instanceof Error ? err.message : String(err));
			if (chunk) {
				inflatedTotal += chunk.length;
				if (inflatedTotal > BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES) {
					stream.terminate();
					fail(`Backup expands past the ${BACKUP_ZIP_MAX_UNCOMPRESSED_BYTES}-byte limit.`);
				}
				payloadChunks.push(chunk);
			}
			void final;
		};
		stream.start();
	});
	unzip.register(UnzipInflate);
	unzip.register(UnzipPassThrough);
	unzip.push(bytes, true);
	if (dataEntries === 0) fail(`Backup carries no ${BACKUP_ZIP_ENTRY} entry.`);
	const text = strFromU8(concat(payloadChunks));
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return fail(`Backup entry ${BACKUP_ZIP_ENTRY} is not valid JSON.`);
	}
}

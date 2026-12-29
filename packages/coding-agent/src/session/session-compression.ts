import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { hasFsCode, isEnoent, logger, peekFileEnds, Snowflake, toError } from "@musepi/pi-utils";

export const ZSTD_SUFFIX = ".zst";
const DEFAULT_ZSTD_LEVEL = 9;
const FS_LOCK_RETRY_DELAYS_MS = [15, 30, 60] as const;
const utf8Decoder = new TextDecoder("utf-8");

function isTransientFsLockError(err: unknown): boolean {
	return hasFsCode(err, "EPERM") || hasFsCode(err, "EBUSY") || hasFsCode(err, "EACCES");
}

async function retryOnFsLock<T>(op: () => Promise<T>): Promise<T> {
	let lastError: unknown;
	for (let attempt = 0; attempt <= FS_LOCK_RETRY_DELAYS_MS.length; attempt += 1) {
		try {
			return await op();
		} catch (err) {
			if (!isTransientFsLockError(err) || attempt === FS_LOCK_RETRY_DELAYS_MS.length) throw err;
			lastError = err;
			await Bun.sleep(FS_LOCK_RETRY_DELAYS_MS[attempt]!);
		}
	}
	throw toError(lastError);
}

async function bestEffortUtimes(target: string, atime: Date, mtime: Date): Promise<void> {
	try {
		await fsp.utimes(target, atime, mtime);
	} catch (err) {
		logger.debug("Failed to preserve timestamps after compression operation", {
			target,
			error: toError(err).message,
		});
	}
}

function bestEffortUtimesSync(target: string, atime: Date, mtime: Date): void {
	try {
		fs.utimesSync(target, atime, mtime);
	} catch (err) {
		logger.debug("Failed to preserve timestamps after compression operation", {
			target,
			error: toError(err).message,
		});
	}
}

export interface PhysicalPathMatch {
	path: string;
	compressed: boolean;
}

export interface CompressFileOptions {
	level?: number;
	minBytes?: number;
}

export interface CompressFileResult {
	compressedPath: string;
	rawBytes: number;
	compressedBytes: number;
	skipped: boolean;
}

export function isCompressedPath(filePath: string): boolean {
	return filePath.endsWith(ZSTD_SUFFIX);
}

export function plainPathOf(filePath: string): string {
	return isCompressedPath(filePath) ? filePath.slice(0, -ZSTD_SUFFIX.length) : filePath;
}

export function compressedPathOf(filePath: string): string {
	return isCompressedPath(filePath) ? filePath : `${filePath}${ZSTD_SUFFIX}`;
}

export function resolveExistingPhysicalPathSync(plainOrCompressedPath: string): PhysicalPathMatch | null {
	const plain = plainPathOf(plainOrCompressedPath);
	if (fs.existsSync(plain)) return { path: plain, compressed: false };
	const compressed = compressedPathOf(plain);
	if (fs.existsSync(compressed)) return { path: compressed, compressed: true };
	return null;
}

async function existsPath(target: string): Promise<boolean> {
	try {
		await fsp.access(target);
		return true;
	} catch (err) {
		if (isEnoent(err)) return false;
		throw err;
	}
}

export async function resolveExistingPhysicalPath(plainOrCompressedPath: string): Promise<PhysicalPathMatch | null> {
	const plain = plainPathOf(plainOrCompressedPath);
	if (await existsPath(plain)) return { path: plain, compressed: false };
	const compressed = compressedPathOf(plain);
	if (await existsPath(compressed)) return { path: compressed, compressed: true };
	return null;
}

async function discardTempFile(tempPath: string): Promise<void> {
	try {
		await fsp.unlink(tempPath);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compression temp file", { tempPath, error: toError(err).message });
		}
	}
}

function discardTempFileSync(tempPath: string): void {
	try {
		fs.unlinkSync(tempPath);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compression temp file", { tempPath, error: toError(err).message });
		}
	}
}

export async function compressFileToZst(
	plainPath: string,
	options: CompressFileOptions = {},
): Promise<CompressFileResult> {
	const canonicalPlain = plainPathOf(plainPath);
	const compressedPath = compressedPathOf(canonicalPlain);
	const initialStat = await fsp.lstat(canonicalPlain);
	if (initialStat.isSymbolicLink() || !initialStat.isFile()) {
		return { compressedPath, rawBytes: initialStat.size, compressedBytes: initialStat.size, skipped: true };
	}
	const minBytes = options.minBytes ?? 0;
	if (minBytes > 0 && initialStat.size < minBytes) {
		return { compressedPath, rawBytes: initialStat.size, compressedBytes: initialStat.size, skipped: true };
	}

	const rawBytes = await fsp.readFile(canonicalPlain);
	const compressed = await Bun.zstdCompress(rawBytes, { level: options.level ?? DEFAULT_ZSTD_LEVEL });
	if (compressed.byteLength >= rawBytes.byteLength) {
		return { compressedPath, rawBytes: rawBytes.byteLength, compressedBytes: compressed.byteLength, skipped: true };
	}

	const dir = path.dirname(compressedPath);
	const tempPath = path.join(dir, `.${path.basename(compressedPath)}.${process.pid}.${Snowflake.next()}.tmp`);
	try {
		await fsp.writeFile(tempPath, compressed);
		await bestEffortUtimes(tempPath, initialStat.atime, initialStat.mtime);
		await retryOnFsLock(() => fsp.rename(tempPath, compressedPath));
	} catch (err) {
		await discardTempFile(tempPath);
		throw toError(err);
	}

	// Guard against concurrent writes that mutated the plain file while compressing.
	let currentStat: fs.Stats | null = null;
	try {
		currentStat = await fsp.lstat(canonicalPlain);
	} catch (err) {
		if (!isEnoent(err)) {
			await unlinkQuiet(compressedPath);
			throw toError(err);
		}
	}
	if (
		currentStat !== null &&
		(currentStat.isSymbolicLink() ||
			!currentStat.isFile() ||
			currentStat.size !== initialStat.size ||
			currentStat.mtimeMs !== initialStat.mtimeMs)
	) {
		await unlinkQuiet(compressedPath);
		return {
			compressedPath,
			rawBytes: currentStat.size,
			compressedBytes: currentStat.size,
			skipped: true,
		};
	}

	try {
		await retryOnFsLock(() => fsp.unlink(canonicalPlain));
	} catch (err) {
		if (!isEnoent(err)) {
			await unlinkQuiet(compressedPath);
			throw toError(err);
		}
	}

	return {
		compressedPath,
		rawBytes: rawBytes.byteLength,
		compressedBytes: compressed.byteLength,
		skipped: false,
	};
}

async function unlinkQuiet(target: string): Promise<void> {
	try {
		await fsp.unlink(target);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to unlink file during compression rollback", { target, error: toError(err).message });
		}
	}
}

function publishNoClobberSync(tempPath: string, destination: string): void {
	try {
		fs.linkSync(tempPath, destination);
		discardTempFileSync(tempPath);
		return;
	} catch (err) {
		if (hasFsCode(err, "EEXIST")) {
			discardTempFileSync(tempPath);
			return;
		}
	}
	if (fs.existsSync(destination)) {
		discardTempFileSync(tempPath);
		return;
	}
	try {
		fs.renameSync(tempPath, destination);
	} catch (err) {
		discardTempFileSync(tempPath);
		if (hasFsCode(err, "EEXIST") || fs.existsSync(destination)) return;
		throw toError(err);
	}
}

async function publishNoClobber(tempPath: string, destination: string): Promise<void> {
	try {
		await fsp.link(tempPath, destination);
		await discardTempFile(tempPath);
		return;
	} catch (err) {
		if (hasFsCode(err, "EEXIST")) {
			await discardTempFile(tempPath);
			return;
		}
	}
	if (await existsPath(destination)) {
		await discardTempFile(tempPath);
		return;
	}
	try {
		await fsp.rename(tempPath, destination);
	} catch (err) {
		await discardTempFile(tempPath);
		if (hasFsCode(err, "EEXIST") || (await existsPath(destination))) return;
		throw toError(err);
	}
}

export function materializePlainFileSync(plainOrCompressedPath: string): boolean {
	const plainPath = plainPathOf(plainOrCompressedPath);
	if (fs.existsSync(plainPath)) return false;
	const compressedPath = compressedPathOf(plainPath);
	let stat: fs.Stats;
	let compressed: Buffer;
	try {
		stat = fs.statSync(compressedPath);
		compressed = fs.readFileSync(compressedPath);
	} catch (err) {
		if (isEnoent(err)) return false;
		throw toError(err);
	}
	const decompressed = Bun.zstdDecompressSync(compressed);
	const dir = path.dirname(plainPath);
	const tempPath = path.join(dir, `.${path.basename(plainPath)}.${process.pid}.${Snowflake.next()}.tmp`);
	try {
		fs.writeFileSync(tempPath, decompressed);
		bestEffortUtimesSync(tempPath, stat.atime, stat.mtime);
		publishNoClobberSync(tempPath, plainPath);
	} catch (err) {
		discardTempFileSync(tempPath);
		throw toError(err);
	}
	try {
		fs.unlinkSync(compressedPath);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compressed sibling after materialization", {
				compressedPath,
				error: toError(err).message,
			});
		}
	}
	return true;
}

export async function materializePlainFile(plainOrCompressedPath: string): Promise<boolean> {
	const plainPath = plainPathOf(plainOrCompressedPath);
	if (await existsPath(plainPath)) return false;
	const compressedPath = compressedPathOf(plainPath);
	let stat: fs.Stats;
	let compressed: Buffer;
	try {
		stat = await fsp.stat(compressedPath);
		compressed = await fsp.readFile(compressedPath);
	} catch (err) {
		if (isEnoent(err)) return false;
		throw toError(err);
	}
	const decompressed = await Bun.zstdDecompress(compressed);
	const dir = path.dirname(plainPath);
	const tempPath = path.join(dir, `.${path.basename(plainPath)}.${process.pid}.${Snowflake.next()}.tmp`);
	try {
		await fsp.writeFile(tempPath, decompressed);
		await bestEffortUtimes(tempPath, stat.atime, stat.mtime);
		await retryOnFsLock(() => publishNoClobber(tempPath, plainPath));
	} catch (err) {
		await discardTempFile(tempPath);
		throw toError(err);
	}
	try {
		await retryOnFsLock(() => fsp.unlink(compressedPath));
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compressed sibling after materialization", {
				compressedPath,
				error: toError(err).message,
			});
		}
	}
	return true;
}

export async function readMaybeCompressedBytes(filePath: string): Promise<Uint8Array> {
	if (isCompressedPath(filePath)) {
		try {
			const compressed = await fsp.readFile(filePath);
			return await Bun.zstdDecompress(compressed);
		} catch (err) {
			if (!isEnoent(err)) throw err;
			return await fsp.readFile(plainPathOf(filePath));
		}
	}
	try {
		return await fsp.readFile(filePath);
	} catch (err) {
		if (!isEnoent(err)) throw err;
		try {
			const compressed = await fsp.readFile(compressedPathOf(filePath));
			return await Bun.zstdDecompress(compressed);
		} catch (compressedErr) {
			if (!isEnoent(compressedErr)) throw compressedErr;
			// Concurrent materialization may have restored the plain file between probes.
			return await fsp.readFile(filePath);
		}
	}
}

export async function readMaybeCompressedText(filePath: string): Promise<string> {
	return utf8Decoder.decode(await readMaybeCompressedBytes(filePath));
}

function normalizeSliceBytes(value: number, length: number): number {
	if (!(value > 0) || length === 0) return 0;
	return Math.min(Math.trunc(value), length);
}

export async function readMaybeCompressedSlices(
	plainPath: string,
	prefixBytes: number,
	suffixBytes: number,
): Promise<[string, string]> {
	const canonicalPlain = plainPathOf(plainPath);
	const decodeFromCompressed = async (compressedPath: string): Promise<[string, string]> => {
		const compressed = await fsp.readFile(compressedPath);
		const bytes = await Bun.zstdDecompress(compressed);
		const headLimit = normalizeSliceBytes(prefixBytes, bytes.byteLength);
		const tailLimit = normalizeSliceBytes(suffixBytes, bytes.byteLength);
		const head = headLimit === 0 ? "" : utf8Decoder.decode(bytes.subarray(0, headLimit));
		const tail = tailLimit === 0 ? "" : utf8Decoder.decode(bytes.subarray(bytes.byteLength - tailLimit));
		return [head, tail];
	};
	const readPlain = async (): Promise<[string, string]> =>
		peekFileEnds(canonicalPlain, prefixBytes, suffixBytes, (head, tail) => [
			utf8Decoder.decode(head),
			utf8Decoder.decode(tail),
		]);

	const physical = await resolveExistingPhysicalPath(canonicalPlain);
	if (physical?.compressed) {
		try {
			return await decodeFromCompressed(physical.path);
		} catch (err) {
			if (!isEnoent(err)) throw err;
			return await readPlain();
		}
	}
	try {
		return await readPlain();
	} catch (err) {
		if (!isEnoent(err)) throw err;
		try {
			return await decodeFromCompressed(compressedPathOf(canonicalPlain));
		} catch (compressedErr) {
			if (!isEnoent(compressedErr)) throw compressedErr;
			return await readPlain();
		}
	}
}

export function unlinkCompressedSiblingSync(plainPath: string): void {
	const compressed = compressedPathOf(plainPathOf(plainPath));
	try {
		fs.unlinkSync(compressed);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compressed sibling", { compressed, error: toError(err).message });
		}
	}
}

export async function unlinkCompressedSibling(plainPath: string): Promise<void> {
	const compressed = compressedPathOf(plainPathOf(plainPath));
	try {
		await fsp.unlink(compressed);
	} catch (err) {
		if (!isEnoent(err)) {
			logger.warn("Failed to remove compressed sibling", { compressed, error: toError(err).message });
		}
	}
}

export type TranscriptChunkResult =
	| { ok: true; text: string; newSize: number }
	| { ok: false; reason: "entry_too_large" | "error"; error: string; newSize: number };

/**
 * Incrementally read complete UTF-8 JSONL lines starting at `fromByte` up to
 * `maxBytes`, transparently resolving `.jsonl.zst` when the plain file has
 * been cold-compressed.
 */
export async function readTranscriptChunk(
	filePath: string,
	fromByte: number,
	maxBytes: number,
): Promise<TranscriptChunkResult> {
	try {
		const physical = await resolveExistingPhysicalPath(filePath);
		if (!physical) {
			return {
				ok: false,
				reason: "error",
				error: `ENOENT: no such file or directory, stat '${filePath}'`,
				newSize: fromByte,
			};
		}
		if (physical.compressed) {
			const fullBuf = Buffer.from(await readMaybeCompressedBytes(physical.path));
			const totalSize = fullBuf.byteLength;
			if (totalSize <= fromByte) return { ok: true, text: "", newSize: totalSize };
			const end = Math.min(totalSize, fromByte + maxBytes);
			let slice = fullBuf.subarray(fromByte, end);
			const reachedEof = end >= totalSize;
			if (!reachedEof) {
				const lastNewline = slice.lastIndexOf(0x0a);
				if (lastNewline < 0) {
					return {
						ok: false,
						reason: "entry_too_large",
						error: `transcript entry exceeds transcript fetch cap (${maxBytes} bytes)`,
						newSize: fromByte,
					};
				}
				slice = slice.subarray(0, lastNewline + 1);
			}
			return {
				ok: true,
				text: slice.toString("utf-8"),
				newSize: reachedEof ? totalSize : fromByte + slice.byteLength,
			};
		}
		const stat = await fsp.stat(physical.path);
		if (stat.size <= fromByte) return { ok: true, text: "", newSize: stat.size };
		const want = Math.min(stat.size - fromByte, maxBytes);
		const handle = await fsp.open(physical.path, "r");
		let bytesRead: number;
		const buf = Buffer.allocUnsafe(want);
		try {
			({ bytesRead } = await handle.read(buf, 0, want, fromByte));
		} finally {
			await handle.close();
		}
		let slice = buf.subarray(0, bytesRead);
		const reachedEof = fromByte + bytesRead >= stat.size;
		if (!reachedEof) {
			const lastNewline = slice.lastIndexOf(0x0a);
			if (lastNewline < 0) {
				return {
					ok: false,
					reason: "entry_too_large",
					error: `transcript entry exceeds transcript fetch cap (${maxBytes} bytes)`,
					newSize: fromByte,
				};
			}
			slice = slice.subarray(0, lastNewline + 1);
		}
		return {
			ok: true,
			text: slice.toString("utf-8"),
			newSize: reachedEof ? stat.size : fromByte + slice.byteLength,
		};
	} catch (err) {
		return { ok: false, reason: "error", error: String(err), newSize: fromByte };
	}
}

/**
 * `fs` as a Cordis service — portable filesystem capability for plugins.
 *
 * Exposes stable target resolution, metadata inspection, UTF-8/binary reads,
 * atomic writes, optimistic version-guarded text edits, directory listings,
 * and file mutations scoped to the active session working directory.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { getProjectDir } from "@musepi/pi-utils";
import { currentSessionScope } from "../../extensions/session-dispatch";

export const FS_ERROR_CODES = [
	"FS_NOT_FOUND",
	"FS_ALREADY_EXISTS",
	"FS_IS_DIRECTORY",
	"FS_NOT_DIRECTORY",
	"FS_VERSION_MISMATCH",
	"FS_BINARY",
	"FS_EDIT_NOT_FOUND",
	"FS_EDIT_AMBIGUOUS",
	"FS_IO_ERROR",
] as const;

export type FsErrorCode = (typeof FS_ERROR_CODES)[number];

export class FsError extends Error {
	readonly code: FsErrorCode;

	constructor(message: string, code: FsErrorCode, options?: ErrorOptions) {
		super(message, options);
		this.name = "FsError";
		this.code = code;
	}
}

export interface FsTarget {
	readonly targetKey: string;
	readonly absolutePath: string;
}

export interface FsVersion {
	readonly mtimeMs: number;
	readonly size: number;
	readonly sha256: string;
}

export interface FsInfo {
	readonly kind: "file" | "directory" | "other";
	readonly size: number;
	readonly mtimeMs: number;
}

export interface FsPathInfo extends FsInfo {
	readonly isSymlink: boolean;
}

export interface FsDirEntry {
	readonly name: string;
	readonly kind: "file" | "directory" | "symlink" | "other";
}

export type FsCreateMode = "overwrite" | "create-only" | "update-only";

export interface FsWriteOptions {
	readonly createMode?: FsCreateMode;
	readonly expectedVersion?: FsVersion;
	readonly mkdirp?: boolean;
	readonly signal?: AbortSignal;
}

export interface FsWriteOutcome {
	readonly target: FsTarget;
	readonly version: FsVersion;
	readonly bytesWritten: number;
	readonly created: boolean;
}

export interface FsEditRequest {
	readonly oldText: string;
	readonly newText: string;
	readonly replaceAll?: boolean;
}

export interface FsEditOutcome {
	readonly target: FsTarget;
	readonly version: FsVersion;
	readonly replacements: number;
}

export interface FsDeleteOutcome {
	readonly target: FsTarget;
	readonly deleted: boolean;
}

export interface FsMoveOutcome {
	readonly from: FsTarget;
	readonly to: FsTarget;
}

function hashBytes(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function toFsKind(stat: { isFile(): boolean; isDirectory(): boolean }): "file" | "directory" | "other" {
	if (stat.isFile()) return "file";
	if (stat.isDirectory()) return "directory";
	return "other";
}

function mapErrno(err: unknown, targetPath: string): FsError {
	if (err instanceof FsError) return err;
	const code = (err as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ENOENT") return new FsError(`Path not found: ${targetPath}`, "FS_NOT_FOUND", { cause: err });
	if (code === "EEXIST") return new FsError(`Path already exists: ${targetPath}`, "FS_ALREADY_EXISTS", { cause: err });
	if (code === "EISDIR")
		return new FsError(`Expected file but found directory: ${targetPath}`, "FS_IS_DIRECTORY", { cause: err });
	if (code === "ENOTDIR") return new FsError(`Expected directory: ${targetPath}`, "FS_NOT_DIRECTORY", { cause: err });
	const msg = err instanceof Error ? err.message : String(err);
	return new FsError(msg, "FS_IO_ERROR", { cause: err });
}

function normalizeTargetKey(absPath: string): string {
	const normalized = path.resolve(absPath);
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function resolveCanonicalPath(rawPath: string, baseDir: string): Promise<string> {
	const abs = path.resolve(baseDir, rawPath);
	try {
		return await fs.realpath(abs);
	} catch {
		// Walk up to the nearest existing ancestor so symlinks above non-existent targets still canonicalize.
		const trailing: string[] = [];
		let current = abs;
		while (true) {
			const parent = path.dirname(current);
			if (parent === current) return abs;
			trailing.unshift(path.basename(current));
			current = parent;
			try {
				const realParent = await fs.realpath(current);
				return path.join(realParent, ...trailing);
			} catch {
				// Keep walking upward.
			}
		}
	}
}

function versionsMatch(actual: FsVersion, expected: FsVersion): boolean {
	return actual.sha256 === expected.sha256 && actual.size === expected.size;
}

async function computeFileVersion(filePath: string): Promise<FsVersion | undefined> {
	try {
		const [stat, bytes] = await Promise.all([fs.stat(filePath), fs.readFile(filePath)]);
		if (!stat.isFile()) {
			throw new FsError(`Expected file but found directory: ${filePath}`, "FS_IS_DIRECTORY");
		}
		return {
			mtimeMs: stat.mtimeMs,
			size: bytes.byteLength,
			sha256: hashBytes(bytes),
		};
	} catch (err) {
		if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
		throw mapErrno(err, filePath);
	}
}

async function atomicWriteBytes(filePath: string, bytes: Uint8Array): Promise<void> {
	const dir = path.dirname(filePath);
	const tempPath = path.join(
		dir,
		`.musepi-fs-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`,
	);
	try {
		await fs.writeFile(tempPath, bytes);
		await fs.rename(tempPath, filePath);
	} catch (err) {
		await fs.unlink(tempPath).catch(() => {});
		throw err;
	}
}

/** The `fs` Cordis service. */
export class FsService extends Service {
	readonly defaultDirectory: string;

	constructor(ctx: Context) {
		super(ctx, "fs");
		this.defaultDirectory = getProjectDir();
	}

	get sandboxMode(): string | undefined {
		return undefined;
	}

	private resolveBaseDir(cwd?: string): string {
		if (cwd && cwd.length > 0) return cwd;
		return currentSessionScope()?.sessionManager?.getCwd() ?? this.defaultDirectory;
	}

	async resolve(inputPath: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
		opts?.signal?.throwIfAborted();
		const canonical = await resolveCanonicalPath(inputPath, this.resolveBaseDir(opts?.cwd));
		return {
			targetKey: normalizeTargetKey(canonical),
			absolutePath: canonical,
		};
	}

	processPath(target: FsTarget): string {
		return target.absolutePath;
	}

	processPathFromHostPath(hostPath: string): string | undefined {
		return path.resolve(hostPath);
	}

	fileUrl(target: FsTarget): string {
		return pathToFileURL(target.absolutePath).href;
	}

	contains(parent: FsTarget, child: FsTarget): boolean {
		const parentKey = normalizeTargetKey(parent.absolutePath);
		const childKey = normalizeTargetKey(child.absolutePath);
		const rel = path.relative(parentKey, childKey);
		return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
	}

	async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
		signal?.throwIfAborted();
		try {
			const info = await fs.stat(target.absolutePath);
			return {
				kind: toFsKind(info),
				size: info.size,
				mtimeMs: info.mtimeMs,
			};
		} catch (err) {
			if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
			throw mapErrno(err, target.absolutePath);
		}
	}

	async lstat(inputPath: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsPathInfo | undefined> {
		opts?.signal?.throwIfAborted();
		const abs = path.resolve(this.resolveBaseDir(opts?.cwd), inputPath);
		try {
			const info = await fs.lstat(abs);
			return {
				kind: toFsKind(info),
				size: info.size,
				mtimeMs: info.mtimeMs,
				isSymlink: info.isSymbolicLink(),
			};
		} catch (err) {
			if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
			throw mapErrno(err, abs);
		}
	}

	async readBytes(
		target: FsTarget,
		opts?: { signal?: AbortSignal },
	): Promise<{ bytes: Uint8Array; version: FsVersion }> {
		opts?.signal?.throwIfAborted();
		try {
			const [stat, buf] = await Promise.all([fs.stat(target.absolutePath), fs.readFile(target.absolutePath)]);
			if (!stat.isFile()) {
				throw new FsError(`Expected file but found directory: ${target.absolutePath}`, "FS_IS_DIRECTORY");
			}
			const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
			return {
				bytes,
				version: {
					mtimeMs: stat.mtimeMs,
					size: bytes.byteLength,
					sha256: hashBytes(bytes),
				},
			};
		} catch (err) {
			throw mapErrno(err, target.absolutePath);
		}
	}

	async readText(target: FsTarget, opts?: { signal?: AbortSignal }): Promise<{ text: string; version: FsVersion }> {
		const { bytes, version } = await this.readBytes(target, opts);
		if (bytes.includes(0)) {
			throw new FsError(`File appears to be binary: ${target.absolutePath}`, "FS_BINARY");
		}
		const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
		return { text, version };
	}

	async readDir(target: FsTarget, opts?: { signal?: AbortSignal }): Promise<FsDirEntry[]> {
		opts?.signal?.throwIfAborted();
		try {
			const entries = await fs.readdir(target.absolutePath, { withFileTypes: true });
			return entries
				.map<FsDirEntry>(entry => ({
					name: entry.name,
					kind: entry.isSymbolicLink()
						? "symlink"
						: entry.isDirectory()
							? "directory"
							: entry.isFile()
								? "file"
								: "other",
				}))
				.sort((a, b) => a.name.localeCompare(b.name));
		} catch (err) {
			throw mapErrno(err, target.absolutePath);
		}
	}

	async writeBytes(target: FsTarget, bytes: Uint8Array, opts?: FsWriteOptions): Promise<FsWriteOutcome> {
		opts?.signal?.throwIfAborted();
		const createMode = opts?.createMode ?? "overwrite";
		const existing = await computeFileVersion(target.absolutePath);
		if (createMode === "create-only" && existing !== undefined) {
			throw new FsError(`File already exists: ${target.absolutePath}`, "FS_ALREADY_EXISTS");
		}
		if (createMode === "update-only" && existing === undefined) {
			throw new FsError(`File not found for update: ${target.absolutePath}`, "FS_NOT_FOUND");
		}
		if (opts?.expectedVersion !== undefined) {
			if (existing === undefined || !versionsMatch(existing, opts.expectedVersion)) {
				throw new FsError(`File version mismatch: ${target.absolutePath}`, "FS_VERSION_MISMATCH");
			}
		}
		try {
			if (opts?.mkdirp) {
				await fs.mkdir(path.dirname(target.absolutePath), { recursive: true });
			}
			await atomicWriteBytes(target.absolutePath, bytes);
			const stat = await fs.stat(target.absolutePath);
			return {
				target,
				version: {
					mtimeMs: stat.mtimeMs,
					size: bytes.byteLength,
					sha256: hashBytes(bytes),
				},
				bytesWritten: bytes.byteLength,
				created: existing === undefined,
			};
		} catch (err) {
			throw mapErrno(err, target.absolutePath);
		}
	}

	async writeText(target: FsTarget, content: string, opts?: FsWriteOptions): Promise<FsWriteOutcome> {
		const bytes = new TextEncoder().encode(content);
		return this.writeBytes(target, bytes, opts);
	}

	async editText(
		target: FsTarget,
		request: FsEditRequest,
		opts?: { expectedVersion?: FsVersion; signal?: AbortSignal },
	): Promise<FsEditOutcome> {
		opts?.signal?.throwIfAborted();
		const { text, version } = await this.readText(target, opts);
		if (opts?.expectedVersion !== undefined && !versionsMatch(version, opts.expectedVersion)) {
			throw new FsError(`File version mismatch: ${target.absolutePath}`, "FS_VERSION_MISMATCH");
		}
		if (request.oldText.length === 0) {
			throw new FsError("editText requires a non-empty oldText", "FS_EDIT_NOT_FOUND");
		}
		const firstIdx = text.indexOf(request.oldText);
		if (firstIdx < 0) {
			throw new FsError(`Text to replace was not found in ${target.absolutePath}`, "FS_EDIT_NOT_FOUND");
		}
		let nextText: string;
		let replacements = 0;
		if (request.replaceAll) {
			const parts = text.split(request.oldText);
			replacements = parts.length - 1;
			nextText = parts.join(request.newText);
		} else {
			const secondIdx = text.indexOf(request.oldText, firstIdx + request.oldText.length);
			if (secondIdx >= 0) {
				throw new FsError(
					`Text to replace matched multiple locations in ${target.absolutePath}; pass replaceAll or more context`,
					"FS_EDIT_AMBIGUOUS",
				);
			}
			replacements = 1;
			nextText = text.slice(0, firstIdx) + request.newText + text.slice(firstIdx + request.oldText.length);
		}
		const outcome = await this.writeText(target, nextText, {
			createMode: "update-only",
			expectedVersion: version,
			signal: opts?.signal,
		});
		return {
			target,
			version: outcome.version,
			replacements,
		};
	}

	async deleteFile(
		target: FsTarget,
		opts?: { expectedVersion?: FsVersion; signal?: AbortSignal },
	): Promise<FsDeleteOutcome> {
		opts?.signal?.throwIfAborted();
		const existing = await computeFileVersion(target.absolutePath);
		if (existing === undefined) {
			if (opts?.expectedVersion !== undefined) {
				throw new FsError(`File version mismatch (absent): ${target.absolutePath}`, "FS_VERSION_MISMATCH");
			}
			return { target, deleted: false };
		}
		if (opts?.expectedVersion !== undefined && !versionsMatch(existing, opts.expectedVersion)) {
			throw new FsError(`File version mismatch: ${target.absolutePath}`, "FS_VERSION_MISMATCH");
		}
		try {
			await fs.unlink(target.absolutePath);
			return { target, deleted: true };
		} catch (err) {
			if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
				return { target, deleted: false };
			}
			throw mapErrno(err, target.absolutePath);
		}
	}

	async move(
		from: FsTarget,
		to: FsTarget,
		opts?: { overwrite?: boolean; signal?: AbortSignal },
	): Promise<FsMoveOutcome> {
		opts?.signal?.throwIfAborted();
		if (!opts?.overwrite) {
			const destInfo = await this.stat(to, opts?.signal);
			if (destInfo !== undefined) {
				throw new FsError(`Destination already exists: ${to.absolutePath}`, "FS_ALREADY_EXISTS");
			}
		}
		try {
			await fs.rename(from.absolutePath, to.absolutePath);
			return { from, to };
		} catch (err) {
			throw mapErrno(err, from.absolutePath);
		}
	}

	async mkdir(target: FsTarget, opts?: { recursive?: boolean; signal?: AbortSignal }): Promise<void> {
		opts?.signal?.throwIfAborted();
		try {
			await fs.mkdir(target.absolutePath, { recursive: opts?.recursive ?? true });
		} catch (err) {
			throw mapErrno(err, target.absolutePath);
		}
	}
}

export default FsService;

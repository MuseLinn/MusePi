/**
 * Output ledger, redaction, truncation, and bounded spill-log management for `run_code`.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { isEnoent, logger } from "@musepi/pi-utils";
import { defaultEvalSessionId } from "../eval/session-id";
import type { ToolSession } from "./contract";

/** Model-facing result cap, in Unicode code points (not UTF-16 units or bytes). */
export const RUN_CODE_MAX_CODEPOINTS = 8000;
/** Default max spill log files retained per session log directory. */
export const RUN_CODE_LOG_MAX_FILES = 32;
/** Default max total bytes retained per session log directory. */
export const RUN_CODE_LOG_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

/** Collapse long inline base64 image payloads so output/preview logs stay bounded. */
export function redactInlineBase64(text: string): string {
	if (text.length < 140) return text;
	return text
		.replace(/("data"\s*:\s*")[A-Za-z0-9+/=]{120,}("?)/g, "$1[base64 omitted]$2")
		.replace(/(data:image\/[a-zA-Z0-9.+-]+;base64,)[A-Za-z0-9+/=]{120,}/g, "$1[base64 omitted]");
}

/** Redact inline base64 payloads and common credential literals before writing spill logs. */
export function redactRunCodeOutput(text: string): string {
	let out = redactInlineBase64(text);
	out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[redacted]");
	out = out.replace(
		/((?:api[_-]?key|token|secret|password|authorization|cookie|credential)["']?\s*[:=]\s*["']?)[^\s"',;}{]{12,}/gi,
		"$1[redacted]",
	);
	return out;
}

/**
 * Truncate output by Unicode code points, keeping head (60%) and tail (40%) so
 * leading context and trailing stack traces/summaries both remain visible.
 */
export function truncateRunCodeOutput(
	text: string,
	maxCodePoints: number = RUN_CODE_MAX_CODEPOINTS,
	outputLogPath?: string,
): { text: string; truncated: boolean; totalCodePoints: number } {
	const codePoints = [...text];
	if (codePoints.length <= maxCodePoints) {
		return { text, truncated: false, totalCodePoints: codePoints.length };
	}
	const headCount = Math.ceil(maxCodePoints * 0.6);
	const tailCount = Math.max(0, maxCodePoints - headCount);
	const head = codePoints.slice(0, headCount).join("");
	const tail = tailCount > 0 ? codePoints.slice(-tailCount).join("") : "";
	const omitted = codePoints.length - headCount - tailCount;
	const logNote = outputLogPath ? `; full output saved to ${outputLogPath}` : "";
	return {
		text: `${head}\n…[run_code output truncated: omitted ${omitted} of ${codePoints.length} code points (showing head ${headCount} + tail ${tailCount})${logNote}]…\n${tail}`,
		truncated: true,
		totalCodePoints: codePoints.length,
	};
}

export interface SpillRunCodeOutputOptions {
	session: ToolSession | null;
	scriptId?: string;
	logDir?: string;
	maxFiles?: number;
	maxTotalBytes?: number;
}

export function resolveRunCodeLogDir(session: ToolSession | null, explicitDir?: string): string {
	if (explicitDir) return explicitDir;
	const artifactsDir = session?.getArtifactsDir?.();
	if (artifactsDir) return path.join(artifactsDir, "run-code-logs");
	const sessionFile = session?.getSessionFile?.();
	if (sessionFile) return path.join(path.dirname(sessionFile), "run-code-logs");
	const key = session ? defaultEvalSessionId(session) : "default";
	const hash = Bun.hash(key).toString(16);
	return path.join(os.tmpdir(), "musepi-run-code-logs", hash);
}

function sanitizeFileSegment(value: string): string {
	const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
	return cleaned || "script";
}

interface LogFileEntry {
	fullPath: string;
	mtimeMs: number;
	size: number;
}

async function cleanupRunCodeLogs(
	dir: string,
	keepPath: string,
	maxFiles: number,
	maxTotalBytes: number,
): Promise<void> {
	let names: string[];
	try {
		names = await fs.readdir(dir);
	} catch (error) {
		if (isEnoent(error)) return;
		throw error;
	}
	const entries: LogFileEntry[] = [];
	let totalBytes = 0;
	for (const name of names) {
		if (!name.endsWith(".log")) continue;
		const fullPath = path.join(dir, name);
		try {
			const stat = await fs.stat(fullPath);
			if (!stat.isFile()) continue;
			entries.push({ fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
			totalBytes += stat.size;
		} catch (error) {
			if (!isEnoent(error)) {
				logger.debug("run_code log stat failed", { path: fullPath, error: String(error) });
			}
		}
	}
	if (entries.length <= maxFiles && totalBytes <= maxTotalBytes) return;
	entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
	let remainingFiles = entries.length;
	for (const entry of entries) {
		if (remainingFiles <= maxFiles && totalBytes <= maxTotalBytes) break;
		if (entry.fullPath === keepPath) continue;
		try {
			await fs.unlink(entry.fullPath);
			remainingFiles--;
			totalBytes -= entry.size;
		} catch (error) {
			if (!isEnoent(error)) {
				logger.debug("run_code log cleanup failed", { path: entry.fullPath, error: String(error) });
			}
		}
	}
}

/**
 * Spill the full redacted script output to a bounded per-session log directory
 * and evict oldest logs beyond `maxFiles` / `maxTotalBytes`. Returns `undefined`
 * on write failure so a disk error never turns a finished script into an error.
 */
export async function spillRunCodeOutputLog(
	rawOutput: string,
	options: SpillRunCodeOutputOptions,
): Promise<string | undefined> {
	const dir = resolveRunCodeLogDir(options.session, options.logDir);
	const maxFiles = Math.max(1, options.maxFiles ?? RUN_CODE_LOG_MAX_FILES);
	const maxTotalBytes = Math.max(1, options.maxTotalBytes ?? RUN_CODE_LOG_MAX_TOTAL_BYTES);
	const id = sanitizeFileSegment(options.scriptId ?? crypto.randomUUID().slice(0, 12));
	const fileName = `${Date.now()}-${id}-${crypto.randomUUID().slice(0, 6)}.log`;
	const filePath = path.join(dir, fileName);
	try {
		const redacted = redactRunCodeOutput(rawOutput);
		await Bun.write(filePath, redacted);
		await cleanupRunCodeLogs(dir, filePath, maxFiles, maxTotalBytes);
		return filePath;
	} catch (error) {
		logger.warn("Failed to spill run_code output log", {
			path: filePath,
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { ChannelIncomingFile } from "./types";

export const MAX_INCOMING_FILE_BYTES = 20 * 1024 * 1024;

function sanitizeSegment(raw: string, fallback: string, maxLen = 80): string {
	const base = path.basename(raw.replace(/\\/g, "/"));
	const cleaned = base
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
		.replace(/\.{2,}/g, ".")
		.replace(/^[.\s]+|[.\s]+$/g, "");
	if (!cleaned) return fallback;
	if (cleaned.length <= maxLen) return cleaned;
	const ext = path.extname(cleaned);
	const keepExt = ext.length > 0 && ext.length <= 12 ? ext : "";
	const stem = cleaned.slice(0, Math.max(1, maxLen - keepExt.length));
	return `${stem}${keepExt}`;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type IncomingAudioTranscriber = (filePath: string, mimeType?: string) => Promise<string | null>;

/** Persist inbound IM file/audio attachments under `<inboxRoot>/<sessionKey>`
 *  with mode `0o600`, sanitized filenames, and a 20 MiB cap per file, returning
 *  concise model-readable reference lines. */
export async function materializeIncomingFiles(
	inboxRoot: string,
	sessionKey: string,
	files: readonly ChannelIncomingFile[],
	transcribe?: IncomingAudioTranscriber,
): Promise<string[]> {
	if (files.length === 0) return [];
	const safeSession = sanitizeSegment(sessionKey, "session", 64);
	const dir = path.join(inboxRoot, safeSession);
	const lines: string[] = [];
	let dirReady = false;

	for (const file of files) {
		if (file.kind === "audio" && file.transcript?.trim()) {
			lines.push(`[Voice transcript: ${file.transcript.trim()}]`);
			continue;
		}
		if (!file.data || file.data.length === 0) {
			lines.push(`[Attached ${file.kind}: ${file.name || "file"} (empty)]`);
			continue;
		}
		if (file.data.length > MAX_INCOMING_FILE_BYTES) {
			lines.push(`[Attached ${file.kind}: ${file.name || "file"} (skipped: > 20 MB)]`);
			continue;
		}
		if (!dirReady) {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			dirReady = true;
		}
		const fallbackName = file.kind === "audio" ? "voice.ogg" : "attachment";
		const safeName = sanitizeSegment(file.name || fallbackName, fallbackName, 80);
		const prefix = randomBytes(4).toString("hex");
		const absPath = path.join(dir, `${prefix}-${safeName}`);
		writeFileSync(absPath, file.data, { mode: 0o600 });
		try {
			chmodSync(absPath, 0o600);
		} catch {
			// Best effort on platforms that ignore POSIX mode bits.
		}

		if (file.kind === "audio") {
			let transcript: string | null = null;
			if (transcribe) {
				transcript = await transcribe(absPath, file.mimeType).catch(() => null);
			}
			if (transcript?.trim()) {
				lines.push(`[Voice transcript: ${transcript.trim()} (saved -> ${absPath})]`);
			} else {
				const dur = typeof file.durationSec === "number" ? `, ${Math.round(file.durationSec)}s` : "";
				lines.push(`[Voice audio saved${dur} -> ${absPath}]`);
			}
			continue;
		}

		const mime = file.mimeType?.trim() || "application/octet-stream";
		lines.push(`[Attached file: ${safeName} (${mime}, ${formatBytes(file.data.length)}) -> ${absPath}]`);
	}

	return lines;
}

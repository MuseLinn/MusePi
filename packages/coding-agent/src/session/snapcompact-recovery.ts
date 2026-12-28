/**
 * Recovery hints pointing the model back to `history://current/archive` after
 * SnapCompact shortens earlier tool calls and outputs.
 */
import * as path from "node:path";
import type { AgentMessage } from "@musepi/pi-agent-core";
import { snapcompactArchiveItems, snapcompactArchiveSpan } from "../internal-urls/snapcompact-archive";
import snapcompactRecoveryPrompt from "../prompts/system/snapcompact-recovery.md" with { type: "text" };
import type { ToolSession } from "../tools/contract";
import type { CustomMessage } from "./messages";
import type { SessionManager } from "./session-manager";

/** Custom message type for the once-per-archive recovery notice. */
export const SNAPCOMPACT_RECOVERY_NOTICE = "snapcompact-recovery";

const RECOVERY_HINT_TEXT = snapcompactRecoveryPrompt.trim();

function normalizePathForMatch(rawPath: string, cwd: string): string {
	const resolved = path.resolve(cwd, rawPath);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function extractArchivedCallPath(args: Record<string, unknown> | undefined): string | undefined {
	if (!args) return undefined;
	for (const key of ["path", "file_path", "filePath"]) {
		const value = args[key];
		if (typeof value === "string" && value.trim().length > 0) {
			return value.trim();
		}
	}
	return undefined;
}

/**
 * Return a leading-newline recovery hint when the caller's live branch has a
 * non-empty SnapCompact archive and both `grep` and `read` are active.
 *
 * When `missingPaths` is supplied (e.g. after a local `read` ENOENT), the hint
 * is emitted only if at least one archived tool call referenced one of those
 * resolved paths, avoiding noisy hints on unrelated typos.
 */
export function snapcompactRecoveryHint(
	session: Pick<ToolSession, "cwd" | "sessionManager" | "isToolActive">,
	missingPaths?: readonly string[],
): string {
	if (session.isToolActive && (!session.isToolActive("grep") || !session.isToolActive("read"))) {
		return "";
	}
	const span = snapcompactArchiveSpan(session);
	if (!span || span.start >= span.end) return "";

	if (missingPaths && missingPaths.length > 0) {
		const targets = new Set(missingPaths.map(p => normalizePathForMatch(p, session.cwd)));
		let matched = false;
		for (const item of snapcompactArchiveItems(span)) {
			if (!item.call) continue;
			const archivedPath = extractArchivedCallPath(item.call.arguments);
			if (!archivedPath) continue;
			if (targets.has(normalizePathForMatch(archivedPath, session.cwd))) {
				matched = true;
				break;
			}
		}
		if (!matched) return "";
	}

	return `\n${RECOVERY_HINT_TEXT}`;
}

/**
 * Build the once-per-live-archive hidden notice injected beside the next user
 * prompt when the active context starts with a SnapCompact compaction summary.
 */
export function buildSnapcompactRecoveryNotice(opts: {
	messages: readonly AgentMessage[];
	cwd: string;
	sessionManager: Pick<SessionManager, "getBranch">;
	isToolActive?: (name: string) => boolean;
}): CustomMessage | undefined {
	if (opts.messages[0]?.role !== "compactionSummary") return undefined;
	if (opts.messages.some(m => m.role === "custom" && m.customType === SNAPCOMPACT_RECOVERY_NOTICE)) {
		return undefined;
	}
	const content = snapcompactRecoveryHint({
		cwd: opts.cwd,
		sessionManager: opts.sessionManager as ToolSession["sessionManager"],
		isToolActive: opts.isToolActive,
	}).trimStart();
	if (!content) return undefined;
	return {
		role: "custom",
		customType: SNAPCOMPACT_RECOVERY_NOTICE,
		content,
		display: false,
		attribution: "agent",
		timestamp: Date.now(),
	};
}

/**
 * Protocol handler for history:// URLs.
 *
 * Exposes agent transcripts as concise markdown. Live refs render from the
 * in-memory message array; parked refs (session disposed, sessionFile
 * retained) load read-only from the JSONL session file — no writer, no lock.
 *
 * Agents that are no longer in the `AgentRegistry` — one-shot helpers
 * unregistered after `finalizeSubagentLifecycle` (`keepAlive: false`, e.g. the
 * `eval` `agent()` bridge), agents released via the Agent Hub / vibe kill, or
 * any agent after a session resume — remain reachable: `resolve`, `complete`,
 * and the index all fall back to scanning artifacts dirs for `<id>.jsonl`,
 * mirroring how `agent://` reads `.md` outputs straight off disk.
 *
 * URL forms:
 * - history:// - Index of all registry + on-disk agents (id, status, kind, last activity)
 * - history://<agentId> - Concise markdown transcript of that agent
 * - history://current/full - Full caller-bound live branch history (experimental)
 * - history://current/archive - Archived tool calls and results covered by the active SnapCompact compaction
 */
import type { ToolCall, ToolResultMessage } from "@musepi/pi-ai";
import type { AgentRef } from "../registry/agent-registry";
import { AgentRegistry } from "../registry/agent-registry";
import type { SessionEntry } from "../session/session-entries";
import { formatSessionHistoryMarkdown } from "../session/session-history-format";
import { listAllSessions } from "../session/session-listing";
import { loadSessionMessagesReadOnly } from "../session/session-loader";
import { sessionFilesFromDisk } from "./registry-helpers";
import {
	snapcompactArchiveItems,
	type SnapcompactArchiveSpan,
	snapcompactArchiveSpanFromBranch,
} from "./snapcompact-archive";
import type { InternalResource, InternalUrl, ProtocolHandler, ResolveContext, UrlCompletion } from "./types";

/** Humanize a last-activity timestamp as `Ns/Nm/Nh/Nd ago`. */
function formatAgo(timestamp: number): string {
	const diffMs = Math.max(0, Date.now() - timestamp);
	const secs = Math.floor(diffMs / 1000);
	if (secs < 60) return `${secs}s ago`;
	const mins = Math.floor(secs / 60);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Resolve `history://current/<path>` routes: `full` for `history://current/full`,
 * `archive` for `history://current/archive`, `undefined` for other hosts.
 * Throws for any other `current/<path>` or disallowed query/hash fragments.
 */
function currentRoute(url: InternalUrl): "full" | "archive" | undefined {
	const agentId = url.rawHost || url.hostname;
	if (agentId.toLowerCase() !== "current" || !url.pathname || url.pathname === "/") return undefined;
	if (url.pathname === "/archive" && !url.search && !url.hash) return "archive";
	if (url.pathname === "/full" && !url.search && !url.hash) return "full";
	throw new Error(
		"Invalid history://current route; use exactly history://current/full or history://current/archive (selectors may follow either)",
	);
}

/** Wrap `value` in a markdown fence longer than any backtick run inside it. */
function codeFence(value: string, language: "json" | "text"): string {
	let longestBacktickRun = 0;
	for (const match of value.matchAll(/`+/g)) {
		longestBacktickRun = Math.max(longestBacktickRun, match[0].length);
	}
	const fence = "`".repeat(Math.max(3, longestBacktickRun + 1));
	return `${fence}${language}\n${value}\n${fence}`;
}

function jsonFence(value: string): string {
	return codeFence(value, "json");
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		const typed = block as { type?: unknown; text?: unknown };
		if (typed.type === "text" && typeof typed.text === "string") parts.push(typed.text);
		else if (typed.type === "image") parts.push("[image]");
	}
	return parts.join("\n");
}

function renderRawMessage(message: { role: string } & Record<string, unknown>): string {
	const lines: string[] = [];
	switch (message.role) {
		case "user": {
			lines.push("### user", contentText(message.content));
			return lines.join("\n");
		}
		case "assistant": {
			lines.push("### assistant");
			const content = Array.isArray(message.content) ? message.content : [];
			for (const block of content) {
				if (block === null || typeof block !== "object") continue;
				const typed = block as Record<string, unknown>;
				if (typed.type === "text" && typeof typed.text === "string") lines.push(typed.text);
				else if (typed.type === "thinking" && typeof typed.thinking === "string")
					lines.push(`[thinking] ${typed.thinking}`);
				else if (typed.type === "toolCall")
					lines.push(`[tool call] ${String(typed.name)}(${JSON.stringify(typed.arguments)})`);
			}
			return lines.join("\n");
		}
		case "toolResult":
			lines.push(
				`### tool result: ${String(message.toolName)} (${String(message.toolCallId)})${message.isError ? " [error]" : ""}`,
				contentText(message.content),
			);
			return lines.join("\n");
		case "custom":
		case "hookMessage":
			lines.push(`### ${message.role} (${String(message.customType)})`, contentText(message.content));
			return lines.join("\n");
		case "branchSummary":
			lines.push(`### branch summary (from ${String(message.fromId)})`, String(message.summary));
			return lines.join("\n");
		case "compactionSummary":
			lines.push(`### compaction summary (${String(message.tokensBefore)} tokens before)`, String(message.summary));
			return lines.join("\n");
		default:
			return jsonFence(JSON.stringify(message, null, 2) ?? "null");
	}
}

/**
 * Render every persisted entry on the caller's live branch without the
 * compaction filters that shape model context. Each block begins with the
 * durable session-entry id, making references unambiguous across compactions
 * and branch rewinds.
 */
export function formatCurrentBranchFullHistory(entries: readonly SessionEntry[]): string {
	const lines = [
		"# Current branch — full history",
		"",
		"Source: caller-bound live session branch. Context-window boundaries are retained below; this view never uses a registry or on-disk fallback.",
		"",
	];
	for (const entry of entries) {
		lines.push(
			`## Entry ${entry.id} · ${entry.type}`,
			"",
			`Parent: ${entry.parentId ?? "root"}`,
			`Timestamp: ${entry.timestamp}`,
			"",
		);
		if (entry.type === "message") {
			lines.push(renderRawMessage(entry.message as unknown as { role: string } & Record<string, unknown>));
		} else if (entry.type === "compaction") {
			lines.push(
				"> Context window boundary: compaction",
				"",
				`First kept entry: ${entry.firstKeptEntryId}`,
				`Tokens before: ${entry.tokensBefore}`,
				"",
				entry.summary,
			);
		} else if (entry.type === "reset_boundary") {
			lines.push("> Context window boundary: reset");
		} else if (entry.type === "branch_summary") {
			lines.push(`From entry: ${entry.fromId}`, "", entry.summary);
		} else {
			lines.push(jsonFence(JSON.stringify(entry, null, 2) ?? "null"));
		}
		lines.push("");
	}
	return `${lines.join("\n").trim()}\n`;
}

/**
 * Render a call's arguments one per line: single-line values render as
 * `key: value`, while multi-line values keep their own lines inside a fence
 * so line-oriented `grep` matches them cleanly.
 */
function appendArchivedArguments(lines: string[], args: ToolCall["arguments"]): void {
	const start = lines.length;
	for (const key in args) {
		const value = args[key];
		const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
		if (text.includes("\n")) lines.push(`${key}:`, codeFence(text, typeof value === "string" ? "text" : "json"));
		else lines.push(`${key}: ${text}`);
	}
	if (lines.length === start) lines.push("(no arguments)");
}

function appendArchivedResult(lines: string[], result: ToolResultMessage, entryId: string): void {
	lines.push(
		`## result ${result.toolCallId} · ${result.toolName} · entry ${entryId}${result.isError ? " · error" : ""}`,
		"",
	);
	if (result.prunedAt !== undefined) {
		lines.push("[result pruned]");
		return;
	}
	const texts: string[] = [];
	let nonText = 0;
	for (const block of result.content) {
		if (block.type === "text") texts.push(block.text);
		else nonText++;
	}
	if (texts.length > 0) lines.push(codeFence(texts.join("\n"), "text"));
	if (nonText > 0) lines.push(`[${nonText} non-text block${nonText === 1 ? "" : "s"} omitted]`);
	if (texts.length === 0 && nonText === 0) lines.push("(empty)");
}

/**
 * Render archived text tool calls and results on `[start, end)` of the live
 * branch, oldest first. User/assistant prose, reasoning, notices, summaries,
 * retried assistant attempts, and non-text blocks are omitted.
 */
export function formatSnapcompactArchive(span: SnapcompactArchiveSpan): string {
	const lines = [
		"# Current branch — SnapCompact archive",
		"",
		`Tool calls and results before the retained tail of compaction ${span.compaction.id}. Historical evidence only.`,
		"",
	];
	let count = 0;
	for (const item of snapcompactArchiveItems(span)) {
		if (item.call) {
			lines.push(`## call ${item.call.id} · ${item.call.name} · entry ${item.entryId}`, "");
			appendArchivedArguments(lines, item.call.arguments);
			lines.push("");
			count++;
		} else if (item.result) {
			appendArchivedResult(lines, item.result, item.entryId);
			lines.push("");
			count++;
		}
	}
	if (count === 0) lines.push("(no tool calls archived)");
	return `${lines.join("\n").trim()}\n`;
}

/** One row of the history index — either a registered ref or a disk-only transcript. */
interface IndexEntry {
	id: string;
	status: string;
	kind: string;
	parent: string;
	lastActivity: string;
}

/**
 * Handler for history:// URLs.
 *
 * Resolves agent ids against the global AgentRegistry, then falls back to
 * on-disk `.jsonl` transcripts, serving read-only history for live, parked,
 * and unregistered agents alike.
 */
export class HistoryProtocolHandler implements ProtocolHandler {
	readonly scheme = "history";
	readonly immutable = false;

	#resolveCurrentFull(url: InternalUrl, context: ResolveContext | undefined): InternalResource {
		if (!context?.experimentalContextManagement) {
			throw new Error(
				"history://current/full is available only when compaction.experimentalContextManagement is enabled",
			);
		}
		const branch = context.getSessionBranch?.();
		if (!branch) throw new Error("history://current/full requires a bound live session branch");
		const content = formatCurrentBranchFullHistory(branch);
		return {
			url: url.href,
			content,
			contentType: "text/markdown",
			size: Buffer.byteLength(content, "utf-8"),
			notes: ["Source: caller-bound live session branch (full, uncompacted)"],
		};
	}

	#resolveCurrentArchive(url: InternalUrl, context: ResolveContext | undefined): InternalResource {
		const span = snapcompactArchiveSpanFromBranch(context?.getSessionBranch?.());
		if (!span) {
			throw new Error("history://current/archive: no SnapCompact archive on the caller's own live session");
		}
		const content = formatSnapcompactArchive(span);
		return {
			url: url.href,
			content,
			contentType: "text/markdown",
			size: Buffer.byteLength(content, "utf-8"),
			notes: ["Source: caller-bound live session branch (SnapCompact archive, tool calls and results)"],
		};
	}

	async resolve(url: InternalUrl, context?: ResolveContext): Promise<InternalResource> {
		const route = currentRoute(url);
		if (route === "full") return this.#resolveCurrentFull(url, context);
		if (route === "archive") return this.#resolveCurrentArchive(url, context);
		const agentId = url.rawHost || url.hostname;
		const registry = AgentRegistry.global();
		// Advisor transcripts are observability-only — surfaced in the Agent Hub, never
		// in the agent-facing roster. Hide them from the index, lookup, and completions.
		const visible = registry.list().filter(ref => ref.kind !== "advisor");

		if (!agentId) {
			const content = await this.#renderIndex(visible);
			return {
				url: url.href,
				content,
				contentType: "text/markdown",
				size: Buffer.byteLength(content, "utf-8"),
			};
		}

		let ref = registry.get(agentId);
		if (ref?.kind === "advisor") ref = undefined;
		if (!ref) {
			// Case-insensitive fallback: agent ids are human-typed (e.g. AuthLoader).
			const lower = agentId.toLowerCase();
			ref = visible.find(candidate => candidate.id.toLowerCase() === lower);
		}

		if (!ref) {
			// Registry miss — the agent may have been unregistered or lost on resume.
			// Serve its transcript straight from disk if the session file persists.
			const disk = await this.#resolveFromDisk(agentId);
			if (disk) return { ...disk, url: url.href };

			const known = visible.map(candidate => candidate.id);
			const knownStr = known.length > 0 ? known.join(", ") : "none";
			throw new Error(`Unknown agent: ${agentId}\nKnown agents: ${knownStr}\nList all with history://`);
		}

		const notes: string[] = [];
		let messages: unknown[];
		if (ref.session) {
			messages = ref.session.messages;
			notes.push("Source: live session");
		} else if (ref.sessionFile) {
			messages = await loadSessionMessagesReadOnly(ref.sessionFile);
			notes.push(`Source: session file (read-only, ${ref.status})`);
		} else {
			// No live session and no retained sessionFile — try the disk scan before
			// giving up, in case the transcript lingers under an artifacts dir.
			const disk = await this.#resolveFromDisk(ref.id);
			if (disk) return { ...disk, url: url.href };
			throw new Error(`Agent ${ref.id} has no transcript: session is gone and no session file was retained`);
		}

		const content = formatSessionHistoryMarkdown(messages, { title: `${ref.id} (${ref.status})` });
		return {
			url: url.href,
			content,
			contentType: "text/markdown",
			size: Buffer.byteLength(content, "utf-8"),
			sourcePath: ref.sessionFile ?? undefined,
			notes,
		};
	}

	/**
	 * Load a transcript for `agentId` from an on-disk `.jsonl` session file,
	 * matched case-insensitively. Returns `undefined` when no file is found.
	 */
	async #resolveFromDisk(agentId: string): Promise<InternalResource | undefined> {
		const files = await sessionFilesFromDisk();
		const lower = agentId.toLowerCase();
		let matchedId: string | undefined;
		let sessionFile: string | undefined;
		for (const [id, file] of files) {
			if (id === agentId || id.toLowerCase() === lower) {
				matchedId = id;
				sessionFile = file;
				if (id === agentId) break;
			}
		}
		if (!matchedId || !sessionFile) {
			// Top-level conversations live under `<agentDir>/sessions/<workspace>/<id>.jsonl`,
			// not under a registered session's artifacts dir, so the scan above
			// never sees a conversation this daemon has not loaded. An `@`
			// reference can name exactly such a session; fall back to the full
			// session listing so `read history://<id>` resolves any transcript
			// on disk, the way a referenced log path does in the reference client.
			const listed = await listAllSessions();
			const hit = listed.find(session => session.id === agentId || session.id.toLowerCase() === lower);
			if (!hit) return undefined;
			matchedId = hit.id;
			sessionFile = hit.path;
		}
		if (!matchedId || !sessionFile) return undefined;
		const messages = await loadSessionMessagesReadOnly(sessionFile);
		const content = formatSessionHistoryMarkdown(messages, { title: `${matchedId} (on disk)` });
		return {
			url: "",
			content,
			contentType: "text/markdown",
			size: Buffer.byteLength(content, "utf-8"),
			sourcePath: sessionFile,
			notes: ["Source: session file (read-only, unregistered)"],
		};
	}

	async #renderIndex(refs: AgentRef[]): Promise<string> {
		const entries: IndexEntry[] = refs.map(ref => ({
			id: ref.id,
			status: ref.status,
			kind: ref.kind,
			parent: ref.parentId ?? "—",
			lastActivity: formatAgo(ref.lastActivity),
		}));
		// Merge on-disk transcripts for agents absent from the registry.
		const registered = new Set(refs.map(ref => ref.id));
		const disk = await sessionFilesFromDisk();
		for (const id of disk.keys()) {
			if (registered.has(id)) continue;
			entries.push({ id, status: "on disk", kind: "—", parent: "—", lastActivity: "—" });
		}

		const lines: string[] = ["# Agents", ""];
		if (entries.length === 0) {
			lines.push("No agents registered.");
			return `${lines.join("\n")}\n`;
		}
		lines.push("| id | status | kind | parent | last activity |", "|---|---|---|---|---|");
		for (const entry of entries) {
			lines.push(`| ${entry.id} | ${entry.status} | ${entry.kind} | ${entry.parent} | ${entry.lastActivity} |`);
		}
		lines.push("", "Read a transcript with `read history://<id>`.");
		return `${lines.join("\n")}\n`;
	}

	async complete(): Promise<UrlCompletion[]> {
		const completions: UrlCompletion[] = [];
		const seen = new Set<string>();
		for (const ref of AgentRegistry.global().list()) {
			if (ref.kind === "advisor") continue;
			seen.add(ref.id);
			completions.push({
				value: ref.id,
				description: `${ref.status} · ${ref.kind}${ref.parentId ? ` · parent ${ref.parentId}` : ""}`,
			});
		}
		const disk = await sessionFilesFromDisk();
		for (const id of disk.keys()) {
			if (seen.has(id)) continue;
			seen.add(id);
			completions.push({ value: id, description: "on disk" });
		}
		return completions;
	}
}

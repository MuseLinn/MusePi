import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@musepi/pi-agent-core";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { InternalUrlRouter } from "@musepi/pi-coding-agent/internal-urls";
import { snapcompactArchiveSpanFromBranch } from "@musepi/pi-coding-agent/internal-urls/snapcompact-archive";
import type { CompactionEntry, SessionEntry } from "@musepi/pi-coding-agent/session/session-entries";
import {
	buildSnapcompactRecoveryNotice,
	SNAPCOMPACT_RECOVERY_NOTICE,
	snapcompactRecoveryHint,
} from "@musepi/pi-coding-agent/session/snapcompact-recovery";
import type { ToolSession } from "@musepi/pi-coding-agent/tools";
import { GrepTool } from "@musepi/pi-coding-agent/tools/grep";
import { ReadTool } from "@musepi/pi-coding-agent/tools/read";
import * as snapcompact from "@musepi/snapcompact";

function makeAssistantToolCallEntry(
	id: string,
	parentId: string | null,
	calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
	opts?: { text?: string; retryRecovery?: boolean },
): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-12-29T00:00:00.000Z",
		message: {
			role: "assistant",
			content: [
				...(opts?.text ? [{ type: "text" as const, text: opts.text }] : []),
				...calls.map(call => ({ type: "toolCall" as const, ...call })),
			],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test-model",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 1,
			...(opts?.retryRecovery
				? {
						retryRecovery: {
							kind: "auto-retry" as const,
							status: "superseded" as const,
							attempt: 1,
							recovery: "plain" as const,
							note: "retried",
						},
					}
				: {}),
		},
	};
}

function makeToolResultEntry(
	id: string,
	parentId: string,
	toolCallId: string,
	toolName: string,
	content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>,
	opts?: { isError?: boolean; prunedAt?: number },
): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-12-29T00:00:01.000Z",
		message: {
			role: "toolResult",
			toolCallId,
			toolName,
			content,
			isError: opts?.isError ?? false,
			timestamp: 2,
			...(opts?.prunedAt !== undefined ? { prunedAt: opts.prunedAt } : {}),
		},
	};
}

function makeSnapcompactCompactionEntry(
	id: string,
	parentId: string,
	firstKeptEntryId: string,
	withArchive = true,
): CompactionEntry {
	return {
		type: "compaction",
		id,
		parentId,
		timestamp: "2026-12-29T00:00:10.000Z",
		summary: "Compacted summary",
		firstKeptEntryId,
		tokensBefore: 12000,
		...(withArchive
			? {
					preserveData: {
						[snapcompact.PRESERVE_KEY]: {
							frames: [],
							totalChars: 240,
							truncatedChars: 0,
							text: "archived frame text",
						},
					},
				}
			: {}),
	};
}

function buildArchivedBranch(): SessionEntry[] {
	return [
		// Pre-reset entry: must never appear in archive
		makeAssistantToolCallEntry("pre1", null, [{ id: "tc-pre", name: "read", arguments: { path: "pre-reset.ts" } }]),
		{
			type: "reset_boundary",
			id: "reset1",
			parentId: "pre1",
			timestamp: "2026-12-29T00:00:00.000Z",
		},
		{
			type: "message",
			id: "u1",
			parentId: "reset1",
			timestamp: "2026-12-29T00:00:00.500Z",
			message: { role: "user", content: "USER_PROSE_SHOULD_NOT_APPEAR", timestamp: 1 },
		},
		// Retried assistant turn: must be excluded
		makeAssistantToolCallEntry(
			"a-retry",
			"u1",
			[{ id: "tc-retry", name: "read", arguments: { path: "retried.ts" } }],
			{ retryRecovery: true },
		),
		// Archived tool calls & results
		makeAssistantToolCallEntry(
			"a1",
			"a-retry",
			[
				{ id: "tc-1", name: "read", arguments: { path: "src/deleted-helper.ts" } },
				{ id: "tc-2", name: "bash", arguments: { command: "echo hi\n```nested```\necho bye" } },
			],
			{ text: "ASSISTANT_PROSE_SHOULD_NOT_APPEAR" },
		),
		makeToolResultEntry("tr1", "a1", "tc-1", "read", [
			{ type: "text", text: "export const MAGIC_ARCHIVE_TOKEN = 42;\n```ts\ncode()\n```" },
			{ type: "image", data: "AAAA", mimeType: "image/png" },
		]),
		makeToolResultEntry("tr2", "tr1", "tc-2", "bash", [{ type: "text", text: "pruned placeholder" }], {
			prunedAt: 123456,
		}),
		// Kept tail entry (firstKeptEntryId = "kept1"): must not appear in archive
		makeAssistantToolCallEntry("kept1", "tr2", [{ id: "tc-kept", name: "read", arguments: { path: "kept.ts" } }]),
		makeSnapcompactCompactionEntry("cmp1", "kept1", "kept1", true),
	];
}

function makeToolSession(
	cwd: string,
	branch: readonly SessionEntry[],
	opts?: { activeTools?: readonly string[] },
): ToolSession {
	const activeSet = opts?.activeTools ? new Set(opts.activeTools) : undefined;
	return {
		cwd,
		hasUI: false,
		getSessionFile: () => path.join(cwd, "session.jsonl"),
		getSessionSpawns: () => "*",
		getArtifactsDir: () => path.join(cwd, "artifacts"),
		allocateOutputArtifact: async toolType => ({
			id: "archive-test",
			path: path.join(cwd, "artifacts", `archive-test.${toolType}.log`),
		}),
		settings: Settings.isolated(),
		sessionManager: {
			getBranch: () => [...branch],
			getEntries: () => [...branch],
			appendCustomEntry: () => "c1",
			ensureOnDisk: async () => undefined,
			flush: async () => undefined,
		},
		...(activeSet ? { isToolActive: name => activeSet.has(name) } : {}),
	};
}

describe("SnapCompact archive recovery (history://current/archive)", () => {
	beforeEach(() => {
		InternalUrlRouter.resetForTests();
	});

	afterEach(() => {
		InternalUrlRouter.resetForTests();
	});

	it("resolves history://current/archive without experimentalContextManagement and scopes to archived tool calls/results", async () => {
		const branch = buildArchivedBranch();
		const resource = await InternalUrlRouter.instance().resolve("history://current/archive", {
			experimentalContextManagement: false,
			getSessionBranch: () => branch,
		});

		expect(resource.contentType).toBe("text/markdown");
		expect(resource.content).toContain("# Current branch — SnapCompact archive");
		expect(resource.content).toContain("compaction cmp1");
		expect(resource.content).toContain("## call tc-1 · read · entry a1");
		expect(resource.content).toContain("path: src/deleted-helper.ts");
		expect(resource.content).toContain("## result tc-1 · read · entry tr1");
		expect(resource.content).toContain("export const MAGIC_ARCHIVE_TOKEN = 42;");
		expect(resource.content).toContain("````text");
		expect(resource.content).toContain("[1 non-text block omitted]");
		expect(resource.content).toContain("## result tc-2 · bash · entry tr2");
		expect(resource.content).toContain("[result pruned]");

		// Exclusions: pre-reset, prose, retried attempts, kept tail
		expect(resource.content).not.toContain("pre-reset.ts");
		expect(resource.content).not.toContain("USER_PROSE_SHOULD_NOT_APPEAR");
		expect(resource.content).not.toContain("ASSISTANT_PROSE_SHOULD_NOT_APPEAR");
		expect(resource.content).not.toContain("tc-retry");
		expect(resource.content).not.toContain("kept.ts");
	});

	it("rejects history://current/archive when no preserved SnapCompact archive exists or a reset supersedes it", async () => {
		const noArchiveBranch: SessionEntry[] = [
			makeAssistantToolCallEntry("a1", null, [{ id: "tc-1", name: "read", arguments: { path: "a.ts" } }]),
			makeSnapcompactCompactionEntry("cmp1", "a1", "a1", false),
		];
		await expect(
			InternalUrlRouter.instance().resolve("history://current/archive", {
				getSessionBranch: () => noArchiveBranch,
			}),
		).rejects.toThrow("no SnapCompact archive");

		const resetAfterCompaction: SessionEntry[] = [
			...buildArchivedBranch(),
			{
				type: "reset_boundary",
				id: "reset2",
				parentId: "cmp1",
				timestamp: "2026-12-29T00:01:00.000Z",
			},
		];
		expect(snapcompactArchiveSpanFromBranch(resetAfterCompaction)).toBeUndefined();
		await expect(
			InternalUrlRouter.instance().resolve("history://current/archive", {
				getSessionBranch: () => resetAfterCompaction,
			}),
		).rejects.toThrow("no SnapCompact archive");

		await expect(
			InternalUrlRouter.instance().resolve("history://current/unknown", {
				getSessionBranch: () => buildArchivedBranch(),
			}),
		).rejects.toThrow("Invalid history://current route");
	});

	it("supports read with line selectors and grep against history://current/archive", async () => {
		const branch = buildArchivedBranch();
		const session = makeToolSession(os.tmpdir(), branch, { activeTools: ["read", "grep"] });

		const readTool = new ReadTool(session);
		const readResult = await readTool.execute("r1", { path: "history://current/archive:1-3" });
		const readText = readResult.content.find(c => c.type === "text");
		expect(readText?.type).toBe("text");
		if (readText?.type === "text") {
			expect(readText.text).toContain("# Current branch — SnapCompact archive");
			expect(readText.text).not.toContain("MAGIC_ARCHIVE_TOKEN");
		}

		const grepTool = new GrepTool(session);
		const grepResult = await grepTool.execute("g1", {
			pattern: "MAGIC_ARCHIVE_TOKEN",
			path: "history://current/archive",
		});
		const grepText = grepResult.content.find(c => c.type === "text");
		expect(grepText?.type).toBe("text");
		if (grepText?.type === "text") {
			expect(grepText.text).toContain("MAGIC_ARCHIVE_TOKEN");
		}
	});

	it("appends recovery hint on missing-path read only when archived calls reference that path and grep/read are active", async () => {
		const branch = buildArchivedBranch();
		const cwd = os.tmpdir();
		const session = makeToolSession(cwd, branch, { activeTools: ["read", "grep"] });
		const readTool = new ReadTool(session);

		await expect(readTool.execute("r-miss-archived", { path: "src/deleted-helper.ts" })).rejects.toThrow(
			/grep history:\/\/current\/archive/,
		);

		try {
			await readTool.execute("r-miss-other", { path: "src/never-touched.ts" });
			throw new Error("Expected ENOENT");
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toContain("not found");
			expect(message).not.toContain("history://current/archive");
		}

		const noGrepSession = makeToolSession(cwd, branch, { activeTools: ["read"] });
		expect(snapcompactRecoveryHint(noGrepSession, ["src/deleted-helper.ts"])).toBe("");
	});

	it("builds once-per-live-archive hidden notice when messages begin with compactionSummary", () => {
		const branch = buildArchivedBranch();
		const session = makeToolSession(os.tmpdir(), branch, { activeTools: ["read", "grep"] });
		const compactionMsg: AgentMessage = {
			role: "compactionSummary",
			summary: "Compacted summary",
			tokensBefore: 12000,
			timestamp: 1,
		};

		const notice = buildSnapcompactRecoveryNotice({
			messages: [compactionMsg],
			cwd: session.cwd,
			sessionManager: session.sessionManager!,
			isToolActive: name => name === "read" || name === "grep",
		});
		expect(notice).toBeDefined();
		expect(notice?.customType).toBe(SNAPCOMPACT_RECOVERY_NOTICE);
		expect(notice?.display).toBe(false);
		expect(notice?.content).toContain("history://current/archive");

		// Deduplicated once already present in messages
		const second = buildSnapcompactRecoveryNotice({
			messages: [compactionMsg, notice!],
			cwd: session.cwd,
			sessionManager: session.sessionManager!,
			isToolActive: name => name === "read" || name === "grep",
		});
		expect(second).toBeUndefined();
	});
});

import type { Database } from "bun:sqlite";
import type * as fsNode from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentMessage } from "@musepi/pi-agent-core";
import { type ApiKey, completeSimple, Effort, type Model } from "@musepi/pi-ai";
import { clampThinkingLevelForModel } from "@musepi/pi-catalog/model-thinking";
import {
	getAgentDbPath,
	getMemoriesDir,
	isEnoent,
	logger,
	parseJsonlLenient,
	prompt,
	writeFileAtomic,
} from "@musepi/pi-utils";
import type { ModelRegistry } from "../config/model-registry";
import { getModelMatchPreferences, resolveModelRoleValue } from "../config/model-resolver";
import type { Settings } from "../config/settings";
import type { MemoryBackendSaveInput, MemoryBackendSaveResult } from "../memory-backend/types";
import consolidationTemplate from "../prompts/memories/consolidation.md" with { type: "text" };
import consolidationSystemTemplate from "../prompts/memories/consolidation_system.md" with { type: "text" };
import readPathTemplate from "../prompts/memories/read-path.md" with { type: "text" };
import stageOneInputTemplate from "../prompts/memories/stage_one_input.md" with { type: "text" };
import stageOneSystemTemplate from "../prompts/memories/stage_one_system.md" with { type: "text" };
import type { AgentSession } from "../session/agent-session";
import { appendJournalRow, journalRow, readJournal } from "./journal";
import {
	claimStage1Jobs,
	clearMemoryData as clearMemoryDataInDb,
	closeMemoryDb,
	enqueueGlobalWatermark,
	heartbeatGlobalJob,
	listStage1OutputsForGlobal,
	markGlobalPhase2Failed,
	markGlobalPhase2FailedUnowned,
	markGlobalPhase2Succeeded,
	markStage1Failed,
	markStage1SucceededNoOutput,
	markStage1SucceededWithOutput,
	type MemoryThread,
	openMemoryDb,
	type Stage1Claim,
	type Stage1OutputRow,
	tryClaimGlobalPhase2Job,
	upsertThreads,
} from "./storage";

interface MemoryRuntimeConfig {
	enabled: boolean;
	globalScope: boolean;
	maxRolloutsPerStartup: number;
	maxRolloutAgeDays: number;
	minRolloutIdleHours: number;
	threadScanLimit: number;
	maxRawMemoriesForGlobal: number;
	stage1Concurrency: number;
	stage1LeaseSeconds: number;
	stage1RetryDelaySeconds: number;
	phase2LeaseSeconds: number;
	phase2RetryDelaySeconds: number;
	phase2HeartbeatSeconds: number;
	rolloutPayloadPercent: number;
	phase1InputTokenLimit: number;
	fallbackTokenLimit: number;
	summaryInjectionTokenLimit: number;
}

const DEFAULTS: MemoryRuntimeConfig = {
	enabled: false,
	globalScope: true,
	maxRolloutsPerStartup: 64,
	maxRolloutAgeDays: 30,
	minRolloutIdleHours: 12,
	threadScanLimit: 300,
	maxRawMemoriesForGlobal: 200,
	stage1Concurrency: 8,
	stage1LeaseSeconds: 120,
	stage1RetryDelaySeconds: 120,
	phase2LeaseSeconds: 180,
	phase2RetryDelaySeconds: 180,
	phase2HeartbeatSeconds: 30,
	rolloutPayloadPercent: 0.7,
	phase1InputTokenLimit: 4_000,
	fallbackTokenLimit: 16_000,
	summaryInjectionTokenLimit: 5_000,
};

interface Stage1Stats {
	claimed: number;
	succeeded: number;
	succeededNoOutput: number;
	failed: number;
	produced: number;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
}

interface Stage1OutputSchema {
	raw_memory: string;
	rollout_summary: string;
	rollout_slug: string | null;
}

interface ConsolidationSkillFileSchema {
	path: string;
	content: string;
}

interface ConsolidationSkillSchema {
	name: string;
	content?: string;
	scripts?: ConsolidationSkillFileSchema[];
	templates?: ConsolidationSkillFileSchema[];
	examples?: ConsolidationSkillFileSchema[];
}
interface ConsolidationOutputSchema {
	memory_md: string;
	memory_summary: string;
	skills: ConsolidationSkillSchema[];
}

/**
 * Start the background memory startup pipeline.
 *
 * Skips for ephemeral sessions, subagent sessions, disabled settings, or DB failures.
 */
export function startMemoryStartupTask(options: {
	session: AgentSession;
	settings: Settings;
	modelRegistry: ModelRegistry;
	agentDir: string;
	taskDepth: number;
}): void {
	const { session, settings, modelRegistry, agentDir, taskDepth } = options;
	const cfg = loadMemoryConfig(settings);
	if (!cfg.enabled) return;
	if (taskDepth > 0) return;
	if (!session.sessionManager.getSessionFile()) return;

	const dbPath = getAgentDbPath(agentDir);
	try {
		const db = openMemoryDb(dbPath);
		closeMemoryDb(db);
	} catch (error) {
		logger.debug("Memory startup skipped: state DB unavailable", { error: String(error) });
		return;
	}

	const signal = session.beginLocalMemoryStartup?.() ?? new AbortController().signal;
	void runMemoryStartup({ session, settings, modelRegistry, agentDir, config: cfg, signal })
		.catch(error => {
			if (!signal.aborted) logger.warn("Memory startup failed", { error: String(error) });
		})
		.finally(() => session.endLocalMemoryStartup?.(signal));
}

interface MemoryInstructionSession {
	// `getCwd` is optional: it is only consulted to scope the Stage-1 thread scan
	// (#41). Callers that omit it fall back to the settings cwd, which keeps the
	// narrower stubs used across the test suite valid.
	sessionManager: Pick<AgentSession["sessionManager"], "getSessionFile"> &
		Partial<Pick<AgentSession["sessionManager"], "getCwd">>;
}

interface MemoryToolDeveloperInstructionsSnapshot {
	summary: string;
	learned: string;
	/** The open conversation's own notes; absent for a session with no file, and
	 *  omitted by callers that only exercise the shared layers. */
	thread?: string;
	/**
	 * Lessons captured with `learn` into the cross-project `_global/learned.md`.
	 * Loaded by every project, unlike {@link learned}.
	 */
	/**
	 * `learn`-captured lessons from `memories/_global/learned.md`: the items
	 * every project recalls under `musemem.globalScope`. Empty when the scope is
	 * off or nothing was captured there.
	 */
	globalLearned: string;
	/** Imported profile/preferences from other AI assistants (`_global/imported.md`),
	 *  user-provided data saved by the person; empty when none / global scope off. */
	imported?: string;
}

interface CachedMemoryToolDeveloperInstructions {
	sessionFile: string | undefined;
	/**
	 * The memory root this snapshot was read from. Cached alongside the value so
	 * a workspace switch invalidates it: the same session can be re-pointed at a
	 * different project (`reloadForCwd` / `switchToResumedProject`) without its
	 * session file changing, and serving the previous project's `memory_summary.md`
	 * would leak foreign rules into the new workspace (#41).
	 */
	root: string;
	snapshot: MemoryToolDeveloperInstructionsSnapshot | undefined;
	value: string | undefined;
}

const memoryToolDeveloperInstructionsBySession = new WeakMap<
	MemoryInstructionSession,
	CachedMemoryToolDeveloperInstructions
>();
const memoryToolDeveloperInstructionsByRoot = new Map<string, MemoryToolDeveloperInstructionsSnapshot | undefined>();

/**
 * The memory root this session reads and writes.
 *
 * A project session's memory is about its folder. A bot or a room is an
 * identity, so its memory is its own — the caller passes that identity's
 * directory instead, and nothing else about the backend changes.
 */
function getMemoryInstructionRoot(agentDir: string, settings: Settings, memoryDirectory?: string): string {
	return getMemoryRoot(agentDir, memoryDirectory ?? settings.getCwd());
}

function getMemoryInstructionSessionFile(session: MemoryInstructionSession): string | undefined {
	return session.sessionManager.getSessionFile() ?? undefined;
}

async function readMemoryToolDeveloperInstructionsSnapshot(
	agentDir: string,
	settings: Settings,
	memoryDirectory?: string,
	sessionFile?: string,
): Promise<MemoryToolDeveloperInstructionsSnapshot | undefined> {
	const cfg = loadMemoryConfig(settings);
	if (!cfg.enabled) return undefined;
	const memoryRoot = getMemoryInstructionRoot(agentDir, settings, memoryDirectory);

	let summary = "";
	try {
		summary = (await Bun.file(path.join(memoryRoot, "memory_summary.md")).text()).trim();
	} catch {
		// Missing or unreadable summary — injection is best-effort; fall through
		// so any captured lessons still surface on their own.
	}
	const learned = await readLearnedLessons(memoryRoot);
	const globalLearned = cfg.globalScope ? await readLearnedLessons(getGlobalMemoryRoot(agentDir)) : "";
	const imported = cfg.globalScope ? await readImportedMemoryLessons(agentDir) : "";
	// The conversation's own notes load beside the shared summary, and only in
	// this conversation: a client's terms must not surface in another client's
	// turns.
	const thread = await readThreadNote(
		sessionFile ? threadNotePath(agentDir, memoryDirectory ?? settings.getCwd(), sessionFile) : null,
	);
	return { summary, learned, thread, globalLearned, ...(imported ? { imported } : {}) };
}

/**
 * Approximate characters per token used by the memory-instructions injection
 * budget. Part of the public truncation contract: the rendered block is bounded
 * by `memories.summaryInjectionTokenLimit * MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN`
 * across the summary and the lessons combined.
 */
export const MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN = 4;

/**
 * Render the injected memory instructions for one snapshot under the shared
 * token budget. Exported so the truncation contract is directly testable.
 */
export function renderMemoryToolDeveloperInstructionsSnapshot(
	snapshot: MemoryToolDeveloperInstructionsSnapshot | undefined,
	settings: Settings,
): string | undefined {
	if (!snapshot) return undefined;
	const cfg = loadMemoryConfig(settings);
	if (!cfg.enabled) return undefined;
	if (!snapshot.summary && !snapshot.learned && !snapshot.thread && !snapshot.globalLearned && !snapshot.imported)
		return undefined;

	// The conversation's notes come first: they are about the matter in front of
	// the reader, and they are the one part that would otherwise never load. The
	// summary takes what is left, so the block stays inside one budget.
	const threadOut = snapshot.thread
		? truncateByApproxTokens(snapshot.thread, cfg.summaryInjectionTokenLimit).trim()
		: "";
	const summaryBudget = Math.max(
		0,
		cfg.summaryInjectionTokenLimit - Math.ceil(threadOut.length / MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN),
	);
	const summaryOut =
		snapshot.summary && summaryBudget > 0 ? truncateByApproxTokens(snapshot.summary, summaryBudget).trim() : "";
	// Lessons share ONE injection budget with the summary so the combined block
	// stays within `summaryInjectionTokenLimit` (~4 chars/token, matching
	// truncateByApproxTokens). With no summary, lessons get the whole budget.
	// Clamp to 0: truncateByApproxTokens appends a marker, so a truncated summary
	// can exceed `limit * 4` chars and drive the remainder negative — when the
	// summary already fills the budget, lessons are simply dropped.
	const learnedBudget = Math.max(
		0,
		cfg.summaryInjectionTokenLimit - Math.ceil(summaryOut.length / MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN),
	);
	const learnedOut =
		snapshot.learned && learnedBudget > 0 ? truncateByApproxTokens(snapshot.learned, learnedBudget).trim() : "";
	// Global lessons get whatever project lessons left over. Project rules win on
	// conflict, so they are rendered first and truncated last.
	const globalBudget = Math.max(0, learnedBudget - Math.ceil(learnedOut.length / MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN));
	const globalLearnedOut =
		snapshot.globalLearned && globalBudget > 0
			? truncateByApproxTokens(snapshot.globalLearned, globalBudget).trim()
			: "";
	const importedBudget = Math.max(
		0,
		globalBudget - Math.ceil(globalLearnedOut.length / MEMORY_INSTRUCTIONS_CHARS_PER_TOKEN),
	);
	const importedOut =
		snapshot.imported && importedBudget > 0 ? truncateByApproxTokens(snapshot.imported, importedBudget).trim() : "";
	if (!summaryOut && !learnedOut && !threadOut && !globalLearnedOut && !importedOut) return undefined;

	return prompt.render(readPathTemplate, {
		thread: threadOut,
		memory_summary: summaryOut,
		learned: learnedOut,
		global_learned: globalLearnedOut,
		imported: importedOut,
	});
}

function cacheMemoryToolDeveloperInstructions(
	session: MemoryInstructionSession,
	sessionFile: string | undefined,
	snapshot: MemoryToolDeveloperInstructionsSnapshot | undefined,
	settings: Settings,
	agentDir: string,
	memoryDirectory?: string,
): string | undefined {
	const value = renderMemoryToolDeveloperInstructionsSnapshot(snapshot, settings);
	memoryToolDeveloperInstructionsBySession.set(session, {
		sessionFile,
		root: getMemoryInstructionRoot(agentDir, settings, memoryDirectory),
		snapshot,
		value,
	});
	return value;
}

/**
 * Drop the per-session memory instruction snapshot after explicit memory state
 * changes that must affect the active conversation immediately, such as
 * `/memory clear`.
 */
export function clearMemoryToolDeveloperInstructionsCache(session: MemoryInstructionSession | undefined): void {
	if (session) memoryToolDeveloperInstructionsBySession.delete(session);
}

/**
 * Note that a `learn` write touched this root, WITHOUT invalidating the running
 * conversation's snapshot.
 *
 * Why not just clear the cache: the memory section is part of the system prompt,
 * and the provider caches that prefix. Re-reading `learned.md` mid-conversation
 * changes those bytes, which throws away the cached prefix for every remaining
 * turn of the session — the exact cost this whole mechanism exists to avoid. The
 * reference implementation states the rule plainly: each session freezes its
 * memory section the first time it renders, and only "a fresh part, or a
 * checkpoint" freezes it anew.
 *
 * So a write made during a turn is picked up by the NEXT conversation (it re-reads
 * from disk for a session it has no snapshot for), while the session that made it
 * keeps reading the memory it started with. That is a real trade — the agent does
 * not see its own newest lesson until the next chat — and it is the right one:
 * the alternative charges every subsequent turn for a fact the agent just wrote
 * down and already knows.
 */
export function noteMemoryRootChanged(agentDir: string, cwd: string, memoryDirectory?: string): void {
	const root = getMemoryRoot(agentDir, memoryDirectory ?? cwd);
	// The by-root baseline seeds a session that has no snapshot of its own, and
	// that baseline must NOT carry the stale value forward — drop it so the next
	// conversation reads from disk.
	memoryToolDeveloperInstructionsByRoot.delete(root);
}

/**
 * Refresh the active session's consolidated-memory snapshot after startup maintenance.
 *
 * Startup may finish after the first prompt build and write `memory_summary.md`;
 * the active session should see that summary. It must not reread `learned.md`,
 * because a `learn` call racing with startup belongs to the next session's
 * memory prompt, not the active prompt-cache prefix.
 */
export async function refreshMemoryToolDeveloperInstructionsCacheAfterStartup(
	session: MemoryInstructionSession,
	agentDir: string,
	settings: Settings,
): Promise<void> {
	const sessionFile = getMemoryInstructionSessionFile(session);
	const cached = memoryToolDeveloperInstructionsBySession.get(session);
	const current = await readMemoryToolDeveloperInstructionsSnapshot(agentDir, settings, undefined, sessionFile);
	const root = getMemoryInstructionRoot(agentDir, settings);
	const baseline = memoryToolDeveloperInstructionsByRoot.get(root);
	// Only carry `learned` forward when the cache belongs to THIS root; after a
	// workspace switch the cached lessons are the previous project's and must not
	// be merged into the new project's snapshot.
	const cachedLearned =
		cached && cached.sessionFile === sessionFile && cached.root === root ? cached.snapshot?.learned : undefined;
	const learned = cachedLearned ?? baseline?.learned ?? "";
	const cachedGlobal =
		cached && cached.sessionFile === sessionFile && cached.root === root ? cached.snapshot?.globalLearned : undefined;
	const globalLearned = cachedGlobal ?? baseline?.globalLearned ?? "";
	const cachedImported =
		cached && cached.sessionFile === sessionFile && cached.root === root ? cached.snapshot?.imported : undefined;
	const imported = cachedImported ?? baseline?.imported ?? current?.imported;
	// The conversation's notes are per-session, so they are always the CURRENT
	// read: carrying a previous one forward is exactly the leak this feature
	// exists to prevent.
	const snapshot = current
		? {
				summary: current.summary,
				learned,
				thread: current.thread,
				globalLearned,
				...(imported ? { imported } : {}),
			}
		: undefined;
	cacheMemoryToolDeveloperInstructions(session, sessionFile, snapshot, settings, agentDir);
}

/**
 * Build memory usage instructions for prompt injection.
 */
export async function buildMemoryToolDeveloperInstructions(
	agentDir: string,
	settings: Settings,
	session?: MemoryInstructionSession,
	/** The identity's memory directory when the session belongs to one. */
	memoryDirectory?: string,
): Promise<string | undefined> {
	if (!session) {
		const snapshot = await readMemoryToolDeveloperInstructionsSnapshot(agentDir, settings, memoryDirectory);
		memoryToolDeveloperInstructionsByRoot.set(
			getMemoryInstructionRoot(agentDir, settings, memoryDirectory),
			snapshot,
		);
		return renderMemoryToolDeveloperInstructionsSnapshot(snapshot, settings);
	}

	const sessionFile = getMemoryInstructionSessionFile(session);
	const cached = memoryToolDeveloperInstructionsBySession.get(session);
	const root = getMemoryInstructionRoot(agentDir, settings, memoryDirectory);
	// The root is part of the hit test, so re-pointing this session at another
	// workspace re-reads instead of serving the previous project's snapshot (#41).
	if (cached && cached.sessionFile === sessionFile && cached.root === root) {
		return cached.value;
	}

	const snapshot = await readMemoryToolDeveloperInstructionsSnapshot(agentDir, settings, memoryDirectory, sessionFile);
	return cacheMemoryToolDeveloperInstructions(session, sessionFile, snapshot, settings, agentDir, memoryDirectory);
}

/**
 * Clear all persisted memory state and generated artifacts.
 *
 * Also drops the root's cached instruction baseline: the no-session build seeds
 * `memoryToolDeveloperInstructionsByRoot` and the startup refresh merges it
 * forward into sessions with no per-session snapshot, so keeping the baseline
 * would resurrect lessons the user just cleared.
 */
export async function clearMemoryData(agentDir: string, cwd: string): Promise<void> {
	const db = openMemoryDb(getAgentDbPath(agentDir));
	try {
		clearMemoryDataInDb(db);
	} finally {
		closeMemoryDb(db);
	}
	const memoryRoot = getMemoryRoot(agentDir, cwd);
	await fs.rm(memoryRoot, { recursive: true, force: true });
	memoryToolDeveloperInstructionsByRoot.delete(memoryRoot);
}

/**
 * Wipe `memories/_global/learned.md`. Project summaries and lessons stay; the
 * by-root baselines are dropped because they carry the global lessons forward.
 * Callers that hold a session must also drop its snapshot.
 */
export async function clearGlobalMemoryData(agentDir: string): Promise<void> {
	await fs.rm(getGlobalMemoryRoot(agentDir), { recursive: true, force: true });
	memoryToolDeveloperInstructionsByRoot.clear();
}

/** Drop the per-root memory prompt baselines after a global-memory write
 *  (import from another AI assistant): every project's next conversation
 *  re-reads the global files from disk while running sessions keep their
 *  frozen snapshot, matching the `learn` prompt-cache rule. */
export function noteGlobalMemoryChanged(): void {
	memoryToolDeveloperInstructionsByRoot.clear();
}

/**
 * Force-enqueue global consolidation maintenance work.
 *
 * Also runs the learned-lessons hygiene pass and resolves once it has
 * settled: every enqueue caller — idle review, `/memory enqueue`, backend
 * enqueue — is a "the conversation went quiet" moment, which is exactly when
 * curation belongs. Callers that follow with a model pass await this so the
 * model judges the tidied file instead of racing its rewrite. The pass is
 * idempotent and cheap on a clean file.
 */
export async function enqueueMemoryConsolidation(
	agentDir: string,
	cwd: string,
	sourceUpdatedAt = unixNow(),
): Promise<{ removed: number; archived: number }> {
	const db = openMemoryDb(getAgentDbPath(agentDir));
	try {
		enqueueGlobalWatermark(db, sourceUpdatedAt, cwd, { forceDirtyWhenNotAdvanced: true });
	} finally {
		closeMemoryDb(db);
	}
	try {
		return await tidyLearnedLessons(agentDir, cwd);
	} catch (error) {
		logger.debug("Memory tidy failed", { error: String(error) });
		return { removed: 0, archived: 0 };
	}
}

const PINNED_RE = /_\(pinned(?::\s*[^)]*)?\)_/;
const UNTIL_RE = /_\(until:\s*(\d{4}-\d{2}-\d{2})\)_/;

/** Normalized identity of a lesson for dedupe: provenance/context/until/
 *  pinned/archived suffixes stripped, case and whitespace folded, trailing
 *  sentence punctuation dropped — so the same fact written twice (once
 *  with context, once without) still collapses to one row. */
function tidyDedupeKey(line: string): string {
	let text = line.replace(/^\s*-\s+/, "").trim();
	for (;;) {
		const stripped = text.replace(/\s*_\([^)]*\)_\s*$/, "");
		if (stripped === text) break;
		text = stripped;
	}
	return text
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/[.!?。…]+$/, "")
		.trim();
}

/**
 * One learned.md hygiene pass under its write chain (same serialization as
 * lesson saves, so a concurrent `learn` cannot lose a race with the tidy):
 * semantic dedupe (newest copy wins, a pinned copy beats an unpinned one),
 * expired `_(until: YYYY-MM-DD)_` lessons move to archive.md, and the cap
 * evicts the oldest UNPINNED lessons (pinned rows are never evicted).
 * Non-bullet prose is preserved byte-for-byte; removals are journaled.
 */
async function tidyLearnedFile(filePath: string): Promise<{ removed: number; archived: number }> {
	const run = (learnedWriteChains.get(filePath) ?? Promise.resolve()).then(async () => {
		let existing: string;
		try {
			existing = await Bun.file(filePath).text();
		} catch (err) {
			if (isEnoent(err)) return { removed: 0, archived: 0 };
			throw err;
		}
		const lines = existing.split("\n");
		if (lines.at(-1) === "") lines.pop();
		const isLesson = (l: string): boolean => l.trimStart().startsWith("- ");
		const today = new Date().toISOString().slice(0, 10);
		const isExpired = (l: string): boolean => {
			const m = UNTIL_RE.exec(l);
			return m !== null && m[1]! < today;
		};
		const isPinned = (l: string): boolean => PINNED_RE.test(l);

		const dropIdx = new Set<number>();
		const expired: string[] = [];
		// Expiry first: an expired row never anchors a dedupe group.
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!;
			if (isLesson(line) && isExpired(line)) {
				dropIdx.add(i);
				expired.push(line);
			}
		}
		// Semantic dedupe among survivors: newest (first) copy wins, unless a
		// later copy is pinned and the keeper is not.
		const groups = new Map<string, number[]>();
		for (let i = 0; i < lines.length; i++) {
			if (dropIdx.has(i) || !isLesson(lines[i]!)) continue;
			const key = tidyDedupeKey(lines[i]!);
			const group = groups.get(key);
			if (group) group.push(i);
			else groups.set(key, [i]);
		}
		for (const group of groups.values()) {
			if (group.length < 2) continue;
			const keeper = group.find(i => isPinned(lines[i]!)) ?? group[0]!;
			for (const i of group) if (i !== keeper) dropIdx.add(i);
		}
		// Cap: evict oldest unpinned survivors into the archive.
		let survivors = lines.filter((l, i) => isLesson(l) && !dropIdx.has(i));
		const evicted: string[] = [];
		for (let i = lines.length - 1; i >= 0 && survivors.length > MAX_LEARNED_LESSONS; i--) {
			const line = lines[i]!;
			if (dropIdx.has(i) || !isLesson(line) || isPinned(line)) continue;
			dropIdx.add(i);
			evicted.unshift(line);
			survivors = survivors.filter((_, j) => lines.indexOf(survivors[j]!) !== i);
			// Recompute count cheaply from the drop set size of lessons.
			survivors = lines.filter((l, idx) => isLesson(l) && !dropIdx.has(idx));
		}
		const removedCount = dropIdx.size - expired.length - evicted.length;
		if (dropIdx.size === 0) return { removed: 0, archived: 0 };

		const memoryRoot = path.dirname(filePath);
		await fs.mkdir(memoryRoot, { recursive: true });
		// Cap overflow demotes to the `earlier` topic (still recall-searchable),
		// unlike expiry, which retires to the archive. Write the topic first so
		// a failed demotion cannot delete lessons from the resident file.
		if (evicted.length > 0) await moveLinesToTopic(filePath, "earlier", evicted);
		await writeMemoryFile(filePath, `${lines.filter((_, i) => !dropIdx.has(i)).join("\n")}\n`);
		const fileName = path.basename(filePath);
		const batch = `tidy-${Date.now().toString(36)}`;
		for (const i of [...dropIdx].sort((a, b) => a - b)) {
			try {
				await appendJournalRow(memoryRoot, journalRow({ op: "remove", file: fileName, before: lines[i], batch }));
			} catch {
				// Journal is best-effort history; the tidy already landed.
			}
		}
		if (expired.length > 0) await archiveLessons(filePath, expired);
		return { removed: removedCount, archived: expired.length };
	});
	const guarded = run.catch(() => {});
	learnedWriteChains.set(filePath, guarded);
	try {
		return await run;
	} finally {
		if (learnedWriteChains.get(filePath) === guarded) learnedWriteChains.delete(filePath);
	}
}

/** Hygiene pass over a memory root's lessons plus the cross-project file. */
export async function tidyLearnedLessons(
	agentDir: string,
	cwd: string,
): Promise<{ removed: number; archived: number }> {
	const local = await tidyLearnedFile(path.join(getMemoryRoot(agentDir, cwd), LEARNED_LESSONS_FILE));
	const global = await tidyLearnedFile(path.join(getGlobalMemoryRoot(agentDir), LEARNED_LESSONS_FILE));
	return { removed: local.removed + global.removed, archived: local.archived + global.archived };
}

/**
 * Remove exact lesson lines from the resident file (contradiction pass):
 * chain-serialized like saves, drops are archived (never hard-deleted) and
 * journaled under one batch so the pass can be undone whole.
 */
export async function removeLearnedLines(
	agentDir: string,
	cwd: string,
	linesToRemove: readonly string[],
	batch: string,
): Promise<{ removed: number }> {
	if (linesToRemove.length === 0) return { removed: 0 };
	const filePath = path.join(getMemoryRoot(agentDir, cwd), LEARNED_LESSONS_FILE);
	const wanted = new Set(linesToRemove.map(l => l.trim()));
	const run = (learnedWriteChains.get(filePath) ?? Promise.resolve()).then(async () => {
		let existing: string;
		try {
			existing = await Bun.file(filePath).text();
		} catch (err) {
			if (isEnoent(err)) return { removed: 0 };
			throw err;
		}
		const lines = existing.split("\n");
		if (lines.at(-1) === "") lines.pop();
		const removedLines = lines.filter(l => wanted.has(l.trim()));
		if (removedLines.length === 0) return { removed: 0 };
		const memoryRoot = path.dirname(filePath);
		await writeMemoryFile(filePath, `${lines.filter(l => !wanted.has(l.trim())).join("\n")}\n`);
		for (const line of removedLines) {
			try {
				await appendJournalRow(
					memoryRoot,
					journalRow({ op: "remove", file: path.basename(filePath), before: line, batch }),
				);
			} catch {
				// Journal is best-effort history; the removal already landed.
			}
		}
		await archiveLessons(filePath, removedLines);
		return { removed: removedLines.length };
	});
	const guarded = run.catch(() => {});
	learnedWriteChains.set(filePath, guarded);
	try {
		return await run;
	} finally {
		if (learnedWriteChains.get(filePath) === guarded) learnedWriteChains.delete(filePath);
	}
}

/**
 * Rewrite one resident lesson line in place (merge keeper), journaled as a
 * `rewrite` row under the caller's batch so the pass stays undoable.
 * Chain-serialized with saves/tidy on the same file.
 */
export async function replaceLearnedLine(
	agentDir: string,
	cwd: string,
	oldLine: string,
	newLine: string,
	batch: string,
): Promise<boolean> {
	const filePath = path.join(getMemoryRoot(agentDir, cwd), LEARNED_LESSONS_FILE);
	const run = (learnedWriteChains.get(filePath) ?? Promise.resolve()).then(async () => {
		let existing: string;
		try {
			existing = await Bun.file(filePath).text();
		} catch (err) {
			if (isEnoent(err)) return false;
			throw err;
		}
		const lines = existing.split("\n");
		if (lines.at(-1) === "") lines.pop();
		const idx = lines.findIndex(l => l.trim() === oldLine.trim());
		if (idx === -1) return false;
		const before = lines[idx]!;
		lines[idx] = newLine;
		await writeMemoryFile(filePath, `${lines.join("\n")}\n`);
		try {
			await appendJournalRow(
				path.dirname(filePath),
				journalRow({ op: "rewrite", file: path.basename(filePath), before, after: newLine, batch }),
			);
		} catch {
			// Journal is best-effort history; the rewrite already landed.
		}
		return true;
	});
	const guarded = run.catch(() => {});
	learnedWriteChains.set(filePath, guarded);
	try {
		return await run;
	} finally {
		if (learnedWriteChains.get(filePath) === guarded) learnedWriteChains.delete(filePath);
	}
}

/**
 * Move exact resident lines into topic files (promotion pass): removed
 * from `learned.md` WITHOUT archiving (they stay recall-searchable in
 * their topic), appended verbatim to `memory/<topic>.md`, and journaled
 * under one batch (remove from learned + add to topic) so the whole move
 * undoes together. Chain-serialized with saves/tidy on the source file.
 */
export async function moveLearnedLinesToTopics(
	agentDir: string,
	cwd: string,
	moves: ReadonlyArray<{ line: string; topic: string }>,
	batch: string,
): Promise<{ moved: number }> {
	const valid = moves.filter(m => topicFileName(m.topic) !== null);
	if (valid.length === 0) return { moved: 0 };
	const root = getMemoryRoot(agentDir, cwd);
	const filePath = path.join(root, LEARNED_LESSONS_FILE);
	const run = (learnedWriteChains.get(filePath) ?? Promise.resolve()).then(async () => {
		let existing: string;
		try {
			existing = await Bun.file(filePath).text();
		} catch (err) {
			if (isEnoent(err)) return { moved: 0 };
			throw err;
		}
		const lines = existing.split("\n");
		if (lines.at(-1) === "") lines.pop();
		const present = new Set(lines.map(l => l.trim()));
		const applied = valid.filter(m => present.has(m.line.trim()));
		if (applied.length === 0) return { moved: 0 };
		const moving = new Set(applied.map(m => m.line.trim()));
		await writeMemoryFile(filePath, `${lines.filter(l => !moving.has(l.trim())).join("\n")}\n`);
		// Append to topic files (dedupe exact), then journal both sides.
		const byTopic = new Map<string, string[]>();
		for (const m of applied) {
			const list = byTopic.get(m.topic) ?? [];
			list.push(m.line);
			byTopic.set(m.topic, list);
		}
		for (const [topic, topicLines] of byTopic) {
			const fileName = topicFileName(topic)!;
			const target = path.join(root, TOPICS_DIR, fileName);
			await fs.mkdir(path.dirname(target), { recursive: true });
			let topicExisting = "";
			try {
				topicExisting = await Bun.file(target).text();
			} catch (err) {
				if (!isEnoent(err)) throw err;
			}
			const topicPresent = new Set(topicExisting.split("\n").map(l => l.trim()));
			const fresh = topicLines.filter(l => !topicPresent.has(l.trim()));
			if (fresh.length > 0) {
				const body = topicExisting.replace(/\n+$/, "");
				await writeMemoryFile(target, `${body ? `${body}\n` : ""}${fresh.join("\n")}\n`);
			}
			for (const line of topicLines) {
				try {
					await appendJournalRow(
						root,
						journalRow({
							op: "remove",
							file: LEARNED_LESSONS_FILE,
							before: line,
							batch,
						}),
					);
					await appendJournalRow(
						root,
						journalRow({
							op: "add",
							file: `${TOPICS_DIR}/${fileName}`,
							after: line,
							batch,
						}),
					);
				} catch {
					// Journal is best-effort history; the move already landed.
				}
			}
		}
		return { moved: applied.length };
	});
	const guarded = run.catch(() => {});
	learnedWriteChains.set(filePath, guarded);
	try {
		return await run;
	} finally {
		if (learnedWriteChains.get(filePath) === guarded) learnedWriteChains.delete(filePath);
	}
}

export interface MemoryBatchSummary {
	batch: string;
	at: number;
	removed: number;
	added: number;
}

/** Tidy/contradiction batches recorded in a root's journal, newest first. */
export async function listMemoryBatches(agentDir: string, cwd: string): Promise<MemoryBatchSummary[]> {
	const root = getMemoryRoot(agentDir, cwd);
	const { rows } = await readJournal(root);
	const byBatch = new Map<string, MemoryBatchSummary>();
	for (const row of rows) {
		if (!row.batch) continue;
		const summary = byBatch.get(row.batch) ?? { batch: row.batch, at: row.at, removed: 0, added: 0 };
		summary.at = Math.max(summary.at, row.at);
		if (row.op === "remove") summary.removed += 1;
		else if (row.op === "add") summary.added += 1;
		byBatch.set(row.batch, summary);
	}
	return [...byBatch.values()].sort((a, b) => b.at - a.at);
}

/**
 * Undo one journal batch: remove-rows re-insert their line at the head of
 * the file's bullet block (newest-first, the position tidy found them),
 * add-rows delete their line again, rewrite-rows restore the before text.
 * Clear rows are not undoable here and count as skipped. The undo itself
 * is journaled under `<batch>-undo` so the history stays honest.
 */
export async function undoMemoryBatch(
	agentDir: string,
	cwd: string,
	batch: string,
): Promise<{ undone: number; skipped: number }> {
	const root = getMemoryRoot(agentDir, cwd);
	const { rows } = await readJournal(root);
	const batchRows = rows.filter(r => r.batch === batch);
	if (batchRows.length === 0) return { undone: 0, skipped: 0 };
	let undone = 0;
	let skipped = 0;
	// Reverse order: later rows undo first, mirroring how they landed.
	const byFile = new Map<string, typeof batchRows>();
	for (const row of [...batchRows].reverse()) {
		const group = byFile.get(row.file) ?? [];
		group.push(row);
		byFile.set(row.file, group);
	}
	for (const [fileName, fileRows] of byFile) {
		const filePath = path.join(root, fileName);
		let raw = "";
		try {
			raw = await Bun.file(filePath).text();
		} catch (err) {
			if (!isEnoent(err)) throw err;
		}
		const lines = raw ? raw.split("\n") : [];
		if (lines.at(-1) === "") lines.pop();
		const isLesson = (l: string): boolean => l.trimStart().startsWith("- ");
		let changed = false;
		for (const row of fileRows) {
			if (row.op === "remove" && row.before) {
				if (!lines.includes(row.before)) {
					const firstBullet = lines.findIndex(isLesson);
					if (firstBullet === -1) lines.push(row.before);
					else lines.splice(firstBullet, 0, row.before);
					changed = true;
				}
				undone += 1;
				try {
					await appendJournalRow(
						root,
						journalRow({ op: "add", file: fileName, after: row.before, batch: `${batch}-undo` }),
					);
				} catch {}
			} else if (row.op === "rewrite" && row.before && row.after) {
				const idx = lines.indexOf(row.after);
				if (idx !== -1) {
					lines[idx] = row.before;
					changed = true;
				}
				undone += 1;
				try {
					await appendJournalRow(
						root,
						journalRow({
							op: "rewrite",
							file: fileName,
							before: row.after,
							after: row.before,
							batch: `${batch}-undo`,
						}),
					);
				} catch {}
			} else if (row.op === "add" && row.after) {
				const idx = lines.indexOf(row.after);
				if (idx !== -1) {
					lines.splice(idx, 1);
					changed = true;
				}
				undone += 1;
				try {
					await appendJournalRow(
						root,
						journalRow({ op: "remove", file: fileName, before: row.after, batch: `${batch}-undo` }),
					);
				} catch {}
			} else {
				skipped += 1;
			}
		}
		if (changed) {
			await fs.mkdir(root, { recursive: true });
			await writeMemoryFile(filePath, `${lines.join("\n")}\n`);
		}
	}
	return { undone, skipped };
}

interface MemoryStartupOptions {
	session: AgentSession;
	settings: Settings;
	modelRegistry: ModelRegistry;
	agentDir: string;
	config: MemoryRuntimeConfig;
	signal: AbortSignal;
}

function isMemoryStartupActive(options: MemoryStartupOptions): boolean {
	const backend = options.settings.get("memory.backend") as string;
	return !options.signal.aborted && !options.session.isDisposed && (backend === "musemem" || backend === "local");
}

async function runMemoryStartup(options: MemoryStartupOptions): Promise<void> {
	if (!isMemoryStartupActive(options)) return;
	await runPhase1(options);
	if (!isMemoryStartupActive(options)) return;
	await runPhase2(options);
	if (!isMemoryStartupActive(options)) return;
	await refreshMemoryToolDeveloperInstructionsCacheAfterStartup(options.session, options.agentDir, options.settings);
	if (!isMemoryStartupActive(options)) return;
	await options.session.refreshBaseSystemPrompt?.();
}

async function runPhase1(options: MemoryStartupOptions): Promise<void> {
	if (!isMemoryStartupActive(options)) return;
	const { session, modelRegistry, agentDir, config } = options;
	const db = openMemoryDb(getAgentDbPath(agentDir));
	const nowSec = unixNow();
	const workerId = `memory-${process.pid}`;
	const memoryRoot = getMemoryRoot(agentDir, session.sessionManager.getCwd());
	const currentThreadId = session.sessionManager.getSessionId();

	try {
		const threads = await collectThreads(session, currentThreadId);
		if (!isMemoryStartupActive(options)) return;
		upsertThreads(db, threads);

		const phase1Model = await resolveMemoryModel({
			modelRegistry,
			session,
			fallbackRole: "default",
		});
		if (!phase1Model) {
			logger.debug("Phase1 skipped: no model available");
			return;
		}
		// Availability is a synchronous side-effect-free probe here: resolving
		// the real key refreshes OAuth tokens over the network, and startup
		// must not pay that (or block resume on it) when no auth is configured
		// — or when there turns out to be no claimed work below. Registries
		// without the probe (test doubles) fall back to key resolution.
		const hasAuth =
			typeof modelRegistry.hasConfiguredAuth === "function"
				? modelRegistry.hasConfiguredAuth(phase1Model)
				: (await modelRegistry.getApiKey(phase1Model, session.sessionId)) != null;
		if (!hasAuth) {
			logger.debug("Phase1 skipped: no configured auth for phase1 model", {
				provider: phase1Model.provider,
				model: phase1Model.id,
			});
			return;
		}

		if (!isMemoryStartupActive(options)) return;
		const claims = claimStage1Jobs(db, {
			nowSec,
			threadScanLimit: config.threadScanLimit,
			maxRolloutsPerStartup: config.maxRolloutsPerStartup,
			maxRolloutAgeDays: config.maxRolloutAgeDays,
			minRolloutIdleHours: config.minRolloutIdleHours,
			leaseSeconds: config.stage1LeaseSeconds,
			runningConcurrencyCap: config.stage1Concurrency,
			workerId,
			excludeThreadIds: currentThreadId ? [currentThreadId] : [],
			// Scope extraction to this session's workspace (#41): Stage 1 reads
			// per-thread rollouts, so claiming another project's threads pulls
			// foreign experience into this project's summary — and can crowd this
			// project's own history out of the scan limit entirely. The session's
			// own cwd is authoritative; settings is only a fallback for callers
			// whose settings object is not bound to this workspace.
			cwd: session.sessionManager.getCwd?.() || options.settings.getCwd(),
		});
		if (claims.length === 0) return;

		const stats: Stage1Stats = {
			claimed: claims.length,
			succeeded: 0,
			succeededNoOutput: 0,
			failed: 0,
			produced: 0,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};

		await runWithConcurrency(claims, config.stage1Concurrency, async claim => {
			if (!isMemoryStartupActive(options)) return;
			const result = await runStage1Job({
				claim,
				model: phase1Model,
				apiKey: modelRegistry.resolver(phase1Model, session.sessionId),
				modelMaxTokens: computeModelTokenBudget(phase1Model, config),
				config,
				metadata: session.agent?.metadataForProvider(phase1Model.provider),
			});
			if (!isMemoryStartupActive(options)) return;

			if (result.kind === "failed") {
				logger.error("Memory phase1 stage1 job failed", {
					threadId: claim.threadId,
					rolloutPath: claim.rolloutPath,
					reason: result.reason,
				});
				markStage1Failed(db, {
					threadId: claim.threadId,
					ownershipToken: claim.ownershipToken,
					retryDelaySeconds: config.stage1RetryDelaySeconds,
					reason: result.reason,
					nowSec: unixNow(),
				});
				stats.failed += 1;
				return;
			}

			if (result.kind === "no_output") {
				markStage1SucceededNoOutput(db, {
					threadId: claim.threadId,
					ownershipToken: claim.ownershipToken,
					sourceUpdatedAt: claim.sourceUpdatedAt,
					nowSec: unixNow(),
					cwd: claim.cwd,
				});
				stats.succeededNoOutput += 1;
				return;
			}

			markStage1SucceededWithOutput(db, {
				threadId: claim.threadId,
				ownershipToken: claim.ownershipToken,
				sourceUpdatedAt: claim.sourceUpdatedAt,
				rawMemory: result.output.rawMemory,
				rolloutSummary: result.output.rolloutSummary,
				rolloutSlug: result.output.rolloutSlug,
				nowSec: unixNow(),
				cwd: claim.cwd,
			});
			stats.succeeded += 1;
			stats.produced += 1;
			if (result.usage) {
				stats.usage.input += result.usage.input;
				stats.usage.output += result.usage.output;
				stats.usage.cacheRead += result.usage.cacheRead;
				stats.usage.cacheWrite += result.usage.cacheWrite;
				stats.usage.total += result.usage.totalTokens || 0;
			}
		});

		logger.debug("Memory phase1 completed", {
			memoryRoot,
			claimed: stats.claimed,
			succeeded: stats.succeeded,
			succeededNoOutput: stats.succeededNoOutput,
			failed: stats.failed,
			produced: stats.produced,
			usage: stats.usage,
		});
	} finally {
		closeMemoryDb(db);
	}
}

async function runPhase2(options: MemoryStartupOptions): Promise<void> {
	if (!isMemoryStartupActive(options)) return;
	const { session, modelRegistry, agentDir, config } = options;
	const cwd = session.sessionManager.getCwd();
	const db = openMemoryDb(getAgentDbPath(agentDir));
	const nowSec = unixNow();
	const workerId = `memory-${process.pid}`;
	const memoryRoot = getMemoryRoot(agentDir, cwd);

	try {
		const claimResult = tryClaimGlobalPhase2Job(db, {
			workerId,
			leaseSeconds: config.phase2LeaseSeconds,
			nowSec,
			cwd,
		});
		if (claimResult.kind !== "claimed") return;

		const claim = claimResult.claim;
		const outputs = listStage1OutputsForGlobal(db, config.maxRawMemoriesForGlobal, cwd);
		const newWatermark = computeCompletionWatermark(claim.inputWatermark, outputs);

		await syncPhase2Artifacts(memoryRoot, outputs);
		if (!isMemoryStartupActive(options)) return;
		if (outputs.length === 0) {
			await cleanupConsolidatedArtifacts(memoryRoot);
			if (!isMemoryStartupActive(options)) return;
			const marked = markGlobalPhase2Succeeded(db, {
				ownershipToken: claim.ownershipToken,
				newWatermark,
				nowSec: unixNow(),
				cwd,
			});
			if (!marked) {
				logger.warn("Phase2 empty-input completion lost ownership", { memoryRoot });
			}
			return;
		}

		if (!isMemoryStartupActive(options)) return;
		const phase2Model = await resolveMemoryModel({
			modelRegistry,
			session,
			fallbackRole: "smol",
		});
		if (!phase2Model) {
			markPhase2FailureWithFallback(db, {
				claim,
				retryDelaySeconds: config.phase2RetryDelaySeconds,
				reason: "No model available for phase2",
				memoryRoot,
				cwd,
			});
			return;
		}
		const phase2ApiKey = await modelRegistry.getApiKey(phase2Model, session.sessionId);
		if (!phase2ApiKey) {
			markPhase2FailureWithFallback(db, {
				claim,
				retryDelaySeconds: config.phase2RetryDelaySeconds,
				reason: "No API key available for phase2",
				memoryRoot,
				cwd,
			});
			return;
		}

		if (!isMemoryStartupActive(options)) return;
		let heartbeatLostOwnership = false;
		const heartbeat = setInterval(() => {
			if (!isMemoryStartupActive(options)) {
				clearInterval(heartbeat);
				return;
			}
			const ok = heartbeatGlobalJob(db, {
				ownershipToken: claim.ownershipToken,
				leaseSeconds: config.phase2LeaseSeconds,
				nowSec: unixNow(),
				cwd,
			});
			if (!ok) {
				heartbeatLostOwnership = true;
				clearInterval(heartbeat);
			}
		}, config.phase2HeartbeatSeconds * 1000);

		try {
			if (!isMemoryStartupActive(options)) return;
			const consolidated = await runConsolidationModel({
				memoryRoot,
				model: phase2Model,
				apiKey: modelRegistry.resolver(phase2Model, session.sessionId),
				metadata: session.agent?.metadataForProvider(phase2Model.provider),
			});
			if (!isMemoryStartupActive(options)) return;
			await applyConsolidation(memoryRoot, consolidated);
			if (!isMemoryStartupActive(options)) return;
			if (heartbeatLostOwnership) {
				throw new Error("Phase2 lease ownership lost before completion");
			}
			const marked = markGlobalPhase2Succeeded(db, {
				ownershipToken: claim.ownershipToken,
				newWatermark,
				nowSec: unixNow(),
				cwd,
			});
			if (!marked) {
				throw new Error("Phase2 could not mark success: ownership lost");
			}
		} catch (error) {
			if (!isMemoryStartupActive(options)) return;
			markPhase2FailureWithFallback(db, {
				claim,
				retryDelaySeconds: config.phase2RetryDelaySeconds,
				reason: String(error),
				memoryRoot,
				cwd,
				error,
			});
		} finally {
			clearInterval(heartbeat);
		}
	} finally {
		closeMemoryDb(db);
	}
}

function markPhase2FailureWithFallback(
	db: Database,
	params: {
		claim: { ownershipToken: string; inputWatermark: number };
		retryDelaySeconds: number;
		reason: string;
		memoryRoot: string;
		cwd: string;
		error?: unknown;
	},
): void {
	const { claim, retryDelaySeconds, reason, memoryRoot, cwd, error } = params;
	const nowSec = unixNow();
	const strictFailed = markGlobalPhase2Failed(db, {
		ownershipToken: claim.ownershipToken,
		retryDelaySeconds,
		reason,
		nowSec,
		cwd,
	});
	if (strictFailed) return;

	const unownedFailed = markGlobalPhase2FailedUnowned(db, {
		retryDelaySeconds,
		reason,
		nowSec,
		cwd,
	});
	if (!unownedFailed) {
		logger.warn("Phase2 could not mark failure (ownership lost and unowned fallback skipped)", {
			error: error ? String(error) : undefined,
			memoryRoot,
			reason,
			inputWatermark: claim.inputWatermark,
		});
	}
}

async function collectThreads(session: AgentSession, currentThreadId?: string): Promise<MemoryThread[]> {
	const sessionDir = session.sessionManager.getSessionDir();
	const files = await fs.readdir(sessionDir);
	const threads: MemoryThread[] = [];
	for (const name of files) {
		if (!name.endsWith(".jsonl")) continue;
		const fullPath = path.join(sessionDir, name);
		let stat: fsNode.Stats;
		try {
			stat = await fs.stat(fullPath);
		} catch {
			continue;
		}
		let cwd = "";
		let id = name.slice(0, -6);
		try {
			const fileText = await Bun.file(fullPath).text();
			let sawTitleSlot = false;
			for (const rawLine of fileText.split(/\r?\n/)) {
				const line = rawLine.trim();
				if (!line) continue;
				const parsed = parseJsonlLenient<Record<string, unknown>>(line);
				const header = Array.isArray(parsed) && parsed.length > 0 ? parsed[0] : undefined;
				if (!sawTitleSlot && header?.type === "title") {
					sawTitleSlot = true;
					continue;
				}
				if (header?.type === "session") {
					if (typeof header.cwd === "string") cwd = header.cwd;
					if (typeof header.id === "string") id = header.id;
				}
				break;
			}
		} catch {
			// ignore malformed session files
		}

		if (currentThreadId && id === currentThreadId) continue;
		threads.push({
			id,
			updatedAt: Math.floor(stat.mtimeMs / 1000),
			rolloutPath: fullPath,
			cwd,
			sourceKind: "cli",
		});
	}
	return threads;
}

function shouldPersistResponseItemForMemories(message: AgentMessage): boolean {
	const role = (message as { role: string }).role;
	if (role === "system" || role === "developer" || role === "user" || role === "assistant") {
		return true;
	}
	if (role !== "toolResult") return false;
	const toolName = (message as { toolName?: string }).toolName;
	if (toolName === "bash" || toolName === "eval" || toolName === "read" || toolName === "grep") {
		const text = extractMessageText(message);
		return text.length > 0 && text.length <= 32_000;
	}
	return false;
}

function extractPersistableMessages(payload: string): AgentMessage[] {
	const rows = parseJsonlLenient(payload);
	if (!Array.isArray(rows)) return [];
	const messages: AgentMessage[] = [];
	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const entry = row as Record<string, unknown>;
		if (entry.type !== "message") continue;
		const maybeMessage = entry.message;
		if (!maybeMessage || typeof maybeMessage !== "object") continue;
		const message = maybeMessage as AgentMessage;
		if (shouldPersistResponseItemForMemories(message)) {
			messages.push(message);
		}
	}
	return messages;
}

async function runStage1Job(options: {
	claim: Stage1Claim;
	model: Model;
	apiKey: ApiKey;
	modelMaxTokens: number;
	config: MemoryRuntimeConfig;
	metadata?: Record<string, unknown>;
}): Promise<
	| {
			kind: "output";
			output: { rawMemory: string; rolloutSummary: string; rolloutSlug: string | null };
			usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens?: number };
	  }
	| { kind: "no_output" }
	| { kind: "failed"; reason: string }
> {
	const { claim, model, apiKey, modelMaxTokens, config } = options;
	try {
		const rolloutRaw = await Bun.file(claim.rolloutPath).text();
		const persisted = extractPersistableMessages(rolloutRaw);
		const serializedItems = JSON.stringify(persisted);
		const budgetTokens = Math.min(
			config.phase1InputTokenLimit,
			Math.floor(modelMaxTokens * config.rolloutPayloadPercent),
		);
		const truncatedItems = truncateByApproxTokens(serializedItems, budgetTokens);
		const inputPrompt = prompt.render(stageOneInputTemplate, {
			thread_id: claim.threadId,
			response_items_json: truncatedItems,
		});

		const response = await completeSimple(
			model,
			{
				systemPrompt: [stageOneSystemTemplate],
				messages: [{ role: "user", content: [{ type: "text", text: inputPrompt }], timestamp: Date.now() }],
			},
			{
				apiKey,
				metadata: options.metadata,
				maxTokens: Math.max(1024, Math.min(4096, Math.floor(modelMaxTokens * 0.2))),
				reasoning: clampThinkingLevelForModel(model, Effort.Low),
			},
		);

		if (response.stopReason === "error") {
			return { kind: "failed", reason: response.errorMessage || "stage1 model error" };
		}
		const text = response.content
			.filter((c): c is { type: "text"; text: string } => c.type === "text")
			.map(c => c.text)
			.join("\n")
			.trim();
		const parsed = parseJsonObject(text);
		if (!parsed) {
			return { kind: "failed", reason: "stage1 JSON parse failure" };
		}
		const schemaOutput = parseStage1OutputSchema(parsed);
		if (!schemaOutput) {
			return { kind: "failed", reason: "stage1 JSON schema validation failure" };
		}

		const rawMemory = redactSecrets(schemaOutput.raw_memory).trim();
		const rolloutSummary = redactSecrets(schemaOutput.rollout_summary).trim();
		const rolloutSlug = schemaOutput.rollout_slug === null ? null : redactSecrets(schemaOutput.rollout_slug).trim();
		if (!rawMemory || !rolloutSummary) {
			return { kind: "no_output" };
		}
		return {
			kind: "output",
			output: {
				rawMemory,
				rolloutSummary,
				rolloutSlug: rolloutSlug || null,
			},
			usage: response.usage,
		};
	} catch (error) {
		return { kind: "failed", reason: String(error) };
	}
}

async function syncPhase2Artifacts(memoryRoot: string, outputs: Stage1OutputRow[]): Promise<void> {
	const summariesDir = path.join(memoryRoot, "rollout_summaries");
	await fs.mkdir(summariesDir, { recursive: true });

	const keepFiles = new Set<string>();
	for (const row of outputs) {
		const stem = formatRolloutFilename(row.threadId, row.rolloutSlug);
		const filename = `${stem}.md`;
		keepFiles.add(filename);
		const body = [`thread_id: ${row.threadId}`, `updated_at: ${row.sourceUpdatedAt}`, "", row.rolloutSummary].join(
			"\n",
		);
		await writeMemoryFile(path.join(summariesDir, filename), `${body.trim()}\n`);
	}

	const currentFiles = await fs.readdir(summariesDir).catch(() => [] as string[]);
	for (const file of currentFiles) {
		if (!file.endsWith(".md")) continue;
		if (keepFiles.has(file)) continue;
		await fs.rm(path.join(summariesDir, file), { force: true });
	}

	const rawBody = buildRawMemoriesMarkdown(outputs);
	await writeMemoryFile(path.join(memoryRoot, "raw_memories.md"), rawBody);
}

async function cleanupConsolidatedArtifacts(memoryRoot: string): Promise<void> {
	await fs.rm(path.join(memoryRoot, "MEMORY.md"), { force: true });
	await fs.rm(path.join(memoryRoot, "memory_summary.md"), { force: true });
	await fs.rm(path.join(memoryRoot, "skills"), { recursive: true, force: true });
}

function buildRawMemoriesMarkdown(outputs: Stage1OutputRow[]): string {
	if (outputs.length === 0) {
		return "# Raw Memories\n\nNo raw memories yet.\n";
	}

	const blocks = outputs.map(row => {
		const header = [`## ${row.threadId}`, `updated_at: ${row.sourceUpdatedAt}`, ""].join("\n");
		return `${header}${row.rawMemory.trim()}\n`;
	});
	return `# Raw Memories\n\n${blocks.join("\n")}`;
}

async function readRolloutSummaries(memoryRoot: string): Promise<string> {
	const summariesDir = path.join(memoryRoot, "rollout_summaries");
	const names = await fs.readdir(summariesDir).catch(() => [] as string[]);
	const summaryNames = names.filter(name => name.endsWith(".md")).sort((a, b) => a.localeCompare(b));
	if (summaryNames.length === 0) return "No rollout summaries yet.";

	const blocks: string[] = [];
	for (const name of summaryNames) {
		const text = await Bun.file(path.join(summariesDir, name))
			.text()
			.catch(() => "");
		if (!text.trim()) continue;
		blocks.push(`--- ${name} ---\n${text.trim()}`);
	}
	if (blocks.length === 0) return "No rollout summaries yet.";
	return blocks.join("\n\n");
}

async function runConsolidationModel(options: {
	memoryRoot: string;
	model: Model;
	apiKey: ApiKey;
	metadata?: Record<string, unknown>;
}): Promise<{
	memoryMd: string;
	memorySummary: string;
	skills: Array<{
		name: string;
		content: string;
		scripts: ConsolidationSkillFileSchema[];
		templates: ConsolidationSkillFileSchema[];
		examples: ConsolidationSkillFileSchema[];
	}>;
}> {
	const { memoryRoot, model, apiKey } = options;
	const rawMemories = await Bun.file(path.join(memoryRoot, "raw_memories.md")).text();
	const rolloutSummaries = await readRolloutSummaries(memoryRoot);
	const input = prompt.render(consolidationTemplate, {
		raw_memories: truncateByApproxTokens(rawMemories, 20_000),
		rollout_summaries: truncateByApproxTokens(rolloutSummaries, 12_000),
	});

	const response = await completeSimple(
		model,
		{
			systemPrompt: [consolidationSystemTemplate],
			messages: [{ role: "user", content: [{ type: "text", text: input }], timestamp: Date.now() }],
		},
		{
			apiKey,
			metadata: options.metadata,
			maxTokens: 8192,
			reasoning: clampThinkingLevelForModel(model, Effort.Medium),
		},
	);
	if (response.stopReason === "error") {
		throw new Error(response.errorMessage || "phase2 model error");
	}
	const text = response.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map(c => c.text)
		.join("\n")
		.trim();
	const parsed = parseJsonObject(text);
	if (!parsed) throw new Error("phase2 JSON parse failure");
	const schemaOutput = parseConsolidationOutputSchema(parsed);
	if (!schemaOutput) throw new Error("phase2 JSON schema validation failure");
	const memoryMd = redactSecrets(schemaOutput.memory_md).trim();
	const memorySummary = redactSecrets(schemaOutput.memory_summary).trim();
	const skills = schemaOutput.skills
		.map(item => {
			const name = sanitizeSkillName(item.name.trim());
			const content = redactSecrets(item.content ?? "").trim();
			if (!name || !content) return null;
			return {
				name,
				content,
				scripts: sanitizeConsolidationSkillFiles(item.scripts, "scripts"),
				templates: sanitizeConsolidationSkillFiles(item.templates, "templates"),
				examples: sanitizeConsolidationSkillFiles(item.examples, "examples"),
			};
		})
		.filter(
			(
				item,
			): item is {
				name: string;
				content: string;
				scripts: ConsolidationSkillFileSchema[];
				templates: ConsolidationSkillFileSchema[];
				examples: ConsolidationSkillFileSchema[];
			} => item !== null,
		);
	if (!memoryMd || !memorySummary) {
		throw new Error("phase2 returned empty consolidated memory");
	}
	return { memoryMd, memorySummary, skills };
}

async function applyConsolidation(
	memoryRoot: string,
	consolidated: {
		memoryMd: string;
		memorySummary: string;
		skills: Array<{
			name: string;
			content: string;
			scripts: ConsolidationSkillFileSchema[];
			templates: ConsolidationSkillFileSchema[];
			examples: ConsolidationSkillFileSchema[];
		}>;
	},
): Promise<void> {
	// Both files are replaced atomically, and MEMORY.md goes down first: it is
	// the source of truth, and the summary is derived from it. If the process
	// dies between the two, the memory is still internally consistent — the
	// summary is merely one consolidation behind, which the next pass fixes.
	// The reverse order would leave a summary describing memory that does not
	// exist, which reads as corruption.
	await writeMemoryFile(path.join(memoryRoot, "MEMORY.md"), `${consolidated.memoryMd.trim()}\n`);
	await writeMemoryFile(path.join(memoryRoot, "memory_summary.md"), `${consolidated.memorySummary.trim()}\n`);
	// One row for the pass, not one per file: a consolidation is a single
	// decision ("this is what memory says now"), and splitting it into per-file
	// rows would make the log read as several unrelated edits.
	try {
		await appendJournalRow(
			memoryRoot,
			journalRow({ op: "rewrite", file: "MEMORY.md", after: `${consolidated.memoryMd.trim()}\n` }),
		);
	} catch {
		// The consolidation already landed; history is the convenience here.
	}
	const skillsDir = path.join(memoryRoot, "skills");
	await fs.mkdir(skillsDir, { recursive: true });
	const keep = new Set<string>();
	for (const skill of consolidated.skills) {
		const dir = path.join(skillsDir, skill.name);
		keep.add(skill.name);
		await fs.mkdir(dir, { recursive: true });
		const files = new Map<string, string>();
		files.set("SKILL.md", `${skill.content.trim()}\n`);
		for (const item of skill.scripts) {
			files.set(path.posix.join("scripts", item.path), `${item.content.trim()}\n`);
		}
		for (const item of skill.templates) {
			files.set(path.posix.join("templates", item.path), `${item.content.trim()}\n`);
		}
		for (const item of skill.examples) {
			files.set(path.posix.join("examples", item.path), `${item.content.trim()}\n`);
		}

		for (const [relativePath, content] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
			await writeMemoryFile(path.join(dir, ...relativePath.split("/")), content);
		}

		const keepFiles = new Set(files.keys());
		const existingFiles = await listRelativeFiles(dir);
		for (const relativePath of existingFiles) {
			if (keepFiles.has(relativePath)) continue;
			await fs.rm(path.join(dir, ...relativePath.split("/")), { force: true });
		}
		await pruneEmptyDirectories(dir);
	}
	const dirs = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => []);
	for (const dirent of dirs) {
		if (!dirent.isDirectory()) continue;
		if (keep.has(dirent.name)) continue;
		await fs.rm(path.join(skillsDir, dirent.name), { recursive: true, force: true });
	}
}

async function listRelativeFiles(rootDir: string, prefix = ""): Promise<string[]> {
	const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
	const files: string[] = [];
	for (const entry of entries) {
		const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			files.push(...(await listRelativeFiles(path.join(rootDir, entry.name), relative)));
			continue;
		}
		if (entry.isFile()) files.push(relative);
	}
	return files;
}

async function pruneEmptyDirectories(rootDir: string): Promise<void> {
	const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const child = path.join(rootDir, entry.name);
		await pruneEmptyDirectories(child);
		const childEntries = await fs.readdir(child).catch(() => []);
		if (childEntries.length === 0) {
			await fs.rm(child, { recursive: true, force: true });
		}
	}
}

function computeCompletionWatermark(claimedInputWatermark: number, outputs: Stage1OutputRow[]): number {
	const maxOutputWatermark = outputs.reduce((max, row) => Math.max(max, row.sourceUpdatedAt), claimedInputWatermark);
	return Math.max(claimedInputWatermark, maxOutputWatermark);
}

function formatRolloutFilename(threadId: string, rolloutSlug: string | null): string {
	if (!rolloutSlug) return threadId;
	const normalized = rolloutSlug
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/_+$/g, "")
		.slice(0, 20);
	if (!normalized) return threadId;
	return `${threadId}-${normalized}`;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
	if (!text) return undefined;
	try {
		const parsed = JSON.parse(text) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		const match = text.match(/\{[\s\S]*\}/);
		if (!match) return undefined;
		try {
			const parsed = JSON.parse(match[0]) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function parseStage1OutputSchema(value: Record<string, unknown>): Stage1OutputSchema | undefined {
	if (!hasExactKeys(value, ["rollout_summary", "rollout_slug", "raw_memory"])) return undefined;
	if (typeof value.rollout_summary !== "string") return undefined;
	if (!(typeof value.rollout_slug === "string" || value.rollout_slug === null)) return undefined;
	if (typeof value.raw_memory !== "string") return undefined;
	return {
		rollout_summary: value.rollout_summary,
		rollout_slug: value.rollout_slug,
		raw_memory: value.raw_memory,
	};
}

function parseConsolidationOutputSchema(value: Record<string, unknown>): ConsolidationOutputSchema | undefined {
	if (!hasExactKeys(value, ["memory_md", "memory_summary", "skills"])) return undefined;
	if (typeof value.memory_md !== "string") return undefined;
	if (typeof value.memory_summary !== "string") return undefined;
	if (!Array.isArray(value.skills)) return undefined;
	const skills: ConsolidationSkillSchema[] = [];
	for (const item of value.skills) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
		const data = item as Record<string, unknown>;
		if (!hasExactKeys(data, ["name", "content", "scripts", "templates", "examples"], true)) return undefined;
		if (typeof data.name !== "string") return undefined;
		if (!(typeof data.content === "string" || data.content === undefined)) return undefined;
		const scripts = parseConsolidationSkillFileArray(data.scripts);
		const templates = parseConsolidationSkillFileArray(data.templates);
		const examples = parseConsolidationSkillFileArray(data.examples);
		if (!scripts || !templates || !examples) return undefined;
		skills.push({
			name: data.name,
			content: data.content,
			scripts,
			templates,
			examples,
		});
	}
	return {
		memory_md: value.memory_md,
		memory_summary: value.memory_summary,
		skills,
	};
}

function hasExactKeys(value: Record<string, unknown>, expectedKeys: string[], allowMissing = false): boolean {
	const sortedKeys = Object.keys(value).sort();
	const sortedExpected = [...expectedKeys].sort();
	if (!allowMissing && sortedKeys.length !== sortedExpected.length) return false;
	for (const key of sortedKeys) {
		if (!sortedExpected.includes(key)) return false;
	}
	if (allowMissing) return true;
	for (let i = 0; i < sortedExpected.length; i += 1) {
		if (sortedKeys[i] !== sortedExpected[i]) return false;
	}
	return true;
}

function redactSecrets(input: string): string {
	let out = input;
	const patterns = [
		/(?:sk|pk|rk|tok|key|secret|token|password)[-_A-Za-z0-9]{12,}/g,
		/[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
		/(?:AKIA|ASIA)[A-Z0-9]{16}/g,
		// Common provider token prefixes (GitHub, npm, Slack, Google).
		/(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
		/github_pat_[A-Za-z0-9_]{20,}/g,
		/npm_[A-Za-z0-9]{30,}/g,
		/xox[baprs]-[A-Za-z0-9-]{10,}/g,
		/AIza[A-Za-z0-9_-]{30,}/g,
	];
	for (const pattern of patterns) {
		out = out.replace(pattern, "[REDACTED]");
	}
	return out;
}

function sanitizeSkillName(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

function parseConsolidationSkillFileArray(value: unknown): ConsolidationSkillFileSchema[] | undefined {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return undefined;
	const files: ConsolidationSkillFileSchema[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
		const data = item as Record<string, unknown>;
		if (!hasExactKeys(data, ["path", "content"])) return undefined;
		if (typeof data.path !== "string" || typeof data.content !== "string") return undefined;
		files.push({ path: data.path, content: data.content });
	}
	return files;
}

function sanitizeConsolidationSkillFiles(
	files: ConsolidationSkillFileSchema[] | undefined,
	bucket: "scripts" | "templates" | "examples",
): ConsolidationSkillFileSchema[] {
	if (!files || files.length === 0) return [];
	const sanitized = new Map<string, string>();
	for (const file of files) {
		const relativePath = sanitizeSkillRelativePath(file.path);
		if (!relativePath) continue;
		const content = redactSecrets(file.content).trim();
		if (!content) continue;
		sanitized.set(path.posix.join(bucket, relativePath), content);
	}
	return [...sanitized.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([fullPath, content]) => ({
			path: fullPath.slice(bucket.length + 1),
			content,
		}));
}

function sanitizeSkillRelativePath(rawPath: string): string | undefined {
	const normalized = rawPath.replace(/\\/g, "/").trim();
	if (!normalized) return undefined;
	if (normalized.startsWith("/")) return undefined;
	if (normalized.includes("\0")) return undefined;
	if (normalized.includes(":")) return undefined;
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length === 0) return undefined;
	for (const part of parts) {
		if (part === "." || part === "..") return undefined;
		if (!/^[A-Za-z0-9._-]+$/.test(part)) return undefined;
	}
	return parts.join("/");
}

function extractMessageText(message: AgentMessage): string {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(item => {
			if (item.type === "text") return item.text;
			if (item.type === "toolCall") return `${item.toolName} ${JSON.stringify(item.arguments)}`;
			return "";
		})
		.join("\n");
}

function truncateByApproxTokens(text: string, tokenLimit: number): string {
	if (tokenLimit <= 0) return "";
	const maxChars = tokenLimit * 4;
	if (text.length <= maxChars) return text;
	const head = Math.floor(maxChars * 0.6);
	const tail = maxChars - head;
	return `${text.slice(0, head)}\n\n...[truncated]...\n\n${text.slice(-tail)}`;
}

function computeModelTokenBudget(model: Model, config: MemoryRuntimeConfig): number {
	const maxTokens =
		model.contextWindow !== null && Number.isFinite(model.contextWindow) && model.contextWindow > 0
			? model.contextWindow
			: config.fallbackTokenLimit;
	return Math.max(2048, Math.floor(maxTokens));
}

async function resolveMemoryModel(options: {
	modelRegistry: ModelRegistry;
	session: AgentSession;
	fallbackRole: string;
}): Promise<Model | undefined> {
	const { modelRegistry, session, fallbackRole } = options;
	const requestedModel = session.settings.getModelRole(fallbackRole) || session.settings.getModelRole("default");
	if (requestedModel) {
		const resolved = resolveModelRoleValue(requestedModel, modelRegistry.getAll(), {
			settings: session.settings,
			matchPreferences: getModelMatchPreferences(session.settings),
		});
		if (resolved.model) return resolved.model;
	}
	return session.model ?? modelRegistry.getAll()[0];
}

export function loadMemoryConfig(settings: Settings): MemoryRuntimeConfig {
	const backend = settings.get("memory.backend") as string;
	return {
		enabled: backend === "musemem" || backend === "local",
		globalScope: settings.getSettingValue("musemem.globalScope") !== false,
		maxRolloutsPerStartup: settings.get("memories.maxRolloutsPerStartup") ?? DEFAULTS.maxRolloutsPerStartup,
		maxRolloutAgeDays: settings.get("memories.maxRolloutAgeDays") ?? DEFAULTS.maxRolloutAgeDays,
		minRolloutIdleHours: settings.get("memories.minRolloutIdleHours") ?? DEFAULTS.minRolloutIdleHours,
		threadScanLimit: settings.get("memories.threadScanLimit") ?? DEFAULTS.threadScanLimit,
		maxRawMemoriesForGlobal: settings.get("memories.maxRawMemoriesForGlobal") ?? DEFAULTS.maxRawMemoriesForGlobal,
		stage1Concurrency: settings.get("memories.stage1Concurrency") ?? DEFAULTS.stage1Concurrency,
		stage1LeaseSeconds: settings.get("memories.stage1LeaseSeconds") ?? DEFAULTS.stage1LeaseSeconds,
		stage1RetryDelaySeconds: settings.get("memories.stage1RetryDelaySeconds") ?? DEFAULTS.stage1RetryDelaySeconds,
		phase2LeaseSeconds: settings.get("memories.phase2LeaseSeconds") ?? DEFAULTS.phase2LeaseSeconds,
		phase2RetryDelaySeconds: settings.get("memories.phase2RetryDelaySeconds") ?? DEFAULTS.phase2RetryDelaySeconds,
		phase2HeartbeatSeconds: settings.get("memories.phase2HeartbeatSeconds") ?? DEFAULTS.phase2HeartbeatSeconds,
		rolloutPayloadPercent: settings.get("memories.rolloutPayloadPercent") ?? DEFAULTS.rolloutPayloadPercent,
		phase1InputTokenLimit: settings.get("memories.phase1InputTokenLimit") ?? DEFAULTS.phase1InputTokenLimit,
		fallbackTokenLimit: settings.get("memories.fallbackTokenLimit") ?? DEFAULTS.fallbackTokenLimit,
		summaryInjectionTokenLimit:
			settings.get("memories.summaryInjectionTokenLimit") ?? DEFAULTS.summaryInjectionTokenLimit,
	};
}

export function getMemoryRoot(agentDir: string, cwd: string): string {
	return path.join(getMemoriesDir(agentDir), encodeProjectPath(cwd));
}

/**
 * Cross-project lesson root under the agent memories directory.
 *
 * `_global` cannot collide with the `--<encoded-cwd>--` project directories and
 * never takes part in the per-project consolidation that writes
 * `memory_summary.md`; only explicit `scope: "global"` lessons land here.
 */
export const GLOBAL_MEMORY_SCOPE_DIR = "_global";

export function getGlobalMemoryRoot(agentDir: string): string {
	return path.join(getMemoriesDir(agentDir), GLOBAL_MEMORY_SCOPE_DIR);
}

/**
 * Filename of the captured-lessons file under a project's memory root.
 *
 * Written by the `learn` tool via {@link saveLearnedLesson} and read back by
 * {@link buildMemoryToolDeveloperInstructions}. Deliberately distinct from the
 * consolidation artifacts (`MEMORY.md`, `memory_summary.md`, `skills/`) so a
 * consolidation pass never clobbers manually captured lessons.
 */
const LEARNED_LESSONS_FILE = "learned.md";
/** Imported profile/preferences from other AI assistants (`_global/imported.md`). */
export const IMPORTED_MEMORIES_FILE = "imported.md";

/**
 * A conversation's own notes: `<memoryRoot>/threads/<sessionFile>.md`.
 *
 * A bot used for many separate matters keeps each matter's facts inside that
 * conversation, so a client's terms do not load into every other client's
 * turns. Kept apart from `memory_summary.md` and `learned.md` because those are
 * read by every conversation and regenerated by consolidation; a thread note
 * belongs to exactly one conversation and is never rewritten by a pass.
 */
const THREADS_DIR = "threads";

/**
 * Topic files: `<memoryRoot>/memory/<topic>.md` — detail that should stay
 * findable without loading into every prompt. `learned.md` is the resident
 * set (injected every session); topics are recall-only (keyword-matched
 * per turn, never resident), which is what keeps the resident set small
 * enough to stay useful as a bot's memory grows. Cap overflow from the
 * resident file demotes here (`earlier`) instead of vanishing to the
 * archive; expiry still retires to `archive.md`.
 */
const TOPICS_DIR = "memory";
const MAX_TOPIC_FILES = 40;
const TOPIC_READ_MAX_BYTES = 256 * 1024;

/** Validate a topic name into its file name, or null when unusable. */
export function topicFileName(topic: string): string | null {
	const t = topic.trim().toLowerCase();
	return /^[a-z0-9][a-z0-9-_]{0,39}$/.test(t) ? `${t}.md` : null;
}

/** The thread-note path for a session, or null when the session has no file. */
export function threadNotePath(agentDir: string, memoryDirectory: string, sessionFile: string): string {
	return path.join(getMemoryRoot(agentDir, memoryDirectory), THREADS_DIR, `${encodeProjectPath(sessionFile)}.md`);
}

/** First N lines or M bytes, whichever cuts first — the load budget for one note. */
const THREAD_NOTE_MAX_LINES = 100;
const THREAD_NOTE_MAX_BYTES = 12 * 1024;

/**
 * The first slice of a conversation's notes, for the prompt.
 *
 * Bounded by lines AND bytes because a single pasted transcript can be one
 * enormous line: a line-only cap would load megabytes, and a byte-only cap
 * would cut mid-entry on a note made of many short ones.
 */
export function clipThreadNote(text: string): string {
	const byLines = text.split(/\r?\n/).slice(0, THREAD_NOTE_MAX_LINES).join("\n");
	return byLines.length > THREAD_NOTE_MAX_BYTES ? byLines.slice(0, THREAD_NOTE_MAX_BYTES) : byLines;
}

async function readThreadNote(file: string | null): Promise<string> {
	if (!file) return "";
	try {
		const text = await Bun.file(file).text();
		return clipThreadNote(text).trim();
	} catch {
		// A conversation without notes is the normal case, not a failure.
		return "";
	}
}

/**
 * Add one note to the open conversation's own file.
 *
 * Written through the same line-list writer the lessons file uses, so a
 * hand-edited note keeps its prose and the bullet cap still bounds growth.
 * Deliberately NOT part of consolidation: a thread note is the record of one
 * matter, and a pass that rewrote it would be inventing facts about a client
 * from another client's history.
 */
export async function appendThreadNote(
	agentDir: string,
	memoryDirectory: string,
	sessionFile: string,
	input: { content: string; context?: string },
): Promise<{ stored: number; message: string }> {
	const content = normalizeLearnedText(input.content, MAX_LEARNED_CONTENT_CHARS);
	if (!content) return { stored: 0, message: "Empty note; nothing stored." };
	const contextual = input.context ? normalizeLearnedText(input.context, MAX_LEARNED_CONTEXT_CHARS) : "";
	const line = contextual ? `- ${content} _(context: ${contextual})_` : `- ${content}`;
	const file = threadNotePath(agentDir, memoryDirectory, sessionFile);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await appendLearnedLine(file, line);
	return { stored: 1, message: "Saved to this conversation's notes." };
}
/** Newest-first cap on retained lessons, bounding file growth by entry count. */
const MAX_LEARNED_LESSONS = 100;
/** Evicted lessons move here instead of vanishing; never injected. */
const ARCHIVE_FILE = "archive.md";
/** Per-field char caps so a single huge capture can't bloat learned.md. */
const MAX_LEARNED_CONTENT_CHARS = 2000;
const MAX_LEARNED_CONTEXT_CHARS = 400;

/**
 * Strip prompt-injection vectors from a single line of lesson text: control/
 * format chars, angle brackets (`</skills>`), backticks, and `~~~` fences, then
 * collapse whitespace. Applied on BOTH write and read (the block renders
 * unescaped into the system prompt), mirroring managed-skill descriptions.
 */
function neutralizeInjection(text: string): string {
	return text
		.replace(/[\p{Cc}\p{Cf}]/gu, " ")
		.replace(/[<>`]/g, "")
		.replace(/~{2,}/g, "~")
		.replace(/\s+/g, " ")
		.trim();
}

/** Slice to `maxChars`, dropping a trailing unpaired high surrogate. */
function boundChars(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const sliced = text.slice(0, maxChars);
	return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}

/**
 * Normalize one lesson field for storage: neutralize injection delimiters
 * FIRST, then redact secrets (so delimiter stripping can't reassemble a token
 * the redactor would have caught), then bound the length.
 */
export function normalizeLearnedText(text: string, maxChars: number): string {
	return boundChars(redactSecrets(neutralizeInjection(text)).trim(), maxChars);
}

/** Per-path write chains serializing `learned.md` read-modify-write. */
const learnedWriteChains = new Map<string, Promise<unknown>>();

/** Append one lesson line under the per-file write chain (shared by the
 *  resident file and topic files so parallel saves never lose a row). */
async function appendLessonLineChained(
	filePath: string,
	line: string,
	dedupeKey?: (line: string) => string,
): Promise<void> {
	const run = (learnedWriteChains.get(filePath) ?? Promise.resolve()).then(() =>
		appendLearnedLine(filePath, line, dedupeKey),
	);
	const guarded = run.catch(() => {});
	learnedWriteChains.set(filePath, guarded);
	try {
		await run;
	} finally {
		// Drop the entry once this write is the chain tail, so the map does not
		// retain one promise per distinct memory root for the process lifetime.
		if (learnedWriteChains.get(filePath) === guarded) learnedWriteChains.delete(filePath);
	}
}

/**
 * Append lines to a topic file under the same root (dedupe by exact line),
 * creating `memory/` on first use. Callers write the topic before dropping
 * resident lines so a failed demotion cannot lose the lesson.
 */
async function moveLinesToTopic(fromFilePath: string, topic: string, linesToMove: readonly string[]): Promise<void> {
	if (linesToMove.length === 0) return;
	const dir = path.join(path.dirname(fromFilePath), TOPICS_DIR);
	const target = path.join(dir, `${topic}.md`);
	try {
		await fs.mkdir(dir, { recursive: true });
		let existing = "";
		try {
			existing = await Bun.file(target).text();
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}
		const present = new Set(existing.split("\n").map(l => l.trim()));
		const fresh = linesToMove.filter(l => !present.has(l.trim()));
		if (fresh.length === 0) return;
		const body = existing.replace(/\n+$/, "");
		await writeMemoryFile(target, `${body ? `${body}\n` : ""}${fresh.join("\n")}\n`);
	} catch (error) {
		logger.warn("Memory topic demotion failed", {
			from: fromFilePath,
			topic,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
}

/**
 * Append one lesson to the project's `learned.md` (newest-first, deduped,
 * capped, secret-redacted, injection-neutralized). The file backs the `learn`
 * tool when `memory.backend` is `local`.
 */
export async function saveLearnedLesson(
	agentDir: string,
	cwd: string,
	input: MemoryBackendSaveInput,
): Promise<MemoryBackendSaveResult> {
	const content = normalizeLearnedText(input.content, MAX_LEARNED_CONTENT_CHARS);
	if (!content) {
		return { backend: "musemem", stored: 0, message: "Empty lesson; nothing stored." };
	}
	const context = input.context ? normalizeLearnedText(input.context, MAX_LEARNED_CONTEXT_CHARS) : "";
	const global = input.scope === "global";
	const bot = input.scope === "bot";
	const line = context ? `- ${content} _(context: ${context})_` : `- ${content}`;
	const project = path.basename(cwd) || cwd;
	const storedLine = global ? `${line} _(from ${project}, ${new Date().toISOString().slice(0, 10)})_` : line;
	const filePath = path.join(
		global ? getGlobalMemoryRoot(agentDir) : getMemoryRoot(agentDir, cwd),
		LEARNED_LESSONS_FILE,
	);

	// Serialize the read-modify-write per file: parallel `learn` calls (sibling
	// subagents, or two shared tool calls in one turn) share the project memory
	// root, so an unguarded RMW would let the last writer drop the other's lesson.
	await appendLessonLineChained(filePath, storedLine, global ? stripLessonProvenance : undefined);
	return {
		backend: "musemem",
		stored: 1,
		message: global
			? `Lesson saved to _global/${LEARNED_LESSONS_FILE}.`
			: bot
				? `Lesson saved to this bot's memory (${LEARNED_LESSONS_FILE}).`
				: `Lesson saved to ${LEARNED_LESSONS_FILE}.`,
	};
}

/**
 * Append one lesson to a topic file (`memory/<topic>.md`) instead of the
 * resident `learned.md`: same normalization, dedupe and cap discipline;
 * topic overflow retires to the topic folder's own `archive.md`. Topics are
 * recall-only — they never load into the resident prompt snapshot.
 */
export async function saveTopicLesson(
	agentDir: string,
	cwd: string,
	topic: string,
	input: MemoryBackendSaveInput,
): Promise<MemoryBackendSaveResult> {
	const fileName = topicFileName(topic);
	if (!fileName) {
		return {
			backend: "musemem",
			stored: 0,
			message: `Invalid topic "${topic}": use 1-40 lowercase letters, digits, dashes or underscores, starting with a letter or digit.`,
		};
	}
	const content = normalizeLearnedText(input.content, MAX_LEARNED_CONTENT_CHARS);
	if (!content) {
		return { backend: "musemem", stored: 0, message: "Empty lesson; nothing stored." };
	}
	const context = input.context ? normalizeLearnedText(input.context, MAX_LEARNED_CONTEXT_CHARS) : "";
	const line = context ? `- ${content} _(context: ${context})_` : `- ${content}`;
	const filePath = path.join(getMemoryRoot(agentDir, cwd), TOPICS_DIR, fileName);
	await appendLessonLineChained(filePath, line);
	return { backend: "musemem", stored: 1, message: `Lesson saved to memory/${fileName}.` };
}

/** Drop the source annotation so the same fact learned again replaces the row. */
function stripLessonProvenance(line: string): string {
	return line.replace(/\s*_\(from [^)]*\)_\s*$/, "");
}

/**
 * Replace one file in the memory root, atomically.
 *
 * Memory files are the agent's only record of what it learned, and they are
 * rewritten in place. `Bun.write` truncates first, so a crash in that window
 * leaves an empty or half-written `learned.md` — data loss with nothing to
 * recover from, since no other copy exists. `writeFileAtomic` writes a sibling
 * temp file and renames over the target, which is atomic on every platform this
 * ships on.
 *
 * Memory files are per-user data, so a new one is created owner-only.
 */
function writeMemoryFile(target: string, content: string): Promise<void> {
	return writeFileAtomic(target, content, { private: true });
}

async function appendLearnedLine(filePath: string, line: string, dedupeKey?: (line: string) => string): Promise<void> {
	let existing = "";
	try {
		existing = await Bun.file(filePath).text();
	} catch (err) {
		if (!isEnoent(err)) throw err;
	}
	// Treat the file as an ordered line list so headings, prose, and blank
	// lines keep their positions relative to the bullets they scope. Managed
	// operations touch only bullet lines: dedupe removes an existing copy of
	// the incoming lesson in place, the new lesson enters at the head of the
	// first bullet run (newest-first, matching the read path and cap docs),
	// and the cap drops the oldest (bottom-most) bullets. Hand-edited content
	// outside the list region survives every write byte-for-byte.
	const lines = existing.split("\n");
	// A well-formed file ends with "\n"; drop the terminal split artifact so
	// repeated saves stay idempotent instead of growing a blank line each time.
	if (lines.at(-1) === "") lines.pop();
	const isLesson = (l: string) => l.trimStart().startsWith("- ");
	const key = dedupeKey ?? ((l: string) => l);
	const incoming = key(line);
	const out = lines.filter(l => !(isLesson(l) && key(l.trim()) === incoming));
	const firstBullet = out.findIndex(isLesson);
	if (firstBullet === -1) out.push(line);
	else out.splice(firstBullet, 0, line);
	let lessonCount = 0;
	for (const l of out) if (isLesson(l)) lessonCount++;
	// Over the cap, the oldest lessons MOVE to `archive.md` rather than being
	// dropped: a lesson that is still true should stay findable even after it
	// stops loading every turn, and the archive is never injected.
	const evicted: string[] = [];
	for (let i = out.length - 1; i >= 0 && lessonCount > MAX_LEARNED_LESSONS; i--) {
		if (isLesson(out[i])) {
			evicted.unshift(out[i]);
			out.splice(i, 1);
			lessonCount--;
		}
	}
	// The memory root may not exist on the first-ever write (fresh agent dir);
	// the atomic write itself does not create parent directories.
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	if (evicted.length > 0 && path.basename(filePath) === LEARNED_LESSONS_FILE) {
		await moveLinesToTopic(filePath, "earlier", evicted);
	}
	await writeMemoryFile(filePath, `${out.join("\n")}\n`);
	// Record the change AFTER the file is safely written, never before: a journal
	// row that claims a change the disk never got would make history lie, and the
	// journal's whole purpose is to be the authority on what happened.
	const memoryRoot = path.dirname(filePath);
	const replaced = lines.filter(l => isLesson(l) && key(l.trim()) === incoming);
	try {
		await appendJournalRow(
			memoryRoot,
			journalRow({
				op: replaced.length > 0 ? "remove" : "add",
				file: path.basename(filePath),
				...(replaced[0] !== undefined ? { before: replaced[0] } : {}),
				after: line,
			}),
		);
	} catch {
		// History is a convenience; the lesson is already stored. Failing the
		// store now would report success as failure and lose the new lesson on
		// the retry path.
	}
	if (evicted.length > 0 && path.basename(filePath) !== LEARNED_LESSONS_FILE) {
		await archiveLessons(filePath, evicted);
	}
}

/**
 * Move evicted lessons into the sibling `archive.md`.
 *
 * Written under the same directory as the lessons file so one memory root's
 * history stays together. Best-effort: a failed archive must not undo a write
 * that already succeeded, or the caller would lose the NEW lesson instead.
 */
async function archiveLessons(filePath: string, evicted: readonly string[]): Promise<void> {
	const archive = path.join(path.dirname(filePath), ARCHIVE_FILE);
	try {
		let existing = "";
		try {
			existing = await Bun.file(archive).text();
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}
		const body = existing.replace(/\n+$/, "");
		const stamp = new Date().toISOString().slice(0, 10);
		const moved = evicted.map(line => `${line.trimEnd()} _(archived ${stamp})_`);
		await writeMemoryFile(archive, `${body ? `${body}\n` : ""}${moved.join("\n")}\n`);
	} catch {
		// The lesson is already out of the live file; failing loudly here would
		// report a successful store as failed.
	}
}

/**
 * Read `learned.md`, neutralizing each line on read too — a hand-edited or
 * pre-existing file bypasses write-time normalization and the block renders
 * unescaped into the system prompt. Returns "" when absent/unreadable.
 */
export async function readLearnedLessons(memoryRoot: string): Promise<string> {
	let raw = "";
	try {
		raw = (await Bun.file(path.join(memoryRoot, LEARNED_LESSONS_FILE)).text()).trim();
	} catch {
		return "";
	}
	if (!raw) return "";
	// Neutralize delimiters THEN redact per line — mirrors the write path so a
	// hand-edited line cannot reassemble a token after delimiter stripping.
	return raw
		.split("\n")
		.map(line => redactSecrets(neutralizeInjection(line)))
		.join("\n");
}

/**
 * Read the imported external-assistant memories (`_global/imported.md`) as
 * one neutralized/redacted bullet per line. Headings carry source/date for
 * humans; the prompt sees only the facts, sanitized exactly like learned.md.
 */
export async function readImportedMemoryLessons(agentDir: string): Promise<string> {
	let raw = "";
	try {
		raw = await Bun.file(path.join(getGlobalMemoryRoot(agentDir), IMPORTED_MEMORIES_FILE)).text();
	} catch {
		return "";
	}
	if (!raw) return "";
	const lines = raw
		.split(/\r?\n/)
		.filter(line => line.trimStart().startsWith("- "))
		.map(line => redactSecrets(neutralizeInjection(line.trim())));
	return lines.join("\n");
}

/**
 * Bullet lines from every topic file (`memory/<topic>.md`, archive excluded),
 * neutralized and redacted like the resident file. Topics are recall-only:
 * the per-turn keyword recall searches them alongside `learned.md`, but the
 * resident snapshot never includes them.
 */
export async function readTopicLessons(memoryRoot: string): Promise<string> {
	const dir = path.join(memoryRoot, TOPICS_DIR);
	let names: string[];
	try {
		names = (await fs.readdir(dir)).filter(n => n.endsWith(".md") && n !== "archive.md").sort();
	} catch {
		return "";
	}
	const lines: string[] = [];
	for (const name of names.slice(0, MAX_TOPIC_FILES)) {
		try {
			const filePath = path.join(dir, name);
			const stat = await fs.stat(filePath);
			if (!stat.isFile() || stat.size > TOPIC_READ_MAX_BYTES) continue;
			const raw = await Bun.file(filePath).text();
			for (const line of raw.split("\n")) {
				if (line.trim().startsWith("- ")) lines.push(redactSecrets(neutralizeInjection(line)));
			}
		} catch {
			// One unreadable topic must not sink the recall.
		}
	}
	return lines.join("\n");
}

function encodeProjectPath(cwd: string): string {
	return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

function unixNow(): number {
	return Math.floor(Date.now() / 1000);
}

async function runWithConcurrency<T>(
	items: T[],
	concurrency: number,
	worker: (item: T) => Promise<void>,
): Promise<void> {
	const queue = [...items];
	const workers = new Array(Math.max(1, concurrency)).fill(0).map(async () => {
		while (queue.length > 0) {
			const item = queue.shift();
			if (!item) return;
			await worker(item);
		}
	});
	await Promise.all(workers);
}

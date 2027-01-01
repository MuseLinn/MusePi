/**
 * Memory backend abstraction.
 *
 * Backends are mutually exclusive — `await resolveMemoryBackend(settings)` returns
 * exactly one. Implementations MUST be self-contained: they own the per-session
 * state they create in `start()` and tear it down on `clear()`.
 */

import type { AgentMessage } from "@musepi/pi-agent-core";
import type { ModelRegistry } from "../config/model-registry";
import type { Settings } from "../config/settings";
import type { HindsightSessionState } from "../hindsight/state";
import type { MnemopiSessionState } from "../mnemopi/state";
import type { AgentSession } from "../session/agent-session";

/**
 * Built-in backend ids. A plugin may contribute another id through
 * `registerMemoryBackendProvider`; the open arm keeps the built-ins discoverable
 * in completion while allowing a provider-owned id through the same type.
 * `local` is the former id of `musemem`; settings migrate it on load.
 */
export type MemoryBackendId = "off" | "musemem" | "hindsight" | "mnemopi" | "sharpshooter" | (string & {});

/** Whether a backend id selects the MuseMem summary backend (including its former `local` id). */
export function isMusememBackendId(id: MemoryBackendId | undefined): boolean {
	return id === "musemem" || id === "local";
}

/** Whether the backend keeps a lesson store the `learn` tool can write to. */
export function supportsLearnTool(id: MemoryBackendId | undefined): boolean {
	return id === "hindsight" || id === "mnemopi" || isMusememBackendId(id);
}

/** Outcome of the last model-backed lesson review for one memory root. */
export interface MemoryReviewStatus {
	/** Last successful review time (ms epoch), or null when none succeeded. */
	reviewedAt: number | null;
	/** Last trigger that evaluated the change gate (ms epoch), or null. */
	lastAttemptAt: number | null;
	result: "ok" | "skipped-unchanged" | "timeout" | "error" | null;
	/** Why the last attempt failed or was abandoned, when it was not successful. */
	error?: string;
	/** Earliest next retry after a failure (ms epoch). */
	retryAt?: number;
}

export interface MemoryBackendStatus {
	backend: MemoryBackendId;
	active: boolean;
	writable: boolean;
	searchable: boolean;
	scope?: string;
	retainBank?: string;
	recallBanks?: string[];
	workingCount?: number;
	episodicCount?: number;
	tripleCount?: number;
	lastMemory?: string;
	lastRecall?: boolean;
	database?: string;
	/** MuseMem: lesson counts and summary size, so a host can render a compact
	 *  localized summary instead of parsing the free-form message. */
	projectLessons?: number;
	globalLessons?: number;
	summaryBytes?: number;
	globalScope?: boolean;
	/** MuseMem: the last model-backed lesson review for this root, when one has
	 *  been attempted or recorded. `result` is null before the first attempt. */
	lastReview?: MemoryReviewStatus;
	message?: string;
	error?: string;
	/** Which optional maintenance hooks this backend implements, so a host can
	 *  hide an action instead of offering one that only reports "unavailable". */
	capabilities?: {
		stats?: boolean;
		diagnose?: boolean;
		queue?: boolean;
		clearGlobal?: boolean;
		/** The memory dialog can list and edit individual saved facts. */
		entries?: boolean;
		/** The settings page can import memories from another AI assistant
		 *  (`memory.importMemories`; file-backed MuseMem only). */
		import?: boolean;
	};
}

export interface MemoryBackendSearchOptions {
	limit?: number;
	/** Best-effort abort signal. Backends may only observe it before/after an underlying recall call. */
	signal?: AbortSignal;
}

export interface MemoryBackendSearchItem {
	id?: string;
	content: string;
	source?: string;
	timestamp?: string;
	score?: number;
}

export interface MemoryBackendSearchResult {
	backend: MemoryBackendId;
	query: string;
	count: number;
	items: MemoryBackendSearchItem[];
	message?: string;
}

export interface MemoryBackendSaveInput {
	content: string;
	context?: string;
	source?: string;
	importance?: number;
	/**
	 * Where the item is stored. Backends without a cross-project destination
	 * ignore the field; the `learn` tool only offers `global` when
	 * {@link isGlobalMemoryScopeAvailable} agrees.
	 *
	 * `thread` keeps the item in the OPEN conversation's own notes — the facts
	 * of one matter, invisible to every other conversation. A bot serving many
	 * clients needs the distinction: "this client prefers invoices in EUR" is
	 * useless, and wrong, inside another client's turn.
	 *
	 * `bot` is the identity scope: the lesson belongs to THIS bot (its
	 *  `_owners/bot:<id>` store) and follows it across folders and
	 *  conversations. Only a session that carries a bot memory scope may
	 *  save there; backends store it through the same identity directory
	 *  their project path already resolves to, so the difference is the
	 *  explicit destination (and its reporting), not a second store.
	 */
	scope?: "project" | "thread" | "global" | "bot";
	/**
	 * Topic file inside the memory root (`memory/<topic>.md`): detail that
	 * stays recall-searchable without loading into every prompt. MuseMem
	 * only; other backends refuse it (the learn tool guards up front).
	 */
	topic?: string;
}

export interface MemoryBackendSaveResult {
	backend: MemoryBackendId;
	stored: number;
	ids?: string[];
	queued?: boolean;
	message?: string;
}

export interface MemoryBackendOperationContext {
	agentDir: string;
	cwd: string;
	/** Effective settings for host-owned calls (for example the settings page
	 *  reading `memory.status` outside any session). */
	settings?: Settings;
	session?: AgentSession;
}

export interface MemoryRuntimeContext {
	/** Active backend id without the full status payload. */
	backend(): Promise<MemoryBackendId>;
	status(): Promise<MemoryBackendStatus>;
	search(query: string, options?: MemoryBackendSearchOptions): Promise<MemoryBackendSearchResult>;
	save(input: string | MemoryBackendSaveInput): Promise<MemoryBackendSaveResult>;
	/** Wipe the active backend's persisted data (`/memory clear`). */
	clear(): Promise<void>;
	/** Force consolidation/retention (`/memory enqueue`). */
	enqueue(): Promise<void>;
	/** Current prompt-injection payload (`/memory view`). */
	view(): Promise<string | undefined>;
	/** Backend statistics and diagnostics. */
	stats(): Promise<string | undefined>;
	diagnose(): Promise<string | undefined>;
}

export interface MemoryBackendStartOptions {
	session: AgentSession;
	settings: Settings;
	modelRegistry: ModelRegistry;
	agentDir: string;
	taskDepth: number;
	parentHindsightSessionState?: HindsightSessionState;
	parentMnemopiSessionState?: MnemopiSessionState;
	/**
	 * The directory this session's memory belongs to.
	 *
	 * A project session's memory is about its folder, so this is the working
	 * directory. A bot or a room is an identity, so this is a stable virtual
	 * path for that identity instead — see `memoryDirectory.ts` for why every
	 * backend derives its store from this one value.
	 */
	memoryDirectory?: string;
}

/** A successful recall, including an empty result, staged until user-turn delivery. */
export interface MemoryPromptPreparation {
	context?: string;
	/**
	 * When true, `context` is delivered for this turn only (as a hidden turn
	 * notice) instead of being promoted into the session's stable base system
	 * prompt. Keeps provider prompt caches stable for per-turn recall backends
	 * like MuseMem.
	 */
	ephemeral?: boolean;
	/**
	 * Model-facing note delivered with this turn's user message, e.g. what changed in the
	 * memories a reused recall holds. Persisted in the transcript as a hidden custom message
	 * whose `details` carry the backend's bookkeeping, so both land only once delivered.
	 */
	notice?: { content: string; details: unknown };
	/** Commit synchronously after delivery validation; false rejects lost ownership without state writes. */
	commit(): boolean;
}

/**
 * One saved fact, as the memory dialog shows it.
 *
 * The dialog lists these one per row so a person can point at a single thing and
 * say "that one is wrong". That is why the entry carries its own stable `id` and
 * why it is not simply a line of `learned.md`: the backend owns how a fact is
 * stored, and a UI that parsed the file would break the moment the format moved.
 */
export interface MemoryEntry {
	/** Stable within one list call; what `editEntry` takes. Opaque to the UI. */
	id: string;
	/** The fact itself, one sentence, as it will be injected. */
	text: string;
	/** Where it lives: this project, this conversation, every project, the
	 *  owning bot (`bot`), or the owning group (`group`). */
	scope: "project" | "thread" | "global" | "bot" | "group";
	/** The file (or topic) it came from, for a hint under the row. */
	source?: string;
	/** ISO date the entry was added, when the store records one. */
	added?: string;
	/** Pinned facts list first and survive tidy eviction (#W360 item 2, DS
	 *  `isPinned` parity). Absent/false = ordinary. */
	pinned?: boolean;
}

/** What the memory dialog can do to one entry. */
export type MemoryEntryEdit =
	/** Replace the text, keeping the entry's place and identity. */
	| { op: "update"; id: string; text: string }
	/** Delete it. */
	| { op: "forget"; id: string }
	/** Pin it: lists first, never evicted by tidy. */
	| { op: "pin"; id: string }
	/** Remove the pin, keeping the fact. */
	| { op: "unpin"; id: string };

export interface MemoryEntryEditResult {
	ok: boolean;
	/** Why it failed, when it did. */
	error?: string;
}

/** What a host may offer for this backend, derived from the hooks it actually implements. */
export function memoryBackendCapabilities(
	backend: Pick<MemoryBackend, "stats" | "diagnose" | "queuePreview" | "clearGlobal" | "listEntries" | "editEntry">,
): NonNullable<MemoryBackendStatus["capabilities"]> {
	return {
		stats: typeof backend.stats === "function",
		diagnose: typeof backend.diagnose === "function",
		queue: typeof backend.queuePreview === "function",
		clearGlobal: typeof backend.clearGlobal === "function",
		// A browsable list is what the memory dialog needs to show one saved fact
		// per row and let a person remove or correct one. Without both hooks the
		// dialog can only show the summary, which is derived text.
		entries: typeof backend.listEntries === "function" && typeof backend.editEntry === "function",
	};
}

export interface MemoryBackend {
	readonly id: MemoryBackendId;

	/**
	 * Wire any background work or session subscriptions for this backend.
	 *
	 * Called once per agent session at startup. Implementations MUST be
	 * non-throwing: failures should be logged and swallowed so a misconfigured
	 * memory backend cannot break the agent loop.
	 */
	start(options: MemoryBackendStartOptions): void | Promise<void>;

	/**
	 * Markdown injected as the system-prompt append section.
	 * Returned on every prompt rebuild via `refreshBaseSystemPrompt()`.
	 */
	buildDeveloperInstructions(
		agentDir: string,
		cwd: string,
		settings: Settings,
		session?: AgentSession,
	): Promise<string | undefined>;

	/** Wipe all persisted state for this backend (slash `/memory clear`). */
	clear(agentDir: string, cwd: string, session?: AgentSession): Promise<void>;

	/** Wipe the cross-project store only (slash `/memory clear global`), when the backend has one. */
	clearGlobal?(agentDir: string, session?: AgentSession): Promise<void>;

	/** Force consolidation/retain to happen now (slash `/memory enqueue`). */
	enqueue(agentDir: string, cwd: string, session?: AgentSession): Promise<void>;

	/** Structured state for UI, slash commands, and extensions. */
	status?(context: MemoryBackendOperationContext): Promise<MemoryBackendStatus>;

	/** Explicit user-facing semantic/lexical search. */
	search?(
		context: MemoryBackendOperationContext,
		query: string,
		options?: MemoryBackendSearchOptions,
	): Promise<MemoryBackendSearchResult>;

	/** Explicit user-facing save operation. */
	save?(context: MemoryBackendOperationContext, input: MemoryBackendSaveInput): Promise<MemoryBackendSaveResult>;

	/**
	 * List the saved facts this backend holds, for the memory dialog.
	 *
	 * One entry per row a person can act on. `thread` scope is this
	 * conversation's own notes, so a caller passes the session whose notes it
	 * means. Backends with an opaque store omit this and the dialog falls back to
	 * the summary alone.
	 */
	listEntries?(context: MemoryBackendOperationContext): Promise<MemoryEntry[]>;

	/**
	 * Change or remove one saved fact.
	 *
	 * The `id` is the one `listEntries` returned. Implementations must reject an
	 * unknown id rather than guessing: "forget the entry I meant" is not a safe
	 * guess, and the dialog reloads the list straight after, so a silent no-op
	 * would look like the change was applied.
	 */
	editEntry?(context: MemoryBackendOperationContext, edit: MemoryEntryEdit): Promise<MemoryEntryEditResult>;

	/** Render backend-specific memory statistics as markdown (`/memory stats`). */
	stats?(agentDir: string, cwd: string, session?: AgentSession): Promise<string | undefined>;

	/** Render backend-specific memory diagnostics as markdown (`/memory diagnose`). */
	diagnose?(agentDir: string, cwd: string, session?: AgentSession): Promise<string | undefined>;
	/**
	 * Directory holding this workspace's browsable memory files, when the
	 * backend keeps memory as a file tree. The settings browser lists this
	 * directory's siblings and reads its `.md` files; absent means the backend
	 * has no browsable workspace (remote or opaque stores) and the
	 * `memory.workspace*` routes report that instead of reading local files
	 * that do not belong to the active backend.
	 */
	workspaceDir?(agentDir: string, cwd: string): string | undefined;
	/** Render pending deltas awaiting consolidation (`/memory queue`). */
	queuePreview?(context: MemoryBackendOperationContext): Promise<string | undefined>;
	/**
	 * Apply live edits to this backend's own `<id>.*` settings in a running
	 * top-level session. When omitted, the session re-applies the whole backend.
	 */
	applySettings?(session: AgentSession, changed: readonly string[]): Promise<void>;
	/**
	 * Optional hook to inject a backend-specific block into the current turn's
	 * system prompt before the agent starts generating.
	 *
	 * This is the only place a backend can affect the very first answer of a
	 * fresh session. The returned text is appended to the already-built base
	 * system prompt for this turn only; callers may separately cache it and
	 * surface it through `buildDeveloperInstructions()` on later rebuilds.
	 */
	beforeAgentStartPrompt?(
		session: AgentSession,
		promptText: string,
		signal?: AbortSignal,
	): Promise<MemoryPromptPreparation | undefined>;

	/**
	 * Optional hook to splice extra context into a compaction summarization.
	 *
	 * Called from the compaction call site before the LLM summary is requested.
	 * Returning a string appends one entry to the compaction's `extraContext`
	 * list (which becomes part of the summarization prompt). Return `undefined`
	 * to inject nothing — the local backend takes this branch because its
	 * summary is already part of the system prompt.
	 */
	preCompactionContext?(
		messages: AgentMessage[],
		settings: Settings,
		session?: AgentSession,
		signal?: AbortSignal,
	): Promise<string | undefined>;
}

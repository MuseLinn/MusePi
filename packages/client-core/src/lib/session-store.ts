/**
 * GUI session store — subscribes to one daemon session and applies the
 * stream to a shared MaterializedView (from @musepi/sdk) plus the
 * streaming/active-tool state the transcript needs on top of the snapshot.
 *
 * The daemon sends `{ kind, seq, payload }` envelopes after session.subscribe
 * / session.resume. Entry-bearing payloads project straight into the view;
 * tool_execution_* events drive `activeTools`; message updates keep a
 * streaming "ghost" message until the matching entry lands in the view.
 */

import type { StreamEvent } from "@musepi/client-core";
import {
	dismissActionToastSource,
	dismissSessionCompletionToast,
	pushActionToast,
} from "@musepi/client-core/src/lib/action-toast";
import type { ApprovalRequest } from "@musepi/client-core/src/lib/approval-request";
import { dispatchPetActivity } from "@musepi/client-core/src/lib/companion-events";
import {
	findNotificationHistoryBySource,
	nextNotificationHistoryId,
	recordNotificationHistory,
	removeNotificationHistoryBySource,
} from "@musepi/client-core/src/lib/notification-history";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import {
	type AgentEvent,
	type AgentProgress,
	type AgentSnapshot,
	type MessageDisplayContext,
	roundDurationRecord,
	type SessionEntry,
	type SessionState,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
} from "@musepi/pi-wire";
import { MaterializedView } from "@musepi/sdk";
import { type FetchHistoryPage, loadAlignedHistoryBatch } from "./history-batch";
import {
	dispatchNotification,
	documentUnfocused,
	type FocusReport,
	type NotifyContext,
	renderNotification,
} from "./notify";
import { sessionNoticeForEvent } from "./session-notice";

/** Pet bubble kinds (伙伴): one per notification event, mapped 1:1 by the
 *  main-window bridge to the floating pet window. */
export type CompanionBubbleKind = "completed" | "subtask" | "error" | "question";

/**
 * Coalescing window for streaming renders (ms).
 *
 * A live turn pushed one `message_update` per token and the store rendered once
 * per animation frame (~16 ms ≈ 60 snapshots/s) — and every emit re-rendered
 * the whole shell (transcript, header, status orb). The reference client
 * measured 33 ms against this interval and found it cost ~6% more CPU with no
 * visible difference; 100 ms is still far inside what the eye resolves as
 * "live" and cuts the render rate by ~6×. The first event of a burst still
 * flushes on the next microtask, so latency — the thing a user actually feels
 * on the first token — is unchanged.
 */
const FLUSH_COALESCE_MS = 100;

/** Stores that still owe a render. Test-support seam only: lets a suite await
 *  the coalescing window instead of sleeping a fixed duration. */
const flushPendingStores = new Set<GuiSessionStore>();

/** Whether any store still owes a render (test-support seam). */
export function hasPendingSessionFlush(): boolean {
	return flushPendingStores.size > 0;
}

/** Broadcast a pet bubble (window event — app.tsx forwards it to the pet
 *  window over Electron IPC; plain browsers ignore it). `requestId` rides
 *  along for question bubbles so the pet panel can answer approvals. */
export function dispatchCompanionActivity(
	kind: CompanionBubbleKind,
	text: string,
	requestId?: string,
	sessionId?: string,
): void {
	if (typeof window === "undefined") return;
	dispatchPetActivity({ kind, text, requestId: requestId ?? "", sessionId: sessionId ?? "" });
}

/** Matches peer-client's ActiveTool shape (the Transcript consumes it). */
export interface ActiveTool {
	toolCallId: string;
	toolName: string;
	args: unknown;
	intent?: string;
	partialResult?: unknown;
	startedAt: number;
}

export interface GuiSessionState {
	sessionId: string;
	entries: readonly SessionEntry[];
	state: SessionState | null;
	/** True once the assistant message of a turn has started streaming.
	 *  The transcript renders the message itself (the view folds it in at
	 *  message_start); no separate stream ghost is kept — a ghost row
	 *  beside the entry duplicated it (user: 俩 orbs and thinking). */
	streaming: boolean;
	activeTools: ReadonlyMap<string, ActiveTool>;
	working: boolean;
	cursor: number;
	historyLoading?: boolean;
	/** Subagent visuals (details panel): snapshots, progress, lifecycle. */
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	/** Subagent ids that completed while the user was not looking at the GUI
	 *  (window hidden/unfocused at completion time). Cleared when the user
	 *  opens the agent's drawer (markAgentViewed). Ephemeral: GUI-lifetime
	 *  registry keyed by sessionId, lost on app restart. */
	unviewedCompleted: readonly string[];
	/** Pending tool approvals (approval cards above the composer). */
	approvals: readonly ApprovalRequest[];
	/** Host-computed projection values by key (session-projection seam). */
	projections: ReadonlyMap<string, unknown>;
	/** Latest idle recap (TUI parity) — cleared on any new wire activity. */
	recap: { text: string; at: number } | null;
	/** Newest memory write this session reported, for the island's brief notice.
	 *  Not cleared on read: the notice's own hook owns the display window, so
	 *  this is transport that a remounting consumer can still pick up. */
	memoryActivity: {
		seq: number;
		kind: string;
		backend: string;
		scope: string;
		count?: number;
		at: number;
	} | null;
	/** Frozen per-round totals (final assistant msg ts → ms) — each completed
	 *  round's "已工作 X 秒" stays under its final message. */
	roundDurations: ReadonlyMap<number, number>;
	/** Topology revision of `entries` (MaterializedView.structureRev):
	 *  bumps when the entry LIST shape changes (push/prepend), never on a
	 *  content upsert. Topology memos (branch index, leaf walk, turn tree)
	 *  gate on this so streaming token frames skip O(n) rebuilds. The
	 *  optimistic echo row is a store-layer append outside this counter —
	 *  it renders parentless and always stays visible, so the gap is
	 *  harmless. */
	structureRev?: number;
}

export type { ApprovalRequest };

/** Gap-recovery hooks (roadmap M1.4). Optional: a store built without them
 *  keeps today's "apply everything" behavior — the watermark gate still
 *  skips replays, it just never reorders or recovers. */
export interface SessionGapHooks {
	/** A journal-seq gap was detected in the event stream. Request daemon
	 *  catchup from `afterSeq` (session.catchup); the replayed records flow
	 *  back through apply() and drain the reorder buffer. Resolve
	 *  `{resyncRequired: true}` when the daemon says the gap predates the
	 *  compaction checkpoint (or the watermark is divergent) — the caller
	 *  must then re-open the session (full snapshot resync). */
	onGapDetected?: (afterSeq: number) => Promise<{ resyncRequired: boolean }>;
	/** Last-resort full resync: fi	red when catchup answers resyncRequired or
	 *  a gap stays unresolved past the guard timeout. The store is replaced
	 *  by the re-open; implementations must NOT touch this store afterwards. */
	onResyncRequired?: () => void;
	/** Daemon broadcast `session_leaf_moved` (RPC session.branchAt — 撤回/
	 *  编辑/重试/branch switch moved the session tree leaf in place). The
	 *  event carries no transcript rows of its own; daemons that ship
	 *  `path`/`pathEntries` let the store re-anchor LOCALLY (see
	 *  #reanchorPath) — older daemons (or a malformed payload) fall back to
	 *  this hook: implementations re-fetch session.resume and hand it to
	 *  {@link GuiSessionStore.reloadFromSnapshot} — the store identity is
	 *  preserved so the chat view's pinned leaf and jump-back dock survive
	 *  the refresh. `leafId` is the new leaf's view key, null = moved to
	 *  the ROOT. */
	onLeafMoved?: (leafId: string | null) => void;
	/** Whether this session's lane surfaces compaction marks (toasts and the
	 *  status line). A bot conversation hides them — the reference lane keeps
	 *  its context rewrite unnoticeable — while the workbench keeps them.
	 *  Defaults to true for a store built without the flag. */
	showsCompactionMarks?: () => boolean;
	/** Who is speaking in this session, when it is someone (a bot lane chat):
	 *  stamped onto every note the store raises so the centre can label and
	 *  face the sender instead of filing the note under the app. Resolved per
	 *  dispatch, never cached — a rename lands with the next session poll. */
	notifySender?: () => { member: string; memberLabel?: string } | undefined;
	/** Stable React mount identity carried across provisional (`pending:*`) →
	 *  authoritative `sessionId` promotion so `<Transcript>` never remounts
	 *  mid-flight. Defaults to `sessionId`. */
	mountKey?: string;
}

/** One approval's centre identity: its session and request, nothing else.
 *  The same string is the toast's dedupe key, the history row's source, and
 *  the end-of-life lookup — one name for one pending ask. */
function approvalSourceKey(sessionId: string, requestId: string): string {
	return `approval:${sessionId}:${requestId}`;
}

/** Gap guard: no reorder progress for this long → full resync. */
const GAP_TIMEOUT_MS = 10_000;

// ── Completed-round totals (GUI-lifetime registry) ─────────────────────────
// The store is DISPOSED and recreated on every session switch (app.tsx
// openSession), so frozen round durations live in a module-level registry
// keyed by sessionId. Seeded from the daemon snapshot (authoritative for
// rounds that completed while the GUI was switched away — the daemon records
// them at agent_end) AND from live agent_end events this store processed
// (covers rounds completed in-session even before the daemon restarts with
// the recording code). BOTH key spaces are turn-START ts (ms) — the shared
// pi-wire roundDurationRecord contract — so a daemon-seeded value and a
// GUI-recorded value for the same round collapse onto one key. Pruned on
// session delete.
const roundDurationsBySession = new Map<string, Map<number, number>>();

function roundDurationsFor(sessionId: string): Map<number, number> {
	let m = roundDurationsBySession.get(sessionId);
	if (!m) {
		m = new Map();
		roundDurationsBySession.set(sessionId, m);
	}
	return m;
}

// ── Unviewed subagent completions (GUI-lifetime registry) ──────────────────
// Same lifecycle reasoning as roundDurationsBySession: the store is DISPOSED
// and recreated on every session switch (app.tsx openSession), so "completed
// while the user wasn't looking" marks live in a module-level registry keyed
// by sessionId — they survive a session switch away and back (the exact case
// the marker exists for). Ephemeral by scope: lost on app restart, never
// persisted daemon-side. Pruned on session delete via clearUnviewedCompletions.
const EMPTY_STRINGS: readonly string[] = [];
const unviewedCompletedBySession = new Map<string, Set<string>>();
let unviewedCompletedEpoch = 0;

function unviewedCompletedFor(sessionId: string): Set<string> {
	let s = unviewedCompletedBySession.get(sessionId);
	if (!s) {
		s = new Set();
		unviewedCompletedBySession.set(sessionId, s);
	}
	return s;
}

/** Drop a deleted session's unviewed-completion marks (session.delete path). */
export function clearUnviewedCompletions(sessionId: string): void {
	if (unviewedCompletedBySession.delete(sessionId)) {
		unviewedCompletedEpoch++;
	}
}

export type { FocusReport } from "./notify";
/**
 * Focus reporting now lives in `./notify` — the notification focus gate is its
 * primary consumer (issue #14). Re-exported so existing imports keep working;
 * the pure `doc` argument is what makes it testable without stubbing a global
 * `document` (a global stub changes what libraries loaded later in the same
 * process conclude about the environment — emotion captures `isBrowser` at
 * import and then requires a real `querySelectorAll`).
 */
export { documentUnfocused } from "./notify";

/** The ambient document, as {@link documentUnfocused} sees it. */
function ambientDoc(): FocusReport | undefined {
	return typeof document === "undefined" ? undefined : (document as unknown as FocusReport);
}

/** Concatenated assistant text of a message, trimmed for notify/pet payloads. */
function assistantText(
	message: { content?: ReadonlyArray<{ type?: string; text?: string }> } | undefined,
	limit = 140,
): string {
	return (message?.content ?? [])
		.filter(b => b?.type === "text")
		.map(b => b.text ?? "")
		.join(" ")
		.slice(0, limit);
}

/** Drop a deleted session's recorded totals (GUI session.delete path). */
export function clearRoundDurations(sessionId: string): void {
	roundDurationsBySession.delete(sessionId);
}

export class GuiSessionStore {
	#sessionId: string;
	/** Stable mount key preserved when promoting a provisional store to a real session id. */
	readonly mountKey: string;
	#cwd: string;
	#hooks: SessionGapHooks;
	#pendingBranchOp: Promise<unknown> | null = null;
	#view: MaterializedView;
	#streaming = false;
	#activeTools = new Map<string, ActiveTool>();
	/** True once an edit/write tool succeeded in the current run; consumed at
	 *  agent_end to announce "this turn changed files" exactly once. */
	#turnFileChanged = false;
	#working = false;
	#agents = new Map<string, AgentSnapshot>();
	#agentsSnapshot: AgentSnapshot[] = [];
	#agentsDirty = false;
	#progress = new Map<string, SubagentProgressPayload>();
	#lifecycle = new Map<string, SubagentLifecyclePayload>();
	#approvals = new Map<string, ApprovalRequest>();
	#approvalsSnapshot: ApprovalRequest[] = [];
	#approvalsDirty = false;
	#unviewedSnapshot: readonly string[] = EMPTY_STRINGS;
	#unviewedDirty = true;
	#unviewedEpoch = -1;
	/** Whole current projection values by key; the host sends a baseline on
	 *  resume and one change list per committed event afterwards. */
	#projections = new Map<string, unknown>();
	#recap: { text: string; at: number } | null = null;
	/**
	 * The newest memory write this session reported.
	 *
	 * Kept with a monotonic sequence rather than cleared on read: the island's
	 * notice hook already owns the display window, so this is only the transport.
	 * A consumer that was not mounted when it arrived still sees the latest one
	 * on subscribe, which is what makes a notice survive a panel remount.
	 */
	#memoryActivity: { seq: number; kind: string; backend: string; scope: string; count?: number; at: number } | null =
		null;
	/** Bumped per memory activity so a repeat of the same text is still a new
	 *  event to a consumer that keys on identity. */
	#memoryActivitySeq = 0;
	#roundDurations: Map<number, number>;
	#listeners = new Set<() => void>();
	/** 乐观回显:发送瞬间本地插入的用户消息(TUI startPendingSubmission
	 *  parity)。daemon 的 message_start 到达时按内容签名移除,由权威
	 *  entry 接管;turn 结束仍未匹配则清空(防幽灵)。 */
	#optimisticUser: {
		text: string;
		images?: { type: "image"; data: string; mimeType: string }[];
		displayContext?: MessageDisplayContext;
		/** Branch parent the daemon will attach this prompt under. Kept on the
		 *  echo so the transcript can walk a complete path immediately after a
		 *  rewind, instead of treating the parentless tail as a cut chain and
		 *  re-showing the branch the user just left. */
		parentId?: string | null;
		/** Idempotency identity of the send that produced this row — the same
		 *  `msg:<clientId>:<clientRequestId>` the daemon stamps on the
		 *  authoritative message. Carried here so the row keeps one virtual key
		 *  and one DOM node across the ack (see `entryViewKey` in the
		 *  transcript): keyed by content instead, the ack would remount the
		 *  bubble a send flight is aiming at. */
		requestIdentity?: string;
	} | null = null;
	#optimisticSeq = 0;
	/** Restored full entries for payload-omitted rows (daemon ships heavy
	 *  blocks as empty shells with an `omitted` marker; the transcript
	 *  requests the real entry on first display): id → full entry, overlaid
	 *  onto every snapshot build. Attempts dedupe per entry; a failed fetch
	 *  forgets the attempt so re-entering the window retries. */
	#restoredEntries = new Map<string, SessionEntry>();
	#restoreAttempted = new Set<string>();
	/** Cached snapshot — `useSyncExternalStore` requires a stable reference
	 *  between mutations, so the snapshot is rebuilt only inside {@link apply}. */
	#snapshot: GuiSessionState;
	/** Frame-coalesced streaming envelopes (dsh Notifier.markFrameDirty parity):
	 *  daemon pushes per-message_update, but React only needs a bounded number
	 *  of renders per second — the burst collapses to a single snapshot rebuild
	 *  + emit per window. Non-streaming envelopes (approval-request, recap)
	 *  bypass the queue and apply synchronously. */
	#pending: StreamEvent[] = [];
	/** A flush is queued on the next microtask (leading edge of a burst). */
	#flushQueued = false;
	/** Coalescing window handle: while armed, further events accumulate. */
	#flushWindow: ReturnType<typeof setTimeout> | null = null;
	/** Journal watermark (M1.4): last contiguously applied event seq.
	 *  Seeded from the snapshot cursor (the daemon stamps it with the
	 *  journal tail); advances only when watermark+1 is applied. */
	#watermark: number;
	/** Reorder buffer: events with seq > watermark+1 wait here (out of
	 *  order or dropped frames) until the missing seqs arrive — live or via
	 *  the catchup replay. */
	#reorder = new Map<number, StreamEvent>();
	#catchupInFlight = false;
	#gapTimer: ReturnType<typeof setTimeout> | null = null;
	#resyncTriggered = false;

	constructor(
		sessionId: string,
		snapshot: {
			entries: SessionEntry[];
			state?: SessionState;
			cursor: number;
			roundDurations?: [number, number][];
			/** Tail-window info from the daemon's initial snapshot: older
			 *  history exists beyond the loaded tail (kimi/DSH lazy paging). */
			tail?: { hasMore: boolean; beforeId: string | null };
			/** Subscribe-time hydration (daemon: running tool calls + owned
			 *  subagent progress) — stream-only visuals that never replay
			 *  from entries, so a session switch would otherwise blank the
			 *  composer dock / swarm card until the next live frame. */
			activeTools?: ActiveTool[];
			agentsProgress?: SubagentProgressPayload[];
			/** Pending approval cards from the daemon snapshot. The live
			 *  `approval-request` envelope is the fast path; this is the
			 *  hydration path for a client that opens or reconnects later. */
			pendingApprovals?: ApprovalRequest[];
			/** Baseline host projections from the resume snapshot (the
			 *  session-projection seam). */
			projections?: { values: Readonly<Record<string, unknown>>; seq: number };
		},
		cwd: string,
		hooks: SessionGapHooks = {},
	) {
		this.#sessionId = sessionId;
		this.mountKey = hooks.mountKey ?? sessionId;
		// The daemon's snapshot carries the session cwd in `state`; the separate
		// argument is the host's own resolution (welcome scene / provider cwd).
		// Either source may be absent, so take the first non-empty one: an empty
		// string here is frozen into the view, and every cwd-keyed surface (files,
		// git, notes, artifacts) would then open blank for the session's lifetime.
		this.#cwd = cwd || snapshot.state?.cwd || "";
		this.#hooks = hooks;
		this.#view =
			MaterializedView.fromSnapshot(sessionId, this.#cwd, snapshot) ??
			MaterializedView.replay(sessionId, this.#cwd, []);
		// Merge the daemon-recorded totals (rounds completed while this
		// session was not subscribed) into the GUI-lifetime registry.
		const merged = roundDurationsFor(sessionId);
		for (const [ts, ms] of snapshot.roundDurations ?? []) merged.set(ts, ms);
		this.#roundDurations = merged;
		this.#hasMore = snapshot.tail?.hasMore === true;
		this.#beforeId = snapshot.tail?.beforeId ?? null;
		// P0-8: hasMore with a null cursor used to read as "no paging entry"
		// and silently walled off the older history. Derive the cursor from
		// the loaded window instead — the oldest loaded entry id IS the
		// session.history anchor by definition.
		if (this.#hasMore && this.#beforeId === null) {
			this.#beforeId = this.#view.oldestEntryId();
		}
		// Mid-run join (resume while the agent works): the daemon snapshot's
		// authoritative isStreaming seeds the run flag — live turn events
		// maintain it and state frames correct it.
		this.#working = snapshot.state?.isStreaming === true;
		// Hydration seeds (see snapshot type): same projection the live
		// agent-progress / tool_execution envelopes use, applied directly so
		// no notifications or sound effects fire on re-subscribe.
		for (const tool of snapshot.activeTools ?? []) {
			this.#activeTools.set(tool.toolCallId, { ...tool });
		}
		for (const wrapper of snapshot.agentsProgress ?? []) {
			this.#upsertSubagentProgress(wrapper);
		}
		// Pending approvals ride the snapshot so a second device that opens
		// after the request was raised still renders the card. Seeded without
		// dispatching notifications: this is a state hydration, not a new ask.
		// The centre row is the exception: a still-pending approval is a live
		// "waiting for you" item wherever it is raised, so hydration RECORDS
		// its note silently (no toast, no sound) — guarded by source, because
		// every session switch rebuilds this store and re-seeds the same ask.
		for (const approval of snapshot.pendingApprovals ?? []) {
			this.#approvals.set(approval.requestId, {
				requestId: approval.requestId,
				tool: approval.tool,
				prompt: approval.prompt,
				...(approval.alwaysAllow ? { alwaysAllow: approval.alwaysAllow } : {}),
				...(approval.review ? { review: approval.review } : {}),
			});
			this.#approvalsDirty = true;
			this.#recordSeededApproval(approval.requestId, approval.tool, approval.prompt);
		}
		for (const [key, value] of Object.entries(snapshot.projections?.values ?? {})) {
			this.#projections.set(key, value);
		}
		this.#watermark = typeof snapshot.cursor === "number" && Number.isInteger(snapshot.cursor) ? snapshot.cursor : 0;
		this.#snapshot = this.#buildSnapshot();
	}

	/** Tail-window state: older history exists beyond the loaded tail. */
	#hasMore = false;
	/** Terminal paging state: older history exists but can no longer be
	 *  fetched. Three distinct failures collapse to the same user-visible
	 *  outcome, so one flag carries it: the daemon refused a stale cursor
	 *  (compaction dropped the anchor), an empty page arrived while the
	 *  daemon still reported remaining rows, or a page advanced nothing.
	 *  All three set `hasMore = false`, which makes the rail's load-more
	 *  control disappear — so without this flag the user just finds the
	 *  affordance gone and no explanation. */
	#historyBlocked = false;
	/** Why paging stopped, so a surface can say which of the three it was. */
	#historyBlockedReason: "stale" | "stalled" | "failed" | null = null;
	/** Oldest loaded entry id — the session.history cursor. */
	#beforeId: string | null = null;
	#historyLoading = false;
	#historyEpoch = 0;
	#historyRequest: Promise<boolean> | null = null;

	/** True while the daemon still has history older than the loaded tail. */
	get hasMore(): boolean {
		return this.#hasMore;
	}

	/** True once older history became unreachable (see #historyBlocked). */
	get historyBlocked(): boolean {
		return this.#historyBlocked;
	}

	/** Why paging became terminal, for a surface that explains it instead of
	 *  only hiding the control. Absent while paging is still possible. */
	get historyBlockedReason(): "stale" | "stalled" | "failed" | null {
		return this.#historyBlocked ? this.#historyBlockedReason : null;
	}

	/** Attempt one recovery for a blocked history cursor.
	 *
	 *  A stale cursor cannot be repaired from what this store holds: the oldest
	 *  loaded entry is normally the refused anchor itself. A fresh daemon
	 *  snapshot does carry anchors the daemon still knows, so the caller
	 *  fetches one; paging then resumes on the new cursor instead of staying
	 *  walled off for the life of the conversation.
	 *
	 *  Use this as `loadOlder`'s `recover` argument. It returns false when
	 *  there is nothing to recover, so a caller can tell "no reply yet" from
	 *  "no recovery possible". */
	recoverHistory(
		fetchSnapshot: () => Promise<{
			entries: readonly unknown[];
			state?: unknown;
			cursor: number;
			roundDurations?: [number, number][];
			tail?: { hasMore: boolean; beforeId: string | null };
		} | null>,
	): Promise<boolean> {
		if (!this.#historyBlocked || this.#historyBlockedReason === "stalled") return Promise.resolve(false);
		return (async (): Promise<boolean> => {
			try {
				const snapshot = await fetchSnapshot();
				if (snapshot === null) return false;
				this.#historyBlocked = false;
				this.#historyBlockedReason = null;
				this.reloadFromSnapshot({
					entries: snapshot.entries as never,
					state: snapshot.state as never,
					cursor: snapshot.cursor,
					roundDurations: snapshot.roundDurations,
					tail: snapshot.tail,
				});
				return this.#hasMore;
			} catch {
				this.#historyBlocked = true;
				this.#historyBlockedReason = "failed";
				this.#hasMore = false;
				this.#snapshot = this.#buildSnapshot();
				this.#emit();
				return false;
			}
		})();
	}

	/** session.history cursor for the next older page (null = exhausted). */
	get historyBeforeId(): string | null {
		return this.#beforeId;
	}

	loadOlder(fetchPage: FetchHistoryPage, recover?: () => Promise<boolean>): Promise<boolean> {
		if (this.#historyRequest) return this.#historyRequest;
		const firstCursor = this.#beforeId;
		if (!this.#hasMore || !firstCursor) return Promise.resolve(false);
		const epoch = this.#historyEpoch;
		this.#historyLoading = true;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
		const request = (async (): Promise<boolean> => {
			try {
				const batch = await loadAlignedHistoryBatch(fetchPage, firstCursor);
				if (epoch !== this.#historyEpoch) return false;
				if (batch.stale) {
					this.markHistoryStale();
					// One repair attempt per gesture: a fresh snapshot supplies a
					// cursor the daemon still knows, and reading with it is a
					// different request rather than the refused one again. Without
					// this the reader had to close and reopen the conversation.
					//
					// Recovery legitimately moves the view, so it bumps the epoch
					// and the pre-recovery guard no longer applies; the retry is
					// guarded by the epoch it observes AFTER recovery instead.
					if (recover !== undefined && (await recover())) {
						const retryEpoch = this.#historyEpoch;
						const recoveredCursor = this.#beforeId;
						if (!this.#hasMore || recoveredCursor === null) return false;
						const retry = await loadAlignedHistoryBatch(fetchPage, recoveredCursor);
						if (retryEpoch !== this.#historyEpoch) return false;
						if (retry.stale || retry.entries.length === 0) return false;
						this.prependEntries(retry.entries, retry.remaining, retry.nextBeforeId);
						return true;
					}
					return false;
				}
				if (batch.entries.length === 0) {
					this.#historyBlocked = true;
					this.#historyBlockedReason = "stalled";
					this.#hasMore = false;
					return false;
				}
				this.prependEntries(batch.entries, batch.remaining, batch.nextBeforeId);
				return true;
			} catch {
				if (epoch === this.#historyEpoch) {
					this.#historyBlocked = true;
					this.#historyBlockedReason = "failed";
					this.#hasMore = false;
				}
				return false;
			} finally {
				if (epoch === this.#historyEpoch) {
					this.#historyRequest = null;
					this.#historyLoading = false;
					this.#snapshot = this.#buildSnapshot();
					this.#emit();
				}
			}
		})();
		this.#historyRequest = request;
		return request;
	}

	/**
	 * Prepend an older page (lazy backfill on scroll-up): the caller
	 * fetched session.history with historyBeforeId; remaining = how many
	 * older entries still exist beyond this page. nextBeforeId is the
	 * daemon's explicit anchor for the following page.
	 *
	 * P0-3 progress contract — "no progress" must be explicit, never an
	 * infinite scroll-driven retry of the same zero-gain RPC:
	 * - fully-overlapped page + usable nextBeforeId → adopt the anchor (the
	 *   view already holds that entry, so the next page makes progress);
	 * - otherwise, a page that advanced nothing while history remains →
	 *   fail soft: warn and stop offering the fold.
	 */
	/**
	 * Stitch an archived bot part's entries above the loaded view (part
	 * continuity): the older part is a different journal, so plain prepend
	 * would leave its chain unreachable from the active-path walk. The seam
	 * entry (current oldest) is re-parented onto the older part's last
	 * entry, making one walkable chain across the seam. Own-session history
	 * state is untouched (`hasMore` stays as-is) — the caller decides when
	 * to stitch next. Returns false when nothing fresh was prepended.
	 */
	prependStitchedPart(older: readonly SessionEntry[]): boolean {
		if (older.length === 0) return false;
		const seamEntryId = this.#view.oldestEntryId();
		const lastOlderId = older[older.length - 1]?.id;
		const firstFresh = this.#view.prependEntries(older);
		if (firstFresh === null) return false;
		if (seamEntryId && lastOlderId) this.#view.setEntryParentId(seamEntryId, lastOlderId);
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
		return true;
	}

	prependEntries(older: readonly SessionEntry[], remaining: number, nextBeforeId?: string | null): void {
		if (older.length === 0) {
			if (remaining > 0) {
				console.warn(
					"[gui] session.history returned an empty page with history remaining — history backfill stalled",
					{
						sessionId: this.#sessionId,
						remaining,
					},
				);
				this.#historyBlocked = true;
				this.#historyBlockedReason = "stalled";
				this.#hasMore = false;
				this.#snapshot = this.#buildSnapshot();
				this.#emit();
			}
			return;
		}
		const firstFresh = this.#view.prependEntries(older);
		if (firstFresh !== null) {
			this.#beforeId = firstFresh;
		} else if (
			typeof nextBeforeId === "string" &&
			nextBeforeId !== this.#beforeId &&
			this.#view.hasEntryId(nextBeforeId)
		) {
			// Fully-overlapped page (duplicate journal ids made the boundary
			// ambiguous): the daemon's next anchor points at an entry this
			// view holds, so adopting it lets the following page advance
			// instead of looping on the same cursor.
			this.#beforeId = nextBeforeId;
		} else if (remaining > 0) {
			console.warn("[gui] session.history page made no progress — history backfill stalled", {
				sessionId: this.#sessionId,
				remaining,
				olderCount: older.length,
			});
			this.#historyBlocked = true;
			this.#historyBlockedReason = "stalled";
			this.#hasMore = false;
			this.#snapshot = this.#buildSnapshot();
			this.#emit();
			return;
		}
		this.#hasMore = remaining > 0 && this.#beforeId !== null;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/** The daemon reported the history cursor as stale: the id we anchored at
	 *  is no longer among the daemon's materialized entries (journal compaction
	 *  swallowed it, or a resume swapped the view).
	 *
	 *  This is NOT evidence that older history is gone, and it is not
	 *  recoverable locally either — re-anchoring on the oldest loaded entry
	 *  would re-issue the same id the daemon just refused, because that entry
	 *  is normally the cursor itself. What the client needs is a cursor the
	 *  daemon still knows, which only a fresh snapshot can supply; `loadOlder`'s
	 *  `recover` option does exactly that and is what turns this from a
	 *  permanent wall into one extra round trip. Reaching this method's
	 *  terminal assignment therefore means the recovery was unavailable or
	 *  failed. */
	markHistoryStale(): void {
		if (!this.#hasMore) return;
		console.warn(
			"[gui] session.history cursor is stale and no recovery is available — older history needs a session reload",
			{
				sessionId: this.#sessionId,
				beforeId: this.#beforeId,
			},
		);
		this.#historyBlocked = true;
		this.#historyBlockedReason = "stale";
		this.#hasMore = false;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/**
	 * Local re-anchor after a daemon `session_leaf_moved` that ships
	 * `pathEntries` (additive daemon contract): fold the new active path
	 * into the CURRENT view instead of replacing it. Unlike
	 * reloadFromSnapshot — which swaps the whole view for a fresh
	 * session.resume (the newest TAIL window) — this keeps every row the
	 * store already materialized: sibling branches and the rewound-away
	 * tail stay visible on the map / trajectory, and the transcript filter
	 * (ChatView's pinned path) decides what shows. Only path rows missing
	 * from the loaded window get prepended (older-than-tail rewinds);
	 * prependEntries dedupes by id and advances the history cursor, so a
	 * subsequent scroll-up backfill stays consistent. The event was
	 * admitted through the watermark gate before #applyNow ran, so
	 * #watermark already covers it; pending/reorder frames with seqs ≤ it
	 * are inside the folded rows by construction. Snapshot rebuild + emit
	 * are owned by the caller (flush). */
	#reanchorPath(pathEntries: SessionEntry[]): void {
		if (this.#resyncTriggered) return;
		const firstFresh = this.#view.prependEntries(pathEntries);
		if (firstFresh !== null) this.#beforeId = firstFresh;
	}

	/**
	 * Whole-snapshot refresh (session_leaf_moved path): swap the view for a
	 * freshly fetched daemon snapshot and re-align the journal watermark to
	 * its cursor. The cursor IS the journal tail at snapshot time, so every
	 * frame already applied is reflected in the fresh entries — replays
	 * (catchup overlap, frames still in flight) at seqs ≤ the new watermark
	 * are dropped as the duplicates they now are, and nothing between the old
	 * watermark and the cursor can go missing. Store identity is preserved:
	 * listeners, the chat view's pinned leaf and the jump-back dock all
	 * survive the refresh (a full openSession would tear them down). No-op
	 * after a resync trigger — that store was already replaced.
	 */
	reloadFromSnapshot(
		snapshot: {
			header?: { cwd?: string };
			entries: SessionEntry[];
			state?: SessionState;
			cursor: number;
			roundDurations?: [number, number][];
			tail?: { hasMore: boolean; beforeId: string | null };
		},
		options?: { allowStaleCursor?: boolean },
	): void {
		if (this.#resyncTriggered) return;
		// Never regress the live transcript to an older snapshot taken before a
		// just-sent user message or streaming event arrived (unless a branch switch
		// explicitly moved the leaf).
		if (
			options?.allowStaleCursor !== true &&
			typeof snapshot.cursor === "number" &&
			Number.isInteger(snapshot.cursor) &&
			snapshot.cursor < this.#watermark
		) {
			return;
		}
		this.#historyEpoch += 1;
		this.#historyRequest = null;
		this.#historyLoading = false;
		if (!this.#cwd) {
			const headerCwd = typeof snapshot.header?.cwd === "string" ? snapshot.header.cwd : "";
			const stateCwd = typeof snapshot.state?.cwd === "string" ? snapshot.state.cwd : "";
			this.#cwd = headerCwd || stateCwd || "";
		}
		this.#view =
			MaterializedView.fromSnapshot(this.#sessionId, this.#cwd, snapshot) ??
			MaterializedView.replay(this.#sessionId, this.#cwd, []);
		const merged = roundDurationsFor(this.#sessionId);
		for (const [ts, ms] of snapshot.roundDurations ?? []) merged.set(ts, ms);
		this.#roundDurations = merged;
		this.#hasMore = snapshot.tail?.hasMore === true;
		this.#beforeId = snapshot.tail?.beforeId ?? null;
		// A reload re-arms paging, so the terminal state belongs to the view
		// that hit it — a stale cursor in the previous snapshot says nothing
		// about this one.
		this.#historyBlocked = false;
		// P0-8 fallback — same derivation as the constructor (see there).
		if (this.#hasMore && this.#beforeId === null) {
			this.#beforeId = this.#view.oldestEntryId();
		}
		// Mid-run refresh: the daemon snapshot's authoritative isStreaming
		// seeds the run flag, exactly like the constructor (live turn events
		// maintain it and state frames correct it).
		this.#working = snapshot.state?.isStreaming === true;
		this.#watermark = typeof snapshot.cursor === "number" && Number.isInteger(snapshot.cursor) ? snapshot.cursor : 0;
		// Frames admitted before the refresh (pending burst / reorder buffer)
		// are inside the snapshot cursor by construction — re-applying them
		// onto the fresh view would duplicate append-only entries (thinking
		// levels, custom messages).
		this.#pending = [];
		this.#reorder.clear();
		this.#clearGapTimer();
		if (this.#optimisticUser && this.#viewContainsOptimistic(this.#optimisticUser)) {
			this.#optimisticUser = null;
		}
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	get sessionId(): string {
		return this.#sessionId;
	}

	/**
	 * Promote a provisional (`pending:<uuid>`) store to its authoritative daemon
	 * `sessionId` in place so callers keep one store instance, one `mountKey`,
	 * and one optimistic user bubble without firing a second `[store]` teardown
	 * and remount wave.
	 */
	promoteSessionId(realSessionId: string, hooks?: SessionGapHooks): boolean {
		if (!realSessionId || this.#sessionId === realSessionId || this.#resyncTriggered) return false;
		const existingEntries = [...this.#view.snapshot().entries];
		this.#sessionId = realSessionId;
		if (hooks) this.#hooks = { ...this.#hooks, ...hooks };
		this.#view =
			MaterializedView.fromSnapshot(realSessionId, this.#cwd, { entries: existingEntries, cursor: 0 }) ??
			MaterializedView.replay(realSessionId, this.#cwd, []);
		this.#roundDurations = roundDurationsFor(realSessionId);
		this.#watermark = 0;
		this.#pending = [];
		this.#reorder.clear();
		this.#catchupInFlight = false;
		this.#clearGapTimer();
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
		return true;
	}

	/** True once the gap guard gave up on this instance (#triggerResync): the
	 *  store only answers skips afterwards and must be REPLACED, never reused
	 *  or retained — its hooks already asked the host for a fresh open. */
	get resyncTriggered(): boolean {
		return this.#resyncTriggered;
	}

	/**
	 * Ask the daemon to replay every journal record after the watermark
	 * (the same catchup a detected gap arms). The retained-store activation
	 * path calls this when a kept-alive store returns to the foreground:
	 * records it missed while parked — or never saw because the pump was
	 * routed elsewhere — flow back through apply() in order, and a
	 * checkpoint-divergent watermark escalates to a full resync instead of
	 * painting stale forever. Returns false when no gap hook is wired.
	 */
	requestCatchupReplay(): boolean {
		if (!this.#hooks.onGapDetected) return false;
		this.#requestCatchup();
		return true;
	}

	/** Notification template context (Settings → 通知与音效): resolved from
	 *  the live snapshot at event time; per-event extras override. */
	#notifyCtx(extra: NotifyContext): NotifyContext {
		const state = this.#view.snapshot().state;
		const main = [...this.#agents.values()].find(a => a.kind === "main");
		const slash = this.#cwd.lastIndexOf("/");
		return {
			projectName: slash >= 0 ? this.#cwd.slice(slash + 1) : this.#cwd,
			sessionName: state?.sessionName,
			agentName: main?.displayName,
			modelName: state?.model ? state.model.name || state.model.id : undefined,
			...extra,
		};
	}

	/** The sender stamp every note from this session carries, when the host
	 *  names one (a bot lane chat). Absent → no stamp, and the note files
	 *  under the app exactly as before. */
	#senderMeta(): Readonly<Record<string, string>> | undefined {
		const sender = this.#hooks.notifySender?.();
		if (!sender?.member) return sender?.memberLabel ? { memberLabel: sender.memberLabel } : undefined;
		return {
			member: sender.member,
			...(sender.memberLabel ? { memberLabel: sender.memberLabel } : {}),
		};
	}

	/** Raise one live approval as a decidable centre note. The chat card
	 *  stays the primary surface; this is the same ask where the reader
	 *  triages everything else, stamped with the session, request and tool a
	 *  feed-row Approve/Reject needs to answer it (the reference centre's
	 *  row decisions ride exactly this identity). Guarded by source: this
	 *  store is rebuilt per session switch, and a still-pending ask must
	 *  stay ONE row however often it is re-raised. */
	#dispatchApprovalNote(requestId: string, tool: string, prompt: string | undefined): void {
		const key = approvalSourceKey(this.#sessionId, requestId);
		if (findNotificationHistoryBySource(key)) return;
		dispatchNotification("question", this.#notifyCtx({ lastMessage: tool }), {
			sessionId: this.#sessionId,
			meta: {
				approvalRequestId: requestId,
				approvalTool: tool,
				...this.#senderMeta(),
			},
			details: prompt,
			dedupeKey: key,
		});
	}

	/** The hydration twin of {@link #dispatchApprovalNote}: same row, no
	 *  toast or sound — re-subscribing to a session is not a new ask, it is
	 *  the same ask still waiting. */
	#recordSeededApproval(requestId: string, tool: string, prompt: string | undefined): void {
		const key = approvalSourceKey(this.#sessionId, requestId);
		if (findNotificationHistoryBySource(key)) return;
		const content = renderNotification("question", this.#notifyCtx({ lastMessage: tool }));
		recordNotificationHistory({
			id: nextNotificationHistoryId(),
			kind: "warning",
			title: content.title,
			message: content.body,
			details: prompt,
			source: key,
			sessionId: this.#sessionId,
			meta: {
				approvalRequestId: requestId,
				approvalTool: tool,
				...this.#senderMeta(),
			},
			createdAt: Date.now(),
		});
	}

	/** Session workspace root — composer "@" completion scope. */
	get cwd(): string {
		return this.#cwd;
	}

	/** User-dismissed the idle recap (× on the row) — cleared, not re-armed. */
	dismissRecap(): void {
		if (!this.#recap) return;
		this.#recap = null;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/** Track an optimistic in-flight branch RPC so immediate sends wait for the
	 *  daemon leaf move before dispatching `session.send`. */
	trackBranchOp<T>(op: Promise<T>): Promise<T> {
		const tracked = op.catch(() => {});
		this.#pendingBranchOp = tracked;
		void tracked.finally(() => {
			if (this.#pendingBranchOp === tracked) this.#pendingBranchOp = null;
		});
		return op;
	}

	/** Await any in-flight optimistic branch RPC without propagating its error. */
	async waitPendingBranchOp(): Promise<void> {
		const pending = this.#pendingBranchOp;
		if (!pending) return;
		await pending.catch(() => {});
	}

	/**
	 * 乐观回显:发送后立即把用户消息插入本地视图,不等 daemon 事件流
	 * 回推(TUI startPendingSubmission parity)。daemon 的 user
	 * message_start 到达时按内容签名匹配并移除,由权威 entry 接管。
	 * turn 结束(agent_end)仍未匹配则清空——发送失败/被吞时不留幽灵。
	 */
	optimisticEcho(
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		displayContext?: MessageDisplayContext,
		parentId?: string | null,
		requestIdentity?: string,
	): void {
		if (requestIdentity && this.#optimisticUser?.requestIdentity === requestIdentity) return;
		this.#optimisticUser = { text, images, displayContext, parentId, requestIdentity };
		this.#optimisticSeq += 1;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/**
	 * 发送 RPC 失败时丢弃乐观回显:daemon 从未收到这条消息,不会有
	 * message_start 来认领,也可能永远没有 agent_end——不等那两个,
	 * 立刻清掉,不留幽灵气泡。只清签名一致的那条:失败回调到达时用户
	 * 可能已经发出了下一条,不能误伤。
	 */
	discardOptimisticEcho(
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		requestIdentity?: string,
	): void {
		const o = this.#optimisticUser;
		if (!o) return;
		if (requestIdentity !== undefined && o.requestIdentity !== undefined) {
			if (o.requestIdentity !== requestIdentity) return;
			this.#clearOptimisticUser();
			return;
		}
		const want = `${text}\u0000${images?.length ?? 0}`;
		if (`${o.text}\u0000${o.images?.length ?? 0}` !== want) return;
		this.#clearOptimisticUser();
	}

	/** 内容签名(文本 + 图片数),与 {@link #optimisticSignature} 同一格式。 */
	#signatureOf(message: { content?: unknown }): string {
		const content = message.content;
		const text =
			typeof content === "string"
				? content
				: ((content as readonly { type?: string; text?: string }[] | undefined)
						?.filter(c => c.type === "text")
						.map(c => c.text ?? "")
						.join("") ?? "");
		const imageCount = Array.isArray(content) ? content.filter(c => c.type === "image").length : 0;
		return `${text}\u0000${imageCount}`;
	}

	/** 乐观条目内容签名(与 daemon message_start 比对)。 */
	#optimisticSignature(): string {
		const o = this.#optimisticUser;
		if (!o) return "";
		return `${o.text}\u0000${o.images?.length ?? 0}`;
	}

	/** Carry an unclaimed optimistic user bubble across a same-session store
	 *  replacement (e.g. gap resync / reconnect while `session.send` is still
	 *  in flight), unless the fresh snapshot already contains that message. */
	carryOptimisticFrom(
		previous: GuiSessionStore | null | undefined,
		options?: { allowSessionIdChange?: boolean },
	): void {
		if (!previous || previous === this) return;
		if (!options?.allowSessionIdChange && previous.#sessionId !== this.#sessionId) return;
		const pending = previous.#optimisticUser;
		if (!pending || this.#optimisticUser) return;
		if (this.#viewContainsOptimistic(pending)) return;
		this.#optimisticUser = { ...pending };
		if (options?.allowSessionIdChange && previous.#working) this.#working = true;
		this.#optimisticSeq += 1;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	#viewContainsOptimistic(pending: { text: string; images?: readonly unknown[]; requestIdentity?: string }): boolean {
		const entries = this.#view.snapshot().entries;
		const sig = `${pending.text}\u0000${pending.images?.length ?? 0}`;
		for (let i = entries.length - 1; i >= Math.max(0, entries.length - 20); i -= 1) {
			const entry = entries[i];
			if (entry?.type !== "message" || entry.message.role !== "user") continue;
			const echoed = (entry.message as { requestIdentity?: unknown }).requestIdentity;
			if (pending.requestIdentity && typeof echoed === "string" && echoed === pending.requestIdentity) {
				return true;
			}
			if (this.#signatureOf(entry.message) === sig) return true;
		}
		return false;
	}

	/** 移除乐观回显(权威条目已接管 / turn 结束清理)。 */
	#clearOptimisticUser(): void {
		if (!this.#optimisticUser) return;
		this.#optimisticUser = null;
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	getSnapshot(): GuiSessionState {
		return this.#snapshot;
	}

	/** Claim the one restore attempt for an omitted entry (transcript mounts
	 *  race: window slides remount rows freely). False when already claimed. */
	requestEntryRestore(entryId: string): boolean {
		if (this.#restoreAttempted.has(entryId)) return false;
		this.#restoreAttempted.add(entryId);
		return true;
	}

	/** Release a failed restore claim so the next mount retries the fetch. */
	forgetEntryRestore(entryId: string): void {
		this.#restoreAttempted.delete(entryId);
	}

	/** Overlay a restored full entry onto every future snapshot. */
	applyRestoredEntry(entry: SessionEntry): void {
		if (this.#restoredEntries.get(entry.id) === entry) return;
		this.#restoredEntries.set(entry.id, entry);
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/**
	 * Adopt the daemon's word that nothing is running.
	 *
	 * A crashed turn never emits `agent_end`, so a reopen can restore a
	 * `working` flag whose work no longer exists anywhere — the stop capsule
	 * then stays pinned and the composer reports a turn that cannot be stopped.
	 * `session.list` carries the daemon's live `isStreaming`, which is the truth
	 * after a reconnect. Clearing invents no entries: the only state dropped is
	 * the in-memory run flag, the partial stream and the tool rows that were
	 * never persisted.
	 */
	adoptIdleState(): void {
		if (!this.#working && !this.#streaming && this.#activeTools.size === 0) return;
		this.#working = false;
		this.#streaming = false;
		this.#activeTools = new Map();
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	#buildSnapshot(): GuiSessionState {
		const snap = this.#view.snapshot();
		// Restored full entries overlay their omitted shells (identity swap
		// only where a restore landed; everything else keeps its reference).
		let entries =
			this.#restoredEntries.size > 0
				? snap.entries.map(entry => this.#restoredEntries.get(entry.id) ?? entry)
				: snap.entries;
		// 乐观回显条目:发送瞬间本地插入的用户消息,追加在 entries 尾部
		// (daemon 权威 message_start 到达后 #applyNow 清除)。
		if (this.#optimisticUser) {
			const o = this.#optimisticUser;
			const optimisticEntry: SessionEntry = {
				type: "message",
				// 本地唯一 id(与 daemon 的 user:timestamp 空间隔离,绝不去重冲突)。
				id: `user:optimistic-${this.#optimisticSeq}`,
				parentId: o.parentId ?? null,
				timestamp: new Date().toISOString(),
				message: {
					role: "user",
					timestamp: Date.now(),
					content: [...(o.text ? [{ type: "text" as const, text: o.text }] : []), ...(o.images ?? [])],
					...(o.displayContext ? { displayContext: o.displayContext } : {}),
					...(o.requestIdentity ? { requestIdentity: o.requestIdentity } : {}),
				},
			};
			entries = [...entries, optimisticEntry];
		}
		if (this.#agentsDirty) {
			this.#agentsSnapshot = [...this.#agents.values()];
			this.#agentsDirty = false;
		}
		if (this.#approvalsDirty) {
			this.#approvalsSnapshot = [...this.#approvals.values()];
			this.#approvalsDirty = false;
		}
		if (this.#unviewedDirty || this.#unviewedEpoch !== unviewedCompletedEpoch) {
			const unviewed = unviewedCompletedBySession.get(this.#sessionId);
			this.#unviewedSnapshot = unviewed && unviewed.size > 0 ? [...unviewed] : EMPTY_STRINGS;
			this.#unviewedDirty = false;
			this.#unviewedEpoch = unviewedCompletedEpoch;
		}
		return {
			sessionId: this.#sessionId,
			entries,
			state: snap.state,
			streaming: this.#streaming,
			activeTools: this.#activeTools,
			// Single source of truth: #working spans the WHOLE run
			// (agent_start→agent_end, seeded from resume snapshots,
			// corrected by authoritative state frames). Never OR in the
			// view's turn-level isStreaming — it can go stale on an abort
			// without turn_end and would pin the stop capsule on forever.
			working: this.#working,
			cursor: snap.cursor,
			historyLoading: this.#historyLoading,
			agents: this.#agentsSnapshot,
			progress: this.#progress,
			lifecycle: this.#lifecycle,
			unviewedCompleted: this.#unviewedSnapshot,
			approvals: this.#approvalsSnapshot,
			projections: this.#projections,
			recap: this.#recap,
			memoryActivity: this.#memoryActivity,
			roundDurations: this.#roundDurations,
			structureRev: snap.structureRev,
		};
	}

	#emit(): void {
		for (const l of this.#listeners) l();
	}

	/** Apply one daemon stream envelope. Non-streaming envelopes (approvals,
	 *  recap, resume snapshots) apply synchronously — they carry UI-critical
	 *  state. Streaming AgentEvents (message_*, tool_*, turn_*, agent_*) are
	 *  frame-coalesced: the burst collapses to one snapshot rebuild + emit
	 *  per animation frame (dsh Notifier.markFrameDirty parity).
	 *
	 *  Journal-seq'd kind:"event" envelopes (seq > 0) pass the M1.4
	 *  watermark gate first: replays (seq ≤ watermark) are dropped, gaps
	 *  (seq > watermark+1) buffer in #reorder and trigger daemon catchup.
	 *  Envelopes without a journal seq (0 / legacy / non-event kinds) apply
	 *  ungated — they live outside the watermark space. */
	apply(event: StreamEvent): void {
		// P0-1: daemon global events (extensions.changed / install progress…)
		// use the separate "global-event" kind with their own seq space. They
		// are not journal records — feeding them to the watermark gate below
		// let their seqs advance the watermark (real records then dropped as
		// "replays" = silent message loss) or arm catchup/resync storms. The
		// store has no consumer for their payloads; drop them outright.
		if (event.kind === "global-event") return;
		if (
			event.kind === "approval-request" ||
			event.kind === "approval-request-end" ||
			event.kind === "ask-request-end" ||
			event.kind === "recap" ||
			event.kind === "memory-activity" ||
			event.kind === "projection"
		) {
			if (this.#applyNow(event)) this.#commit();
			return;
		}
		const payload = event.payload as AgentEvent | undefined;
		if (!payload || typeof payload !== "object") {
			// Non-AgentEvent envelopes (state snapshots from resume etc.) are
			// already folded into the snapshot by the daemon — nothing to do.
			this.#emit();
			return;
		}
		if (event.kind === "event" && Number.isInteger(event.seq) && event.seq > 0) {
			if (!this.#admitSeq(event)) return;
			this.#scheduleFlush();
			return;
		}
		this.#pending.push(event);
		this.#scheduleFlush();
	}

	/** Watermark gate (M1.4). Returns true when the event was admitted
	 *  (pushed to #pending, possibly draining the reorder buffer behind it);
	 *  false when it was dropped (replay) or buffered (gap → catchup). */
	#admitSeq(event: StreamEvent): boolean {
		const seq = event.seq;
		if (seq <= this.#watermark) {
			// Catchup overlap or a replayed frame: already reflected in the
			// view — re-applying would duplicate transcript entries.
			return false;
		}
		if (seq > this.#watermark + 1) {
			// Hole in the stream (dropped frame / reconnect race): hold the
			// event in order and ask the daemon for everything after the
			// watermark. Never apply past a hole — the transcript must not
			// show state built on missing frames.
			this.#reorder.set(seq, event);
			this.#requestCatchup();
			return false;
		}
		this.#watermark = seq;
		this.#pending.push(event);
		// Strict in-order drain: the buffer (and any catchup replay flowing
		// back through apply) only lands contiguously from watermark+1 up.
		while (this.#reorder.has(this.#watermark + 1)) {
			const next = this.#reorder.get(this.#watermark + 1);
			this.#reorder.delete(this.#watermark + 1);
			if (next) {
				this.#watermark += 1;
				this.#pending.push(next);
			}
		}
		if (this.#reorder.size === 0) {
			this.#clearGapTimer();
		} else if (this.#gapTimer !== null) {
			// Progress: the watermark advanced and drained part of the buffer,
			// so the guard restarts from now. Without this, a long catchup
			// replay that keeps advancing still escalates to a full resync
			// (store replacement + transcript reload) mid-replay once the
			// total hole age passes the timeout — the guard must measure
			// silence, not total hole age.
			this.#clearGapTimer();
			this.#armGapTimer();
		}
		return true;
	}

	/** Gap detected: arm the resync guard and ask the daemon for a catchup
	 *  replay (deduped — one in-flight request at a time). No retry loop
	 *  here: replayed records flow back through apply() and re-trigger this
	 *  if they expose a further hole; a gap nobody fills escalates via the
	 *  guard timer instead of spamming the daemon. */
	#requestCatchup(): void {
		this.#armGapTimer();
		if (this.#catchupInFlight) return;
		const onGapDetected = this.#hooks.onGapDetected;
		if (!onGapDetected) return;
		this.#catchupInFlight = true;
		onGapDetected(this.#watermark)
			.then(result => {
				if (result?.resyncRequired) this.#triggerResync();
			})
			.catch(() => {
				// Catchup RPC failed: no progress. The gap timer escalates
				// to a full resync — do not tight-loop retries here.
			})
			.finally(() => {
				this.#catchupInFlight = false;
			});
	}

	#armGapTimer(): void {
		if (this.#gapTimer !== null || this.#resyncTriggered) return;
		this.#gapTimer = setTimeout(() => {
			this.#gapTimer = null;
			if (this.#reorder.size > 0) this.#triggerResync();
		}, GAP_TIMEOUT_MS);
		this.#gapTimer.unref?.();
	}

	#clearGapTimer(): void {
		if (this.#gapTimer !== null) {
			clearTimeout(this.#gapTimer);
			this.#gapTimer = null;
		}
	}

	/** Unrecoverable gap (compaction swallowed it, or the guard timed out):
	 *  the only honest recovery is a full snapshot re-subscribe. The caller
	 *  replaces this store — afterwards this instance only answers skips. */
	#triggerResync(): void {
		if (this.#resyncTriggered) return;
		this.#resyncTriggered = true;
		this.#clearGapTimer();
		try {
			this.#hooks.onResyncRequired?.();
		} catch {
			// The resync hook must never take the store down with it.
		}
	}

	/** Schedule the next render.
	 *
	 *  Two-speed: the FIRST event of a burst flushes on the next microtask
	 *  (identical latency to the old per-frame flush — a token still lands in
	 *  the same tick), then a {@link FLUSH_COALESCE_MS} window opens during
	 *  which further events only accumulate. The window's timer flushes them
	 *  and re-arms, so a streaming turn renders at ~10 Hz instead of once per
	 *  rAF (~60 Hz). Every emit re-renders the whole shell, so the old rate
	 *  was the single biggest cost of a live turn. */
	#scheduleFlush(): void {
		// Tracked for the test settle helper: the store owes a render until
		// #flush drains it.
		flushPendingStores.add(this);
		if (this.#flushQueued || this.#flushWindow !== null) return;
		this.#flushQueued = true;
		queueMicrotask(() => {
			this.#flushQueued = false;
			this.#flush();
			this.#openFlushWindow();
		});
	}

	/** Start the coalescing window. Work arriving while it is armed is left in
	 *  {@link #pending} for the timer instead of scheduling another microtask. */
	#openFlushWindow(): void {
		if (this.#flushWindow !== null) return;
		this.#flushWindow = setTimeout(() => {
			this.#flushWindow = null;
			if (this.#pending.length > 0) this.#scheduleFlush();
			else flushPendingStores.delete(this);
		}, FLUSH_COALESCE_MS);
		this.#flushWindow.unref?.();
	}

	#flush(): void {
		const batch = this.#pending;
		this.#pending = [];
		if (batch.length === 0) {
			if (!this.#flushQueued && this.#flushWindow === null) flushPendingStores.delete(this);
			return;
		}
		// Coalesce consecutive message_update envelopes of the same assistant
		// message: only the latest cumulative payload matters (wire messages
		// carry full state, no deltas).
		const collapsed: StreamEvent[] = [];
		for (const ev of batch) {
			const prev = collapsed[collapsed.length - 1];
			if (
				prev &&
				(prev.payload as AgentEvent | undefined)?.type === "message_update" &&
				(ev.payload as AgentEvent | undefined)?.type === "message_update" &&
				(prev.payload as { message?: { timestamp?: unknown } }).message?.timestamp ===
					(ev.payload as { message?: { timestamp?: unknown } }).message?.timestamp
			) {
				collapsed[collapsed.length - 1] = ev;
			} else if (
				prev &&
				(prev.payload as AgentEvent | undefined)?.type === "tool_execution_update" &&
				(ev.payload as AgentEvent | undefined)?.type === "tool_execution_update" &&
				(prev.payload as { toolCallId?: unknown }).toolCallId ===
					(ev.payload as { toolCallId?: unknown }).toolCallId
			) {
				collapsed[collapsed.length - 1] = ev;
			} else {
				collapsed.push(ev);
			}
		}
		let changed = false;
		for (const ev of collapsed) changed = this.#applyNow(ev) || changed;
		// Nothing observable changed (every frame was another session's
		// subagent traffic): skip the rebuild entirely — a new snapshot object
		// would re-render every subscriber for no reason.
		if (changed) this.#commit();
	}

	/** Rebuild the snapshot and notify subscribers. One call per batch. */
	#commit(): void {
		this.#snapshot = this.#buildSnapshot();
		this.#emit();
	}

	/** Project one SubagentProgressPayload into #progress + #agents (the
	 *  live agent-progress path AND the subscribe-time hydration seed share
	 *  it). Returns false when the payload is malformed. No notifications,
	 *  no snapshot rebuild — callers own both. */
	#upsertSubagentProgress(wrapper: SubagentProgressPayload): boolean {
		const p = wrapper?.progress as AgentProgress | undefined;
		if (!wrapper || !p || typeof p.id !== "string") return false;
		this.#progress.set(p.id, wrapper);
		// The daemon attaches the subagent's session file to the progress
		// envelope (task/executor emits it with every frame); hasSessionFile
		// gates the SubagentPanel transcript polling, so it must land on the
		// snapshot. Upgrade-only on existing rows: a session file, once
		// created, never goes away.
		const hasSessionFile = wrapper.sessionFile != null;
		const existing = this.#agents.get(p.id);
		const described = p.description?.trim();
		if (existing) {
			existing.status = p.status === "running" ? "running" : "idle";
			existing.lastActivity = Date.now();
			if (hasSessionFile) existing.hasSessionFile = true;
			// The label is generated off the spawn's critical path: the row may
			// first appear with the agent id and learn its sentence a frame later.
			if (described) existing.displayName = described;
			existing.agentName ??= p.agent;
			this.#agents.set(p.id, existing);
			this.#agentsDirty = true;
		} else {
			// First sight of a subagent: synthesize its AgentSnapshot (the
			// daemon stream carries progress but no per-subagent start
			// envelope, so the row appears from the first progress frame).
			// The title is the instance label; `agent` is the definition and
			// belongs in the type chip, not in the row name.
			this.#agents.set(p.id, {
				id: p.id,
				displayName: described || p.id,
				agentName: p.agent,
				kind: "sub",
				parentId: undefined,
				status: p.status === "running" ? "running" : "idle",
				hasSessionFile,
				createdAt: Date.now(),
				lastActivity: Date.now(),
			});
			this.#agentsDirty = true;
		}
		return true;
	}

	/** Core envelope handling: state mutations + materialized view fold. */
	/** Fold one envelope into the store's state. PURE mutation: never rebuilds
	 *  the snapshot and never emits — the caller owns both, so a coalesced
	 *  batch costs one render instead of one per event.
	 *
	 *  Returns true when something observable changed, so the caller can skip
	 *  the rebuild + emit entirely for frames that only carried foreign state
	 *  (another session's subagent progress is the common case). */
	#applyNow(event: StreamEvent): boolean {
		// Authoritative state frames (daemon rebroadcast after revert/abort
		// and the like): the event-driven #working flag can go stale when a
		// turn is aborted without a turn_end — apply isStreaming whenever a
		// state frame arrives so the stop button / thinking line never stay
		// stuck on a phantom working turn.
		if (event.kind === "state") {
			const p = event.payload as { isStreaming?: unknown } | null;
			if (typeof p?.isStreaming === "boolean") {
				this.#working = p.isStreaming;
				if (!p.isStreaming) this.#streaming = false;
			}
			return true;
		}
		// Host-computed projection changes: whole values, already validated by
		// the daemon. One map row per key; no client-side domain folding.
		if (event.kind === "projection") {
			const p = event.payload as { changes?: unknown } | null;
			if (!Array.isArray(p?.changes)) return false;
			let changed = false;
			for (const change of p.changes) {
				if (!change || typeof change !== "object") continue;
				const key = (change as { key?: unknown }).key;
				if (typeof key !== "string") continue;
				this.#projections.set(key, (change as { value?: unknown }).value);
				changed = true;
			}
			return changed;
		}
		// Pending tool approvals — the GUI answers via tool.approve / tool.deny.
		if (event.kind === "approval-request") {
			const p = event.payload as {
				requestId?: unknown;
				tool?: unknown;
				prompt?: unknown;
				origin?: unknown;
				expiresAt?: unknown;
				onceOnly?: unknown;
				alwaysAllow?: { dirs?: unknown; scope?: unknown; roomId?: unknown };
				review?: {
					decision?: unknown;
					reasonCode?: unknown;
					reason?: unknown;
					riskLevel?: unknown;
					model?: unknown;
				};
			};
			if (typeof p?.requestId !== "string") return false;
			const offer = p.alwaysAllow;
			const alwaysAllow =
				offer &&
				Array.isArray(offer.dirs) &&
				offer.dirs.every(dir => typeof dir === "string") &&
				offer.dirs.length > 0
					? {
							dirs: offer.dirs as string[],
							scope: offer.scope === "group" ? ("group" as const) : ("bot" as const),
							...(typeof offer.roomId === "string" ? { roomId: offer.roomId } : {}),
						}
					: undefined;
			const rawReview = p.review;
			const review =
				rawReview &&
				(rawReview.decision === "manual" || rawReview.decision === "reject") &&
				typeof rawReview.reasonCode === "string" &&
				typeof rawReview.reason === "string"
					? {
							decision: rawReview.decision as "manual" | "reject",
							reasonCode: rawReview.reasonCode,
							reason: rawReview.reason,
							...(rawReview.riskLevel === "low" ||
							rawReview.riskLevel === "medium" ||
							rawReview.riskLevel === "high" ||
							rawReview.riskLevel === "critical" ||
							rawReview.riskLevel === null
								? { riskLevel: rawReview.riskLevel as "low" | "medium" | "high" | "critical" | null }
								: {}),
							...(typeof rawReview.model === "string" ? { model: rawReview.model } : {}),
						}
					: undefined;
			const origin =
				p.origin === "interactive" ||
				p.origin === "routine" ||
				p.origin === "webhook" ||
				p.origin === "delegation" ||
				p.origin === "channel"
					? p.origin
					: undefined;
			const expiresAt = typeof p.expiresAt === "number" && Number.isFinite(p.expiresAt) ? p.expiresAt : undefined;
			const onceOnly = p.onceOnly === true ? true : undefined;
			this.#approvals.set(p.requestId, {
				requestId: p.requestId,
				tool: typeof p.tool === "string" ? p.tool : "unknown",
				prompt: typeof p.prompt === "string" ? p.prompt : undefined,
				...(alwaysAllow ? { alwaysAllow } : {}),
				...(review ? { review } : {}),
				...(origin ? { origin } : {}),
				...(expiresAt !== undefined ? { expiresAt } : {}),
				...(onceOnly ? { onceOnly } : {}),
			});
			this.#approvalsDirty = true;
			// The agent is asking the user a question (approval request). The
			// centre note carries the decision identity — see #dispatchApprovalNote.
			this.#dispatchApprovalNote(
				p.requestId,
				typeof p.tool === "string" ? p.tool : "unknown",
				typeof p.prompt === "string" ? p.prompt : undefined,
			);
			dispatchCompanionActivity("question", typeof p.tool === "string" ? p.tool : "", p.requestId, this.#sessionId);
			return true;
		}
		// Settlement broadcast: another device (or this one) answered. Clear
		// the card even when this client did not send the request — otherwise
		// the approval stays on screen after the agent has already moved on.
		if (event.kind === "approval-request-end") {
			const p = event.payload as { requestId?: unknown };
			if (typeof p?.requestId === "string") {
				if (this.#approvals.delete(p.requestId)) this.#approvalsDirty = true;
				// The ask is settled — here, in the chat, or on another device.
				// Its centre row leaves with the request it named, and the live
				// card with it: a decided approval must not keep offering a
				// decision in the feed.
				const key = approvalSourceKey(this.#sessionId, p.requestId);
				removeNotificationHistoryBySource(key);
				dismissActionToastSource(key);
			}
			return true;
		}
		// Non-AgentEvent envelopes: subagent visuals + terminal state.
		if (event.kind === "stream-end") {
			return true;
		}
		if (event.kind === "agent-lifecycle") {
			const p = event.payload as SubagentLifecyclePayload;
			// Cross-session guard (client half of the daemon's ownership
			// routing): a frame tagged for another session must never paint
			// this session's swarm visuals.
			if (p.sessionId !== undefined && p.sessionId !== this.#sessionId) return false;
			if (p.status === "completed") {
				// Completed while the user wasn't looking → keep the marker so
				// the Agents Center row shows it as unviewed until opened.
				// Focus check happens here (event arrival), NOT at render:
				// the daemon drops the lifecycle frame after this branch, so
				// the completion fact is only observable at this instant.
				if (documentUnfocused(ambientDoc())) {
					unviewedCompletedFor(this.#sessionId).add(p.id);
					this.#unviewedDirty = true;
				}
				// Sub-agent finished — notify before the frames are dropped.
				dispatchNotification(
					"subtask",
					this.#notifyCtx({ agentName: p.agent, lastMessage: p.description ?? p.agent }),
					{
						sessionId: this.#sessionId,
						meta: this.#senderMeta(),
					},
				);
				dispatchCompanionActivity("subtask", p.description ?? p.agent, undefined, this.#sessionId);
			}
			this.#lifecycle.set(p.id, p);
			// The lifecycle envelope carries the authoritative session file —
			// upgrade the row's hasSessionFile so the SubagentPanel can fetch
			// the transcript even when the agent's progress frames never
			// carried one (or the file exists from the start). Terminal frame
			// cleanup below drops progress/lifecycle; the #agents row and its
			// hasSessionFile flag survive so the completed-subagent drawer
			// still reads the transcript.
			const lifecycleRow = this.#agents.get(p.id);
			if (lifecycleRow && p.sessionFile != null) {
				lifecycleRow.hasSessionFile = true;
				this.#agents.set(p.id, lifecycleRow);
				this.#agentsDirty = true;
			}
			// Terminal lifecycle: the progress/lifecycle frames are process
			// data for live visuals — without this, long sessions keep one
			// entry per finished subagent forever. The #agents row stays
			// (the panel shows completed subagent history), bounded by the
			// number of subagents rather than their progress frames.
			if (p.status !== "started") {
				this.#progress.delete(p.id);
				this.#lifecycle.delete(p.id);
			} else {
				// Revival / fresh run of a previously marked id: the old
				// "completed-unviewed" fact no longer holds — drop the stale
				// marker so the row can't show "新" while the agent re-runs.
				if (unviewedCompletedFor(this.#sessionId).delete(p.id)) this.#unviewedDirty = true;
			}
			return true;
		}
		if (event.kind === "agent-progress") {
			// The stream carries the EventBus wrapper (SubagentProgressPayload);
			// the AgentProgress lives inside it. AgentsPanel consumes the
			// wrapper shape, keyed by the subagent id.
			const wrapper = event.payload as SubagentProgressPayload;
			if (wrapper.sessionId !== undefined && wrapper.sessionId !== this.#sessionId) return false;
			if (!this.#upsertSubagentProgress(wrapper)) return false;
			return true;
		}
		// Idle recap (daemon recap.enabled parity): the latest summary text, kept
		// until the next wire activity supersedes it.
		if (event.kind === "recap") {
			const p = event.payload as { text?: unknown; at?: unknown };
			if (typeof p?.text !== "string") return false;
			this.#recap = { text: p.text, at: typeof p.at === "number" ? p.at : Date.now() };
			return true;
		}
		// A memory write landed somewhere in this session. Not a transcript row —
		// the island shows it for a couple of seconds and forgets it, so it rides
		// its own field instead of becoming an entry nobody can edit.
		if (event.kind === "memory-activity") {
			const p = event.payload as {
				kind?: unknown;
				backend?: unknown;
				scope?: unknown;
				count?: unknown;
				at?: unknown;
			};
			if (typeof p?.kind !== "string" || typeof p.backend !== "string" || typeof p.scope !== "string") return false;
			this.#memoryActivity = {
				seq: ++this.#memoryActivitySeq,
				kind: p.kind,
				backend: p.backend,
				scope: p.scope,
				...(typeof p.count === "number" ? { count: p.count } : {}),
				at: typeof p.at === "number" ? p.at : Date.now(),
			};
			return true;
		}
		const payload = event.payload as AgentEvent | undefined;
		if (!payload || typeof payload !== "object") {
			// Non-AgentEvent envelopes (state snapshots from resume etc.) are
			// already folded into the snapshot by the daemon — nothing to do.
			return true;
		}
		const ev = payload as AgentEvent;
		// The daemon echoed the send identity it stored (idempotency): the
		// optimistic row is keyed by the SAME identity, so once the authoritative
		// entry carries it both are one virtual row. Clearing the echo here (not
		// later) keeps that true for the whole ack — including the turn's own
		// streaming updates — instead of listing the row twice until turn end.
		if (ev.type === "message_start" && ev.message.role === "user") {
			const echoed = (ev.message as { requestIdentity?: unknown }).requestIdentity;
			// Any identity on the ack means the daemon knows identities: it is
			// the exact answer, and a different one belongs to another send (a
			// content signature must not claim it). Without one, the daemon is
			// older and the signature below is the only answer available.
			if (typeof echoed === "string") {
				if (echoed === this.#optimisticUser?.requestIdentity) this.#clearOptimisticUser();
			} else if (this.#optimisticSignature() === this.#signatureOf(ev.message)) {
				this.#clearOptimisticUser();
			}
		}
		switch (ev.type) {
			case "message_start": {
				// The view folds the assistant message into entries right here
				// (message_start), so no stream ghost is kept — a separate ghost
				// row rendered beside the entry duplicated the message while
				// streaming (user: two identical rows, both with orb + 思考).
				if (ev.message.role === "assistant") this.#streaming = true;
				// The user's own message (optimistic emit — arrives ~30ms after
				// send) marks the turn as working immediately, so the indicator
				// never lags the bubble: agent_start / turn_start can be seconds
				// away (auto-thinking classification + provider prep). turn_end /
				// agent-end state frames reset it.
				else if (ev.message.role === "user") {
					this.#working = true;
					// 乐观回显接管:daemon 的 user message_start 到达 → 按内容
					// 签名匹配本地乐观条目 → 移除,由权威 entry 渲染(签名
					// 不匹配说明是历史/他处消息,乐观条目留待 turn 结束清理)。
					const m = ev.message;
					const text =
						typeof m.content === "string"
							? m.content
							: (m.content ?? [])
									.filter(c => c.type === "text")
									.map(c => (c.type === "text" ? c.text : ""))
									.join("");
				}
				break;
			}
			case "message_update": {
				// Entry updates flow through the view (immutable upsert), so the
				// transcript row re-renders with the streamed content directly.
				break;
			}
			case "message_end": {
				// Final message folds into the view like any update. A finished
				// assistant text reply (no pending tool call) = turn completion.
				const m = ev.message;
				if (m.role === "assistant") {
					const blocks = m.content;
					const hasText = blocks.some(b => b.type === "text");
					const hasTools = blocks.some(b => b.type === "toolCall");
					if (hasText && !hasTools) {
						// NOTE: no completion NOTIFICATION here any more (issue
						// #14) — a run that used tools ended with no toast at
						// all, and a text-only reply double-fired with
						// agent_end. Completion is dispatched once at
						// agent_end; the pet activity still trails the reply.
						const text = assistantText(m);
						dispatchCompanionActivity("completed", text, undefined, this.#sessionId);
					}
				}
				break;
			}
			case "tool_execution_start": {
				const t = ev as {
					type: "tool_execution_start";
					toolCallId: string;
					toolName: string;
					args: unknown;
					intent?: string;
				};
				this.#activeTools = new Map(this.#activeTools);
				this.#activeTools.set(t.toolCallId, {
					toolCallId: t.toolCallId,
					toolName: t.toolName,
					args: t.args,
					intent: t.intent,
					startedAt: Date.now(),
				});
				break;
			}
			case "tool_execution_update": {
				const t = ev as {
					type: "tool_execution_update";
					toolCallId: string;
					args: unknown;
					partialResult: unknown;
				};
				const existing = this.#activeTools.get(t.toolCallId);
				if (existing) {
					// New object + new Map: EntryRow memo compares active.get(id)
					// by reference, and in-place mutation left the streaming
					// tool card frozen until some other snapshot field moved.
					this.#activeTools = new Map(this.#activeTools);
					this.#activeTools.set(t.toolCallId, {
						...existing,
						args: t.args ?? existing.args,
						partialResult: t.partialResult,
					});
				}
				break;
			}
			case "tool_execution_end": {
				const t = ev as { type: "tool_execution_end"; toolCallId: string; isError?: boolean };
				const toolName = this.#activeTools.get(t.toolCallId)?.toolName;
				this.#activeTools = new Map(this.#activeTools);
				this.#activeTools.delete(t.toolCallId);
				// Tool result arrived — soft tick (effects prefs gate it).
				sfxFor("tool");
				if (t.isError) {
					// Tool-call errors no longer fire system notifications or
					// pet bubbles (user-visible popups), but the error sound
					// stays audible so the failure is still heard.
					sfxFor("error");
				} else if (toolName === "edit" || toolName === "write") {
					this.#turnFileChanged = true;
				} else if (toolName === "knowledge") {
					// The model just wrote the project-knowledge store the right
					// panel renders (notes/todos/plans share one store between
					// the `knowledge` tool and `notes.*`/`todos.*`/`plans.*` RPC).
					// Nothing else tells a mounted panel its lists are stale —
					// it loaded on mount and would keep showing the pre-turn
					// contents (notes the agent saved never appeared; user:
					// 面板内容和模型侧项目笔记工具没啥关系). Same GUI-local event
					// the selection toolbar's "add to notes" already dispatches.
					if (typeof window !== "undefined") {
						window.dispatchEvent(new CustomEvent("musepi-notes-changed"));
					}
				}
				break;
			}
			case "turn_start":
			case "agent_start":
				// A run is live from its first model call until agent_end.
				// turn_end fires per tool batch INSIDE one run — clearing
				// #working there flipped the composer's stop capsule back
				// to the send arrow during provider prep between rounds
				// (user report). Only agent_end / authoritative state
				// frames end a run.
				this.#working = true;
				// A previous turn's completion toast for this session is now
				// obsolete — clear it so "已完成任务" never sits above a live
				// turn's "需要输入" or working state.
				dismissSessionCompletionToast(this.#sessionId);
				break;
			case "turn_end":
				// Mid-run boundary: streaming pauses, the run does not.
				this.#streaming = false;
				break;
			case "agent_end": {
				// Agent run finished (opencode turn-complete parity): the
				// "ready" cue — once per run, NOT per model-call turn
				// (turn_end fires per tool batch inside one run). Aborted
				// runs get the stop cue instead; errors have their own.
				// Run truly over — this (not turn_end) retires the stop
				// capsule; aborted runs rely on the stopReason frame below.
				this.#working = false;
				this.#streaming = false;
				// Run 结束:乐观回显仍未匹配(daemon 没回推同名 user 消息)
				// → 发送被吞/失败,清掉本地幽灵,不留占位。
				if (this.#optimisticUser) this.#clearOptimisticUser();
				const t = ev as {
					type: "agent_end";
					messages?: Array<{
						role?: string;
						stopReason?: string;
						content?: ReadonlyArray<{ type?: string; text?: string }>;
					}>;
				};
				const last = [...(t.messages ?? [])].reverse().find(m => m.role === "assistant");
				const stopReason = last?.stopReason;
				if (stopReason !== "aborted" && stopReason !== "error") {
					// One desktop completion toast per finished run (issue
					// #14). Dispatch owns the single audible cue: the system
					// notification sound when enabled, otherwise the in-app
					// palette sound (which still plays with notifications off).
					dispatchNotification("completion", this.#notifyCtx({ lastMessage: assistantText(last) }), {
						sessionId: this.#sessionId,
						meta: this.#senderMeta(),
					});
				}
				// Freeze this run's total into the GUI-lifetime registry: the
				// store is recreated on every session switch, so without this
				// the totals would die with the disposed instance. (The daemon
				// records the same at agent_end in its own view — the registry
				// covers the window before a daemon restart picks that up.)
				const rec = roundDurationRecord(this.#view.snapshot().entries);
				if (rec) this.#roundDurations.set(rec.turnStartMs, rec.durationMs);
				// The turn changed files: announce once at run end so surfaces
				// that track working-tree state (the auto-open-Git preference)
				// can react per turn instead of per tool call.
				if (this.#turnFileChanged) {
					this.#turnFileChanged = false;
					if (typeof window !== "undefined") {
						window.dispatchEvent(new CustomEvent("musepi-session-files-changed"));
					}
				}
				break;
			}
			case "prompt_dropped": {
				// Daemon-synthetic: the prompt never reached the agent (usage
				// preflight denial / abort raced turn setup) — the daemon hands
				// the typed text back instead of losing the send. Drop the
				// optimistic echo that will never be claimed (signature match)
				// and restore the text into the composer (prepended to any
				// draft, TUI setDraft parity), so the user can resend as-is.
				const pd = ev as {
					text?: unknown;
					reason?: unknown;
					images?: Array<{ type: "image"; data: string; mimeType: string }>;
				};
				const droppedText = typeof pd.text === "string" ? pd.text : "";
				const droppedReason = typeof pd.reason === "string" ? pd.reason.trim() : "";
				const droppedImages = Array.isArray(pd.images) ? pd.images : undefined;
				this.discardOptimisticEcho(droppedText, droppedImages as never);
				if (typeof window !== "undefined" && droppedReason) {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: droppedReason }));
				}
				if (typeof window !== "undefined" && (droppedText.length > 0 || (droppedImages?.length ?? 0) > 0)) {
					window.dispatchEvent(
						new CustomEvent("musepi-gui-restore-prompt", {
							detail: {
								text: droppedText,
								...(droppedImages && droppedImages.length > 0 ? { images: droppedImages } : {}),
								mode: "prepend",
							},
						}),
					);
				}
				break;
			}
			case "turn_changes_recorded": {
				// Daemon-synthetic: the turn-change recorder finalized this run's
				// file snapshot and journaled the announcement. Wake mounted sur-
				// faces (turn review) to re-read session.turnChanges — the autho-
				// ritative path. (agent_end's musepi-session-files-changed stays
				// for older daemons that never announce.)
				const tc = ev as { turnSeq?: unknown };
				if (typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("musepi-turn-changes-recorded", {
							detail: { turnSeq: typeof tc.turnSeq === "number" ? tc.turnSeq : null },
						}),
					);
				}
				break;
			}
			case "session_leaf_moved": {
				// Daemon broadcast after RPC session.branchAt (撤回/编辑/重试/
				// branch switch): the session tree leaf moved IN PLACE, so the
				// daemon's active path — the thing the transcript is supposed
				// to render — changed without any entry being appended.
				// Newer daemons ship `pathEntries`: the active path in view-key
				// space. Re-anchor LOCALLY by folding those rows into the
				// current view — a session.resume re-fetch only returns the
				// newest TAIL window, so on long sessions it handed back the
				// tail we just rewound away from (撤回 looked like a no-op).
				// Rows the store already holds are deduped by id; siblings /
				// the dropped tail stay in the view (the map still shows them
				// as a branch). Older daemons without pathEntries degrade to
				// the onLeafMoved hook (session.resume re-fetch).
				const lm = ev as {
					leafId?: unknown;
					path?: unknown;
					pathEntries?: unknown;
				};
				if (Array.isArray(lm.pathEntries)) {
					// Empty array = rewound to the session root (active path is
					// empty): nothing to fold, but the contract IS supported —
					// skip the session.resume re-fetch below.
					if (lm.pathEntries.length > 0) this.#reanchorPath(lm.pathEntries as SessionEntry[]);
					break;
				}
				const leafId = lm.leafId;
				this.#hooks.onLeafMoved?.(typeof leafId === "string" ? leafId : null);
				break;
			}
			case "notice":
			case "notice_dismiss":
			case "auto_retry_start":
			case "auto_retry_end":
			case "auto_compaction_start":
			case "auto_compaction_end": {
				// A lane that hides compaction marks drops both directions: the
				// "compacting context" toast never appears, and the matching
				// dismiss is skipped too so it cannot clear some other lane's
				// notice that happens to share the source key.
				if (
					(ev.type === "auto_compaction_start" || ev.type === "auto_compaction_end") &&
					this.#hooks.showsCompactionMarks?.() === false
				) {
					break;
				}
				// The store is per-session, so the caller's own id is the note's
				// origin conversation.
				const action = sessionNoticeForEvent(ev, this.#sessionId, this.#senderMeta());
				if (!action) break;
				if ("dismiss" in action) dismissActionToastSource(action.dismiss);
				else pushActionToast(action.toast);
				break;
			}
			default:
				break;
		}
		// Any new wire activity supersedes the idle recap (TUI parity).
		this.#recap = null;
		this.#view.apply(ev);
		// The caller owns the snapshot rebuild + emit (see the method doc).
		return true;
	}

	dispose(): void {
		this.#historyEpoch += 1;
		this.#historyRequest = null;
		this.#historyLoading = false;
		this.#restoredEntries.clear();
		this.#restoreAttempted.clear();
		this.#clearGapTimer();
		if (this.#flushWindow !== null) {
			clearTimeout(this.#flushWindow);
			this.#flushWindow = null;
		}
		flushPendingStores.delete(this);
		this.#listeners.clear();
	}

	/** Remove a resolved/denied approval from the pending set. */
	dismissApproval(requestId: string): void {
		if (this.#approvals.delete(requestId)) {
			this.#approvalsDirty = true;
			this.#snapshot = this.#buildSnapshot();
			this.#emit();
		}
	}

	/** Clear a subagent's unviewed-completed marker (user opened its drawer /
	 *  actively looked at its row). No-op when the id was never marked. */
	markAgentViewed(agentId: string): void {
		const unviewed = unviewedCompletedFor(this.#sessionId);
		if (unviewed.delete(agentId)) {
			this.#unviewedDirty = true;
			this.#snapshot = this.#buildSnapshot();
			this.#emit();
		}
	}
}

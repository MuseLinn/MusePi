/**
 * Session domain — the MusePi session tree (id/parentId hierarchy), subscribe
 * stream, send, archive/rename/label.
 *
 * Maps to coding-agent session layer: `SessionManager` /
 * `session/session-entries.ts` (`getTree()` → `SessionTreeNode[]`) and
 * `sdk.ts` `createAgentSession()` for session creation.
 */
import { Type } from "@sinclair/typebox";
import { sessionSnapshot } from "../events";
import type { MethodEntry } from "../index";

const sessionId = Type.String({ minLength: 1, description: "Session entry id" });

const sessionPresenceSchema = Type.Object({
	sessionId,
	phase: Type.String(),
	working: Type.Boolean(),
	live: Type.Boolean(),
	paused: Type.Boolean(),
	activeTool: Type.Union([Type.String(), Type.Null()]),
	pendingApprovals: Type.Integer({ minimum: 0 }),
	pendingQuestions: Type.Integer({ minimum: 0 }),
	updatedAt: Type.String(),
});

/** Create a new session in the daemon (lazy-loads the agent runtime). */
export const sessionCreate = {
	method: "session.create",
	auth: "local",
	params: Type.Object({
		cwd: Type.Optional(Type.String()),
		title: Type.Optional(Type.String()),
	}),
	result: Type.Object({ sessionId: Type.String() }),
	impl: "createAgentSession() (daemon runtime)",
} satisfies MethodEntry;

/** The seat a session's agent runs in — the daemon's own fact, not a label.
 *  `id` is the contract (`coder` workbench / `subagent` task child /
 *  `advisor`); a client localizes it and renders an id it does not know from
 *  the row's `agentName` or the id itself. */
const agentRoleSchema = Type.Object({
	id: Type.String({ minLength: 1 }),
	name: Type.Optional(Type.String()),
	/** Bot (or room) id when the seat belongs to one — surfaces address it. */
	ownerId: Type.Optional(Type.String({ minLength: 1 })),
});

/** Host-owned read state of one session (`sessionStatus.list` / the read-reason
 *  projection `session.list` embeds on every row). */
const sessionReadStateSchema = Type.Object({
	sessionId,
	unread: Type.Boolean(),
	/** Unread AND the latest completed turn failed — the red sidebar marker. */
	failed: Type.Boolean(),
	manualUnread: Type.Boolean(),
	completedTurn: Type.Integer({ minimum: 0 }),
	readTurn: Type.Integer({ minimum: 0 }),
	completedAt: Type.Optional(Type.String()),
});

export const sessionList = {
	method: "session.list",
	auth: "session",
	params: Type.Object({
		scope: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("all")], { default: "active" })),
		/** Read exactly one row (the chat capsule reads its own session).
		 *  An unknown id returns `[]`, the same answer as a list without it. */
		sessionId: Type.Optional(sessionId),
	}),
	result: Type.Array(
		Type.Object({
			id: sessionId,
			parentId: Type.Union([Type.String(), Type.Null()]),
			title: Type.Optional(Type.String()),
			label: Type.Optional(Type.String()),
			kind: Type.String(),
			timestamp: Type.String(),
			children: Type.Any({ description: "Recursive SessionTreeNode[]" }),
			/** Cross-session metadata (daemon materialized view). */
			model: Type.Optional(Type.String()),
			messageCount: Type.Optional(Type.Integer({ minimum: 0 })),
			cwd: Type.Optional(Type.String()),
			/** Structured session presence; the same shape as `session.presence`. */
			presence: Type.Optional(sessionPresenceSchema),
			/** Hierarchical child transcript (the sidebar nests it). */
			subagent: Type.Optional(Type.Boolean()),
			/** Advisor transcript: rendered as an advisor and read-only. */
			advisor: Type.Optional(Type.Boolean()),
			/** Subagent definition name (`session_init.agent`); the row title is
			 *  the instance id and cannot answer "which subagent is this". */
			agentName: Type.Optional(Type.String()),
			/** The seat this session's agent runs in; always present. */
			agentRole: agentRoleSchema,
			/** Child subagent transcripts (advisors excluded) — >0 shows the
			 *  sidebar's expand chevron. Counted over the whole listing, so a
			 *  `sessionId`-scoped parent row still reports its subagents. */
			agentCount: Type.Optional(Type.Integer({ minimum: 0 })),
			/** Host-owned read state; `sessionStatus.mark` mutates the same record. */
			read: Type.Optional(sessionReadStateSchema),
			/** Lifecycle tail (`complete` / `interrupted` / …), for coloring. */
			status: Type.Optional(Type.String()),
			/** Set when a cron schedule owns the session. */
			source: Type.Optional(Type.String({ description: '"cron" when a schedule owns the row' })),
			working: Type.Optional(Type.Boolean()),
			live: Type.Optional(Type.Boolean()),
			updatedAt: Type.Optional(Type.String()),
			modeId: Type.Optional(Type.String()),
			paused: Type.Optional(Type.Boolean()),
		}),
	),
	impl: "SessionManager.getTree() / session/session-entries.ts",
} satisfies MethodEntry;

/** Current presence for one session, live or archived. */
export const sessionPresence = {
	method: "session.presence",
	auth: "session",
	params: Type.Object({ sessionId }),
	result: sessionPresenceSchema,
	impl: "deriveSessionPresence() (daemon runtime)",
} satisfies MethodEntry;

const summaryIntentSchema = Type.Object({
	title: Type.String(),
	initialIntent: Type.String(),
	progress: Type.Array(Type.String()),
	nextSteps: Type.Array(Type.Object({ what: Type.String(), why: Type.String(), expect: Type.String() })),
	ranges: Type.Array(Type.Array(Type.Integer())),
	status: Type.Union([Type.Literal("active"), Type.Literal("completed"), Type.Literal("abandoned")]),
	verified: Type.Union([Type.Boolean(), Type.Null()]),
	lastTouchedTurn: Type.Integer(),
	originTurn: Type.Union([Type.Integer(), Type.Null()]),
});

const sessionSummarySchema = Type.Object({
	intents: Type.Array(summaryIntentSchema),
	constraints: Type.Array(Type.String()),
});

/** Intent summary for one session: what it is doing, not what was said.
 *
 *  `generate: true` spends one background model call and then reads; without it
 *  the call is free and returns null when no fresh summary exists. A null result
 *  is a normal state (a short session, or a failed pass), never an error. */
export const sessionSummary = {
	method: "session.summary",
	auth: "session",
	params: Type.Object({
		sessionId,
		generate: Type.Optional(Type.Boolean({ description: "Spend one background model call before reading" })),
	}),
	result: Type.Union([sessionSummarySchema, Type.Null()]),
	impl: "SummaryService (daemon runtime)",
} satisfies MethodEntry;

export const sessionSubscribe = {
	method: "session.subscribe",
	auth: "session",
	params: Type.Object({
		sessionId,
		/** Last seq the client applied; server starts after it (incremental catch-up). */
		lastSeq: Type.Optional(Type.Integer({ minimum: 0 })),
	}),
	result: Type.Object({
		/** Stream handle; server pushes SessionStreamEvent envelopes (kind+seq). */
		stream: Type.String(),
		initial: sessionSnapshot,
	}),
	impl: "createAgentSession() → AgentSessionEvent stream (runtime)",
} satisfies MethodEntry;

/** Cancel a subscription (server stops pushing; stream handle becomes invalid). */
export const sessionCancel = {
	method: "session.cancel",
	auth: "session",
	params: Type.Object({
		stream: Type.String(),
	}),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "stream teardown (runtime)",
} satisfies MethodEntry;

/**
 * Reconnect with an opaque cursor: server replays a fresh snapshot plus
 * deltas after the cursor (incremental catch-up, mirrors replication-shrink
 * semantics from collab).
 */
export const sessionResume = {
	method: "session.resume",
	auth: "session",
	params: Type.Object({
		sessionId,
		cursor: Type.Optional(Type.Integer({ minimum: 0 })),
	}),
	result: Type.Object({
		stream: Type.String(),
		snapshot: sessionSnapshot,
		/** True when deltas before `cursor` were compacted away; client must
		 *  refresh any local view it derived from the pre-cursor tail. */
		compactedThrough: Type.Optional(Type.Boolean()),
	}),
	impl: "replication-shrink + session replay (runtime)",
} satisfies MethodEntry;

export const sessionSend = {
	method: "session.send",
	auth: "session",
	params: Type.Object({
		sessionId,
		text: Type.String(),
		attachments: Type.Optional(Type.Array(Type.Object({ kind: Type.String(), data: Type.String() }))),
		/** delivery semantics: plain prompt, live steer (no new turn), or follow-up (continues current turn). */
		deliverAs: Type.Optional(
			Type.Union([Type.Literal("prompt"), Type.Literal("steer"), Type.Literal("followUp")], {
				default: "prompt",
			}),
		),
	}),
	result: Type.Object({ accepted: Type.Boolean() }),
	impl: "AgentSession.sendUserMessage(content, {deliverAs}) (runtime)",
} satisfies MethodEntry;

export const sessionFork = {
	method: "session.fork",
	auth: "local",
	params: Type.Object({ sessionId }),
	result: Type.Object({ ok: Type.Boolean(), newSessionId: Type.Optional(Type.String()) }),
	impl: "AgentSession.fork() (runtime)",
} satisfies MethodEntry;

export const sessionBranch = {
	method: "session.branch",
	auth: "local",
	params: Type.Object({
		sessionId,
		entryId: sessionId,
	}),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "AgentSession.branch(entryId) (runtime)",
} satisfies MethodEntry;

export const sessionAbort = {
	method: "session.abort",
	auth: "local",
	params: Type.Object({ sessionId }),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "AgentSession.abort() (runtime)",
} satisfies MethodEntry;

export const sessionArchive = {
	method: "session.archive",
	auth: "local",
	params: Type.Object({ sessionId }),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "SessionManager.archive()",
} satisfies MethodEntry;

export const sessionRename = {
	method: "session.rename",
	auth: "local",
	params: Type.Object({
		sessionId,
		title: Type.String(),
	}),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "SessionManager.rename()",
} satisfies MethodEntry;

export const sessionLabel = {
	method: "session.label",
	auth: "local",
	params: Type.Object({
		sessionId,
		/** undefined removes the label (tree-selector Shift+L semantics). */
		label: Type.Optional(Type.String()),
	}),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "session tree label (TreeSelectorComponent)",
} satisfies MethodEntry;

export const sessionTree = {
	method: "session.tree",
	auth: "session",
	params: Type.Object({}),
	result: Type.Any({ description: "SessionTreeNode[] — flat-indent render data (MusePi /tree)" }),
	impl: "SessionManager.getTree()",
} satisfies MethodEntry;

/**
 * Close a live session: dispose the running AgentSession (memory + timers).
 * The journal and materialized view are retained — the session becomes
 * history, still listed and resumable as snapshot-only.
 */
export const sessionClose = {
	method: "session.close",
	auth: "session",
	params: Type.Object({ sessionId }),
	result: Type.Object({ ok: Type.Boolean() }),
	impl: "DaemonSessionHost.close() (runtime)",
} satisfies MethodEntry;

/**
 * Cross-session message search over the materialized view (daemon). Returns
 * matching messages grouped by session, newest first.
 */
export const sessionSearch = {
	method: "session.search",
	auth: "session",
	params: Type.Object({
		query: Type.String({ minLength: 1 }),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
	}),
	result: Type.Object({
		matches: Type.Array(
			Type.Object({
				sessionId,
				seq: Type.Integer({ minimum: 0 }),
				role: Type.String(),
				model: Type.Optional(Type.String()),
				content: Type.String(),
				timestamp: Type.Integer(),
			}),
		),
		/** Hit counts grouped by session (newest first). */
		sessions: Type.Array(
			Type.Object({
				sessionId,
				messageCount: Type.Integer({ minimum: 0 }),
			}),
		),
	}),
	impl: "ViewStore.search() (daemon runtime)",
} satisfies MethodEntry;

export const sessionMethods: MethodEntry[] = [
	sessionCreate,
	sessionClose,
	sessionSearch,
	sessionList,
	sessionPresence,
	sessionSummary,
	sessionSubscribe,
	sessionCancel,
	sessionResume,
	sessionSend,
	sessionFork,
	sessionBranch,
	sessionAbort,
	sessionArchive,
	sessionRename,
	sessionLabel,
	sessionTree,
];

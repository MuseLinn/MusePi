/**
 * Session stream contract — subscribe/resume envelope + event union.
 *
 * Architecture risk #1: the Phase 2 contract MUST cover incremental deltas,
 * cancel, reconnect, approval and subagent events. Tightening these later
 * would break generated types.
 *
 * Design: the ENVELOPE is runtime-validated with TypeBox (kind/seq); payloads
 * are typed by reference to pi-wire (SessionEntry / SessionState / AgentEvent
 * / AgentProgress / SubagentLifecyclePayload) — no mirrored schemas, so the
 * duplicated-implementation problem Phase 1 removed does not come back. The
 * payload field stays `unknown` at runtime; the type layer below pins it.
 *
 * seq is a monotonically increasing per-stream sequence. Reconnect hands the
 * last seen seq to session.resume, which replays a snapshot plus deltas after
 * it (mirrors collab replication-shrink).
 */

import type {
	AgentEvent,
	AgentSnapshot,
	ConnectorRequestEndPayload,
	ConnectorRequestPayload,
	HelperCardPayload,
	SecretProxyApprovalEndPayload,
	SecretProxyApprovalPayload,
	SecretRequestEndPayload,
	SecretRequestPayload,
	SessionEntry,
	SessionHeader,
	SessionProjectionChange,
	SessionProjectionSnapshot,
	SessionState,
	SubagentLifecyclePayload,
	SubagentProgressPayload,
} from "@musepi/pi-wire";
import { Type } from "@sinclair/typebox";

/** Wire shape of one multi-question ask-dialog question (mode "dialog"). */
export interface AskDialogQuestionWire {
	id: string;
	question: string;
	header?: string;
	options: { label: string; description?: string; preview?: string }[];
	multi?: boolean;
	recommended?: number;
}

/**
 * Session-scoped extension hot-reload notification (P5 HMR v2): the daemon
 * pushes this to a session's subscribers after a loaded extension entry was
 * hot-reloaded in that session. Not part of the pi-wire AgentEvent union — a
 * reload is daemon/session state, not agent-loop state — so it rides the wire
 * envelope under its own discriminator.
 */
export interface ExtensionReloadedEvent {
	type: "extensions.reloaded";
	extensionPath: string;
	removedTools: string[];
	errors: string[];
	/** True when the reload was parked (session was streaming) and performed at agent_end. */
	deferred: boolean;
	at: number;
}

/** Runtime-validated envelope (kind + seq); payload is pinned by the type layer. */
export const sessionStreamEnvelope = Type.Object({
	kind: Type.Union([
		Type.Literal("entry"),
		Type.Literal("event"),
		Type.Literal("state"),
		Type.Literal("approval-request"),
		Type.Literal("ask-request"),
		Type.Literal("secret-request"),
		Type.Literal("secret-request-end"),
		Type.Literal("secret-proxy-approval"),
		Type.Literal("secret-proxy-approval-end"),
		Type.Literal("connector-request"),
		Type.Literal("connector-request-end"),
		Type.Literal("mail-send-request"),
		Type.Literal("mail-send-request-end"),
		Type.Literal("mail-connect-request"),
		Type.Literal("mail-connect-request-end"),
		Type.Literal("computer-handoff-request"),
		Type.Literal("computer-handoff-request-end"),
		Type.Literal("code-request"),
		Type.Literal("code-request-end"),
		Type.Literal("browser-handoff"),
		Type.Literal("browser-handoff-end"),
		Type.Literal("credential-use-request"),
		Type.Literal("credential-use-request-end"),
		Type.Literal("helper-started"),
		Type.Literal("helper-updated"),
		Type.Literal("helper-completed"),
		Type.Literal("orchestrator_phase_changed"),
		Type.Literal("mcp-auth-request"),
		Type.Literal("mcp-auth-request-end"),
		Type.Literal("agent-lifecycle"),
		Type.Literal("agent-progress"),
		Type.Literal("pause-state"),
		Type.Literal("global-pause-state"),
		Type.Literal("stream-end"),
		Type.Literal("recap"),
		Type.Literal("title"),
		Type.Literal("suggestion"),
		Type.Literal("projection"),
	]),
	seq: Type.Integer({ minimum: 0 }),
	payload: Type.Unknown(),
});

/** The typed event union — payloads reference pi-wire types directly. */
export type SessionStreamEvent =
	| { kind: "entry"; seq: number; payload: SessionEntry }
	| { kind: "event"; seq: number; payload: AgentEvent | ExtensionReloadedEvent }
	| { kind: "state"; seq: number; payload: SessionState }
	| {
			kind: "approval-request";
			seq: number;
			payload: { requestId: string; tool: string; args: unknown; scope?: string; prompt?: string };
	  }
	// Settlement broadcast: every device clears the card, including the one
	// that did not answer. The first resolve wins.
	| {
			kind: "approval-request-end";
			seq: number;
			payload: { requestId: string; approved: boolean; note?: string };
	  }
	// ask tool question / custom input pushed to the GUI (TUI ask parity):
	// the client answers via session.askAnswer. Single select/input keep the
	// flat shape; multi-question dialogs (ask `questions: [...]`) carry the
	// questions array and answer with an ExtensionAskDialogResult-shaped
	// payload via session.askAnswer.
	| {
			kind: "ask-request";
			seq: number;
			payload:
				| {
						requestId: string;
						title: string;
						options: string[] | null;
						multi: boolean;
						mode: "select" | "input";
				  }
				| {
						requestId: string;
						title: string;
						mode: "dialog";
						questions: AskDialogQuestionWire[] | null;
				  };
	  }
	// Settlement broadcast for an ask (including a cancel). Same rationale as
	// approval-request-end: the card is app-level state, not a transcript row.
	| { kind: "ask-request-end"; seq: number; payload: { requestId: string } }
	// Agent secret card: `fill` collects a new value. `allow` stays in the wire
	// contract for future consent hosts, but the current tool never pushes it
	// (a stored, decryptable value answers immediately). The value never rides
	// this envelope; the client sends it to `secret.answer`, and this event only
	// carries the request metadata.
	| { kind: "secret-request"; seq: number; payload: SecretRequestPayload }
	// Settlement broadcast for a secret card (including timeout/cancel).
	| { kind: "secret-request-end"; seq: number; payload: SecretRequestEndPayload }
	// Local credential proxy asks whether a request outside an entry's allowlist
	// may use the real value (once / add rule / deny). Carries no secret values.
	| { kind: "secret-proxy-approval"; seq: number; payload: SecretProxyApprovalPayload }
	| { kind: "secret-proxy-approval-end"; seq: number; payload: SecretProxyApprovalEndPayload }
	// The agent asked for a connector it is not connected to. The card decides
	// whether to connect; enabling runs the same `connectors.connect` the
	// settings page uses, inside the parked tool call.
	| { kind: "connector-request"; seq: number; payload: ConnectorRequestPayload }
	| { kind: "connector-request-end"; seq: number; payload: ConnectorRequestEndPayload }
	// A mail send parked on the person's confirmation card (first send to a
	// recipient). The client answers via `mail.sendAnswer`; the actual SMTP
	// send happens daemon-side only after "send" settles the wait.
	| {
			kind: "mail-send-request";
			seq: number;
			payload: {
				requestId: string;
				accountKind: "user" | "bot";
				from: string;
				to: string[];
				subject: string;
				text: string;
				tag?: string;
				attachmentNames: string[];
				botId?: string;
			};
	  }
	// Settlement broadcast for a mail send confirmation (including timeout).
	| { kind: "mail-send-request-end"; seq: number; payload: { requestId: string } }
	// A conversational mail connect parked on the person (OAuth browser
	// sign-in or password card). The client answers via
	// `mail.connectPassword` / `mail.connectOAuth` + `mail.connectResolve`.
	| {
			kind: "mail-connect-request";
			seq: number;
			payload: {
				requestId: string;
				mode: "oauth" | "password";
				provider?: "google" | "microsoft";
				kind?: "user" | "bot";
				botId?: string;
				clientId?: string;
			};
	  }
	// Settlement broadcast for a mail connect (including timeout cancel).
	| { kind: "mail-connect-request-end"; seq: number; payload: { requestId: string } }
	// A bot handed a computer step to the person (`computer_handoff`): the
	// run is parked until they hand back. The client answers via
	// `computer.handoffAnswer`.
	| {
			kind: "computer-handoff-request";
			seq: number;
			payload: { requestId: string; reason: string; botId?: string };
	  }
	// Settlement broadcast for a computer hand-off (including timeout).
	| { kind: "computer-handoff-request-end"; seq: number; payload: { requestId: string } }
	// One-time verification code (`request_one_time_code`): the tool is parked
	// until the person types the code in the card or cancels/times out. The
	// value never travels on this event — it goes GUI → daemon via code.answer
	// and lives only in daemon memory.
	| {
			kind: "code-request";
			seq: number;
			payload: { requestId: string; purpose: string; origin: string; botId?: string };
	  }
	| { kind: "code-request-end"; seq: number; payload: { requestId: string } }
	// Browser hand-off (`browser_handoff`): the person takes over the bot's
	// tab and answers via browser.handoffAnswer.
	| {
			kind: "browser-handoff";
			seq: number;
			payload: { requestId: string; reason: string; origin?: string; botId?: string };
	  }
	| { kind: "browser-handoff-end"; seq: number; payload: { requestId: string } }
	// Per-use confirmation before `fill_card` / `fill_contact` types a saved
	// card or contact into the page. Every call asks again; the client answers
	// via `credential.useAnswer`. The payload carries no values.
	| {
			kind: "credential-use-request";
			seq: number;
			payload: {
				requestId: string;
				kind: "card" | "contact";
				name: string;
				origin: string;
				summary: string;
				fields: string[];
				botId?: string;
			};
	  }
	| { kind: "credential-use-request-end"; seq: number; payload: { requestId: string } }
	// Background bot helpers (`run_subagent`): started / progress / terminal
	// card updates on the parent bot chat's stream (`seq: 0`, snapshot +
	// subscribe replay is the hydration path).
	| { kind: "helper-started"; seq: number; payload: HelperCardPayload }
	| { kind: "helper-updated"; seq: number; payload: HelperCardPayload }
	| { kind: "helper-completed"; seq: number; payload: HelperCardPayload }
	| {
			kind: "orchestrator_phase_changed";
			seq: number;
			payload: {
				sessionId: string;
				prewalk: {
					enabled: boolean;
					mode?: "orchestrator" | "legacy";
					phase?: "planner" | "executor" | "review";
					readOnlyLocked?: boolean;
					planner?: { id: string; name?: string; provider?: string } | null;
					target?: { id: string; name?: string; provider?: string } | null;
					thinkingLevel?: string | null;
				};
			};
	  }
	// A tool call hit an MCP server's 401 challenge and is parked on a browser
	// grant. The URL carries the CSRF state and PKCE challenge, so it rides only
	// this session's stream — never a broadcast, a log, or the transcript. The
	// client opens it and the flow settles on its own callback; `mcp.oauth.cancel`
	// abandons it.
	| {
			kind: "mcp-auth-request";
			seq: number;
			payload: { requestId: string; serverName: string; flowId: string; authorizationUrl: string };
	  }
	// The grant finished (or the wait timed out / was cancelled): clear the card.
	| {
			kind: "mcp-auth-request-end";
			seq: number;
			payload: { requestId: string; status: "success" | "error" | "cancelled"; error?: string };
	  }
	| { kind: "agent-lifecycle"; seq: number; payload: SubagentLifecyclePayload }
	// Daemon forwards the EventBus wrapper (SubagentProgressPayload), not the
	// bare AgentProgress — the AgentProgress lives at `payload.progress`.
	| { kind: "agent-progress"; seq: number; payload: SubagentProgressPayload }
	// A subagent's own conversation frames (assistant text, thinking, tool
	// cards), forwarded so a subagent view can project a live transcript with
	// the same MaterializedView the main chat uses instead of re-reading the
	// child's JSONL on a timer. `seq` stays 0: these ride the parent session's
	// stream but are not that session's journal records, so they must never
	// touch its watermark.
	| { kind: "agent-event"; seq: number; payload: { agentId: string; event: AgentEvent } }
	| { kind: "pause-state"; seq: number; payload: { paused: boolean; pausedAt: number | null } }
	| { kind: "global-pause-state"; seq: number; payload: { paused: boolean; pausedAt: number | null } }
	| { kind: "stream-end"; seq: number; payload: { reason: string } }
	| { kind: "recap"; seq: number; payload: { text: string; at: number } }
	/**
	 * The memory system wrote something, so a surface can show it for a moment.
	 *
	 * Not a transcript entry and not journaled (`seq: 0`, like recap): the write
	 * already lands in the memory files, and this envelope exists only to let the
	 * interface say "it remembered something". A client that misses it loses a
	 * glance, not a fact.
	 */
	| {
			kind: "memory-activity";
			seq: number;
			payload: {
				kind: "learned" | "noted" | "consolidated" | "cleared";
				backend: string;
				scope: "project" | "thread" | "global" | "bot" | "group";
				count?: number;
				at: number;
			};
	  }
	// Session title changed (auto-generated after the first user message, or
	// a replan refresh) — the GUI refreshes its session tree label on this.
	| { kind: "title"; seq: number; payload: { title: string | null } }
	// Next-input candidate for an empty composer, predicted from the turn that
	// just completed. Session state only, never a transcript entry: the client
	// offers it in the input box and discards it when the user moves on.
	| { kind: "suggestion"; seq: number; payload: { suggestion: string } }
	/** Host-computed projection changes: one frame per committed event that
	 *  changed at least one unit's client view (session-projection seam). */
	| { kind: "projection"; seq: number; payload: { changes: SessionProjectionChange[] } };

export type { SessionStreamEnvelope } from "./events-types";

export const sessionSnapshot = Type.Object({
	header: Type.Unknown(),
	entries: Type.Array(Type.Unknown()),
	state: Type.Unknown(),
	agents: Type.Array(Type.Unknown()),
	/** Opaque cursor = last applied seq; pass to session.resume for catch-up. */
	cursor: Type.Integer({ minimum: 0 }),
	/** Completed-round totals: [final assistant msg ts, duration ms] pairs,
	 *  recorded at agent_end (survive the persisted-snapshot round-trip). */
	roundDurations: Type.Optional(Type.Array(Type.Tuple([Type.Integer(), Type.Integer()]))),
	/** Topology revision of the entries list: bumped on push/prepend only,
	 *  never on a content upsert (id/parentId are immutable there). GUI
	 *  topology derivations (branch index, leaf walk, turn tree) gate on
	 *  this so streaming token frames skip O(n) rebuilds. Absent on
	 *  snapshots persisted by older builds — treat as undefined-safe. */
	structureRev: Type.Optional(Type.Integer({ minimum: 0 })),
	/** Baseline projection values (the session-projection seam): every
	 *  registered client-visible unit, at the snapshot's committed cut. */
	projections: Type.Optional(Type.Unknown()),
	/** Background bot helper cards owned by this parent chat (live and settled). */
	helpers: Type.Optional(Type.Array(Type.Unknown())),
});

export type SessionSnapshot = {
	header: SessionHeader;
	entries: SessionEntry[];
	state: SessionState;
	agents: AgentSnapshot[];
	cursor: number;
	roundDurations?: [number, number][];
	/** See the schema field above. Optional: older persisted snapshots
	 *  predate the counter. */
	structureRev?: number;
	/** Host-computed projection values by key (see `SessionProjectionSnapshot`). */
	projections?: SessionProjectionSnapshot;
	/** Background bot helper cards owned by this parent chat (live and settled). */
	helpers?: HelperCardPayload[];
};

/**
 * Materialized session view — the projection layer of the daemon's
 * event-sourcing pipeline (daemon Phase 3), shared with browser
 * clients.
 *
 * The journal (append-only wire AgentEvents) is the single source of truth.
 * This module projects it into a queryable session state:
 *
 *   wire AgentEvent  ──apply()──►  in-memory projection  ──snapshot()──►  SessionSnapshot
 *        (journal)                                                        (SDK contract)
 *
 * The persisted form IS the SessionSnapshot (fully JSON-safe), so
 * view-store stores exactly what `snapshot()` returns and `fromSnapshot()`
 * restores it without replay. The journal remains authoritative: a stale or
 * missing persisted row degrades to a journal replay, never to data loss.
 *
 * This module is deliberately browser-safe (pure logic, type-only pi-wire
 * imports): the collab peer and the GUI apply the same projection on the
 * client side to render incremental events, so the daemon and its browser
 * clients never drift.
 *
 * Projection rules (V1 — wire events only, per the wire-format decision):
 * - message_start/update/end → MessageEntry (deduped by message id; end
 *   carries the final message). Entries keep first-appearance order.
 * - A message_* event whose message carries a custom role (advisor cards,
 *   async-job results, IRC relay, hook notices) → CustomMessageEntry: the
 *   shape persisted sessions store, so a live transcript and a reloaded one
 *   project identically.
 * - thinking_level_changed → ThinkingLevelChangeEntry
 * - agent_start/end → main-agent lifecycle in `agents` (wire events carry no
 *   agent id, so the session's main agent is "main")
 * - turn_start/end → state.isStreaming
 * - tool_execution_* / notice / auto_compaction_* / auto_retry_* are already
 *   represented in the message stream (assistant toolCalls + ToolResultMessage)
 *   or have no SessionState field — not projected in V1.
 */
import {
	type AgentEvent,
	type AgentSnapshot,
	type CustomMessageEntry,
	type MessageEntry,
	roundDurationRecord,
	type SessionEntry,
	type SessionState,
	type ThinkingLevelChangeEntry,
	type WireCustomMessage,
	type WireMessage,
} from "@musepi/pi-wire";
import type { SessionSnapshot } from "./events";

/**
 * A message that rides the message_* seam with a custom role. `WireMessage`
 * declares only provider roles, but the daemon forwards every agent message it
 * receives — and a session persists these as `custom_message` entries.
 */
type CustomRoleMessage = Omit<WireCustomMessage, "role" | "display"> & {
	role: "custom" | "hookMessage";
	display?: boolean;
	/** Live 发射端打标的父链接(/tree 语义),与 provider 消息同一契约。 */
	parentId?: string | null;
};

function isCustomRoleMessage(message: WireMessage | CustomRoleMessage): message is CustomRoleMessage {
	// `customType` exists only on custom-role messages — provider roles never
	// carry it — so the in-operator is the whole discrimination.
	return "customType" in message;
}

/** Stable identity of a wire message across start/update/end evolution. */
export function messageKey(message: WireMessage | CustomRoleMessage): string {
	if (message.role === "toolResult") return `toolResult:${message.toolCallId}`;
	return `${message.role}:${message.timestamp}`;
}

export class MaterializedView {
	readonly #sessionId: string;
	readonly #cwd: string;
	#cursor = 0;
	readonly #createdAt: string;
	readonly #messages = new Map<string, MessageEntry>();
	/** Custom-message entries by {@link messageKey} — the same dedupe contract
	 *  as {@link #messages}: a start/end pair for one note yields one entry. */
	readonly #customMessages = new Map<string, CustomMessageEntry>();
	#entries: SessionEntry[] = [];
	/** id → index in `#entries`. Content upserts of a 500-message session used
	 *  to `indexOf` the previous object on every token; the map keeps that O(1). */
	readonly #indexById = new Map<string, number>();
	/** Topology revision: bumped ONLY when the entry LIST shape changes
	 *  (#entries.push / prependEntries) — never on a content upsert, where
	 *  id/parentId are immutable on the replacement object. Consumers with
	 *  O(n) topology derivations (branch index, leaf walk, canvas rail, turn
	 *  tree) gate on this so a streaming token frame does not rebuild them. */
	#structureRev = 0;
	/** Any-change revision: bumped on EVERY entries mutation, including
	 *  content upserts. snapshot() compares it against the cached emitted
	 *  array's revision to reuse the reference across frames that touched
	 *  nothing (turn_start/end, agent lifecycle) — downstream memo layers
	 *  then stay quiet. Distinct from #structureRev by design. */
	#entriesRev = 0;
	/** Cached snapshot output arrays — see snapshot(). The cached reference
	 *  is SHARED with previous snapshots: callers must treat the returned
	 *  entries/roundDurations as immutable. */
	#lastSnapshotEntries: SessionEntry[] | null = null;
	#lastSnapshotEntriesRev = -1;
	#lastSnapshotRoundDurations: [number, number][] | null = null;
	#lastSnapshotRoundRev = -1;
	/** Entries created or content-replaced since the last drainDirtyEntries()
	 *  (P1-13): the daemon's ViewStore persists only these rows instead of
	 *  rewriting the whole message projection every 100ms persist. Drained by
	 *  the persist scheduler; restore/static paths leave it empty (a fresh
	 *  ViewStore state triggers a full write anyway). */
	#dirtyEntries = new Set<SessionEntry>();
	#mainAgent: AgentSnapshot | null = null;
	#isStreaming = false;
	// Extra header fields (user-picked model/thinking/title for history
	// sessions) survive the round-trip: snapshot() re-emits them.
	/** Wall-clock source for entry timestamps; overridable via the
	 *  constructor for deterministic replay (see above). */
	readonly #now: () => string;
	readonly #headerExtra: { title?: string; model?: string; thinkingLevel?: string } = {};
	/** Completed-round totals: turn-start ts → duration ms, recorded at
	 *  agent_end (the round spans the turn start — last user message or
	 *  displayed advisor note — to the run's end; craft-agents
	 *  completedAt-freeze parity). Survives the persisted-snapshot
	 *  round-trip, so the GUI recreated on a session switch still shows
	 *  every completed round's "已工作/用时 X 秒". */
	#roundDurations = new Map<number, number>();
	/** Bumped on every #roundDurations mutation (agent_end freeze,
	 *  seedRoundDurations) so snapshot() can reuse the emitted array's
	 *  reference when no round completed since the last snapshot. */
	#roundDurationsRev = 0;

	constructor(
		sessionId: string,
		cwd: string,
		createdAt?: string,
		headerExtra?: { title?: string; model?: string; thinkingLevel?: string },
		now?: () => string,
	) {
		this.#sessionId = sessionId;
		this.#cwd = cwd;
		// Clock injection: entry timestamps default to wall time, but a
		// caller (tests, deterministic replay) can pin them so two views
		// built from the same events compare equal — otherwise a replay
		// taken 1ms later than the incremental build fails the snapshot
		// comparison for no behavioural reason.
		this.#now = now ?? (() => new Date().toISOString());
		this.#createdAt = createdAt ?? this.#now();
		this.#headerExtra = headerExtra ?? {};
	}

	/** Seed completed-round totals into a rebuilt view (truncate/restore
	 *  rebuild the projection from a journal replay, which never records
	 *  durations — rounds that predate the operation keep their totals). */
	seedRoundDurations(pairs: readonly (readonly [number, number])[] | undefined): void {
		if (!pairs) return;
		this.#roundDurationsRev += 1;
		for (const pair of pairs) {
			if (Array.isArray(pair) && pair.length === 2 && Number.isInteger(pair[0]) && Number.isInteger(pair[1])) {
				this.#roundDurations.set(pair[0] as number, pair[1] as number);
			}
		}
	}

	/** Build a view by replaying journal records (startup / recovery path).
	 *  Round durations are NOT recorded during replay: agent_end's delta
	 *  would be recomputed against whatever the entries' last timestamp
	 *  happens to be at replay time (a completed round from hours ago would
	 *  show a garbage total). Persisted snapshots carry the authoritative
	 *  durations; a replayed view simply has none. */
	static replay(
		sessionId: string,
		cwd: string,
		events: AgentEvent[],
		createdAt?: string,
		recordRoundDurations = false,
		now?: () => string,
	): MaterializedView {
		const view = new MaterializedView(sessionId, cwd, createdAt, undefined, now);
		for (const event of events) view.apply(event, { recordRoundDurations });
		view.#finalizeInterruptedTail();
		return view;
	}

	/** Restore from a persisted snapshot (SessionSnapshot). Returns null on malformed input. */
	static fromSnapshot(sessionId: string, cwd: string, raw: unknown): MaterializedView | null {
		if (typeof raw !== "object" || raw === null) return null;
		const snap = raw as Partial<SessionSnapshot>;
		if (!Array.isArray(snap.entries) || typeof snap.cursor !== "number") return null;
		const header = (typeof snap.header === "object" && snap.header ? snap.header : {}) as {
			cwd?: unknown;
			timestamp?: string;
			title?: string;
			model?: string;
			thinkingLevel?: string;
		};
		const stateCwd = (snap.state as { cwd?: unknown } | undefined)?.cwd;
		const resolvedCwd =
			cwd ||
			(typeof header.cwd === "string" && header.cwd.trim() ? header.cwd : "") ||
			(typeof stateCwd === "string" && stateCwd.trim() ? stateCwd : "");
		const view = new MaterializedView(sessionId, resolvedCwd, String(header.timestamp ?? ""), {
			...(header.title !== undefined ? { title: header.title } : {}),
			...(header.model !== undefined ? { model: header.model } : {}),
			...(header.thinkingLevel !== undefined ? { thinkingLevel: header.thinkingLevel } : {}),
		});
		view.#cursor = snap.cursor;
		for (const entry of snap.entries as SessionEntry[]) {
			if (entry.type === "message" && entry.message) {
				view.#messages.set(entry.id, entry);
			} else if (entry.type === "custom_message") {
				view.#customMessages.set(entry.id, entry);
			}
			view.#pushEntry(entry);
		}
		if (Array.isArray(snap.agents) && snap.agents.length > 0) {
			view.#mainAgent = snap.agents[0] as AgentSnapshot;
		}
		view.#isStreaming = (snap.state as SessionState | undefined)?.isStreaming ?? false;
		view.#finalizeInterruptedTail();
		if (Array.isArray(snap.roundDurations)) {
			for (const pair of snap.roundDurations) {
				if (Array.isArray(pair) && pair.length === 2 && Number.isInteger(pair[0]) && Number.isInteger(pair[1])) {
					view.#roundDurations.set(pair[0] as number, pair[1] as number);
				}
			}
		}
		return view;
	}

	/** Incrementally project one wire event. Must be called in journal seq order. */
	apply(event: AgentEvent, options?: { recordRoundDurations?: boolean }): void {
		const recordRoundDurations = options?.recordRoundDurations !== false;
		this.#cursor += 1;
		switch (event.type) {
			case "message_start":
			case "message_update":
			case "message_end": {
				this.#upsertMessage(event.message);
				break;
			}
			case "thinking_level_changed": {
				const entry: ThinkingLevelChangeEntry = {
					type: "thinking_level_change",
					id: `tlc-${this.#cursor}`,
					parentId: null,
					timestamp: this.#now(),
					thinkingLevel: event.thinkingLevel ?? null,
				};
				this.#pushEntry(entry);
				this.#structureRev += 1;
				this.#entriesRev += 1;
				this.#dirtyEntries.add(entry);
				break;
			}
			case "ttsr_triggered": {
				// Rule violation → stream rewind + rule inject: surfaced as a
				// warning entry (the transcript renders the TTSR block).
				const entry: CustomMessageEntry = {
					type: "custom_message",
					id: `ttsr-${this.#cursor}`,
					parentId: null,
					timestamp: this.#now(),
					customType: "ttsr",
					content: event.rules.map(r => r.name).join("、"),
					display: true,
					details: { rules: event.rules },
				};
				this.#pushEntry(entry);
				this.#structureRev += 1;
				this.#entriesRev += 1;
				this.#dirtyEntries.add(entry);
				break;
			}
			case "irc_message": {
				// Peer/agent coordination message (irc-bridge): render as a custom
				// row so inter-agent chatter is visible in the GUI. It shares the
				// custom-message key with the same record's message_* projection —
				// an IRC record is announced here AND injected into the run as an
				// aside, and one note must not render as two cards.
				this.#upsertCustomMessage(event.message);
				break;
			}
			case "auto_retry_end": {
				// Terminal retries previously had no transcript projection: recovery
				// removes the empty assistant turn, and this event used to be
				// ignored, leaving GUI clients with a blank/branch-shaped shell
				// instead of the actual provider failure. Surface the final error
				// as a display-only custom message; session-context excludes the
				// matching persisted entry from future model context.
				if (event.success !== false || !event.finalError) break;
				// A terminal retry failure must surface exactly once. turn-recovery
				// also persists a durable `retry_failure` custom message (replayed
				// from the snapshot on reload), so skip if one already exists to
				// avoid a duplicate error card.
				const existing = this.#entries.find(e => e.type === "custom_message" && e.customType === "retry_failure");
				if (existing) break;
				const entry: CustomMessageEntry = {
					type: "custom_message",
					id: "retry-failure",
					parentId: null,
					timestamp: this.#now(),
					customType: "retry_failure",
					content: event.finalError,
					display: true,
					details: { attempt: event.attempt },
				};
				this.#customMessages.set(entry.id, entry);
				this.#pushEntry(entry);
				this.#structureRev += 1;
				this.#entriesRev += 1;
				this.#dirtyEntries.add(entry);
				break;
			}
			case "agent_start": {
				if (!this.#mainAgent) {
					this.#mainAgent = {
						id: "main",
						displayName: "main",
						kind: "main",
						status: "running",
						hasSessionFile: false,
						createdAt: Date.now(),
						lastActivity: Date.now(),
					};
				} else {
					this.#mainAgent.status = "running";
					this.#mainAgent.lastActivity = Date.now();
				}
				break;
			}
			case "agent_end": {
				if (this.#mainAgent) {
					this.#mainAgent.status = "idle";
					this.#mainAgent.lastActivity = Date.now();
				}
				// Freeze this run's total under the SHARED record contract
				// (pi-wire roundDurationRecord — the same helper every GUI write
				// side calls, so daemon-seeded snapshots and live GUI writes share
				// ONE key space): anchor = the CURRENT turn's start (isTurnStart
				// semantics: a user message OR a displayed advisor note —
				// advisor-spawned turns have no user message, and the old "last
				// user message" anchor swallowed the idle gap into the round
				// total). Key = turn-start ts (ms) so the GUI's per-group lookup
				// (group.startMs) hits exactly; pre-anchor snapshots keyed by
				// assistant ts stay readable via the read sides' fallback lookup.
				if (recordRoundDurations) {
					// End anchor = the SAME wire clock as the start anchor (the
					// last entry's timestamp): Date.now() is wall clock, and
					// provider-clock lag (minutes, observed in real journals)
					// inflated frozen totals far beyond the round's real event
					// span. Skewed rounds whose last event predates the anchor
					// are skipped rather than frozen with garbage.
					const rec = roundDurationRecord(this.#entries);
					if (rec) {
						this.#roundDurations.set(rec.turnStartMs, rec.durationMs);
						this.#roundDurationsRev += 1;
					}
				}
				break;
			}
			case "turn_start": {
				this.#isStreaming = true;
				break;
			}
			case "turn_end": {
				this.#isStreaming = false;
				break;
			}
			// tool_execution_* / notice / auto_compaction_* / auto_retry_*:
			// no dedicated SessionState field or SessionEntry type in V1 — the
			// assistant message's toolCalls + ToolResultMessage entries already
			// carry the tool trace. See module doc.
			default:
				break;
		}
	}

	/**
	 * Finalize a stream the journal/snapshot captured mid-flight (#W311):
	 * the daemon died (or was quit) between message_update frames, so the
	 * trailing assistant entry never saw message_end. Left as-is it
	 * replays with the stream's placeholder stopReason and reads as a
	 * completed reply — half-finished text wearing a formal message's
	 * clothes, while the persisted transcript (the provider-context
	 * source) has no such entry at all. Marking it aborted keeps the
	 * partial visible (the interrupted-turn convention) with the
	 * interruption labelled instead of silent. Only the persisted-load
	 * paths call this (replay / fromSnapshot); the live apply() path
	 * never does, so an actively streaming partial stays streaming.
	 */
	#finalizeInterruptedTail(): void {
		if (!this.#isStreaming) return;
		this.#isStreaming = false;
		for (let index = this.#entries.length - 1; index >= 0; index--) {
			const entry = this.#entries[index];
			if (entry?.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "assistant") return;
			if (message.stopReason === "aborted" || message.stopReason === "error") return;
			const updated: MessageEntry = {
				...entry,
				message: {
					...message,
					stopReason: "aborted",
					errorMessage: message.errorMessage ?? "Request was aborted",
				},
			};
			this.#replaceAt(index, updated);
			this.#messages.set(entry.id, updated);
			this.#entriesRev += 1;
			this.#dirtyEntries.add(updated);
			return;
		}
	}

	#upsertMessage(message: WireMessage | CustomRoleMessage): void {
		if (isCustomRoleMessage(message)) {
			this.#upsertCustomMessage(message);
			return;
		}
		const key = messageKey(message);
		const existing = this.#messages.get(key);
		if (existing) {
			// Replace, never mutate in place: consumers (GUI transcript rows)
			// memoize on the entry object reference, so streamed content must
			// arrive as a NEW entry object for the row to re-render. The old
			// in-place write froze the row at its message_start frame.
			const updated: MessageEntry = { ...existing, message };
			this.#messages.set(key, updated);
			const idx = this.#indexOfId(existing.id);
			if (idx !== -1) this.#replaceAt(idx, updated);
			// Content upsert: id/parentId unchanged — topology (#structureRev)
			// stays put; only the array content moved, so the snapshot array
			// must be re-emitted (new entry object inside).
			this.#entriesRev += 1;
			this.#dirtyEntries.add(updated);
			return;
		}
		const entry: MessageEntry = {
			type: "message",
			id: key,
			// 向前兼容:wire message 携带 parentId(会话内条目树,/tree 语义)时
			// 原样保留;今天的 live 事件不含该字段 → null(历史快照/旧版
			// transcript 路径已带真实 parentId,从快照恢复时原样保留)。
			parentId: message.parentId ?? null,
			timestamp: new Date(message.timestamp).toISOString(),
			message,
		};
		this.#attachToSplicedCard(entry, message.role);
		this.#messages.set(key, entry);
		this.#pushEntry(entry);
		this.#structureRev += 1;
		this.#entriesRev += 1;
		this.#dirtyEntries.add(entry);
	}

	/**
	 * Reconnect a message that the live seam spliced past a visible custom
	 * card (advisor note, IRC card): `stampLiveMessageParentId` points a new
	 * message at the nearest MESSAGE ancestor, so the card and the reply land
	 * as SIBLINGS under the same parent. The transcript then drops the card —
	 * it is off the active path as soon as the reply arrives — and the session
	 * map reads it as a re-answer branch of the previous turn instead of a
	 * turn of its own.
	 *
	 * The SDK chain is honest (the card sits between the parent and the reply),
	 * and the persisted snapshot keeps it that way, so this restores the same
	 * chain on the live path. Conditions, all three:
	 *  - the card is the entry IMMEDIATELY before the message (journal order),
	 *  - it shares the message's stamped parent (that is what "spliced" means),
	 *  - it is display-visible (a hidden bookkeeping card must not enter the
	 *    transcript chain).
	 * A user message is never re-parented: after a rewind the previous branch's
	 * card can still be the newest entry and share the target's parent, and
	 * adopting it would resurrect advice from the discarded branch.
	 */
	#attachToSplicedCard(entry: { parentId: string | null }, role: string): void {
		if (role === "user") return;
		const parentId = entry.parentId;
		if (typeof parentId !== "string") return;
		const last = this.#entries[this.#entries.length - 1];
		if (last?.type !== "custom_message") return;
		if (last.display === false || last.parentId !== parentId) return;
		entry.parentId = last.id;
	}

	/**
	 * Custom messages are finalized before they cross the seam (no streaming
	 * update), so the key only pairs the start/end frames one note emits —
	 * otherwise the same advisor card would render twice.
	 */
	#upsertCustomMessage(message: CustomRoleMessage): void {
		let key = messageKey(message);
		// Same-ms collision: the dedupe contract covers only the start/end
		// frames of ONE note (identical content); a different note landing on
		// the same "custom:<ts>" key must not overwrite the first card.
		const sameKey = this.#customMessages.get(key);
		if (sameKey && (sameKey.customType !== message.customType || sameKey.content !== message.content)) {
			let n = 2;
			while (this.#customMessages.has(`${key}#${n}`)) n += 1;
			key = `${key}#${n}`;
		}
		const existing = this.#customMessages.get(key);
		const entry: CustomMessageEntry = {
			type: "custom_message",
			id: key,
			// The start frame may already have been re-linked onto a preceding
			// card (#attachToSplicedCard). The end frame carries the raw wire
			// stamp, so the resolved parent must win here or the replacement
			// silently reverts the card to the spliced parent.
			parentId: existing?.parentId ?? message.parentId ?? null,
			timestamp: new Date(message.timestamp).toISOString(),
			customType: message.customType,
			content: message.content,
			display: message.display ?? true,
			...(message.details !== undefined ? { details: message.details } : {}),
		};
		this.#customMessages.set(key, entry);
		if (existing) {
			const idx = this.#indexOfId(existing.id);
			if (idx !== -1) {
				this.#replaceAt(idx, entry);
				// Same-key replacement (start/end frame pair): same reasoning
				// as #upsertMessage — content only, no topology change.
				this.#entriesRev += 1;
				this.#dirtyEntries.add(entry);
				return;
			}
		}
		// Two cards in a row splice the same way a reply does: the second one's
		// stamped parent is the nearest MESSAGE ancestor, not the first card.
		this.#attachToSplicedCard(entry, message.role);
		this.#pushEntry(entry);
		this.#structureRev += 1;
		this.#entriesRev += 1;
		this.#dirtyEntries.add(entry);
	}

	/** Current cursor (= last applied event seq). */
	get cursor(): number {
		return this.#cursor;
	}

	/**
	 * Prepend an older page of entries (lazy history backfill — kimi/DSH
	 * parity): the GUI opens a tail-windowed snapshot and pages older
	 * history in as the user scrolls up. `older` is oldest→newest; loaded
	 * messages are re-keyed so streamed updates to them still upsert.
	 * The view stays a plain full projection of whatever has been loaded —
	 * nothing is ever folded or evicted.
	 */
	prependEntries(older: readonly SessionEntry[]): string | null {
		if (older.length === 0) return null;
		// Overlap guard: session.history pages by beforeId findIndex, and a
		// duplicated entry id in the journal (retries, re-emitted custom
		// messages) makes that boundary ambiguous — the page can re-include
		// entries the view already holds. Duplicated ids then reach React as
		// duplicate list keys and unmount the transcript, so drop any `older`
		// entry whose id is already present before merging.
		const existingIds = new Set<string>();
		for (const e of this.#entries) existingIds.add(e.id);
		const fresh = older.filter(e => !existingIds.has(e.id));
		if (fresh.length === 0) return null;
		for (const e of fresh) {
			// Key exactly like #upsertMessage (messageKey, not entry.id) so a
			// streamed update to a backfilled message still replaces it. Custom
			// entries are keyed by their own id — a re-emitted note whose live
			// key matches the backfilled one must not render twice.
			if (e.type === "message") this.#messages.set(messageKey(e.message), e);
			else if (e.type === "custom_message") this.#customMessages.set(e.id, e);
			this.#dirtyEntries.add(e);
		}
		this.#entries = [...fresh, ...this.#entries];
		this.#rebuildIndex();
		this.#structureRev += 1;
		this.#entriesRev += 1;
		return fresh[0]?.id ?? null;
	}

	/**
	 * Re-point one loaded entry at a new parent (bot part stitching seam):
	 * when an archived part's entries are prepended into the current part's
	 * view, the current part's first entry is re-parented onto the archived
	 * part's last entry so the active-path walk crosses the seam instead of
	 * dropping the older chain. View-local bookkeeping only — the journal
	 * record is untouched, and a snapshot reload simply un-stitches.
	 */
	setEntryParentId(entryId: string, parentId: string | null): boolean {
		const idx = this.#indexOfId(entryId);
		if (idx === -1) return false;
		const current = this.#entries[idx];
		if (!current || current.parentId === parentId) return true;
		const updated = { ...current, parentId };
		this.#replaceAt(idx, updated);
		if (updated.type === "message") this.#messages.set(messageKey(updated.message), updated);
		else if (updated.type === "custom_message") this.#customMessages.set(updated.id, updated);
		this.#dirtyEntries.add(updated);
		this.#structureRev += 1;
		this.#entriesRev += 1;
		return true;
	}

	#pushEntry(entry: SessionEntry): void {
		this.#indexById.set(entry.id, this.#entries.length);
		this.#entries.push(entry);
	}

	#replaceAt(index: number, entry: SessionEntry): void {
		const previous = this.#entries[index];
		if (previous && previous.id !== entry.id) this.#indexById.delete(previous.id);
		this.#entries[index] = entry;
		this.#indexById.set(entry.id, index);
	}

	#indexOfId(id: string): number {
		const idx = this.#indexById.get(id);
		if (idx !== undefined && this.#entries[idx]?.id === id) return idx;
		this.#rebuildIndex();
		return this.#indexById.get(id) ?? -1;
	}

	#rebuildIndex(): void {
		this.#indexById.clear();
		for (let i = 0; i < this.#entries.length; i++) {
			const entry = this.#entries[i];
			if (entry) this.#indexById.set(entry.id, i);
		}
	}

	/** Oldest loaded entry id (history-paging cursor fallback), or null when
	 *  the view is empty. O(1). */
	oldestEntryId(): string | null {
		return this.#entries[0]?.id ?? null;
	}

	/** Whether an entry with this id is currently loaded. O(n) — only called
	 *  on the rare zero-progress history page, never per render (P0-3). */
	hasEntryId(id: string): boolean {
		for (const e of this.#entries) {
			if (e.id === id) return true;
		}
		return false;
	}

	/** Entries created or content-replaced since the previous drain — the
	 *  P1-13 incremental-persist channel. The daemon's persist scheduler
	 *  drains this and hands the list to ViewStore.upsert({ changed }), so
	 *  the message projection writes only these rows instead of rewriting
	 *  the whole table. Drain is destructive: each entry is reported once. */
	drainDirtyEntries(): SessionEntry[] {
		const out = [...this.#dirtyEntries];
		this.#dirtyEntries.clear();
		return out;
	}

	/** SDK-contract snapshot. Cheap: no journal read. The entries and
	 *  roundDurations arrays are CACHED references: a frame that changed
	 *  neither (turn_start/end, agent lifecycle, thinking changes that no
	 *  consumer reads here) returns the SAME array identity as the previous
	 *  snapshot, so downstream memo layers see no churn. Content upserts
	 *  bump #entriesRev and get a fresh array carrying the new entry
	 *  objects — streamed rows keep updating. Callers must not mutate the
	 *  returned arrays. */
	snapshot(): SessionSnapshot {
		const state: SessionState = {
			isStreaming: this.#isStreaming,
			queuedMessageCount: 0,
			cwd: this.#cwd,
			participants: [],
		};
		const agents = this.#mainAgent ? [this.#mainAgent] : [];
		if (this.#lastSnapshotEntriesRev !== this.#entriesRev || this.#lastSnapshotEntries === null) {
			this.#lastSnapshotEntries = [...this.#entries];
			this.#lastSnapshotEntriesRev = this.#entriesRev;
		}
		if (this.#lastSnapshotRoundRev !== this.#roundDurationsRev || this.#lastSnapshotRoundDurations === null) {
			this.#lastSnapshotRoundDurations = [...this.#roundDurations];
			this.#lastSnapshotRoundRev = this.#roundDurationsRev;
		}
		return {
			header: {
				type: "session",
				id: this.#sessionId,
				timestamp: this.#createdAt,
				cwd: this.#cwd,
				...this.#headerExtra,
			},
			entries: this.#lastSnapshotEntries,
			state,
			agents,
			cursor: this.#cursor,
			roundDurations: this.#lastSnapshotRoundDurations,
			structureRev: this.#structureRev,
		};
	}
}

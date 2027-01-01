/**
 * SQLite materialized-view cache + cross-session query tables for the daemon
 * (daemon Phase 3).
 *
 * Layers:
 * - `materialized_sessions` — one row per session holding the persisted
 *   SessionSnapshot JSON. This is the RECOVERY path and crash-consistency
 *   source; `load()` serves it whole.
 * - `sessions` — same row keyed by session, plus queryable metadata columns
 *   (cwd / model / message_count / created_at). `list()` reads only these.
 * - `messages` / `agents` — row-level projections of the snapshot, updated
 *   transactionally with the snapshot write. These power cross-session
 *   search and statistics that a whole-JSON row cannot answer.
 *
 * The journal remains the single source of truth; the snapshot JSON is the
 * consistency anchor; the projected tables are a redundant query index. A
 * crash can leave the projected tables slightly behind the last snapshot
 * (the throttled persist window), but recovery never reads them, so no
 * data-loss path exists.
 */
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import type { MessageEntry, SessionEntry, SessionKind, SessionOwner, SessionState } from "@musepi/pi-wire";
import type { SessionSnapshot } from "@musepi/sdk";
import { expandForIndex, expandForQuery } from "../utils/fts-text";

/** Rows per backfill transaction. Each chunk is one commit (one fsync). */
const BACKFILL_CHUNK_ROWS = 50_000;

export interface MaterializedRow {
	sessionId: string;
	cursor: number;
	updatedAt: number;
	createdAt: number;
	cwd: string;
	model: string | null;
	messageCount: number;
	/** Fork source session (session-tree parent); null for roots. */
	parentId: string | null;
	/** 会话预设 id — 持久化自快照 header（persistHeaderPatch 落盘），
	 *  live 会话在 knownSessions 里以内存值为权威覆盖。侧栏悬浮卡的
	 *  预设行消费；null = 未设预设。SQLite 列仍叫 `mode_id`（私有存储）。 */
	agentPreset: string | null;
	/** M3.2 创作面 project metadata — 持久化自快照 header（创建路径
	 *  persistHeaderPatch 落盘），保留语义与 modeId 相同（视图重建不携带，
	 *  依赖本列回注）。null = 非创作会话。 */
	projectMetadata: Record<string, unknown> | null;
	/** M4 P1 连接器按会话白名单（原始 server 名数组）— 持久化自快照 header
	 *  （persistHeaderPatch 落盘），保留语义与 modeId 相同。null = 未配置
	 *  （存量「连接即启用」语义）；[] = 已配置且零选择（会话内零 MCP 工具）。 */
	mcpServers: string[] | null;
	/** 会话通道；旧行没有该列时为 `coding`。 */
	kind: SessionKind;
	/** 会话归属；旧行没有该列时为 null（读侧回退到 cwd）。 */
	owner: SessionOwner | null;
}

export interface MessageHit {
	sessionId: string;
	seq: number;
	role: string;
	model: string | null;
	content: string;
	timestamp: number;
}

interface SessionRow {
	session_id: string;
	cursor: number;
	created_at: number;
	updated_at: number;
	cwd: string;
	model: string | null;
	message_count: number;
	parent_id: string | null;
	mode_id: string | null;
	project_metadata: string | null;
	mcp_servers: string | null;
	kind: string | null;
	owner: string | null;
}

interface MessageRow {
	session_id: string;
	seq: number;
	role: string;
	model: string | null;
	content: string;
	timestamp: number;
}

/** P1-13 constructor options. */
export interface ViewStoreOptions {
	/** Test/diagnostic hook: reports how many message-projection rows a
	 *  persist actually wrote and through which path. Production passes
	 *  nothing; contract tests assert write counts stay proportional to
	 *  the delta (a regression to whole-table rewrites is caught here). */
	hooks?: {
		onMessageRows?(kind: "full" | "append" | "update", count: number): void;
	};
	/** Minimum interval between materialized_sessions snapshot-JSON writes
	 *  for one session (default 1000ms). Streaming persists coalesce to one
	 *  O(session-size) stringify per interval; force writes (dispose /
	 *  compaction / header patch) are never throttled. The journal remains
	 *  the source of truth — a throttled snapshot only means slightly more
	 *  replay after a crash. */
	minSnapshotJsonIntervalMs?: number;
}

/** Extract a displayable text form from message content (text | image | array). */
function contentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map(block =>
				block && typeof block === "object" && "text" in block ? String((block as { text: string }).text) : "",
			)
			.filter(Boolean)
			.join("\n");
	}
	if (content && typeof content === "object" && "text" in content) return String((content as { text: string }).text);
	return "";
}

function skipJsonWs(json: string, i: number): number {
	while (i < json.length && (json[i] === " " || json[i] === "\n" || json[i] === "\r" || json[i] === "\t")) i++;
	return i;
}

/** Index just past the closing quote of the string starting at `i` (which must point at `"`), or -1. */
function scanJsonStringEnd(json: string, i: number): number {
	i++;
	while (i < json.length) {
		const ch = json[i];
		if (ch === "\\") i += 2;
		else if (ch === '"') return i + 1;
		else i++;
	}
	return -1;
}

/** Index just past the JSON value starting at or after `i` (leading ws skipped by caller contract: `i` is at the value), or -1 when malformed. */
function scanJsonValueEnd(json: string, i: number): number {
	const ch = json[i];
	if (ch === '"') return scanJsonStringEnd(json, i);
	if (ch === "{" || ch === "[") {
		let depth = 0;
		while (i < json.length) {
			const c = json[i];
			if (c === '"') {
				i = scanJsonStringEnd(json, i);
				if (i < 0) return -1;
				continue;
			}
			if (c === "{" || c === "[") depth++;
			else if (c === "}" || c === "]") {
				depth--;
				if (depth === 0) return i + 1;
				if (depth < 0) return -1;
			}
			i++;
		}
		return -1;
	}
	// Primitive (number/true/false/null): runs to the next delimiter.
	let j = i;
	while (
		j < json.length &&
		json[j] !== "," &&
		json[j] !== "}" &&
		json[j] !== "]" &&
		json[j] !== " " &&
		json[j] !== "\n" &&
		json[j] !== "\r" &&
		json[j] !== "\t"
	)
		j++;
	return j > i ? j : -1;
}

export interface ScannedSnapshotTail {
	/** Top-level value spans per key (entries excluded — see entrySpans). */
	fields: Map<string, readonly [number, number]>;
	/** Spans of the LAST `limit` entries-array elements, oldest first. */
	entrySpans: Array<readonly [number, number]>;
	totalEntries: number;
}

/**
 * Forward string-aware scan of a snapshot JSON document: records the spans
 * of top-level values and of the last `limit` elements of the "entries"
 * array. Never parses values — callers JSON.parse only the spans they keep,
 * so cost stays O(document bytes) in cheap char scanning with O(limit)
 * materialization. Returns undefined on any structural surprise.
 */
export function scanSnapshotTail(json: string, limit: number): ScannedSnapshotTail | undefined {
	let i = skipJsonWs(json, 0);
	if (json[i] !== "{") return undefined;
	i++;
	const fields = new Map<string, readonly [number, number]>();
	let entrySpans: Array<readonly [number, number]> = [];
	let totalEntries = 0;
	let sawEntries = false;
	i = skipJsonWs(json, i);
	if (json[i] === "}") return undefined;
	for (;;) {
		i = skipJsonWs(json, i);
		if (json[i] !== '"') return undefined;
		const keyEnd = scanJsonStringEnd(json, i);
		if (keyEnd < 0) return undefined;
		let key: string;
		try {
			key = JSON.parse(json.slice(i, keyEnd)) as string;
		} catch {
			return undefined;
		}
		i = skipJsonWs(json, keyEnd);
		if (json[i] !== ":") return undefined;
		i = skipJsonWs(json, i + 1);
		if (key === "entries") {
			sawEntries = true;
			if (json[i] !== "[") return undefined;
			i++;
			const spans: Array<readonly [number, number]> = [];
			i = skipJsonWs(json, i);
			if (json[i] !== "]") {
				for (;;) {
					const start = i;
					const end = scanJsonValueEnd(json, i);
					if (end < 0) return undefined;
					spans.push([start, end]);
					totalEntries++;
					i = skipJsonWs(json, end);
					if (json[i] === ",") {
						i = skipJsonWs(json, i + 1);
						continue;
					}
					break;
				}
			}
			if (json[i] !== "]") return undefined;
			entrySpans = spans.slice(-limit);
			i++;
		} else {
			const end = scanJsonValueEnd(json, i);
			if (end < 0) return undefined;
			fields.set(key, [i, end]);
			i = end;
		}
		i = skipJsonWs(json, i);
		if (json[i] === ",") {
			i++;
			continue;
		}
		if (json[i] === "}") return sawEntries ? { fields, entrySpans, totalEntries } : undefined;
		return undefined;
	}
}

export class ViewStore {
	readonly #db: Database;
	readonly #hooks: ViewStoreOptions["hooks"];
	readonly #minSnapshotJsonIntervalMs: number;
	/** P1-13: per-session message-projection index — entryId → positional
	 *  seq. Lets a persist verify the journal-append regime (ids align with
	 *  positions) and write ONLY the changed rows instead of DELETE+rebuild.
	 *  Keys are short strings — bounded and cleaned by remove(). */
	#msgIndex = new Map<string, Map<string, number>>();
	/** Highest seq handed out per session (append path continues at +1). */
	#msgMaxSeq = new Map<string, number>();
	/** P1-13: snapshot-JSON write throttle state per session. WeakRef lets GC
	 *  reclaim idle-closed sessions' entries arrays without waiting for remove(). */
	#lastJsonEntriesRef = new Map<string, WeakRef<object>>();
	#lastJsonAt = new Map<string, number>();
	/** Indexed entry-JSON projection (`session_entries`), enabling true
	 *  O(limit) ORDER BY seq DESC LIMIT ? tail reads and O(delta) streaming saves. */
	#entryIndex = new Map<string, Map<string, number>>();
	#entryMaxSeq = new Map<string, number>();
	/** Last persisted agents payload per session — skip DELETE+INSERT when unchanged. */
	#lastAgentsJson = new Map<string, string>();

	constructor(dbPath: string, options?: ViewStoreOptions) {
		this.#hooks = options?.hooks;
		this.#minSnapshotJsonIntervalMs = options?.minSnapshotJsonIntervalMs ?? 1000;
		fs.mkdirSync(path.dirname(dbPath), { recursive: true });
		this.#db = new Database(dbPath, { create: true });
		// Multiple daemon processes can share the journal dir (test daemons
		// alongside the user's) — a transient writer lock must WAIT, not throw
		// SQLITE_BUSY and crash the daemon from a fire-and-forget persist.
		this.#db.exec("PRAGMA busy_timeout = 5000");
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS materialized_sessions (
				session_id TEXT PRIMARY KEY,
				cursor INTEGER NOT NULL,
				snapshot TEXT NOT NULL,
				updated_at INTEGER NOT NULL
			)
		`);
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS sessions (
				session_id TEXT PRIMARY KEY,
				cursor INTEGER NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				cwd TEXT NOT NULL DEFAULT '',
				model TEXT,
				message_count INTEGER NOT NULL DEFAULT 0,
				parent_id TEXT
			)
		`);
		// Old databases lack parent_id — add it idempotently.
		const cols = this.#db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
		if (!cols.some(c => c.name === "parent_id")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN parent_id TEXT");
		}
		// Old databases lack mode_id (session preset id from the snapshot
		// header) — same idempotent path.
		if (!cols.some(c => c.name === "mode_id")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN mode_id TEXT");
		}
		// Old databases lack project_metadata (M3.2 creation-surface metadata,
		// stored as its serialized JSON from the snapshot header).
		if (!cols.some(c => c.name === "project_metadata")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN project_metadata TEXT");
		}
		// Old databases lack mcp_servers (M4 P1 per-session connector allowlist,
		// serialized JSON string array from the snapshot header) — same
		// idempotent path.
		if (!cols.some(c => c.name === "mcp_servers")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN mcp_servers TEXT");
		}
		// Old databases lack kind / owner (bot lane, from the snapshot header) —
		// same idempotent path. `owner` is JSON; `kind` is a plain string.
		if (!cols.some(c => c.name === "kind")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN kind TEXT");
		}
		if (!cols.some(c => c.name === "owner")) {
			this.#db.run("ALTER TABLE sessions ADD COLUMN owner TEXT");
		}
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS messages (
				session_id TEXT NOT NULL,
				seq INTEGER NOT NULL,
				role TEXT NOT NULL,
				model TEXT,
				content TEXT NOT NULL DEFAULT '',
				expanded TEXT NOT NULL DEFAULT '',
				timestamp INTEGER NOT NULL,
				PRIMARY KEY (session_id, seq)
			)
		`);
		// Old databases lack `expanded` (the FTS search column) — same
		// idempotent path as the sessions-table columns above.
		const msgCols = this.#db.query("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
		const addedExpanded = !msgCols.some(c => c.name === "expanded");
		if (addedExpanded) this.#db.run("ALTER TABLE messages ADD COLUMN expanded TEXT NOT NULL DEFAULT ''");
		// Order matters: populate the new column BEFORE the triggers exist. An
		// UPDATE trigger on an external-content FTS table issues a 'delete' for
		// a row the index never held, which corrupts the index ("database disk
		// image is malformed") rather than merely leaving it stale.
		if (addedExpanded) this.#backfillExpandedValues();
		const hadFts = this.#db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages_fts'").get();
		// `content` keeps the readable text for snippet(); MATCH runs against
		// `expanded` (bigram-expanded, so CJK substrings are reachable — see
		// utils/fts-text.ts). External-content: the messages table stays the
		// single source of truth and the triggers below keep the index in step.
		this.#db.run(`
			CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
				content,
				expanded,
				content='messages',
				content_rowid='rowid'
			)
		`);
		this.#db.run(`
			CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
				INSERT INTO messages_fts(rowid, content, expanded) VALUES (new.rowid, new.content, new.expanded);
			END
		`);
		this.#db.run(`
			CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
				INSERT INTO messages_fts(messages_fts, rowid, content, expanded)
				VALUES ('delete', old.rowid, old.content, old.expanded);
			END
		`);
		this.#db.run(`
			CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
				INSERT INTO messages_fts(messages_fts, rowid, content, expanded)
				VALUES ('delete', old.rowid, old.content, old.expanded);
				INSERT INTO messages_fts(rowid, content, expanded) VALUES (new.rowid, new.content, new.expanded);
			END
		`);
		// A first FTS table over an existing messages table has an empty index;
		// a pre-FTS database whose column was already added by an interrupted
		// upgrade needs the same rebuild.
		if (addedExpanded || !hadFts) this.#rebuildFts();
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS agents (
				session_id TEXT NOT NULL,
				id TEXT NOT NULL,
				kind TEXT NOT NULL DEFAULT 'main',
				status TEXT NOT NULL DEFAULT 'idle',
				created_at INTEGER NOT NULL,
				last_activity INTEGER NOT NULL,
				PRIMARY KEY (session_id, id)
			)
		`);
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS session_entries (
				session_id TEXT NOT NULL,
				seq INTEGER NOT NULL,
				entry_json TEXT NOT NULL,
				PRIMARY KEY (session_id, seq)
			)
		`);
		this.#db.run("PRAGMA journal_mode = WAL");
	}

	/** Persist a snapshot AND sync the query tables, atomically.
	 *
	 *  P1-13 incremental projection: the message table is no longer
	 *  DELETE+rebuilt on every persist. When the session's entry ids still
	 *  align positionally (the journal-append regime — prepend/truncate/
	 *  reorder fall back to a full rewrite), only `options.changed` rows
	 *  are written: known ids UPDATE in place, new ids INSERT at maxSeq+1.
	 *  The materialized_sessions snapshot JSON is additionally throttled to
	 *  one write per `minSnapshotJsonIntervalMs` while streaming (the
	 *  journal stays authoritative; `force` bypasses for lifecycle points). */
	upsert(
		sessionId: string,
		snapshot: SessionSnapshot,
		parentId: string | null = null,
		options?: { force?: boolean; changed?: readonly SessionEntry[] },
	): void {
		// Session preset id. The MaterializedView projection (rebuilt from wire
		// events) never carries modeId; only persistHeaderPatch — the create /
		// setMode paths — writes it, and always with an explicit value (incl.
		// null to clear). Every other persist path (streaming schedulePersist,
		// idle-close, compaction) replays the view snapshot, whose header has NO
		// modeId key, so a naive upsert would null the preset on every event and
		// the session would fall back to "工作模式" after a restart. Preserve the
		// previously-persisted preset unless the caller explicitly set the key.
		const headerObj =
			typeof snapshot.header === "object" && snapshot.header
				? (snapshot.header as unknown as Record<string, unknown>)
				: {};
		// The header stores the preset under `agentPreset` now; `modeId` is what an
		// older build wrote, and both are honoured so a stored session keeps its
		// preset across the rename. The SQLite column keeps its name — it is a
		// private store, not part of any contract.
		const headerPresetKey = "agentPreset" in headerObj ? "agentPreset" : "modeId" in headerObj ? "modeId" : null;
		const headerHasModeId = headerPresetKey !== null;
		const hasProjectMetadata = "projectMetadata" in headerObj;
		const hasMcpServers = "mcpServers" in headerObj;
		const hasKind =
			"kind" in headerObj && (headerObj.kind === "coding" || headerObj.kind === "bot" || headerObj.kind === "group");
		const rawOwner = headerObj.owner;
		const hasOwner =
			typeof rawOwner === "object" &&
			rawOwner !== null &&
			((rawOwner as { kind?: unknown }).kind === "project" ||
				(rawOwner as { kind?: unknown }).kind === "bot" ||
				(rawOwner as { kind?: unknown }).kind === "group") &&
			typeof (rawOwner as { id?: unknown }).id === "string";
		// Single lookup for all preserved header columns (was up to 5 separate SELECTs).
		const needsPrevRow = !headerHasModeId || !hasProjectMetadata || !hasMcpServers || !hasKind || !hasOwner;
		const prevRow = needsPrevRow
			? (this.#db
					.query("SELECT mode_id, project_metadata, mcp_servers, kind, owner FROM sessions WHERE session_id = ?")
					.get(sessionId) as
					| {
							mode_id: string | null;
							project_metadata: string | null;
							mcp_servers: string | null;
							kind: string | null;
							owner: string | null;
					  }
					| undefined)
			: undefined;

		let agentPreset: string | null = headerPresetKey ? ((headerObj[headerPresetKey] ?? null) as string | null) : null;
		if (!headerHasModeId) {
			agentPreset = prevRow?.mode_id ?? null;
		}
		// M3.2 project metadata: same preservation contract as modeId.
		let projectMetadata: Record<string, unknown> | null = null;
		if (hasProjectMetadata) {
			const v = headerObj.projectMetadata;
			if (typeof v === "object" && v !== null && !Array.isArray(v)) {
				projectMetadata = v as Record<string, unknown>;
			}
		} else if (prevRow?.project_metadata) {
			try {
				const parsed = JSON.parse(prevRow.project_metadata) as unknown;
				if (typeof parsed === "object" && parsed !== null) projectMetadata = parsed as Record<string, unknown>;
			} catch {
				// Corrupt column value — treat as absent, next explicit write repairs it.
			}
		}
		// M4 P1 connector allowlist: same preservation contract as modeId.
		let mcpServers: string[] | null = null;
		if (hasMcpServers) {
			const v = headerObj.mcpServers;
			if (v === null || v === undefined) {
				mcpServers = null;
			} else if (Array.isArray(v)) {
				mcpServers = v.filter((s): s is string => typeof s === "string" && s.length > 0);
			}
		} else if (prevRow?.mcp_servers) {
			try {
				const parsed = JSON.parse(prevRow.mcp_servers) as unknown;
				if (Array.isArray(parsed)) {
					mcpServers = parsed.filter((s): s is string => typeof s === "string" && s.length > 0);
				}
			} catch {
				// Corrupt column value — treat as absent, next explicit write repairs it.
			}
		}
		// Bot lane: same preservation contract as modeId.
		let kind: SessionKind = "coding";
		let owner: SessionOwner | null = null;
		if (hasKind) {
			kind = headerObj.kind as SessionKind;
		} else if (prevRow?.kind === "bot" || prevRow?.kind === "coding" || prevRow?.kind === "group") {
			kind = prevRow.kind;
		}
		if (hasOwner) {
			owner = rawOwner as SessionOwner;
		} else if (prevRow?.owner) {
			try {
				const parsed = JSON.parse(prevRow.owner) as SessionOwner;
				if (parsed && typeof parsed === "object" && typeof parsed.id === "string") owner = parsed;
			} catch {
				// Corrupt column value — treat as absent, the next explicit write repairs it.
			}
		}
		// Keep the preset / creation metadata riding the stored snapshot header
		// too (when the incoming header lacks the key), so the reactivation
		// path (adopt) can read persisted.header.<key> back after a restart —
		// not just the query columns.
		const headerPatch: Record<string, unknown> = {};
		if (!headerHasModeId && agentPreset != null) headerPatch.agentPreset = agentPreset;
		if (!hasProjectMetadata && projectMetadata) headerPatch.projectMetadata = projectMetadata;
		if (!hasMcpServers && mcpServers !== null) headerPatch.mcpServers = mcpServers;
		if (!hasKind && kind !== "coding") headerPatch.kind = kind;
		if (!hasOwner && owner !== null) headerPatch.owner = owner;
		const headerToStore = Object.keys(headerPatch).length > 0 ? { ...headerObj, ...headerPatch } : snapshot.header;
		this.#db.transaction(() => {
			// P1-13: throttle the snapshot envelope write while streaming.
			// Entries live in `session_entries` (no double-storage and no
			// O(session-size) JSON.stringify on every flush).
			const entriesRef: object = snapshot.entries;
			const lastRef = this.#lastJsonEntriesRef.get(sessionId)?.deref();
			const lastAt = this.#lastJsonAt.get(sessionId) ?? 0;
			const nowMs = Date.now();
			const shouldWriteEnvelope =
				options?.force === true ||
				lastRef === undefined ||
				(entriesRef !== lastRef && nowMs - lastAt >= this.#minSnapshotJsonIntervalMs);
			if (shouldWriteEnvelope) {
				const envelope = {
					header: headerToStore,
					state: snapshot.state,
					agents: snapshot.agents,
					cursor: snapshot.cursor,
				};
				this.#db
					.query(
						`INSERT INTO materialized_sessions (session_id, cursor, snapshot, updated_at)
						 VALUES (?, ?, ?, ?)
						 ON CONFLICT(session_id) DO UPDATE SET
						   cursor = excluded.cursor,
						   snapshot = excluded.snapshot,
						   updated_at = excluded.updated_at`,
					)
					.run(sessionId, snapshot.cursor, JSON.stringify(envelope), nowMs);
				this.#lastJsonEntriesRef.set(sessionId, new WeakRef(entriesRef));
				this.#lastJsonAt.set(sessionId, nowMs);
			}

			// Incremental `session_entries` sync (mirrors `messages` alignment).
			const allEntries = snapshot.entries;
			const entryIndex = this.#entryIndex.get(sessionId);
			const prevEntrySize = entryIndex?.size ?? 0;
			let entryAligned = entryIndex !== undefined && allEntries.length >= prevEntrySize;
			if (entryAligned && entryIndex) {
				for (let i = 0; i < prevEntrySize; i++) {
					const id = (allEntries[i] as { id?: unknown } | undefined)?.id;
					if (typeof id !== "string" || entryIndex.get(id) !== i) {
						entryAligned = false;
						break;
					}
				}
				if (entryAligned) {
					for (let i = prevEntrySize; i < allEntries.length; i++) {
						const id = (allEntries[i] as { id?: unknown } | undefined)?.id;
						if (typeof id !== "string" || entryIndex.has(id)) {
							entryAligned = false;
							break;
						}
					}
				}
			}
			const insertEntryStmt = this.#db.query(
				"INSERT INTO session_entries (session_id, seq, entry_json) VALUES (?, ?, ?)",
			);
			const updateEntryStmt = this.#db.query(
				"UPDATE session_entries SET entry_json = ? WHERE session_id = ? AND seq = ?",
			);
			if (!entryAligned || !entryIndex || options?.changed === undefined) {
				// Without an explicit `changed` list, callers (tests, recovery) may
				// replace entries with identical ids; rewrite to stay exact.
				if (shouldWriteEnvelope || !entryAligned || !entryIndex) {
					this.#db.query("DELETE FROM session_entries WHERE session_id = ?").run(sessionId);
					const freshEntryIndex = new Map<string, number>();
					let canTrackIds = true;
					for (let i = 0; i < allEntries.length; i++) {
						const entry = allEntries[i];
						insertEntryStmt.run(sessionId, i, JSON.stringify(entry));
						const id = (entry as { id?: unknown } | undefined)?.id;
						if (typeof id === "string" && !freshEntryIndex.has(id)) {
							freshEntryIndex.set(id, i);
						} else {
							canTrackIds = false;
						}
					}
					if (canTrackIds) {
						this.#entryIndex.set(sessionId, freshEntryIndex);
						this.#entryMaxSeq.set(sessionId, allEntries.length - 1);
					} else {
						this.#entryIndex.delete(sessionId);
						this.#entryMaxSeq.delete(sessionId);
					}
				}
			} else if (options.changed.length > 0) {
				for (const entry of options.changed) {
					const id = (entry as { id?: unknown } | undefined)?.id;
					if (typeof id !== "string") continue;
					const seq = entryIndex.get(id);
					if (seq !== undefined) {
						updateEntryStmt.run(JSON.stringify(entry), sessionId, seq);
					} else {
						const next = (this.#entryMaxSeq.get(sessionId) ?? -1) + 1;
						insertEntryStmt.run(sessionId, next, JSON.stringify(entry));
						entryIndex.set(id, next);
						this.#entryMaxSeq.set(sessionId, next);
					}
				}
			}

			const state = snapshot.state as SessionState | undefined;
			const createdAt =
				Date.parse(
					typeof snapshot.header === "object" && snapshot.header
						? String((snapshot.header as { timestamp?: string }).timestamp ?? "")
						: "",
				) || Date.now();
			// Single pass over snapshot.entries for model, messageCount,
			// lastActivity, and msgEntries (was 4 passes + a throwaway filter array).
			let model: string | null = null;
			let messageCount = 0;
			let lastActivity = createdAt;
			const msgEntries: MessageEntry[] = [];
			for (const entry of allEntries) {
				const ts = Date.parse(entry.timestamp);
				if (Number.isFinite(ts) && ts > lastActivity) lastActivity = ts;
				if (entry.type === "message") {
					messageCount++;
					msgEntries.push(entry as MessageEntry);
					if (
						entry.message.role === "assistant" &&
						"model" in entry.message &&
						typeof (entry.message as { model?: unknown }).model === "string"
					) {
						model = (entry.message as { model: string }).model;
					}
				}
			}
			if (!model && state?.model) model = `${state.model.provider}/${state.model.id}`;
			if (!model && snapshot.header && typeof snapshot.header === "object") {
				const headerModel = (snapshot.header as { model?: unknown }).model;
				if (typeof headerModel === "string" && headerModel.trim()) model = headerModel.trim();
			}
			this.#db
				.query(
					`INSERT INTO sessions (session_id, cursor, created_at, updated_at, cwd, model, message_count, parent_id, mode_id, project_metadata, mcp_servers, kind, owner)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(session_id) DO UPDATE SET
				   cursor = excluded.cursor,
				   updated_at = excluded.updated_at,
				   cwd = excluded.cwd,
				   model = excluded.model,
				   message_count = excluded.message_count,
				   parent_id = excluded.parent_id,
				   mode_id = excluded.mode_id,
				   project_metadata = excluded.project_metadata,
				   mcp_servers = excluded.mcp_servers,
				   kind = excluded.kind,
				   owner = excluded.owner`,
				)
				.run(
					sessionId,
					snapshot.cursor,
					createdAt,
					lastActivity,
					state?.cwd ?? "",
					model,
					messageCount,
					parentId,
					agentPreset,
					projectMetadata ? JSON.stringify(projectMetadata) : null,
					mcpServers !== null ? JSON.stringify(mcpServers) : null,
					kind,
					owner !== null ? JSON.stringify(owner) : null,
				);

			// P1-13: message projection. Append regime writes just the changed
			// rows; prepend/truncate/reorder fall back to the whole-table rebuild.
			const index = this.#msgIndex.get(sessionId);
			const prevSize = index?.size ?? 0;
			let aligned = index !== undefined && msgEntries.length >= prevSize;
			if (aligned && index) {
				// Head must be positionally identical (id → seq === position)…
				for (let i = 0; i < prevSize; i++) {
					if (index.get(msgEntries[i].id) !== i) {
						aligned = false;
						break;
					}
				}
				// …and the tail beyond the previous size must be genuinely new
				// ids — a tail id that already has a seq is a reorder/prepend
				// in disguise, not an append.
				if (aligned) {
					for (let i = prevSize; i < msgEntries.length; i++) {
						if (index.has(msgEntries[i].id)) {
							aligned = false;
							break;
						}
					}
				}
			}
			const rowValues = (msg: MessageEntry["message"], entry: SessionEntry): Array<string | number | null> => {
				const content = "content" in msg ? contentToText(msg.content) : "";
				return [
					msg.role,
					"model" in msg ? String((msg as { model?: unknown }).model ?? "") : null,
					content,
					expandForIndex(content),
					// Mid-stream wire messages carry no timestamp yet; the
					// entry-level timestamp (message_start time) is the closest
					// stable value. Coalescing here keeps a shutdown/close during
					// streaming from tripping the NOT NULL constraint (and killing
					// the daemon).
					msg.timestamp ?? (Date.parse(entry.timestamp) || Date.now()),
				];
			};
			const insertStmt = this.#db.query(
				"INSERT INTO messages (session_id, seq, role, model, content, expanded, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)",
			);
			const updateStmt = this.#db.query(
				"UPDATE messages SET role = ?, model = ?, content = ?, expanded = ?, timestamp = ? WHERE session_id = ? AND seq = ?",
			);
			if (!aligned || !index) {
				this.#db.query("DELETE FROM messages WHERE session_id = ?").run(sessionId);
				const freshIndex = new Map<string, number>();
				for (let i = 0; i < msgEntries.length; i++) {
					const entry = msgEntries[i];
					insertStmt.run(sessionId, i, ...rowValues(entry.message, entry));
					freshIndex.set(entry.id, i);
				}
				this.#msgIndex.set(sessionId, freshIndex);
				this.#msgMaxSeq.set(sessionId, msgEntries.length - 1);
				this.#hooks?.onMessageRows?.("full", msgEntries.length);
			} else {
				let updates = 0;
				let appends = 0;
				if (options?.changed) {
					for (const entry of options.changed) {
						if (entry.type !== "message") continue;
						const msg = (entry as MessageEntry).message;
						const seq = index.get(entry.id);
						if (seq !== undefined) {
							updateStmt.run(...rowValues(msg, entry), sessionId, seq);
							updates++;
						} else {
							const next = (this.#msgMaxSeq.get(sessionId) ?? -1) + 1;
							insertStmt.run(sessionId, next, ...rowValues(msg, entry));
							index.set(entry.id, next);
							this.#msgMaxSeq.set(sessionId, next);
							appends++;
						}
					}
				}
				if (updates > 0) this.#hooks?.onMessageRows?.("update", updates);
				if (appends > 0) this.#hooks?.onMessageRows?.("append", appends);
			}

			const agentsJson = JSON.stringify(snapshot.agents);
			if (this.#lastAgentsJson.get(sessionId) !== agentsJson) {
				this.#db.query("DELETE FROM agents WHERE session_id = ?").run(sessionId);
				if (snapshot.agents.length > 0) {
					const insertAgentStmt = this.#db.query(
						"INSERT INTO agents (session_id, id, kind, status, created_at, last_activity) VALUES (?, ?, ?, ?, ?, ?)",
					);
					for (const agent of snapshot.agents) {
						insertAgentStmt.run(
							sessionId,
							agent.id,
							agent.kind,
							agent.status,
							agent.createdAt,
							agent.lastActivity,
						);
					}
				}
				this.#lastAgentsJson.set(sessionId, agentsJson);
			}
		})();
	}

	/** Load a session's persisted snapshot (recovery path), or undefined. */
	/** Whether this session was ever materialized here.
	 *
	 *  Exists because "has no messages here" and "was never adopted by this
	 *  daemon" are different facts, and only the second one is repairable by
	 *  reading its jsonl transcript. Deliberately ONE indexed lookup: callers
	 *  ask it on keystroke paths. */
	hasSession(sessionId: string): boolean {
		const row = this.#db.query("SELECT 1 AS hit FROM materialized_sessions WHERE session_id = ?").get(sessionId);
		return row !== null && row !== undefined;
	}

	/** Read only the persisted snapshot header (fast envelope lookup with no
	 *  entries deserialization on new-format rows). */
	loadHeader(sessionId: string): Record<string, unknown> | undefined {
		const row = this.#db.query("SELECT snapshot FROM materialized_sessions WHERE session_id = ?").get(sessionId) as {
			snapshot: string;
		} | null;
		if (!row) return undefined;
		try {
			const parsed = JSON.parse(row.snapshot) as { header?: unknown };
			return parsed.header && typeof parsed.header === "object"
				? (parsed.header as Record<string, unknown>)
				: undefined;
		} catch {
			return undefined;
		}
	}

	/** Lightweight PK lookup for a session's stored cwd and ownership stamp. */
	loadSessionCwdAndOwner(sessionId: string): { cwd: string; owner: SessionOwner | null } | undefined {
		const row = this.#db.query("SELECT cwd, owner FROM sessions WHERE session_id = ?").get(sessionId) as {
			cwd: string | null;
			owner: string | null;
		} | null;
		if (!row) return undefined;
		let owner: SessionOwner | null = null;
		if (row.owner) {
			try {
				const parsed = JSON.parse(row.owner) as SessionOwner;
				if (parsed && typeof parsed === "object" && typeof parsed.id === "string") owner = parsed;
			} catch {
				// Corrupt owner column value — treat as absent.
			}
		}
		return { cwd: typeof row.cwd === "string" ? row.cwd : "", owner };
	}

	load(sessionId: string): SessionSnapshot | undefined {
		const row = this.#db.query("SELECT snapshot FROM materialized_sessions WHERE session_id = ?").get(sessionId) as {
			snapshot: string;
		} | null;
		if (!row) return undefined;
		try {
			const parsed = JSON.parse(row.snapshot) as Record<string, unknown>;
			if (Array.isArray(parsed.entries)) return parsed as unknown as SessionSnapshot;
			const entryRows = this.#db
				.query("SELECT entry_json FROM session_entries WHERE session_id = ? ORDER BY seq ASC")
				.all(sessionId) as Array<{ entry_json: string }>;
			return {
				...parsed,
				entries: entryRows.map(r => JSON.parse(r.entry_json) as unknown),
			} as unknown as SessionSnapshot;
		} catch {
			return undefined;
		}
	}

	/**
	 * Load only the LAST `limit` entries of the persisted snapshot.
	 * New-format rows read from the indexed `session_entries` table via
	 * `ORDER BY seq DESC LIMIT ?` (true O(limit)); legacy inline-JSON rows
	 * fall back to {@link scanSnapshotTail}.
	 */
	loadTail(sessionId: string, limit: number): { snapshot: SessionSnapshot; totalEntries: number } | undefined {
		if (!Number.isInteger(limit) || limit <= 0) return undefined;
		const row = this.#db.query("SELECT snapshot FROM materialized_sessions WHERE session_id = ?").get(sessionId) as {
			snapshot: string;
		} | null;
		if (!row) return undefined;
		const countRow = this.#db
			.query("SELECT COUNT(*) AS total FROM session_entries WHERE session_id = ?")
			.get(sessionId) as { total: number } | null;
		const totalEntries = countRow?.total ?? 0;
		if (totalEntries > 0) {
			try {
				const envelope = JSON.parse(row.snapshot) as {
					header?: unknown;
					state?: unknown;
					agents?: unknown;
					cursor?: unknown;
				};
				const tailRows = this.#db
					.query("SELECT entry_json FROM session_entries WHERE session_id = ? ORDER BY seq DESC LIMIT ?")
					.all(sessionId, limit) as Array<{ entry_json: string }>;
				tailRows.reverse();
				const snapshot = {
					header: envelope.header,
					entries: tailRows.map(r => JSON.parse(r.entry_json) as unknown),
					state: envelope.state ?? {},
					agents: envelope.agents ?? [],
					cursor: typeof envelope.cursor === "number" ? envelope.cursor : 0,
				} as unknown as SessionSnapshot;
				return { snapshot, totalEntries };
			} catch {
				return undefined;
			}
		}
		const scanned = scanSnapshotTail(row.snapshot, limit);
		if (!scanned) return undefined;
		try {
			const field = (key: string): unknown => {
				const span = scanned.fields.get(key);
				return span ? JSON.parse(row.snapshot.slice(span[0], span[1])) : undefined;
			};
			const entries = scanned.entrySpans.map(
				([start, end]) => JSON.parse(row.snapshot.slice(start, end)) as unknown,
			);
			const snapshot = {
				header: field("header"),
				entries,
				state: field("state") ?? {},
				agents: field("agents") ?? [],
				cursor: typeof field("cursor") === "number" ? (field("cursor") as number) : 0,
			} as unknown as SessionSnapshot;
			return { snapshot, totalEntries: scanned.totalEntries };
		} catch {
			return undefined;
		}
	}

	/** All sessions with queryable metadata — feeds session.list. */
	list(): MaterializedRow[] {
		const rows = this.#db.query("SELECT * FROM sessions ORDER BY updated_at DESC").all() as SessionRow[];
		return rows.map(r => {
			let projectMetadata: Record<string, unknown> | null = null;
			if (r.project_metadata) {
				try {
					const parsed = JSON.parse(r.project_metadata) as unknown;
					if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
						projectMetadata = parsed as Record<string, unknown>;
					}
				} catch {
					// Corrupt column value — surface as absent rather than failing the list.
				}
			}
			let mcpServers: string[] | null = null;
			if (r.mcp_servers) {
				try {
					const parsed = JSON.parse(r.mcp_servers) as unknown;
					if (Array.isArray(parsed)) {
						mcpServers = parsed.filter((s): s is string => typeof s === "string" && s.length > 0);
					}
				} catch {
					// Corrupt column value — surface as absent rather than failing the list.
				}
			}
			return {
				sessionId: r.session_id,
				cursor: r.cursor,
				updatedAt: r.updated_at,
				createdAt: r.created_at,
				cwd: r.cwd,
				model: r.model,
				messageCount: r.message_count,
				parentId: r.parent_id ?? null,
				agentPreset: r.mode_id ?? null,
				projectMetadata,
				mcpServers,
				kind: r.kind === "bot" || r.kind === "group" ? r.kind : "coding",
				owner: (() => {
					if (!r.owner) return null;
					try {
						const parsed = JSON.parse(r.owner) as SessionOwner;
						return parsed && typeof parsed === "object" && typeof parsed.id === "string" ? parsed : null;
					} catch {
						return null;
					}
				})(),
			};
		});
	}

	/**
	 * Message search over message text. Returns matching messages with their
	 * session; the caller groups by session.
	 *
	 * Two arms, merged: an FTS5 MATCH against the bigram-expanded column
	 * (word/prefix hits, ranked, and the only arm that can reach a CJK
	 * substring) plus a LIKE fallback for infixes FTS's prefix wildcard cannot
	 * express — `gin` must still find `login`, which is what the previous
	 * LIKE-only implementation guaranteed. Results keep the historical
	 * newest-first order so callers' jump keys stay valid.
	 *
	 * `sessionId` narrows to one conversation — the ⌘F find bar needs the whole
	 * session ordered newest-first, which a cross-session LIMIT would starve
	 * once other sessions match too.
	 */
	search(query: string, limit = 50, sessionId?: string): MessageHit[] {
		const trimmed = query.trim();
		if (!trimmed) return [];

		const columns = "session_id, seq, role, model, content, timestamp";
		const byRowid = new Map<number, MessageRow>();

		// Arm 1: FTS5. `messages_fts` is external-content over `messages`, so a
		// join brings back the display columns; rowid is the join key.
		const matchExpr = expandForQuery(trimmed);
		if (matchExpr) {
			try {
				const ftsSql = `SELECT m.rowid AS rid, ${columns
					.split(", ")
					.map(c => `m.${c}`)
					.join(", ")}
					FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
					WHERE messages_fts MATCH ?${sessionId ? " AND m.session_id = ?" : ""}
					ORDER BY f.rank
					LIMIT ?`;
				const ftsRows = (
					sessionId
						? this.#db.query(ftsSql).all(matchExpr, sessionId, limit)
						: this.#db.query(ftsSql).all(matchExpr, limit)
				) as Array<MessageRow & { rid: number }>;
				for (const row of ftsRows) byRowid.set(row.rid, row);
			} catch {
				// Malformed FTS expression (a punctuation-only query reduces to a
				// bare `*`) — the LIKE arm below still answers.
			}
		}

		// Arm 2: infix fallback. Skipped once the FTS arm already filled the
		// limit with prefix-ranked hits, since the merge below truncates anyway.
		if (byRowid.size < limit) {
			const like = `%${trimmed}%`;
			const likeSql = `SELECT rowid AS rid, ${columns}
				FROM messages
				WHERE content LIKE ?${sessionId ? " AND session_id = ?" : ""}
				ORDER BY timestamp DESC
				LIMIT ?`;
			const likeRows = (
				sessionId ? this.#db.query(likeSql).all(like, sessionId, limit) : this.#db.query(likeSql).all(like, limit)
			) as Array<MessageRow & { rid: number }>;
			for (const row of likeRows) if (!byRowid.has(row.rid)) byRowid.set(row.rid, row);
		}

		return [...byRowid.values()]
			.sort((a, b) => b.timestamp - a.timestamp)
			.slice(0, limit)
			.map(r => ({
				sessionId: r.session_id,
				seq: r.seq,
				role: r.role,
				model: r.model,
				content: r.content,
				timestamp: r.timestamp,
			}));
	}

	/**
	 * Populate `expanded` for rows written before the column existed.
	 *
	 * Runs once, on a database created by an older build: without it, search
	 * silently answers only for messages persisted after the upgrade, which is
	 * the worst failure mode this store can have (the history is present and
	 * looks complete while being unreachable).
	 *
	 * The expansion is pure text work, so it stays in JS and reaches SQLite
	 * through a temp table that one set-based UPDATE joins against. The chunk
	 * boundary is measured in ROWS, not sessions: a commit per session costs a
	 * fsync each, and a 200k-row store measured 4.3s chunked per session
	 * against 3.4s chunked per 50k rows. Chunking by session was also wrong in
	 * a second way — a `WHERE rowid IN (SELECT …)` per session degrades into a
	 * full-table scan per session.
	 *
	 * Deliberately runs BEFORE the FTS triggers are created — see the caller.
	 */
	#backfillExpandedValues(): void {
		const rows = this.#db.query("SELECT rowid AS rid, content FROM messages").all() as Array<{
			rid: number;
			content: string;
		}>;
		if (rows.length === 0) return;
		this.#db.run(
			"CREATE TEMP TABLE IF NOT EXISTS expanded_backfill (rowid INTEGER PRIMARY KEY, expanded TEXT NOT NULL)",
		);
		const insertStmt = this.#db.query("INSERT INTO expanded_backfill (rowid, expanded) VALUES (?, ?)");
		const updateStmt = this.#db.query(
			"UPDATE messages SET expanded = b.expanded FROM expanded_backfill b WHERE messages.rowid = b.rowid",
		);
		for (let offset = 0; offset < rows.length; offset += BACKFILL_CHUNK_ROWS) {
			const chunk = rows.slice(offset, offset + BACKFILL_CHUNK_ROWS);
			this.#db.run("BEGIN");
			try {
				this.#db.run("DELETE FROM expanded_backfill");
				for (const row of chunk) insertStmt.run(row.rid, expandForIndex(row.content));
				updateStmt.run();
				this.#db.run("COMMIT");
			} catch (error) {
				this.#db.run("ROLLBACK");
				logger.warn("ViewStore expanded backfill failed for one chunk", { error: String(error) });
				break;
			}
		}
		this.#db.run("DROP TABLE IF EXISTS expanded_backfill");
	}

	/** Rebuild the external-content index from the messages table. */
	#rebuildFts(): void {
		try {
			this.#db.run("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')");
		} catch (error) {
			logger.warn("ViewStore FTS rebuild failed", { error: String(error) });
		}
	}

	/** All message rows for one session (session-management message detail).
	 *  `tail` reads the newest `limit` rows and returns them in reading order —
	 *  a preview wants the end of a long conversation, while the plain call
	 *  keeps the oldest-first contract the find bar and history analysis use. */
	messagesFor(sessionId: string, limit = 500, tail = false): MessageHit[] {
		const rows = this.#db
			.query(
				`SELECT session_id, seq, role, model, content, timestamp
				 FROM messages
				 WHERE session_id = ?
				 ORDER BY seq ${tail ? "DESC" : "ASC"}
				 LIMIT ?`,
			)
			.all(sessionId, limit) as MessageRow[];
		if (tail) rows.reverse();
		return rows.map(r => ({
			sessionId: r.session_id,
			seq: r.seq,
			role: r.role,
			model: r.model,
			content: r.content,
			timestamp: r.timestamp,
		}));
	}

	/** Newest user message text per session — the session table's prompt
	 * column reads one page of rows in one query instead of scanning each
	 * transcript tail through {@link search}. Sessions without a user row are
	 * absent from the result. */
	lastUserMessages(sessionIds: readonly string[]): Record<string, string> {
		const ids = [...new Set(sessionIds.filter(id => typeof id === "string" && id.length > 0))].slice(0, 200);
		if (ids.length === 0) return {};
		const placeholders = ids.map(() => "?").join(", ");
		const rows = this.#db
			.query(
				`SELECT m.session_id AS sessionId, m.content
				 FROM messages m
				 JOIN (
					SELECT session_id, MAX(seq) AS seq
					FROM messages
					WHERE role = 'user' AND session_id IN (${placeholders})
					GROUP BY session_id
				 ) tail ON tail.session_id = m.session_id AND tail.seq = m.seq`,
			)
			.all(...ids) as Array<{ sessionId: string; content: string }>;
		const prompts: Record<string, string> = {};
		for (const row of rows) prompts[row.sessionId] = row.content;
		return prompts;
	}

	/** Earliest user message text for a session — used as the display title
	 * (opencode/Codex convention: title = first user request). */
	firstUserMessage(sessionId: string): string {
		const row = this.#db
			.query(`SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY seq ASC LIMIT 1`)
			.get(sessionId) as { content: string } | undefined;
		return row ? contentToText(row.content).trim() : "";
	}

	/** Earliest user message text for many sessions in one query. */
	firstUserMessages(sessionIds: readonly string[]): Record<string, string> {
		const ids = [...new Set(sessionIds.filter(id => typeof id === "string" && id.length > 0))];
		if (ids.length === 0) return {};
		const placeholders = ids.map(() => "?").join(", ");
		const rows = this.#db
			.query(
				`SELECT m.session_id AS sessionId, m.content
				 FROM messages m
				 JOIN (
					SELECT session_id, MIN(seq) AS seq
					FROM messages
					WHERE role = 'user' AND session_id IN (${placeholders})
					GROUP BY session_id
				 ) head ON head.session_id = m.session_id AND head.seq = m.seq`,
			)
			.all(...ids) as Array<{ sessionId: string; content: string }>;
		const titles: Record<string, string> = {};
		for (const row of rows) titles[row.sessionId] = contentToText(row.content).trim();
		return titles;
	}

	/** Parse every persisted entry for a session without hydrating a full snapshot. */
	loadEntries(sessionId: string): unknown[] | undefined {
		const countRow = this.#db
			.query("SELECT COUNT(*) AS total FROM session_entries WHERE session_id = ?")
			.get(sessionId) as { total: number } | null;
		if ((countRow?.total ?? 0) > 0) {
			const entryRows = this.#db
				.query("SELECT entry_json FROM session_entries WHERE session_id = ? ORDER BY seq ASC")
				.all(sessionId) as Array<{ entry_json: string }>;
			return entryRows.map(r => JSON.parse(r.entry_json) as unknown);
		}
		return this.load(sessionId)?.entries;
	}

	/**
	 * Page persisted entries before `beforeId` without loading the rest of
	 * the transcript. New-format `session_entries` rows only; legacy inline
	 * snapshots return undefined so the caller can fall back to `load()`.
	 */
	loadHistoryPage(
		sessionId: string,
		beforeId: string | undefined,
		max: number,
	):
		| {
				entries: unknown[];
				hasMore: boolean;
				remaining: number;
				nextBeforeId: string | null;
				stale: boolean;
		  }
		| undefined {
		const countRow = this.#db
			.query("SELECT COUNT(*) AS total FROM session_entries WHERE session_id = ?")
			.get(sessionId) as { total: number } | null;
		const total = countRow?.total ?? 0;
		if (total <= 0) return undefined;
		let start = total;
		if (beforeId) {
			const anchor = this.#db
				.query(
					`SELECT seq FROM session_entries
					 WHERE session_id = ? AND json_extract(entry_json, '$.id') = ?
					 ORDER BY seq DESC LIMIT 1`,
				)
				.get(sessionId, beforeId) as { seq: number } | null;
			if (!anchor) {
				return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
			}
			start = anchor.seq;
		}
		const from = Math.max(0, start - max);
		const rows = this.#db
			.query(
				`SELECT entry_json FROM session_entries
				 WHERE session_id = ? AND seq >= ? AND seq < ?
				 ORDER BY seq ASC`,
			)
			.all(sessionId, from, start) as Array<{ entry_json: string }>;
		const entries = rows.map(r => JSON.parse(r.entry_json) as unknown);
		return {
			entries,
			hasMore: from > 0,
			remaining: from,
			nextBeforeId: (entries[0] as { id?: unknown } | undefined)?.id
				? String((entries[0] as { id: unknown }).id)
				: null,
			stale: false,
		};
	}

	remove(sessionId: string): void {
		this.#db.transaction(() => {
			this.#db.query("DELETE FROM materialized_sessions WHERE session_id = ?").run(sessionId);
			this.#db.query("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
			this.#db.query("DELETE FROM messages WHERE session_id = ?").run(sessionId);
			this.#db.query("DELETE FROM agents WHERE session_id = ?").run(sessionId);
			this.#db.query("DELETE FROM session_entries WHERE session_id = ?").run(sessionId);
		})();
		// P1-13: drop the incremental-persist state with the rows — a removed
		// session that comes back must rebuild from a full write.
		this.#msgIndex.delete(sessionId);
		this.#msgMaxSeq.delete(sessionId);
		this.#lastJsonEntriesRef.delete(sessionId);
		this.#lastJsonAt.delete(sessionId);
		this.#entryIndex.delete(sessionId);
		this.#entryMaxSeq.delete(sessionId);
		this.#lastAgentsJson.delete(sessionId);
	}

	close(): void {
		this.#db.close();
	}
}

/** Default store location next to the journal. */
export function viewStorePath(journalDir: string): string {
	return path.join(journalDir, "materialized.db");
}

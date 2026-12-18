/**
 * `proxy-audit.db` — read-only-visible usage ledger for the local credential
 * proxy (WAL, 0600 where the platform honors it, 90-day retention).
 *
 * Rows are keyed by grant id, session/bot, entry name and destination; values,
 * fakes, grant tokens, headers, bodies and query strings are never written.
 * The proxy pre-writes an `attempt` row for every recognized fake before it
 * decides/injects and updates it to a terminal outcome, so an unwritable
 * ledger fails closed instead of allowing an unaudited real-value use.
 */
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import { sanitizeProxyPathname } from "./config";
import type { SecretProxyUseView } from "./types";

export const PROXY_AUDIT_DEFAULT_RETENTION_DAYS = 90;
const PROXY_AUDIT_MAX_PATH = 2048;

export interface ProxyAuditAttemptInput {
	ts?: number;
	grantId: string;
	sessionId?: string;
	botId?: string;
	botName?: string;
	toolCallId?: string;
	actorKind: "user" | "bot" | "subagent" | "unknown";
	entryName: string;
	scheme?: string;
	host?: string;
	port?: number;
	method?: string;
	path?: string;
	ruleIndex?: number;
	approvalId?: string;
}

export interface ProxyAuditFinishPatch {
	outcome: string;
	approvalId?: string;
	ruleIndex?: number;
	statusCode?: number;
	durationMs?: number;
	bytesOut?: number;
	bytesIn?: number;
}

function sanitizePath(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	return sanitizeProxyPathname(value).slice(0, PROXY_AUDIT_MAX_PATH);
}

interface AuditRow {
	id: number;
	ts: number;
	grant_id: string;
	session_id: string | null;
	bot_id: string | null;
	bot_name: string | null;
	tool_call_id: string | null;
	actor_kind: string;
	entry_name: string;
	scheme: string | null;
	host: string | null;
	port: number | null;
	method: string | null;
	path: string | null;
	outcome: string;
	approval_id: string | null;
	rule_index: number | null;
	status_code: number | null;
	duration_ms: number | null;
	bytes_out: number | null;
	bytes_in: number | null;
}

function toView(row: AuditRow): SecretProxyUseView {
	return {
		id: row.id,
		ts: row.ts,
		grantId: row.grant_id,
		...(row.session_id ? { sessionId: row.session_id } : {}),
		...(row.bot_id ? { botId: row.bot_id } : {}),
		...(row.bot_name ? { botName: row.bot_name } : {}),
		...(row.tool_call_id ? { toolCallId: row.tool_call_id } : {}),
		actorKind: (row.actor_kind as SecretProxyUseView["actorKind"]) ?? "unknown",
		entryName: row.entry_name,
		...(row.scheme ? { scheme: row.scheme } : {}),
		...(row.host ? { host: row.host } : {}),
		...(row.port !== null ? { port: row.port } : {}),
		...(row.method ? { method: row.method } : {}),
		...(row.path ? { path: row.path } : {}),
		outcome: row.outcome,
		...(row.approval_id ? { approvalId: row.approval_id } : {}),
		...(row.rule_index !== null ? { ruleIndex: row.rule_index } : {}),
		...(row.status_code !== null ? { statusCode: row.status_code } : {}),
		...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
		...(row.bytes_out !== null ? { bytesOut: row.bytes_out } : {}),
		...(row.bytes_in !== null ? { bytesIn: row.bytes_in } : {}),
	};
}

export class ProxyAuditLedger {
	readonly file: string;
	readonly #db: Database;

	constructor(file: string, options: { readonly?: boolean } = {}) {
		this.file = path.resolve(file);
		if (options.readonly) {
			this.#db = new Database(this.file, { readonly: true });
			return;
		}
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		this.#db = new Database(this.file);
		try {
			fs.chmodSync(this.file, 0o600);
		} catch {
			// Windows: inherited user ACL is the boundary
		}
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS proxy_uses (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				ts INTEGER NOT NULL,
				grant_id TEXT NOT NULL,
				session_id TEXT,
				bot_id TEXT,
				bot_name TEXT,
				tool_call_id TEXT,
				actor_kind TEXT NOT NULL,
				entry_name TEXT NOT NULL,
				scheme TEXT,
				host TEXT,
				port INTEGER,
				method TEXT,
				path TEXT,
				outcome TEXT NOT NULL,
				approval_id TEXT,
				rule_index INTEGER,
				status_code INTEGER,
				duration_ms INTEGER,
				bytes_out INTEGER,
				bytes_in INTEGER
			);
			CREATE INDEX IF NOT EXISTS proxy_uses_ts ON proxy_uses(ts);
			CREATE INDEX IF NOT EXISTS proxy_uses_entry ON proxy_uses(entry_name, ts);
		`);
	}

	/** Pre-write the attempt row; throws when the ledger is unavailable. */
	beginAttempt(input: ProxyAuditAttemptInput): number {
		const statement = this.#db.query(`
			INSERT INTO proxy_uses (
				ts, grant_id, session_id, bot_id, bot_name, tool_call_id, actor_kind,
				entry_name, scheme, host, port, method, path, outcome, approval_id, rule_index
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`);
		const result = statement.run(
			input.ts ?? Date.now(),
			input.grantId,
			input.sessionId ?? null,
			input.botId ?? null,
			input.botName ?? null,
			input.toolCallId ?? null,
			input.actorKind,
			input.entryName,
			input.scheme ?? null,
			input.host ?? null,
			input.port ?? null,
			input.method ?? null,
			sanitizePath(input.path) ?? null,
			"attempt",
			input.approvalId ?? null,
			input.ruleIndex ?? null,
		);
		return Number(result.lastInsertRowid);
	}

	finish(id: number, patch: ProxyAuditFinishPatch): void {
		this.#db
			.query(
				`UPDATE proxy_uses SET
					outcome = ?, approval_id = COALESCE(?, approval_id), rule_index = COALESCE(?, rule_index),
					status_code = ?, duration_ms = ?, bytes_out = ?, bytes_in = ?
				 WHERE id = ?`,
			)
			.run(
				patch.outcome,
				patch.approvalId ?? null,
				patch.ruleIndex ?? null,
				patch.statusCode ?? null,
				patch.durationMs ?? null,
				patch.bytesOut ?? null,
				patch.bytesIn ?? null,
				id,
			);
	}

	list(options: { entry?: string; limit?: number } = {}): SecretProxyUseView[] {
		const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)));
		const rows = options.entry
			? (this.#db
					.query("SELECT * FROM proxy_uses WHERE entry_name = ? ORDER BY ts DESC, id DESC LIMIT ?")
					.all(options.entry, limit) as AuditRow[])
			: (this.#db.query("SELECT * FROM proxy_uses ORDER BY ts DESC, id DESC LIMIT ?").all(limit) as AuditRow[]);
		return rows.map(toView);
	}

	prune(retentionDays: number = PROXY_AUDIT_DEFAULT_RETENTION_DAYS, now: number = Date.now()): number {
		const days = Number.isFinite(retentionDays)
			? Math.max(1, Math.floor(retentionDays))
			: PROXY_AUDIT_DEFAULT_RETENTION_DAYS;
		const cutoff = now - days * 24 * 3600_000;
		const result = this.#db.query("DELETE FROM proxy_uses WHERE ts < ?").run(cutoff);
		return Number(result.changes ?? 0);
	}

	close(): void {
		try {
			this.#db.close();
		} catch {
			// already closed
		}
	}
}

/** Read usage rows from an existing ledger without creating one. */
export function readProxyAuditLedger(
	file: string,
	options: { entry?: string; limit?: number } = {},
): SecretProxyUseView[] {
	if (!fs.existsSync(file)) return [];
	const ledger = new ProxyAuditLedger(file, { readonly: true });
	try {
		return ledger.list(options);
	} finally {
		ledger.close();
	}
}

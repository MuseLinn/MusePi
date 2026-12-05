/**
 * 审批裁决的落盘账本。
 *
 * 为什么需要它：`ApprovalBridge` 的 pending 表是内存的，进程一重启就没了。
 * 而"这次为什么没问我"是一个**事后**问题——用户看到某个动作已经跑了，
 * 才回头想知道是哪个模型、凭什么放行的。没有账本就只能回答"不知道"。
 *
 * 三条纪律：
 * - **只记终态**：只有真正落定的裁决才进账本。裁决途中的状态留在内存里
 *   （`ApprovalBridge` 的 pending 表），因为一件没定的事不该在盘上留下
 *   一行会被读成"发生过"的记录。
 * - **单一写入者**：一次审批请求只有一行。写下的终态不会被后来的模型回复、
 *   用户点击或超时改写——要表达"后来变了"，只能追加新行。
 * - **重启不改判**：进程重启时账本原样保留，不做任何推断性改写。
 */

import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
	ApprovalAuditRecord,
	ApprovalReasonCode,
	ApprovalTerminalOutcome,
	AuthorizationLevel,
	RiskLevel,
} from "./types";

interface AuditRow {
	id: string;
	tool: string;
	at: number;
	outcome: ApprovalTerminalOutcome;
	reason_code: ApprovalReasonCode;
	reason: string;
	risk_level: string | null;
	authorization: string | null;
	model: string | null;
	session_id: string | null;
	mode: string | null;
	note: string | null;
}

function toRecord(row: AuditRow): ApprovalAuditRecord {
	return {
		id: row.id,
		tool: row.tool,
		at: row.at,
		outcome: row.outcome,
		reasonCode: row.reason_code,
		reason: row.reason,
		...(row.risk_level ? { riskLevel: row.risk_level as RiskLevel } : {}),
		...(row.authorization ? { authorization: row.authorization as AuthorizationLevel } : {}),
		...(row.model ? { model: row.model } : {}),
		...(row.session_id ? { sessionId: row.session_id } : {}),
		...(row.mode ? { mode: row.mode } : {}),
		...(row.note ? { note: row.note } : {}),
	};
}

/** 账本默认保留的行数。超出后裁掉最旧的——这是一份诊断记录，不是无限日志。 */
export const AUDIT_KEEP_ROWS = 500;

export class ApprovalLedger {
	readonly #db: Database;

	constructor(file: string) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		this.#db = new Database(file);
		this.#db.exec("PRAGMA journal_mode = WAL;");
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS approval_audit (
				id TEXT PRIMARY KEY,
				tool TEXT NOT NULL,
				at INTEGER NOT NULL,
				outcome TEXT NOT NULL,
				reason_code TEXT NOT NULL,
				reason TEXT NOT NULL,
				risk_level TEXT,
				authorization TEXT,
				model TEXT,
				session_id TEXT,
				mode TEXT,
				note TEXT
			);
			CREATE INDEX IF NOT EXISTS approval_audit_at
				ON approval_audit(at DESC);
			CREATE INDEX IF NOT EXISTS approval_audit_session
				ON approval_audit(session_id, at DESC);
		`);
	}

	/**
	 * 写下一次审批的终态。
	 *
	 * `INSERT OR REPLACE` 而不是 `INSERT`：调用方已经保证了"只写一次"，这里
	 * 只是让重复写入（比如一次重放）落到同一个 id 上而不是抛错。id 是这次
	 * 审批请求的身份，不是时间戳。
	 */
	record(record: ApprovalAuditRecord): void {
		this.#db
			.query(
				`INSERT OR REPLACE INTO approval_audit
					(id, tool, at, outcome, reason_code, reason, risk_level, authorization, model, session_id, mode, note)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				record.id,
				record.tool,
				record.at,
				record.outcome,
				record.reasonCode,
				record.reason,
				record.riskLevel ?? null,
				record.authorization ?? null,
				record.model ?? null,
				record.sessionId ?? null,
				record.mode ?? null,
				record.note ?? null,
			);
		this.#trim();
	}

	/** 最近若干行，新到旧。右侧面板的"审批记录"读它。 */
	list(limit = 50, sessionId?: string): ApprovalAuditRecord[] {
		const rows = sessionId
			? (this.#db
					.query("SELECT * FROM approval_audit WHERE session_id = ? ORDER BY at DESC LIMIT ?")
					.all(sessionId, limit) as AuditRow[])
			: (this.#db.query("SELECT * FROM approval_audit ORDER BY at DESC LIMIT ?").all(limit) as AuditRow[]);
		return rows.map(toRecord);
	}

	/** 一次审批请求是否已经有终态（用来避免重复写）。 */
	has(id: string): boolean {
		return this.#db.query("SELECT 1 FROM approval_audit WHERE id = ? LIMIT 1").get(id) !== null;
	}

	/** 某会话的审批计数，按终态分组。右侧面板的概览用它，不必取回全部行。 */
	countByOutcome(sessionId: string): Record<string, number> {
		const rows = this.#db
			.query("SELECT outcome, COUNT(*) AS n FROM approval_audit WHERE session_id = ? GROUP BY outcome")
			.all(sessionId) as { outcome: string; n: number }[];
		return Object.fromEntries(rows.map(row => [row.outcome, row.n]));
	}

	#trim(): void {
		this.#db
			.query(
				`DELETE FROM approval_audit WHERE id NOT IN (
					SELECT id FROM approval_audit ORDER BY at DESC LIMIT ?
				)`,
			)
			.run(AUDIT_KEEP_ROWS);
	}

	close(): void {
		this.#db.close();
	}
}

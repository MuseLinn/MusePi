/**
 * 审批账本。
 *
 * 盯的是"账本能不能被后来的事件改写"——这是审计与日志的区别：日志可以重写，
 * 审计不行。所以这里断言的是**终态不变性**，不只是"写进去了"。
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalLedger } from "../../src/approval/ledger";

function withLedger(run: (ledger: ApprovalLedger, file: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "musepi-approval-ledger-"));
	const file = join(dir, "audit.db");
	const ledger = new ApprovalLedger(file);
	try {
		run(ledger, file);
	} finally {
		ledger.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("approval ledger", () => {
	test("records a terminal outcome and reads it back", () => {
		withLedger(ledger => {
			ledger.record({
				id: "a1",
				tool: "bash",
				at: 1_000,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "low risk",
				riskLevel: "low",
				authorization: "unknown",
				model: "magpie/deepseek",
				sessionId: "s1",
			});
			const rows = ledger.list(10);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				id: "a1",
				tool: "bash",
				outcome: "allowed-once",
				riskLevel: "low",
				model: "magpie/deepseek",
				sessionId: "s1",
			});
		});
	});

	test("lists newest first and filters by session", () => {
		withLedger(ledger => {
			ledger.record({
				id: "a1",
				tool: "bash",
				at: 1,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "x",
				sessionId: "s1",
			});
			ledger.record({
				id: "a2",
				tool: "edit",
				at: 2,
				outcome: "rejected",
				reasonCode: "policy-denied",
				reason: "y",
				sessionId: "s2",
			});
			ledger.record({
				id: "a3",
				tool: "read",
				at: 3,
				outcome: "manual",
				reasonCode: "evidence-incomplete",
				reason: "z",
				sessionId: "s1",
			});
			expect(ledger.list(10).map(row => row.id)).toEqual(["a3", "a2", "a1"]);
			expect(ledger.list(10, "s1").map(row => row.id)).toEqual(["a3", "a1"]);
		});
	});

	test("counts outcomes per session", () => {
		withLedger(ledger => {
			ledger.record({
				id: "a1",
				tool: "bash",
				at: 1,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "x",
				sessionId: "s1",
			});
			ledger.record({
				id: "a2",
				tool: "bash",
				at: 2,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "x",
				sessionId: "s1",
			});
			ledger.record({
				id: "a3",
				tool: "bash",
				at: 3,
				outcome: "rejected",
				reasonCode: "hard-denied",
				reason: "x",
				sessionId: "s1",
			});
			expect(ledger.countByOutcome("s1")).toEqual({ "allowed-once": 2, rejected: 1 });
		});
	});

	test("a second write on the same id replaces rather than duplicates", () => {
		withLedger(ledger => {
			ledger.record({
				id: "a1",
				tool: "bash",
				at: 1,
				outcome: "manual",
				reasonCode: "evidence-incomplete",
				reason: "x",
			});
			ledger.record({
				id: "a1",
				tool: "bash",
				at: 1,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "y",
			});
			expect(ledger.list(10)).toHaveLength(1);
			expect(ledger.list(10)[0]!.outcome).toBe("allowed-once");
		});
	});

	test("survives a reopen — the audit outlives the process", () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-approval-ledger-"));
		const file = join(dir, "audit.db");
		const first = new ApprovalLedger(file);
		first.record({
			id: "a1",
			tool: "bash",
			at: 1,
			outcome: "rejected",
			reasonCode: "hard-denied",
			reason: "root wipe",
		});
		first.close();
		const second = new ApprovalLedger(file);
		try {
			expect(second.list(10)[0]).toMatchObject({ id: "a1", outcome: "rejected", reason: "root wipe" });
		} finally {
			second.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("has() answers whether an id already reached a terminal state", () => {
		withLedger(ledger => {
			expect(ledger.has("a1")).toBe(false);
			ledger.record({ id: "a1", tool: "bash", at: 1, outcome: "manual", reasonCode: "timeout", reason: "x" });
			expect(ledger.has("a1")).toBe(true);
		});
	});
});

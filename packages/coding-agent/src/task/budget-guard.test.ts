import { describe, expect, test } from "bun:test";
import type { GoalModeState } from "../goals/state";
import type { ToolSession } from "../tools/contract";
import { acquireHardBudgetLease, checkHardBudgetExhausted, HardBudgetExhaustedError } from "./budget-guard";

function makeSession(state: {
	turn?: { total: number | null; spent: number; hard: boolean };
	goal?: { enabled: boolean; tokenBudget?: number; tokensUsed: number };
}): Pick<ToolSession, "getTurnBudget" | "getGoalModeState"> {
	return {
		getTurnBudget: state.turn ? () => state.turn! : undefined,
		getGoalModeState: state.goal
			? () =>
					({
						enabled: state.goal!.enabled,
						mode: "active",
						goal: {
							id: "g1",
							status: "active",
							tokenBudget: state.goal!.tokenBudget,
							tokensUsed: state.goal!.tokensUsed,
							timeUsedSeconds: 0,
						},
					}) as GoalModeState
			: undefined,
	};
}

describe("task/budget-guard", () => {
	test("blocks pre-spawn when hard turn budget is exhausted", () => {
		const session = makeSession({ turn: { total: 1000, spent: 1000, hard: true } });
		expect(checkHardBudgetExhausted(session)).toEqual({ source: "turn", spent: 1000, total: 1000 });
		expect(() => acquireHardBudgetLease(session, { caller: "agent()" })).toThrow(HardBudgetExhaustedError);
	});

	test("blocks pre-spawn when active Goal Mode budget is exhausted", () => {
		const session = makeSession({ goal: { enabled: true, tokenBudget: 5000, tokensUsed: 5200 } });
		expect(checkHardBudgetExhausted(session)).toEqual({ source: "goal", spent: 5200, total: 5000 });
		expect(() => acquireHardBudgetLease(session, { caller: "Workflow agent" })).toThrow(
			/goal token budget exhausted/i,
		);
	});

	test("does not block when turn budget is advisory (hard: false) and preserves signal identity", () => {
		const session = makeSession({ turn: { total: 1000, spent: 2000, hard: false } });
		const outer = new AbortController();
		expect(checkHardBudgetExhausted(session)).toBeUndefined();
		const lease = acquireHardBudgetLease(session, { caller: "agent()", signal: outer.signal });
		expect(lease.signal).toBe(outer.signal);
		expect(lease.signal?.aborted).toBe(false);
		lease.release();
	});

	test("aborts all concurrent sibling leases mid-flight when hard budget is exhausted", () => {
		const turn = { total: 2000, spent: 500, hard: true };
		const session = makeSession({ turn });

		const leaseA = acquireHardBudgetLease(session, { caller: "agent()" });
		const leaseB = acquireHardBudgetLease(session, { caller: "Workflow agent" });
		expect(leaseA.signal?.aborted).toBe(false);
		expect(leaseB.signal?.aborted).toBe(false);

		turn.spent = 2100;
		leaseA.checkMidFlight();

		expect(leaseA.signal?.aborted).toBe(true);
		expect(leaseB.signal?.aborted).toBe(true);

		leaseA.release();
		leaseB.release();
	});

	test("forwards outer signal abort to the lease without affecting unrelated siblings", () => {
		const session = makeSession({ turn: { total: 5000, spent: 100, hard: true } });
		const outer = new AbortController();
		const leaseA = acquireHardBudgetLease(session, { caller: "agent()", signal: outer.signal });
		const leaseB = acquireHardBudgetLease(session, { caller: "agent()" });

		outer.abort("user-cancelled");
		expect(leaseA.signal?.aborted).toBe(true);
		expect(leaseB.signal?.aborted).toBe(false);

		leaseA.release();
		leaseB.release();
	});
});

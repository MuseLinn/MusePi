/**
 * Unified hard token-budget guard shared by `eval`, `workflow`, and `task`
 * subagent orchestrators.
 *
 * Enforces both turn-level `+Nk!` ceilings (`session.getTurnBudget()`) and
 * active Goal Mode token budgets (`session.getGoalModeState()`). Tracks
 * in-flight subagent `AbortController`s per session so that when a concurrent
 * fan-out (`parallel()` / `ctx.parallel()`) exhausts a hard ceiling mid-flight,
 * all active siblings on that session are aborted immediately.
 */

import type { ToolSession } from "../tools/contract";

export interface ExhaustedHardBudget {
	readonly source: "turn" | "goal";
	readonly spent: number;
	readonly total: number;
}

export class HardBudgetExhaustedError extends Error {
	readonly exhausted: ExhaustedHardBudget;

	constructor(caller: string, exhausted: ExhaustedHardBudget) {
		super(formatHardBudgetError(caller, exhausted));
		this.name = "HardBudgetExhaustedError";
		this.exhausted = exhausted;
	}
}

export function formatHardBudgetError(caller: string, exhausted: ExhaustedHardBudget): string {
	const label = exhausted.source === "goal" ? "goal token budget" : "turn token budget";
	const hint =
		exhausted.source === "goal"
			? "Raise the goal budget or pause Goal Mode to continue."
			: "Raise or drop the +Nk! ceiling to continue.";
	return `${caller} blocked: ${label} exhausted (${exhausted.spent}/${exhausted.total} output tokens). ${hint}`;
}

/**
 * Inspect whether the session has hit a hard output-token ceiling (either a
 * turn `+Nk!` ceiling or an active Goal Mode token budget).
 */
export function checkHardBudgetExhausted(
	session: Pick<ToolSession, "getTurnBudget" | "getGoalModeState">,
): ExhaustedHardBudget | undefined {
	const turnBudget = session.getTurnBudget?.();
	if (turnBudget?.hard && turnBudget.total !== null && turnBudget.spent >= turnBudget.total) {
		return { source: "turn", spent: turnBudget.spent, total: turnBudget.total };
	}
	const goalState = session.getGoalModeState?.();
	if (
		goalState?.enabled &&
		typeof goalState.goal.tokenBudget === "number" &&
		goalState.goal.tokensUsed >= goalState.goal.tokenBudget
	) {
		return { source: "goal", spent: goalState.goal.tokensUsed, total: goalState.goal.tokenBudget };
	}
	return undefined;
}

const activeHardBudgetControllers = new WeakMap<object, Set<AbortController>>();

function registerController(session: object, controller: AbortController): void {
	let set = activeHardBudgetControllers.get(session);
	if (!set) {
		set = new Set();
		activeHardBudgetControllers.set(session, set);
	}
	set.add(controller);
}

function unregisterController(session: object, controller: AbortController): void {
	const set = activeHardBudgetControllers.get(session);
	if (!set) return;
	set.delete(controller);
	if (set.size === 0) activeHardBudgetControllers.delete(session);
}

export function abortActiveHardBudgetSiblings(session: object, reason: string): void {
	const set = activeHardBudgetControllers.get(session);
	if (!set) return;
	for (const controller of set) {
		if (!controller.signal.aborted) {
			controller.abort(reason);
		}
	}
}

/** Whether the session currently has an active hard output-token ceiling. */
export function hasActiveHardBudget(session: Pick<ToolSession, "getTurnBudget" | "getGoalModeState">): boolean {
	const turnBudget = session.getTurnBudget?.();
	if (turnBudget?.hard && turnBudget.total !== null) return true;
	const goalState = session.getGoalModeState?.();
	if (goalState?.enabled && typeof goalState.goal.tokenBudget === "number") return true;
	return false;
}

export interface HardBudgetLease {
	/**
	 * Linked signal aborted by either `outerSignal` or a mid-flight hard-budget
	 * exhaustion. When no hard budget is active, returns `outerSignal` verbatim
	 * so callers preserve exact signal identity with zero wrapper overhead.
	 */
	readonly signal: AbortSignal | undefined;
	/** Re-check hard budget mid-flight (e.g. from `onProgress`) and abort all active siblings if exhausted. */
	checkMidFlight(): void;
	/** Unregister the lease and detach outer-signal listeners. Must be called in `finally`. */
	release(): void;
}

/**
 * Pre-check the session's hard budget and acquire a tracked abort lease for a
 * subagent spawn. Throws {@link HardBudgetExhaustedError} immediately when the
 * ceiling is already reached (also aborting any still-running siblings).
 */
export function acquireHardBudgetLease(
	session: Pick<ToolSession, "getTurnBudget" | "getGoalModeState">,
	options: { caller: string; signal?: AbortSignal },
): HardBudgetLease {
	const exhausted = checkHardBudgetExhausted(session);
	if (exhausted) {
		abortActiveHardBudgetSiblings(
			session,
			`${exhausted.source} token budget exhausted (${exhausted.spent}/${exhausted.total} output tokens)`,
		);
		throw new HardBudgetExhaustedError(options.caller, exhausted);
	}

	if (!hasActiveHardBudget(session)) {
		return {
			signal: options.signal,
			checkMidFlight() {},
			release() {},
		};
	}

	const controller = new AbortController();
	const outerSignal = options.signal;
	const onOuterAbort = () => {
		if (!controller.signal.aborted) {
			controller.abort(outerSignal?.reason);
		}
	};
	if (outerSignal) {
		if (outerSignal.aborted) {
			controller.abort(outerSignal.reason);
		} else {
			outerSignal.addEventListener("abort", onOuterAbort, { once: true });
		}
	}

	registerController(session, controller);

	return {
		signal: controller.signal,
		checkMidFlight() {
			const midFlightExhausted = checkHardBudgetExhausted(session);
			if (midFlightExhausted) {
				abortActiveHardBudgetSiblings(
					session,
					`${midFlightExhausted.source} token budget exhausted (${midFlightExhausted.spent}/${midFlightExhausted.total} output tokens)`,
				);
			}
		},
		release() {
			unregisterController(session, controller);
			outerSignal?.removeEventListener("abort", onOuterAbort);
		},
	};
}

/**
 * The approval levels, defined once.
 *
 * Two surfaces let a person pick a level — the composer's mode button and the bot
 * panel's permission pane — and each carried its own copy of the list. The copies had
 * already drifted: the composer offered three levels and the bot pane four, so `review`
 * existed in one place and was unreachable in the other, and the two used different
 * copy for the same four states.
 *
 * The rank is not decoration. It is what lets the host answer "does this change grant
 * more than the person already allowed", which is the question a delegation, a group
 * default or an audit needs. `tools/approval.ts` already ranks TIERS for exactly this
 * reason (`TIER_RANK`, `APPROVAL_MODE_MAX_TIER`); this is the same ordering expressed
 * for the levels themselves, so both can be compared rather than only tested for
 * equality.
 *
 * Naming (these words are distinct concepts — do not mix them):
 * - approval LEVEL (this file): how much a session auto-approves
 *   (`always-ask` < `write` < `review` < `yolo`), set via `tools.approvalMode`;
 *   a bot pins one via `BotIdentity.permission`. Not a "preset".
 * - tool TIER (`tools/approval.ts`): capability class of one tool call
 *   (`read`/`write`/`exec`) that a level is compared against. Not a level.
 * - sandbox MODE (`tools.sandboxMode`, `execution/confine.ts`): process
 *   confinement (`read-only`/`workspace-write`/`danger-full-access`),
 *   resolved independently of the approval level.
 * - agent PRESET (`BotIdentity.preset`): which bundled agent composition a
 *   bot runs ("chat", "work", ...). Unrelated to permissions.
 * - plan MODE: session phase (planning vs building). Unrelated to both.
 * Upstream DSH bundles sandbox+approval into a named permission *preset*;
 * MusePi deliberately has no such bundle — levels and the sandbox knob
 * resolve independently, so "preset" must never name an approval value here.
 */

/** One level, with everything a selector needs and nothing about how it renders. */
export interface ApprovalLevel {
	/** Wire value; also the setting value. */
	value: "always-ask" | "write" | "review" | "yolo";
	/** Ordering, ascending. A higher rank grants more. */
	rank: number;
	/** Whether a host without an approval reviewer can offer it. */
	requiresReviewer?: boolean;
}

/**
 * The four levels, ascending.
 *
 * `review` sits between `write` and `yolo` because of what it does rather than what it
 * allows: it auto-approves exactly what `write` does, and hands the calls `write` would
 * have prompted for to a reviewer. Its rank is still above `write` — a session under
 * review finishes more work without stopping — but it is not a blank cheque, which is
 * why it stays below `yolo`.
 */
export const APPROVAL_LEVELS: readonly ApprovalLevel[] = [
	{ value: "always-ask", rank: 0 },
	{ value: "write", rank: 1 },
	{ value: "review", rank: 2, requiresReviewer: true },
	{ value: "yolo", rank: 3 },
] as const;

export type ApprovalLevelValue = (typeof APPROVAL_LEVELS)[number]["value"];

const BY_VALUE = new Map(APPROVAL_LEVELS.map(tier => [tier.value, tier]));

/** The tier record for a value, or undefined for anything else. */
export function approvalLevelOf(value: string | undefined | null): ApprovalLevel | undefined {
	return value ? BY_VALUE.get(value as ApprovalLevelValue) : undefined;
}

/**
 * Whether moving from `from` to `to` grants more than before.
 *
 * Unknown values are treated as the strictest (`always-ask`) rather than the loosest: a
 * value the host does not recognise must never read as a permission increase.
 */
export function approvalWidens(from: string | undefined | null, to: string | undefined | null): boolean {
	const a = approvalLevelOf(from)?.rank ?? 0;
	const b = approvalLevelOf(to)?.rank ?? 0;
	return b > a;
}

/**
 * Whether a level is inside the ceiling `limit`.
 *
 * The question a delegated session asks: may I run at this level when my parent runs at
 * that one? Equal is inside; anything above the ceiling is not.
 */
export function levelWithin(level: string | undefined | null, limit: string | undefined | null): boolean {
	return (approvalLevelOf(level)?.rank ?? 0) <= (approvalLevelOf(limit)?.rank ?? 0);
}

/** The levels a host can offer, given whether it has an approval reviewer. */
export function availableLevels(hasReviewer: boolean): readonly ApprovalLevel[] {
	return hasReviewer ? APPROVAL_LEVELS : APPROVAL_LEVELS.filter(tier => tier.requiresReviewer !== true);
}

/** The next level up, or undefined at the top. Used by "grant a little more" flows. */
export function stricterThan(value: string | undefined | null): ApprovalLevel | undefined {
	const rank = approvalLevelOf(value)?.rank ?? 0;
	return APPROVAL_LEVELS.find(tier => tier.rank > rank);
}

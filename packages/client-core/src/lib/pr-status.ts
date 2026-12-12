/**
 * Pull-request visual-state helpers for the right-pane PR center.
 *
 * Pure functions only — the daemon returns gh's raw `statusCheckRollup`
 * (heterogeneous entries: CheckRun vs StatusContext), which these helpers
 * fold into the small set of states the UI renders.
 */

export type ChecksRollupState = "success" | "failure" | "pending" | null;

// ERROR is a StatusContext state (the context errored), carried here because
// `checkEntryState` reads conclusion-or-state through the same sets.
const FAILURE_CONCLUSIONS = new Set([
	"FAILURE",
	"TIMED_OUT",
	"ACTION_REQUIRED",
	"CANCELLED",
	"STARTUP_FAILURE",
	"ERROR",
]);
const NEUTRAL_CONCLUSIONS = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/**
 * Fold gh's `statusCheckRollup` into one state: any hard failure wins;
 * otherwise any still-running entry keeps the rollup pending; an all-pass
 * (or all-neutral) rollup is success. null when the PR carries no checks
 * (array missing/empty) — the UI shows "no checks", not a green light.
 */
export function rollupCheckState(rollup: unknown): ChecksRollupState {
	if (!Array.isArray(rollup) || rollup.length === 0) return null;
	let pending = false;
	for (const entry of rollup as Array<Record<string, unknown> | null | undefined>) {
		if (!entry || typeof entry !== "object") {
			pending = true;
			continue;
		}
		// CheckRun carries conclusion+status; StatusContext carries state.
		const raw = typeof entry.conclusion === "string" ? entry.conclusion : (entry.state ?? null);
		if (typeof raw !== "string") {
			pending = true;
			continue;
		}
		if (FAILURE_CONCLUSIONS.has(raw)) return "failure";
		if (NEUTRAL_CONCLUSIONS.has(raw)) continue;
		// IN_PROGRESS, QUEUED, PENDING, EXPECTED, REQUESTED, WAITING, …
		pending = true;
	}
	return pending ? "pending" : "success";
}

/** One rollup entry folded to a bucket, by the same field rules as
 *  `rollupCheckState`: a CheckRun's `conclusion`, else a StatusContext's
 *  `state`. Malformed entries are pending, never a pass. */
export type CheckEntryState = "success" | "failure" | "pending";

export function checkEntryState(entry: unknown): CheckEntryState {
	if (!entry || typeof entry !== "object") return "pending";
	const rec = entry as Record<string, unknown>;
	const raw = typeof rec.conclusion === "string" ? rec.conclusion : typeof rec.state === "string" ? rec.state : null;
	if (raw === null) return "pending";
	if (FAILURE_CONCLUSIONS.has(raw)) return "failure";
	if (NEUTRAL_CONCLUSIONS.has(raw)) return "success";
	return "pending";
}

export interface RollupCheckCounts {
	total: number;
	success: number;
	failure: number;
	pending: number;
}

/** Per-bucket tallies behind a row's `✓18 ✗2` scan line and the detail's
 *  summary — the folded single light (`rollupCheckState`) cannot say how
 *  many of each, which is what a reader deciding "can I merge this yet"
 *  actually counts. Empty/missing rollup tallies to all-zero; the caller
 *  renders nothing rather than a `✓0`. */
export function rollupCheckCounts(rollup: unknown): RollupCheckCounts {
	const counts: RollupCheckCounts = { total: 0, success: 0, failure: 0, pending: 0 };
	if (!Array.isArray(rollup)) return counts;
	for (const entry of rollup as Array<Record<string, unknown> | null | undefined>) {
		counts[checkEntryState(entry)] += 1;
		counts.total += 1;
	}
	return counts;
}

/** List ordering for the PR board. All three keys read fields `gh pr list`
 *  already returns; `updated` falls back to `created`, then to the number,
 *  so a payload missing timestamps still orders deterministically instead
 *  of collapsing to input order. Returns a new array. */
export type PrSort = "updated" | "created" | "number";

export interface SortablePr {
	number: number;
	createdAt?: string;
	updatedAt?: string;
}

function stampOf(value: string | undefined): number {
	const ms = value ? Date.parse(value) : Number.NaN;
	return Number.isFinite(ms) ? ms : 0;
}

export function sortPrs<T extends SortablePr>(prs: T[], sort: PrSort): T[] {
	const key = (pr: T): number =>
		sort === "number"
			? pr.number
			: stampOf(sort === "updated" ? (pr.updatedAt ?? pr.createdAt) : pr.createdAt) || pr.number;
	return [...prs].sort((a, b) => key(b) - key(a) || b.number - a.number);
}

/** Label tallies for the filter rail's label chips: count per label name
 *  over the fetched list, busiest first, colour carried for the tint. A
 *  chip's count is the size of the list behind it, by construction. */
export interface LabelTally {
	name: string;
	color?: string;
	count: number;
}

export function countLabels(items: Array<{ labels?: Array<{ name: string; color?: string }> }>): LabelTally[] {
	const byName = new Map<string, LabelTally>();
	for (const item of items) {
		for (const label of item.labels ?? []) {
			const tally = byName.get(label.name) ?? { name: label.name, color: label.color, count: 0 };
			if (tally.color === undefined) tally.color = label.color;
			tally.count += 1;
			byName.set(label.name, tally);
		}
	}
	return [...byName.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Strip HTML comments from a PR/issue body before rendering. Agents stamp
 *  machine markers (`<!-- CURSOR_AGENT_PR_BODY_BEGIN -->`) into bodies; the
 *  Markdown renderer surfaces them as literal text, which reads as a leak
 *  of the authoring tool into the reader's surface. An unterminated
 *  comment has no closing `-->` and is left untouched rather than eating
 *  the rest of the body. Blank-line runs left by a removed block collapse
 *  to one blank line. */
export function stripHtmlComments(text: string): string {
	if (!text.includes("<!--")) return text;
	return text
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n");
}

export type PrVisualState = "draft" | "open" | "merged" | "closed";

/** Badge class for one PR row. Draft wins over state; merged/closed are
 *  terminal states an open list should still render correctly. */
export function prVisualState(pr: { isDraft?: boolean; state?: string }): PrVisualState {
	if (pr.isDraft === true) return "draft";
	if (pr.state === "MERGED") return "merged";
	if (pr.state === "CLOSED") return "closed";
	return "open";
}

/** "feat/my-cool_branch" → "My Cool Branch" for the create form's default
 *  title. */
export function branchToTitle(branch: string): string {
	return branch
		.replace(/^refs\/heads\//, "")
		.replace(/[-_/]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\b\w/g, c => c.toUpperCase());
}

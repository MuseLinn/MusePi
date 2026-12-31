/**
 * Pure client-side helpers for the PR/Issue board: read/unread cursors, saved
 * views, stacked PR detection, merge readiness synthesis, timeline author
 * filtering, bulk Markdown formatting, and resizable column bounds.
 *
 * Kept DOM-free so every policy is unit-testable independently of React.
 */

import { rollupCheckCounts } from "@musepi/client-core/src/lib/pr-status";

export interface SavedPrView {
	id: string;
	name: string;
	scope: string;
	sort: "updated" | "created" | "number";
	labelFilter: string | null;
	query: string;
}

export type CommentAudienceFilter = "all" | "human" | "bot";

export type MergeReadinessTone = "ready" | "blocked" | "pending" | "draft" | "merged" | "closed";

export interface MergeReadiness {
	tone: MergeReadinessTone;
	labelKey:
		| "pr ready merged"
		| "pr ready closed"
		| "pr ready draft"
		| "pr ready conflicts"
		| "pr ready ci failing"
		| "pr ready changes requested"
		| "pr ready ci pending"
		| "pr ready review required"
		| "pr ready mergeable";
}

export interface StackParentInfo {
	number: number;
	key: string;
	title: string;
	depth: number;
}

export const PR_LIST_MIN_WIDTH = 300;
export const PR_LIST_MAX_WIDTH = 560;
export const PR_LIST_DEFAULT_WIDTH = 380;

export function clampPrListWidth(width: number): number {
	if (!Number.isFinite(width)) return PR_LIST_DEFAULT_WIDTH;
	return Math.max(PR_LIST_MIN_WIDTH, Math.min(PR_LIST_MAX_WIDTH, Math.round(width)));
}

/** Parse persisted `{ [itemKey]: updatedAtIso }` read cursors safely. */
export function parseSeenMap(raw: string | null): Record<string, string> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === "string" && v) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

/** True when an item has never been opened or was updated since it was last read. */
export function isItemUnread(seenMap: Record<string, string>, key: string, updatedAt?: string): boolean {
	if (!updatedAt) return false;
	const seenAt = seenMap[key];
	if (!seenAt) return true;
	const seenMs = Date.parse(seenAt);
	const updatedMs = Date.parse(updatedAt);
	if (Number.isFinite(seenMs) && Number.isFinite(updatedMs)) return updatedMs > seenMs;
	return updatedAt !== seenAt;
}

/** Parse persisted saved views safely, dropping malformed entries. */
export function parseSavedViews(raw: string | null): SavedPrView[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: SavedPrView[] = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== "object") continue;
			const v = entry as Partial<SavedPrView>;
			if (typeof v.id !== "string" || !v.id || typeof v.name !== "string" || !v.name.trim()) continue;
			const sort = v.sort === "created" || v.sort === "number" ? v.sort : "updated";
			out.push({
				id: v.id,
				name: v.name.trim(),
				scope: typeof v.scope === "string" ? v.scope : "open",
				sort,
				labelFilter: typeof v.labelFilter === "string" && v.labelFilter ? v.labelFilter : null,
				query: typeof v.query === "string" ? v.query : "",
			});
		}
		return out;
	} catch {
		return [];
	}
}

/** Detect stacked PR dependencies: a PR whose `baseRefName` equals another PR's `headRefName` (same repo). */
export function buildPrStackMap<
	T extends {
		number: number;
		title: string;
		state: string;
		headRefName: string;
		baseRefName: string;
		repoSlug?: string;
	},
>(prs: readonly T[], keyOf: (item: T) => string): Map<string, StackParentInfo> {
	const byRepoAndHead = new Map<string, T>();
	for (const pr of prs) {
		if (!pr.headRefName) continue;
		const repo = pr.repoSlug ?? "";
		const lookupKey = `${repo}\0${pr.headRefName}`;
		// Prefer open PRs over closed/merged if branch names were reused.
		const existing = byRepoAndHead.get(lookupKey);
		if (!existing || (existing.state !== "OPEN" && pr.state === "OPEN")) {
			byRepoAndHead.set(lookupKey, pr);
		}
	}

	const parentKeyByChild = new Map<string, T>();
	for (const pr of prs) {
		if (!pr.baseRefName || pr.baseRefName === pr.headRefName) continue;
		const repo = pr.repoSlug ?? "";
		const parent = byRepoAndHead.get(`${repo}\0${pr.baseRefName}`);
		if (parent && keyOf(parent) !== keyOf(pr)) {
			parentKeyByChild.set(keyOf(pr), parent);
		}
	}

	const result = new Map<string, StackParentInfo>();
	for (const pr of prs) {
		const childKey = keyOf(pr);
		const parent = parentKeyByChild.get(childKey);
		if (!parent) continue;
		// Walk parent chain safely with cycle guard to compute stack depth.
		let depth = 1;
		let cursorKey = keyOf(parent);
		const visited = new Set<string>([childKey, cursorKey]);
		while (depth < 12) {
			const nextParent = parentKeyByChild.get(cursorKey);
			if (!nextParent) break;
			const nextKey = keyOf(nextParent);
			if (visited.has(nextKey)) break;
			visited.add(nextKey);
			cursorKey = nextKey;
			depth++;
		}
		result.set(childKey, {
			number: parent.number,
			key: keyOf(parent),
			title: parent.title,
			depth,
		});
	}
	return result;
}

/** Synthesize one status pill from state + merge conflicts + CI rollup + review decision. */
export function computeMergeReadiness(pr: {
	state: string;
	isDraft?: boolean;
	mergeStateStatus?: string;
	reviewDecision?: string;
	statusCheckRollup?: unknown;
}): MergeReadiness {
	if (pr.state === "MERGED") return { tone: "merged", labelKey: "pr ready merged" };
	if (pr.state === "CLOSED") return { tone: "closed", labelKey: "pr ready closed" };
	if (pr.isDraft) return { tone: "draft", labelKey: "pr ready draft" };
	if (pr.mergeStateStatus === "DIRTY" || pr.mergeStateStatus === "CONFLICTING") {
		return { tone: "blocked", labelKey: "pr ready conflicts" };
	}
	const checks = rollupCheckCounts(pr.statusCheckRollup);
	if (checks.failure > 0) return { tone: "blocked", labelKey: "pr ready ci failing" };
	if (pr.reviewDecision === "CHANGES_REQUESTED") {
		return { tone: "blocked", labelKey: "pr ready changes requested" };
	}
	if (checks.pending > 0) return { tone: "pending", labelKey: "pr ready ci pending" };
	if (pr.reviewDecision === "REVIEW_REQUIRED") {
		return { tone: "pending", labelKey: "pr ready review required" };
	}
	return { tone: "ready", labelKey: "pr ready mergeable" };
}

/** Format selected PRs as a Markdown list for standups, handoffs, or chat quotes. */
export function formatPrsAsMarkdown(items: ReadonlyArray<{ number: number; title: string; url: string }>): string {
	return items.map(item => `- [#${item.number} ${item.title}](${item.url})`).join("\n");
}

/** Compute inclusive range keys between two list items for Shift+Click selection. */
export function rangeKeysBetween<T>(
	items: readonly T[],
	keyOf: (item: T) => string,
	fromKey: string,
	toKey: string,
): string[] {
	const a = items.findIndex(item => keyOf(item) === fromKey);
	const b = items.findIndex(item => keyOf(item) === toKey);
	if (a < 0 || b < 0) return [toKey];
	const [start, end] = a <= b ? [a, b] : [b, a];
	return items.slice(start, end + 1).map(keyOf);
}

/** Filter a timeline item by human/bot audience. */
export function matchesAudience(
	login: string | undefined,
	filter: CommentAudienceFilter,
	isBot: (login: string | undefined) => boolean,
): boolean {
	if (filter === "all") return true;
	const bot = isBot(login);
	return filter === "bot" ? bot : !bot;
}

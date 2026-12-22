/**
 * Pure session-tree ViewModel derived from raw `SessionEntry[]` + `leafId`.
 *
 * Unifies the facts the desktop UI, `/tree` view, and turn-revert planner need
 * without coupling them to React state or DOM rows:
 * - active root → leaf ancestry (`activePathIds`), walking through non-message
 *   entries without creating phantom roots;
 * - branch points (`children.length > 1`) and sibling heads;
 * - `revertPathEntryIds(vm, targetEntryId)` — the exact entry set between a
 *   target user turn and the current leaf, matching `computeRevertPlan`'s input
 *   so sibling branches are never mixed into a revert preview.
 */
import { buildMessageTree, type FlatMessageTreeRow, flattenMessageTree, type MessageTreeNode } from "./message-tree";

export interface SessionTreeViewModel {
	readonly roots: readonly MessageTreeNode[];
	readonly rows: readonly FlatMessageTreeRow[];
	readonly leafId: string | null;
	/** Every entry id (message and non-message) on the root → leaf chain. */
	readonly activePathIds: ReadonlySet<string>;
	/** Message node ids that fork into two or more children. */
	readonly branchPointIds: ReadonlySet<string>;
	/** User-message ids on the active path in root → leaf order (valid revert anchors). */
	readonly revertableTurnIds: readonly string[];
	/** Direct `entryId → parentId` map across ALL entries (including non-message records). */
	readonly parentOf: ReadonlyMap<string, string | null>;
}

/**
 * Walk `entryId → parentId` from `startId` upward (cycle-guarded) and return
 * the ancestor chain ordered leaf → root.
 */
export function walkEntryAncestry(
	parentOf: ReadonlyMap<string, string | null>,
	startId: string | null,
): string[] {
	const chain: string[] = [];
	const seen = new Set<string>();
	let cursor = startId;
	while (cursor !== null && !seen.has(cursor)) {
		seen.add(cursor);
		chain.push(cursor);
		const parent = parentOf.get(cursor);
		if (parent === undefined) break;
		cursor = parent;
	}
	return chain;
}

/** Build the pure session-tree ViewModel from snapshot entries and active leaf id. */
export function buildSessionTreeViewModel(
	entries: readonly unknown[],
	leafId: string | null = null,
): SessionTreeViewModel {
	const parentOf = new Map<string, string | null>();
	const roleOf = new Map<string, string>();
	let lastId: string | null = null;

	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as { id?: unknown; parentId?: unknown; type?: unknown; message?: { role?: unknown } };
		if (typeof entry.id !== "string") continue;
		parentOf.set(entry.id, typeof entry.parentId === "string" ? entry.parentId : null);
		if (entry.type === "message" && typeof entry.message?.role === "string") {
			roleOf.set(entry.id, entry.message.role);
		}
		lastId = entry.id;
	}

	const resolvedLeaf = leafId && parentOf.has(leafId) ? leafId : lastId;
	const activeChain = walkEntryAncestry(parentOf, resolvedLeaf);
	const activePathIds = new Set(activeChain);

	const revertableTurnIds: string[] = [];
	for (let i = activeChain.length - 1; i >= 0; i--) {
		const id = activeChain[i]!;
		if (roleOf.get(id) === "user") revertableTurnIds.push(id);
	}

	const roots = buildMessageTree(entries);
	const rows = flattenMessageTree(roots);
	const branchPointIds = new Set<string>();
	for (const row of rows) {
		if (row.node.children.length > 1) {
			branchPointIds.add(row.node.id);
		}
	}

	return {
		roots,
		rows,
		leafId: resolvedLeaf,
		activePathIds,
		branchPointIds,
		revertableTurnIds,
		parentOf,
	};
}

/**
 * Entry ids representing the turns to undo when reverting the active branch back
 * to `targetEntryId` (inclusive of `targetEntryId` up to the active leaf).
 *
 * Returns an empty set when `targetEntryId` is not on the active root → leaf
 * path so sibling branches can never be reverted by mistake.
 */
export function revertPathEntryIds(vm: SessionTreeViewModel, targetEntryId: string): ReadonlySet<string> {
	if (!vm.activePathIds.has(targetEntryId) || !vm.leafId) return new Set();
	const chain = walkEntryAncestry(vm.parentOf, vm.leafId);
	const out = new Set<string>();
	for (const id of chain) {
		out.add(id);
		if (id === targetEntryId) return out;
	}
	return new Set();
}

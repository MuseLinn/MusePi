/**
 * Pure recursive split-pane layout tree for multi-conversation Split View.
 *
 * Each leaf holds a session address (`sessionId`); each split node divides
 * its box horizontally (`"row"`, side-by-side) or vertically (`"col"`, stacked)
 * with a clamped `ratio` in `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`.
 *
 * Supports 4-way splitting (`left`, `right`, `top`, `bottom` as well as `"row"`/`"col"`),
 * pane session replacement, pane swapping, ratio reset, and automatic branch
 * collapse when closing panes.
 *
 * Zero React/DOM dependencies so layout transitions stay unit-testable and
 * shareable across desktop/web shells.
 */

export type SplitDirection = "row" | "col";

/** 4-way split edge relative to a target pane. */
export type SplitEdge = "left" | "right" | "top" | "bottom";

/** Drop zone computed over a pane or viewport. */
export type SplitDropZone = SplitEdge | "center";

/** Where a newly split pane is placed relative to the target leaf. */
export type SplitPlacement = "before" | "after";

export interface SplitLeafNode {
	readonly kind: "leaf";
	readonly id: string;
	readonly sessionId: string | null;
	readonly label?: string;
}

export interface SplitBranchNode {
	readonly kind: "split";
	readonly id: string;
	readonly direction: SplitDirection;
	readonly ratio: number;
	readonly first: SplitNode;
	readonly second: SplitNode;
}

export type SplitNode = SplitLeafNode | SplitBranchNode;

export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const DEFAULT_SPLIT_RATIO = 0.5;

let nextNodeSeq = 1;

export function makeSplitNodeId(prefix: "pane" | "split" = "pane"): string {
	return `${prefix}-${nextNodeSeq++}`;
}

export function clampSplitRatio(ratio: number): number {
	if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
	return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

export function createSinglePane(sessionId: string | null, label?: string, id?: string): SplitLeafNode {
	return {
		kind: "leaf",
		id: id ?? makeSplitNodeId("pane"),
		sessionId,
		...(label !== undefined ? { label } : {}),
	};
}

export function countLeafPanes(node: SplitNode): number {
	if (node.kind === "leaf") return 1;
	return countLeafPanes(node.first) + countLeafPanes(node.second);
}

export function collectLeafPanes(node: SplitNode): SplitLeafNode[] {
	if (node.kind === "leaf") return [node];
	return [...collectLeafPanes(node.first), ...collectLeafPanes(node.second)];
}

export function findLeafPane(node: SplitNode, paneId: string): SplitLeafNode | null {
	if (node.kind === "leaf") return node.id === paneId ? node : null;
	return findLeafPane(node.first, paneId) ?? findLeafPane(node.second, paneId);
}

function resolveAxisAndPlacement(
	direction: SplitDirection | SplitEdge,
	explicitPlacement?: SplitPlacement,
): { readonly axis: SplitDirection; readonly placement: SplitPlacement } {
	switch (direction) {
		case "left":
			return { axis: "row", placement: explicitPlacement ?? "before" };
		case "right":
			return { axis: "row", placement: explicitPlacement ?? "after" };
		case "top":
			return { axis: "col", placement: explicitPlacement ?? "before" };
		case "bottom":
			return { axis: "col", placement: explicitPlacement ?? "after" };
		case "row":
			return { axis: "row", placement: explicitPlacement ?? "after" };
		case "col":
			return { axis: "col", placement: explicitPlacement ?? "after" };
	}
}

/**
 * Return `true` when splitting `targetSessionId` against `candidateSessionId`
 * would duplicate the exact same session in adjacent panes (or split an empty
 * draft against itself).
 */
export function isSelfSplitBlocked(targetSessionId: string | null, candidateSessionId: string | null): boolean {
	if (targetSessionId === null && candidateSessionId === null) return true;
	return targetSessionId !== null && candidateSessionId !== null && targetSessionId === candidateSessionId;
}

/**
 * Whether `targetPaneId` can be split with `candidateSessionId`.
 */
export function canSplitPaneWithSession(
	root: SplitNode,
	targetPaneId: string,
	candidateSessionId: string | null,
): boolean {
	const leaf = findLeafPane(root, targetPaneId);
	if (!leaf) return false;
	return !isSelfSplitBlocked(leaf.sessionId, candidateSessionId);
}

/**
 * Split `targetPaneId` into two panes in any of the 4 directions (`left`,
 * `right`, `top`, `bottom`) or axis shorthands (`row` = right, `col` = down).
 * Returns the original tree unchanged if the target is missing or if
 * `newSessionId` equals the target pane's own `sessionId` (no self-split).
 */
export function splitPane(
	root: SplitNode,
	targetPaneId: string,
	direction: SplitDirection | SplitEdge,
	newSessionId: string | null,
	newLabel?: string,
	placement?: SplitPlacement,
): { readonly root: SplitNode; readonly newPaneId: string | null } {
	const resolved = resolveAxisAndPlacement(direction, placement);
	let createdId: string | null = null;
	const walk = (node: SplitNode): SplitNode => {
		if (node.kind === "leaf") {
			if (node.id !== targetPaneId) return node;
			if (isSelfSplitBlocked(node.sessionId, newSessionId)) return node;
			const created = createSinglePane(newSessionId, newLabel);
			createdId = created.id;
			const first = resolved.placement === "before" ? created : node;
			const second = resolved.placement === "before" ? node : created;
			return {
				kind: "split",
				id: makeSplitNodeId("split"),
				direction: resolved.axis,
				ratio: DEFAULT_SPLIT_RATIO,
				first,
				second,
			};
		}
		const nextFirst = walk(node.first);
		if (nextFirst !== node.first) {
			return { ...node, first: nextFirst };
		}
		const nextSecond = walk(node.second);
		if (nextSecond !== node.second) {
			return { ...node, second: nextSecond };
		}
		return node;
	};
	return { root: walk(root), newPaneId: createdId };
}

/**
 * Close `targetPaneId` and promote its sibling into the parent split's slot.
 * Never closes the last remaining leaf pane (returns `root` unchanged).
 */
export function closePane(root: SplitNode, targetPaneId: string): SplitNode {
	if (root.kind === "leaf") return root;
	const walk = (node: SplitNode): SplitNode | null => {
		if (node.kind === "leaf") return node.id === targetPaneId ? null : node;
		const nextFirst = walk(node.first);
		if (nextFirst === null) return node.second;
		const nextSecond = walk(node.second);
		if (nextSecond === null) return node.first;
		if (nextFirst === node.first && nextSecond === node.second) return node;
		return { ...node, first: nextFirst, second: nextSecond };
	};
	return walk(root) ?? root;
}

/**
 * Update a split branch's ratio (clamped to `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`).
 */
export function setSplitRatio(root: SplitNode, splitId: string, ratio: number): SplitNode {
	if (root.kind === "leaf") return root;
	if (root.id === splitId) {
		const clamped = clampSplitRatio(ratio);
		return clamped === root.ratio ? root : { ...root, ratio: clamped };
	}
	const nextFirst = setSplitRatio(root.first, splitId, ratio);
	if (nextFirst !== root.first) return { ...root, first: nextFirst };
	const nextSecond = setSplitRatio(root.second, splitId, ratio);
	if (nextSecond !== root.second) return { ...root, second: nextSecond };
	return root;
}

/**
 * Reset a split branch's ratio back to `DEFAULT_SPLIT_RATIO` (0.5).
 */
export function resetRatio(root: SplitNode, splitId: string): SplitNode {
	return setSplitRatio(root, splitId, DEFAULT_SPLIT_RATIO);
}

/**
 * Replace the session shown inside `targetPaneId`.
 */
export function updatePaneSession(
	root: SplitNode,
	targetPaneId: string,
	sessionId: string | null,
	label?: string,
): SplitNode {
	if (root.kind === "leaf") {
		if (root.id !== targetPaneId) return root;
		return {
			...root,
			sessionId,
			...(label !== undefined ? { label } : {}),
		};
	}
	const nextFirst = updatePaneSession(root.first, targetPaneId, sessionId, label);
	if (nextFirst !== root.first) return { ...root, first: nextFirst };
	const nextSecond = updatePaneSession(root.second, targetPaneId, sessionId, label);
	if (nextSecond !== root.second) return { ...root, second: nextSecond };
	return root;
}

/**
 * Move (assign) a session into an existing leaf pane.
 */
export function moveSessionToPane(
	root: SplitNode,
	targetPaneId: string,
	sessionId: string | null,
	label?: string,
): SplitNode {
	return updatePaneSession(root, targetPaneId, sessionId, label);
}

/**
 * Reposition an existing leaf pane onto `edge` of `targetPaneId` while
 * preserving the moved leaf's `id`, `sessionId`, and `label`.
 * Keeps persistent pane identities (such as `"primary"`) mounted and never
 * orphans the active session store during drag-to-split rearrangements.
 */
export function movePaneToEdge(
	root: SplitNode,
	sourcePaneId: string,
	targetPaneId: string,
	edge: SplitDirection | SplitEdge,
	placement?: SplitPlacement,
): SplitNode {
	if (sourcePaneId === targetPaneId) return root;
	const sourceLeaf = findLeafPane(root, sourcePaneId);
	if (!sourceLeaf || !findLeafPane(root, targetPaneId)) return root;
	const withoutSource = closePane(root, sourcePaneId);
	const anchorId = findLeafPane(withoutSource, targetPaneId)
		? targetPaneId
		: (collectLeafPanes(withoutSource)[0]?.id ?? withoutSource.id);
	const resolved = resolveAxisAndPlacement(edge, placement);
	const walk = (node: SplitNode): SplitNode => {
		if (node.kind === "leaf") {
			if (node.id !== anchorId) return node;
			const first = resolved.placement === "before" ? sourceLeaf : node;
			const second = resolved.placement === "before" ? node : sourceLeaf;
			return {
				kind: "split",
				id: makeSplitNodeId("split"),
				direction: resolved.axis,
				ratio: DEFAULT_SPLIT_RATIO,
				first,
				second,
			};
		}
		const nextFirst = walk(node.first);
		if (nextFirst !== node.first) return { ...node, first: nextFirst };
		const nextSecond = walk(node.second);
		if (nextSecond !== node.second) return { ...node, second: nextSecond };
		return node;
	};
	return walk(withoutSource);
}

/**
 * Swap the positions of two leaf panes in the split tree.
 * Preserves each leaf's identity and session while trading slots.
 */
export function swapPanes(root: SplitNode, paneIdA: string, paneIdB: string): SplitNode {
	if (paneIdA === paneIdB) return root;
	const leafA = findLeafPane(root, paneIdA);
	const leafB = findLeafPane(root, paneIdB);
	if (!leafA || !leafB) return root;
	const walk = (node: SplitNode): SplitNode => {
		if (node.kind === "leaf") {
			if (node.id === paneIdA) return leafB;
			if (node.id === paneIdB) return leafA;
			return node;
		}
		const nextFirst = walk(node.first);
		const nextSecond = walk(node.second);
		if (nextFirst === node.first && nextSecond === node.second) return node;
		return { ...node, first: nextFirst, second: nextSecond };
	};
	return walk(root);
}

/**
 * Find the nearest sibling leaf pane for a given leaf (used for single-click
 * swap controls in pane headers). Returns `null` when the tree has only 1 leaf.
 */
export function findSiblingPaneId(root: SplitNode, paneId: string): string | null {
	if (root.kind === "leaf") return null;
	const contains = (node: SplitNode, id: string): boolean => findLeafPane(node, id) !== null;
	const firstLeafId = (node: SplitNode): string => (node.kind === "leaf" ? node.id : firstLeafId(node.first));
	const walk = (node: SplitNode): string | null => {
		if (node.kind === "leaf") return null;
		if (node.first.kind === "leaf" && node.first.id === paneId) return firstLeafId(node.second);
		if (node.second.kind === "leaf" && node.second.id === paneId) return firstLeafId(node.first);
		if (contains(node.first, paneId)) return walk(node.first);
		if (contains(node.second, paneId)) return walk(node.second);
		return null;
	};
	return walk(root);
}

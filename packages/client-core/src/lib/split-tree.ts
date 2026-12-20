/**
 * Pure recursive split-pane layout tree for multi-conversation Split View.
 *
 * Each leaf holds a session address (`sessionId`); each split node divides
 * its box horizontally (`"row"`, side-by-side) or vertically (`"col"`, stacked)
 * with a clamped `ratio` in `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]`.
 *
 * Zero React/DOM dependencies so layout transitions stay unit-testable and
 * shareable across desktop/web shells.
 */

export type SplitDirection = "row" | "col";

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

export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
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

/**
 * Split `targetPaneId` into two panes arranged in `direction` (`row` = right,
 * `col` = down). Returns the original tree unchanged if the target is missing.
 */
export function splitPane(
	root: SplitNode,
	targetPaneId: string,
	direction: SplitDirection,
	newSessionId: string | null,
	newLabel?: string,
): { readonly root: SplitNode; readonly newPaneId: string | null } {
	let createdId: string | null = null;
	const walk = (node: SplitNode): SplitNode => {
		if (node.kind === "leaf") {
			if (node.id !== targetPaneId) return node;
			const second = createSinglePane(newSessionId, newLabel);
			createdId = second.id;
			return {
				kind: "split",
				id: makeSplitNodeId("split"),
				direction,
				ratio: DEFAULT_SPLIT_RATIO,
				first: node,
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

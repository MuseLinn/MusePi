/**
 * The agents roster as a lineage tree, shared by the TUI hub and the client rail.
 *
 * Both surfaces draw the same roster and both must answer the same three questions:
 * which row comes first, how deep is it, and is it the last of its siblings. They had
 * drifted — the TUI ordered by a four-step status rank and kept row positions stable
 * across refreshes, while the client ordered running-first and re-sorted every frame —
 * so the same fleet appeared in a different order in the two views. This is the single
 * definition; a caller that needs different ordering passes it in.
 *
 * Only the fields both rosters already carry are required: `id`, `parentId`, `status`,
 * `lastActivity`. The TUI's `AgentRef` and the client's `AgentSnapshot` both satisfy it.
 */

/** The part of a roster row this projection reads. */
export interface LineageRow {
	id: string;
	parentId?: string;
	status: string;
	lastActivity: number;
}

export interface AgentTreeProjection<T extends LineageRow> {
	/** Parent-before-child rows; a subtree stays contiguous. */
	rows: T[];
	depthById: Map<string, number>;
	parentById: Map<string, string>;
	lastSiblingById: Map<string, boolean>;
}

export interface SiblingOrderContext<T extends LineageRow> {
	/** The row's index in the input list, so a caller can express "stable order". */
	positionOf(id: string): number;
	/** Already-grouped children of one row, for rules that rank a whole subtree. */
	childrenOf(id: string): readonly T[];
}

export interface ProjectAgentTreeOptions<T extends LineageRow> {
	/**
	 * Siblings in display order. Called once per sibling group, so a caller can sort by
	 * its own policy (status rank, stable row order, recency) without this function
	 * knowing which one it is.
	 */
	orderSiblings?: (siblings: readonly T[], context: SiblingOrderContext<T>) => T[];
	/** Rows that are always roots regardless of what `parentId` says. */
	isRoot?: (row: T) => boolean;
}

/** Default sibling order: running first, then most recently active, then oldest first. */
export function defaultSiblingOrder<T extends LineageRow>(siblings: readonly T[]): T[] {
	return [...siblings].sort(
		(a, b) =>
			(a.status === "running" ? 0 : 1) - (b.status === "running" ? 0 : 1) ||
			b.lastActivity - a.lastActivity ||
			a.id.localeCompare(b.id),
	);
}

/**
 * Sibling order where a group occupies the position of its earliest member.
 *
 * A roster arrives sorted by status and recency, and a tree built from it must not
 * scatter that order: a parent whose child sits at the top of the list belongs at the
 * top, not wherever the parent's own row happened to sort. So each group ranks by the
 * lowest input position anywhere in its subtree, then by its own position.
 */
export function subtreeFirstOrder<T extends LineageRow>(
	siblings: readonly T[],
	context: SiblingOrderContext<T>,
): T[] {
	const earliest = new Map<string, number>();
	const visiting = new Set<string>();
	const visit = (id: string): number => {
		const known = earliest.get(id);
		if (known !== undefined) return known;
		// A persisted cycle must not recurse forever; treating it as its own position
		// keeps the ordering total.
		if (visiting.has(id)) return context.positionOf(id);
		visiting.add(id);
		let low = context.positionOf(id);
		for (const child of context.childrenOf(id)) low = Math.min(low, visit(child.id));
		visiting.delete(id);
		earliest.set(id, low);
		return low;
	};
	// Iterative outer loop over siblings; `visit` handles depth without growing an
	// unbounded call stack only for pathological lineage, which the visiting guard caps.
	for (const sibling of siblings) visit(sibling.id);
	return [...siblings].sort(
		(a, b) =>
			(earliest.get(a.id) ?? context.positionOf(a.id)) -
				(earliest.get(b.id) ?? context.positionOf(b.id)) || context.positionOf(a.id) - context.positionOf(b.id),
	);
}

/**
 * Build the lineage projection.
 *
 * A row whose `parentId` names no row in the list becomes a root: a persisted row can
 * outlive the parent that spawned it, and dropping it would hide a live agent. A cycle
 * in persisted lineage likewise surfaces as a root instead of vanishing or hanging.
 */
export function projectAgentTree<T extends LineageRow>(
	rows: readonly T[],
	options: ProjectAgentTreeOptions<T> = {},
): AgentTreeProjection<T> {
	const order = options.orderSiblings ?? defaultSiblingOrder;
	const byId = new Map<string, T>();
	const position = new Map<string, number>();
	for (let i = 0; i < rows.length; i++) {
		byId.set(rows[i].id, rows[i]);
		position.set(rows[i].id, i);
	}

	const children = new Map<string, T[]>();
	const roots: T[] = [];
	for (const row of rows) {
		const parentId = row.parentId;
		const attachable = parentId && parentId !== row.id && byId.has(parentId) && !options.isRoot?.(row);
		if (attachable) {
			const siblings = children.get(parentId);
			if (siblings) siblings.push(row);
			else children.set(parentId, [row]);
		} else {
			roots.push(row);
		}
	}

	// Built after grouping: the context hands a caller the children map itself, so it
	// must exist before the first `order` call.
	const context: SiblingOrderContext<T> = {
		positionOf: id => position.get(id) ?? Number.MAX_SAFE_INTEGER,
		childrenOf: id => children.get(id) ?? [],
	};

	const projected: T[] = [];
	const depthById = new Map<string, number>();
	const parentById = new Map<string, string>();
	const lastSiblingById = new Map<string, boolean>();
	const visited = new Set<string>();

	const walk = (row: T, depth: number, lastSibling: boolean): void => {
		// A persisted cycle would otherwise recurse forever.
		if (visited.has(row.id)) return;
		visited.add(row.id);
		projected.push(row);
		depthById.set(row.id, depth);
		lastSiblingById.set(row.id, lastSibling);
		const kids = order(children.get(row.id) ?? [], context);
		for (let i = 0; i < kids.length; i++) {
			parentById.set(kids[i].id, row.id);
			walk(kids[i], depth + 1, i === kids.length - 1);
		}
	};

	for (const root of order(roots, context)) walk(root, 0, true);
	// Anything unreachable through a cycle still gets a row rather than disappearing.
	for (const row of order(rows, context)) {
		if (!visited.has(row.id)) walk(row, 0, true);
	}
	return { rows: projected, depthById, parentById, lastSiblingById };
}

/**
 * Whether an ancestor column must keep drawing its rule on a descendant's row.
 *
 * `continuations[0]` describes the depth-0 group, which never draws an indent, so a
 * renderer reads `continuations.slice(1)`. `true` means that ancestor still has a
 * following sibling, so the vertical rule passes through this row.
 */
export function lineageContinuations<T extends LineageRow>(
	rowId: string,
	parentById: ReadonlyMap<string, string>,
	lastSiblingById: ReadonlyMap<string, boolean>,
	rootId?: string,
): boolean[] {
	const chain: string[] = [];
	const seen = new Set<string>([rowId]);
	let parent = parentById.get(rowId);
	while (parent && parent !== rootId && !seen.has(parent)) {
		seen.add(parent);
		chain.unshift(parent);
		parent = parentById.get(parent);
	}
	// The row's own sibling flag is not a continuation: it is the elbow.
	return chain.map(id => !lastSiblingById.get(id));
}

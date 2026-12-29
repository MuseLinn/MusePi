/**
 * ChatView 活跃路径推导(纯逻辑,组件与测试共用)。
 *
 * 从尾条目沿 parentId 链走根→叶(breadcrumb path)。`complete` 记录 walk
 * 为何停下:
 * - 到达真根(parentless 且是加载窗内最老条目)→ 拓扑可信;
 * - 任何其他停止方式(parentId 指向窗外、链上缺节点、parentless 但不是
 *   最老条目)→ 链断,拓扑不可信。
 *
 * 链断与真根的区分是 transcript 可见性的闸门:complete=false 时过滤层
 * 必须回退"全显示"(不能把旧消息藏掉);complete=true 才按活跃路径过滤。
 * 实机回归(2026-09-27):某 role(顾问卡 custom)漏打 parentId,尾卡片
 * parentless 被误判真根 → 活跃路径只剩它一行,旧消息整批消失。
 */

export interface LeafWalkNode {
	id: string;
	kind: string;
}

export interface LeafWalk {
	path: LeafWalkNode[];
	complete: boolean;
}

/** 空路径且可信 —— 被 pin 到会话根(rewind 过第一条 user 消息)时用。 */
export const EMPTY_TRUSTED_WALK: LeafWalk = { path: [], complete: true };

function isRootUserMessage(entry: { id?: unknown; type?: string; message?: { role?: string } } | undefined): boolean {
	return (
		entry?.type === "message" &&
		entry.message?.role === "user" &&
		typeof entry.id === "string" &&
		!entry.id.startsWith("user:optimistic-")
	);
}

/**
 * Pick the active branch tip when no explicit leaf pin is active.
 *
 * Skips trailing parentless non-message bookkeeping entries (such as
 * `thinking_level_change`, `model_change`, `ttsr`, or `retry-failure`) so a
 * live setting tweak or terminal retry card behind a branched session cannot
 * hijack the leaf and make `walkLeafPath` drop `complete` to `false`.
 */
export function resolveEffectiveLeaf<T>(entries: readonly T[], currentLeafKey: string | "root" | null): string | null {
	if (currentLeafKey === "root") return null;
	if (currentLeafKey !== null) return currentLeafKey;
	for (let i = entries.length - 1; i >= 0; i -= 1) {
		const entry = entries[i] as { id?: unknown; type?: unknown; parentId?: unknown } | null | undefined;
		if (!entry || typeof entry.id !== "string") continue;
		if (entry.type === "message" || typeof entry.parentId === "string") return entry.id;
	}
	const last = entries[entries.length - 1] as { id?: unknown } | null | undefined;
	return typeof last?.id === "string" ? last.id : null;
}

export function walkLeafPath<T>(entries: readonly T[], leafId: string | null): LeafWalk {
	const byId = new Map<string, LeafWalkNode>();
	const byKey = new Map<string, { id?: unknown; parentId?: unknown; type?: string; message?: { role?: string } }>();
	for (const entry of entries) {
		const e = entry as { id?: string; type?: string; message?: { role?: string } };
		if (typeof e.id !== "string") continue;
		byId.set(e.id, {
			id: e.id,
			kind: e.type === "message" ? (e.message?.role ?? "message") : (e.type ?? "entry"),
		});
		byKey.set(e.id, e);
	}
	// 头部 root 级连续段:从首条目起连续的 parentless 条目(会话序言的
	// model_change/thinking_level_change 与第一条 user 消息同挂会话根)。
	// 走到其中任一 parentless 节点都算到达真根;窗口中段的 parentless
	// 非 user 节点(发射端漏打 parentId,2026-09-27 顾问卡回归)不在该段内,
	// 仍判链断。撤回第 1 轮后重发的新 user 消息在 live 视图里也挂在会话根
	// (parentId: null),只要会话真根已在窗内(rootRunIds.size > 0),它就是
	// 合法的根兄弟而非断链。
	const rootRunIds = new Set<string>();
	for (const entry of entries) {
		const e = entry as { id?: unknown; parentId?: unknown };
		if (typeof e.id !== "string" || typeof e.parentId === "string") break;
		rootRunIds.add(e.id);
	}
	const hasAnyParentLink = entries.some(
		entry => typeof (entry as { parentId?: unknown } | null)?.parentId === "string",
	);
	const path: LeafWalkNode[] = [];
	const seen = new Set<string>();
	let cursor = leafId;
	let complete = false;
	while (cursor && !seen.has(cursor)) {
		seen.add(cursor);
		const node = byId.get(cursor);
		if (!node) break; // leaf/parent outside the window → chain cut
		path.unshift(node);
		const entry = byKey.get(cursor);
		const parent = entry?.parentId;
		if (typeof parent !== "string") {
			// parentless:真根 = 头部 root 级连续段,或会话真根已在窗内且拓扑有
			// 父链时的 root-level user 消息(撤回第 1 轮后重发);撤回至根后立刻
			// 发出的乐观回显(parentId: null 且本身就是叶)同样按合法根兄弟处理,
			// 避免刚发出的那一帧闪烁回被撤回的整条旧分支。中段 parentless 的
			// assistant/toolResult/custom_message 仍判链断。
			const isOptimisticRootSend =
				cursor === leafId &&
				path.length === 1 &&
				entry?.type === "message" &&
				entry.message?.role === "user" &&
				typeof entry.id === "string" &&
				entry.id.startsWith("user:optimistic-");
			complete =
				rootRunIds.has(cursor) ||
				(hasAnyParentLink && rootRunIds.size > 0 && (isRootUserMessage(entry) || isOptimisticRootSend));
			break;
		}
		if (!byKey.has(parent)) break; // next hop is missing → chain cut
		cursor = parent;
	}
	return { path, complete };
}

/**
 * Transcript 可见集:活跃路径过滤。
 *
 * complete=false(拓扑不可信)时绝不藏行 —— 除非 daemon 随本次移动捎来
 * 活跃路径(pinnedPathIds,长会话 rewind 的存活路径,它不受加载窗
 * 限制),或调用方给出 authoritativePathIds。complete=true 时按活跃
 * 路径过滤;pin 到会话根时第一条 user 消息是 rewind 越过的节点,必须
 * 离开 transcript。无父链的条目(轮标记、合成行)挂在会话根上,永远保留
 * (pinnedToRoot 或有父链会话中存在多个根 user 兄弟分支时,只保留活跃路径上的 user 消息)。
 *
 * 为什么需要 authoritativePathIds:walk 的可信度取决于加载窗内的
 * parentId 打标,而 live 消息不一定带(见 packages/wire 的 parentId 注释)。
 * 一整段 parentId 都缺失的尾部与会话根部的连续段无法区分,walk 会据此
 * 报告 complete=true 却在描述一条错误的路径,过滤层于是把所有兄弟分支
 * 连同刚撤回的回合一起渲染出来(用户报告:撤回后这回合消息还在)。
 * daemon 按真实会话树算出的路径(`session.branchAt` / `session_leaf_moved`
 * 的 `path`)不受打标影响,存在时压过 walk。
 *
 * 但那个路径是一段**窗口**,不是全路径:daemon 只回 `TAIL_ENTRIES`
 * (200)条(`daemon/server.ts` 的 `pathEntries.slice(-TAIL_ENTRIES)`),
 * 而客户端保留它翻页加载的每一页。所以权威只在窗口内成立:窗口起点之前
 * 的行(加载序早于 daemon 路径的首个 id)仍由 walk 决定 —— 否则任何加载
 * 超过 200 行的会话,一撤回就把窗口外的真实历史整段删掉(评审实测:
 * 260 行 → 200 行)。
 *
 * 同一原因还有第二类行:daemon 的 path 只收 message(`server.ts` 的
 * `if (!m) continue`),压在活跃路径上的 compaction 分隔等非 message 行
 * 不在集合里。它们若被 walk 放上活跃路径就保留,不能因为"不在集合"而消失。
 */
export function filterVisibleEntries<T>(
	entries: readonly T[],
	walk: LeafWalk,
	activePathIds: ReadonlySet<string>,
	opts: {
		pinnedPathIds?: ReadonlySet<string>;
		/** 权威活跃路径:daemon 按真实会话树算出的路径(`session.branchAt` /
		 *  `session_leaf_moved` 的 `path`)。与 pinnedPathIds 的区别是语义上
		 *  的——pin 是"拓扑不可信时的兜底",authoritative 是"窗口内就是
		 *  答案":walk 报告 complete 也可能是错的(live 消息漏打 parentId
		 *  时整段尾部与根部连续段无法区分),所以窗口内 authoritative 压过
		 *  walk;窗口外(daemon 只发最后 200 条)仍按 walk。 */
		authoritativePathIds?: ReadonlySet<string>;
		pinnedToRoot: boolean;
	},
): T[] {
	const authoritative = opts.authoritativePathIds;
	if (authoritative) return authoritativeVisible(entries, walk, activePathIds, authoritative, opts.pinnedToRoot);
	if (!walk.complete) {
		const pinned = opts.pinnedPathIds;
		if (!pinned) return [...entries];
		return filteredBy(entries, pinned, false);
	}
	const hasAnyParentLink = entries.some(
		entry => typeof (entry as { parentId?: unknown } | null)?.parentId === "string",
	);
	return entries.filter(entry => {
		const e = entry as { id?: unknown; parentId?: unknown; type?: string };
		if (typeof e.id !== "string") return true;
		if (typeof e.parentId !== "string") {
			if (e.type === "message") {
				if (opts.pinnedToRoot) return false;
				return hasAnyParentLink ? activePathIds.has(e.id) : true;
			}
			return true;
		}
		return activePathIds.has(e.id);
	});
}

/** 权威路径的窗口边界 = 加载序上第一个属于 daemon 路径的条目。它之前的
 *  行比 daemon 窗口更老,集合里没有它们不代表不在活跃路径上。
 *  边界不存在(daemon 路径与加载窗完全不相交,或路径为空)时无法定位
 *  窗口,此时交给 walk:把"没交集"当成"全在窗口内"会把转录整段清空。 */
function authoritativeVisible<T>(
	entries: readonly T[],
	walk: LeafWalk,
	activePathIds: ReadonlySet<string>,
	pathIds: ReadonlySet<string>,
	pinnedToRoot: boolean,
): T[] {
	const hasAnyParentLink = entries.some(
		entry => typeof (entry as { parentId?: unknown } | null)?.parentId === "string",
	);
	const boundary = entries.findIndex(entry => {
		const id = (entry as { id?: unknown }).id;
		return typeof id === "string" && pathIds.has(id);
	});
	if (boundary < 0 && pathIds.size > 0) {
		if (!walk.complete) return [...entries];
		return entries.filter(entry => {
			const e = entry as { id?: unknown; parentId?: unknown; type?: string };
			if (typeof e.id !== "string") return true;
			if (typeof e.parentId !== "string") {
				if (e.type === "message") {
					if (pinnedToRoot) return false;
					return hasAnyParentLink ? activePathIds.has(e.id) : true;
				}
				return true;
			}
			return activePathIds.has(e.id);
		});
	}
	return entries.filter((entry, index) => {
		const e = entry as { id?: unknown; parentId?: unknown; type?: string };
		if (typeof e.id !== "string") return true;
		if (boundary >= 0 && index < boundary) {
			// Older than the daemon window: the walk decides, and an untrustworthy
			// walk hides nothing (the module's standing rule).
			if (!walk.complete) return true;
			if (typeof e.parentId !== "string") {
				if (e.type === "message") {
					if (pinnedToRoot) return false;
					return hasAnyParentLink ? activePathIds.has(e.id) : true;
				}
				return true;
			}
			return activePathIds.has(e.id);
		}
		if (pathIds.has(e.id)) return true;
		if (typeof e.parentId !== "string") {
			// Root-level rows hang off the session root, not a branch point.
			if (e.type !== "message") return true;
			return pinnedToRoot ? false : pathIds.has(e.id);
		}
		// The daemon path carries messages only; a non-message row the walk puts
		// on the active path (compaction divider) is still on it.
		return e.type !== "message" && activePathIds.has(e.id);
	});
}

/** 按一个 id 集过滤(权威路径 / daemon pin 用):无父链的消息行只有在
 *  集合明确收录时保留——集合本身就是完整答案,不像 walk 那样需要给
 *  "读不到的节点"留回退余地。 */
function filteredBy<T>(entries: readonly T[], pathIds: ReadonlySet<string>, pinnedToRoot: boolean): T[] {
	return entries.filter(entry => {
		const e = entry as { id?: unknown; parentId?: unknown; type?: string };
		if (typeof e.id !== "string") return true;
		if (typeof e.parentId !== "string") {
			if (e.type !== "message") return true;
			if (pinnedToRoot) return false;
			return pathIds.has(e.id);
		}
		return pathIds.has(e.id);
	});
}

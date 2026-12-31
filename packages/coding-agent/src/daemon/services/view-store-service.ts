import type { ViewStore } from "../view-store";
import type { DaemonService } from "./types";

/**
 * ViewStoreService — 物化视图查询面（L2 宿主服务，P1 抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `history.messages`（单会话消息行，会话管理页消息详情）、
 *   `session.lastPrompts`（一页会话各自的最后一条用户消息）、
 *   `session.search`（跨会话消息搜索，按会话分组）；内部查询入口
 *   messagesFor / lastUserMessages / searchGrouped / firstUserMessage
 *   （tray.state 标题兜底）。
 * - 输出：物化查询表（view-store SQLite）的行数据；不含任何会话生命周期
 *   语义，纯只读面（搜索/取行）。
 * - 生命周期：无自有状态——本服务不持有 ViewStore 实例。P1 期间实例仍由
 *   DaemonSessionHost 持有（会话生命周期纠缠：idle 快照 upsert / 复活
 *   load / 处置 close 都在宿主会话路径内），服务构造时经注入句柄认领
 *   查询面与两条路由；P2 cordis 化时再切实例归属（服务构造 +
 *   stop() close）。
 *
 * 范围边界（有意不包，P1 纪律）：
 * - 会话列表合并（knownSessions：live + 物化行 + SDK 历史扫描）仍在
 *   DaemonSessionHost——它混合会话状态语义，是客户端列表契约的载体。
 * - 会话生命周期内的 upsert/load/remove/close 调用点原地保留。
 */
export class ViewStoreService implements DaemonService {
	readonly key = "views";
	readonly routes = {
		"history.messages": "messages",
		"session.lastPrompts": "lastUserMessages",
		"session.search": "search",
		"session.searchSeed": "materializeSession",
	} as const;

	readonly #store: ViewStore;

	/** Supplies a session's full snapshot for a session this daemon never
	 *  adopted, and null when it cannot. Wired by the host: the store only
	 *  holds rows for sessions that were created or resumed here, while a
	 *  session the CLI (or another profile) wrote lives on disk as jsonl. */
	readonly #materialize: ((sessionId: string) => Promise<{ ok: boolean }>) | null;

	/** One attempt per session id per daemon lifetime. A miss is not worth
	 *  repeating on every keystroke, and the journal/file it is missing may
	 *  appear later without this process noticing. */
	readonly #materialized = new Set<string>();

	constructor(store: ViewStore, materialize?: (sessionId: string) => Promise<{ ok: boolean }>) {
		this.#store = store;
		this.#materialize = materialize ?? null;
	}

	/**
	 * Seed one never-adopted session into the store so its messages become
	 * searchable, then answer whether the caller should re-run the query.
	 *
	 * Deliberately bounded to ONE session per call and driven by the caller's
	 * own result set: `session.search` is a keystroke path, so scanning the
	 * whole session directory here would turn typing into disk I/O. The
	 * command palette knows which sessions it did not find matches in; that is
	 * the list worth materializing, and the public listing rarely covers more
	 * than a screenful.
	 */
	async materializeSession(params: { sessionId?: unknown }): Promise<{ seeded: boolean }> {
		const sessionId = params?.sessionId;
		if (typeof sessionId !== "string" || !sessionId) throw new Error("sessionId required");
		if (this.#materialize === null) return { seeded: false };
		if (this.#materialized.has(sessionId)) return { seeded: false };
		this.#materialized.add(sessionId);
		if (this.#store.hasSession(sessionId)) return { seeded: false };
		try {
			const result = await this.#materialize(sessionId);
			return { seeded: result.ok && this.#store.hasSession(sessionId) };
		} catch {
			// Unknown/undecodable session, unreadable jsonl, or a race with a
			// delete: the search simply answers with what the store holds.
			return { seeded: false };
		}
	}

	/** True when the store already holds this session, so a caller can skip
	 *  the candidate list it would otherwise try to materialize. */
	isMaterialized(sessionId: string): boolean {
		return this.#store.hasSession(sessionId);
	}

	/** Search, repairing the store once when the answer is short.
	 *
	 *  The store only covers sessions this daemon created or resumed, while
	 *  `session.list` merges an SDK disk scan — so a transcript written by the
	 *  CLI was listed but unreachable here. A short answer means "unknown", not
	 *  "absent", so one bounded repair runs before answering again: seed up to
	 *  three sessions the caller's own index knows about and that the store
	 *  never held, then search once more. `candidates` is supplied by the
	 *  caller because it already owns the listing surface; this service never
	 *  scans the disk itself.
	 */
	async searchRepairing(
		params: { query?: unknown; limit?: unknown; sessionId?: unknown },
		candidates: () => Promise<readonly string[]>,
	): Promise<{
		matches: ReturnType<ViewStore["search"]>;
		sessions: Array<{ sessionId: string; messageCount: number }>;
	}> {
		const first = this.search(params);
		const want = Math.min(typeof params?.limit === "number" ? params.limit : 50, 40);
		if (params?.sessionId !== undefined || first.matches.length >= want) return first;
		const found = new Set(first.matches.map(m => m.sessionId));
		const missing = (await candidates()).filter(id => !found.has(id) && !this.#store.hasSession(id));
		let seeded = false;
		for (const id of missing.slice(0, 3)) {
			const result = await this.materializeSession({ sessionId: id });
			seeded = seeded || result.seeded;
		}
		return seeded ? this.search(params) : first;
	}

	/** RPC history.messages：单会话消息行（会话管理页消息详情），直接出自
	 *  物化视图库，无需激活会话。默认上限 500 与原 case 一致；`tail` 取最近
	 *  N 条（预览长会话的尾部），返回仍是阅读顺序。 */
	messages(params: { sessionId?: unknown; limit?: unknown; tail?: unknown }): ReturnType<ViewStore["messagesFor"]> {
		const { sessionId, limit, tail } = params ?? {};
		if (typeof sessionId !== "string" || !sessionId) throw new Error("sessionId required");
		return this.#store.messagesFor(sessionId, typeof limit === "number" ? limit : 500, tail === true);
	}

	/** RPC session.lastPrompts：一页会话各自的最后一条用户消息，一条 SQL
	 *  批量取回（会话表格「最后一条 prompt」列）。ids 上限 200 由 store 收敛。 */
	lastUserMessages(params: { sessionIds?: unknown }): Record<string, string> {
		const { sessionIds } = params ?? {};
		return this.#store.lastUserMessages(
			Array.isArray(sessionIds) ? sessionIds.filter(id => typeof id === "string") : [],
		);
	}

	/** RPC session.search：跨会话消息搜索，matches 全量 + 按会话分组计数
	 *  （store 已按时间排序，分组即顺序遍历）。默认上限 50 与原 case 一致。
	 *  传 `sessionId` 则只搜该会话（⌘F 会话内查找）。 */
	search(params: { query?: unknown; limit?: unknown; sessionId?: unknown }): {
		matches: ReturnType<ViewStore["search"]>;
		sessions: Array<{ sessionId: string; messageCount: number }>;
	} {
		const { query, limit, sessionId } = params ?? {};
		const matches = this.#store.search(
			typeof query === "string" ? query : "",
			typeof limit === "number" ? limit : 50,
			typeof sessionId === "string" && sessionId ? sessionId : undefined,
		);
		// Group by session, newest first (store already orders by time).
		const bySession = new Map<string, (typeof matches)[number][]>();
		for (const m of matches) {
			const list = bySession.get(m.sessionId) ?? [];
			list.push(m);
			bySession.set(m.sessionId, list);
		}
		return {
			matches,
			sessions: [...bySession.entries()].map(([sessionId, msgs]) => ({
				sessionId,
				messageCount: msgs.length,
			})),
		};
	}

	/** 单会话最早用户消息（会话树标题兜底，tray.state 消费）。 */
	firstUserMessage(sessionId: string): string {
		return this.#store?.firstUserMessage(sessionId) ?? "";
	}

	/** 多会话最早用户消息，一次查询代替逐行 SQLite。 */
	firstUserMessages(sessionIds: readonly string[]): Record<string, string> {
		return this.#store?.firstUserMessages?.(sessionIds) ?? {};
	}
}

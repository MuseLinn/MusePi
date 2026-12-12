/**
 * Session-tree wire types (`session.tree` / `session.list` rows), shared by
 * the desktop session list and the composer's session completion. Pure
 * types — no runtime code.
 */

export interface SessionListEntry {
	type: string;
	id: string;
	/** 会话级父会话 id(fork 来源;消息树场景对应 entry 父节点,见 message-tree)。 */
	parentId: string | null;
	timestamp: string;
	/** Last-activity time (openchamber `time.updated` parity) — the session
	 *  tree orders by this so a resumed session rises; falls back to
	 *  `timestamp` (createdAt) when the daemon predates the field. */
	updatedAt?: string;
	label?: string;
	/** Session origin — "cron" for scheduled-task runs (grouped apart). */
	source?: string;
	/** 子代理会话（transcript 挂在父会话目录下，daemon 两层扫描合并时
	 *  打标）——行尾渲染子代理标记，与 fork 标记同级。 */
	subagent?: boolean;
	/** 顾问 transcript 行（`__advisor[.<slug>].jsonl`）——渲染顾问标记
	 *  （区别于任务子代理），打开后转录只读。 */
	advisor?: boolean;
	/** 子代理定义名（`session_init.agent`，如 `sonic`）——行标签是实例
	 *  名称，回答不了“这是哪个子代理”，行尾用它标注。 */
	agentName?: string;
}

export interface SessionListNode {
	entry: SessionListEntry;
	children: SessionListNode[];
	label?: string;
}

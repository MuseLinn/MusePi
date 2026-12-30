import type { Context } from "@deepseek-ai/cordis";
import type { SessionProjectionSnapshot } from "@musepi/pi-wire";
import type { SessionLocalAgentInfo } from "../../local-agents/binding";
import {
	contextUsageProjectionDefinition,
	type ProjectionDefinition,
	type ProjectionHandle,
} from "../../session/session-projections";
import { TAIL_ENTRIES } from "../session-host";
import type { DaemonService } from "./types";

export interface SessionEngineResult {
	ok: true;
	sessionId: string;
	engine: "native" | string;
	localAgent: SessionLocalAgentInfo | null;
	persisted?: boolean;
}

/** The projection domains this service owns: context occupancy, which is folded
 *  from committed messages. The goal/plan switches ride `sessionMode` and are
 *  registered by the services that own them (`goals`, `planMode`). */
const SESSION_STATE_PROJECTIONS: readonly ProjectionDefinition<unknown>[] = [
	contextUsageProjectionDefinition,
] as readonly ProjectionDefinition<unknown>[];

import { type DeletedWorkspaces, sessionHiddenByWorkspace } from "./workspace-registry";

/**
 * SessionService — 会话树契约面（P2 首个 cordis 化 L2 服务，ADR 0001）。
 *
 * 能力缝声明（M2.4）：
 * - 名称+ns：session-tree（RPC 路由 `session.tree` / `session.resume` /
 *   `session.toolGates`——客户端 tree 接口契约的归属，route-coverage 测试
 *   钉桩）。session.catchup 仍归 EventService（journal 序语义载体，重复认领
 *   会被 routeTable 拒）。
 * - 输入：session.tree（跨会话树， MusePi /tree  parity）、session.resume
 *  （快照 + 订阅附着前的 resumeLive 登记）、session.toolGates（live 会话的
 *  工具开关重算）。
 * - 输出：树节点（entry + children）；resume 返回 `{ stream, snapshot,
 *   compactedThrough }`；toolGates 返回 `{ removed, active }`；catchup
 *  透传 EventService。
 * - 生命周期：无进程内状态——全部委托宿主（knownSessions/snapshot/
 *  checkpointSeq）与既有 L2 服务（schedule/views/events）；start/stop 无
 *  副作用。
 * - 启停：always-on——会话树是 GUI 侧栏的常驻数据面，无独立启停语义
 *  （声明理由：服务本体无状态可卸载）。
 * - 冲突：`#resumeLiveByConn` 登记是 server 的订阅附着前置状态（session.resume
 *  与 catchupIfNeeded 的跨 RPC 约定），按连接归属（P0-7：旧单字段让并发 resume
 *  跨连接串线）；本服务只写不读，读取侧仍在 server.ts——v2 收编
 *  session.subscribe 时必须一并迁移该状态。分支族
 *  （branchAt/btwBranch/forkAt——复活/事件序纠缠区）按分层文档纪律留
 *  v2 独立刀。检视入口：本文件。
 */

/** 树行（host.knownSessions 返回行的结构子集，避免服务对宿主的传递依赖）。 */
export interface SessionTreeRow {
	sessionId: string;
	parentId: string | null;
	createdAt: number | string;
	updatedAt: number | string;
	/** 会话工作目录（已删工作区的列表过滤口径，与 session.list 一致）。 */
	cwd?: string;
	title?: string;
	/** 子代理 transcript 行（task/vibe 子会话）——GUI 渲染为父行下的层级子行。 */
	subagent?: boolean;
	/** 顾问 transcript 行（`__advisor[.<slug>].jsonl`）——GUI 渲染顾问标记且只读。 */
	advisor?: boolean;
	/** 子代理定义名（`session_init.agent`）——树行标注“是哪个子代理”。 */
	agentName?: string;
}

/** live 会话最小结构面（tree 的 autoTitle 判定 + resumeLive 登记引用 +
 *  resume 响应的流式视觉水合——server 的 resolveLive 实参是全量 LiveSession，
 *  此处只声明用到的结构子集）。 */
export interface ResumeLiveHandle {
	autoTitle?: boolean;
	/** Running tool calls（subscribe-time 水合同源；GUI 打开 live 会话时的
	 *  composer dock 首帧）。 */
	activeToolCalls?: Map<string, unknown>;
	/** Owned subagent progress（同上，swarm 卡首帧）。 */
	subagentProgress?: Map<string, unknown>;
}

/** Host projection baseline for the live session (session-projection seam). */
export interface ProjectionSnapshotSource {
	projectionsSnapshot(sessionId: string): SessionProjectionSnapshot | undefined;
}

/** live 会话的工具开关面（session.toolGates 的结构子集）。 */
export interface ToolGateSession {
	readonly agentSession: {
		syncRegisteredToolGates(): Promise<string[]>;
		getEnabledToolNames(): string[];
	};
}

export interface SessionServiceDeps {
	/** 跨会话行（宿主 DaemonSessionHost.knownSessions）。 */
	knownSessions(): Promise<readonly SessionTreeRow[]>;
	/** live 会话本体（宿主 session-host.get；undefined = 会话不存在）。 */
	getSession(sessionId: string): ToolGateSession | undefined;
	/** resume 的快照（宿主 session-host.snapshot；tailEntries 让宿主直达
	 *  尾部页加载（LIMIT 式），不再物化全量后切尾）。 */
	snapshot(sessionId: string, options?: { tailEntries?: number }): Promise<{ entries?: readonly unknown[] }>;
	/** 压缩检查点序号（宿主 session-host.checkpointSeq）。 */
	checkpointSeq(sessionId: string): Promise<number>;
	/** 写 resumeLive 登记（server `#resumeLiveByConn` 的写半；按连接归属——
	 *  P0-7：单字段被并发 resume 跨连接串线）。 */
	setResumeLive(conn: object, live: ResumeLiveHandle | null): void;
	// (No activation hook: resume is a pure read — see resume() below.)
	/** 会话 id 的 live 引用（宿主 session-host.get；resume 的 stream 判定）。 */
	resolveLive?(sessionId: string): ResumeLiveHandle | undefined;
	// (No activateLive hook: resume never activates. Activation happens on
	// the explicit subscribe/send/pause-action paths in the host, which is
	// also how opencode's client works — opening a session is a pure read.)
	/** Projection baseline for the just-activated live session. The snapshot
	 *  above may have been built before activation; this replaces the
	 *  transcript-folded archived baseline with the live unit values. */
	projectionsSnapshot?(sessionId: string): SessionProjectionSnapshot | undefined;
	/** cron 会话 id 集合（ScheduleService.sessionIds——树节点 source 标注）。 */
	cronSessionIds(): Set<string>;
	/** 标题兜底（ViewStoreService.firstUserMessage——autoTitle 会话）。 */
	firstUserMessage(sessionId: string): string;
	/** 批量标题兜底；缺省时回退逐条 firstUserMessage。 */
	firstUserMessages?(sessionIds: readonly string[]): Record<string, string>;
	/** 已删工作区证据：树的列表投影与 session.list 同一口径（已删工作区的
	 *  会话不出现在任何列表）。 */
	deletedWorkspaces?(): Promise<DeletedWorkspaces>;
	/** Read a session's active runtime binding (`native` or `local:<engine>`). */
	getSessionEngine?(sessionId: string): Promise<SessionEngineResult>;
	/** Switch a Workbench session's runtime between `native` and a local agent. */
	setSessionEngine?(params: {
		sessionId: string;
		engine?: string | null;
		engineId?: string | null;
		profileId?: string | null;
		modelId?: string | null;
		effort?: string | null;
	}): Promise<SessionEngineResult>;
}

export class SessionService implements DaemonService {
	readonly key = "session-tree";
	readonly routes = {
		"session.tree": "tree",
		"session.resume": "resume",
		"session.toolGates": "toolGates",
		"session.getEngine": "getEngine",
		"session.setEngine": "setEngine",
	} as const;
	readonly inject = ["sessionProjections"] as const;

	readonly #deps: SessionServiceDeps;
	readonly #projections: ProjectionHandle<unknown>[] = [];

	constructor(deps: SessionServiceDeps) {
		this.#deps = deps;
	}

	/** Resolve the projection service from the host
	 *  context and register the domain this service owns (context usage).
	 *  `stop` withdraws it, so a stopped service leaves no key in the baseline. */
	start(ctx: Context): void {
		const projections = ctx.sessionProjections;
		if (!projections) throw new Error("session-tree: sessionProjections service is not mounted");
		for (const definition of SESSION_STATE_PROJECTIONS) {
			this.#projections.push(projections.register(definition));
		}
	}

	stop(): void {
		for (const handle of this.#projections.splice(0)) handle.dispose();
	}

	/** RPC session.tree：跨会话树（roots 无 parent；label 60 字截断；
	 *  cron 节点带 source 标注；updatedAt 供侧栏按最近活动排序）。 */
	async tree(): Promise<unknown[]> {
		const deleted = await this.#deps.deletedWorkspaces?.();
		const listed = await this.#deps.knownSessions();
		const visible = deleted
			? listed.filter(
					r =>
						!sessionHiddenByWorkspace(
							r.cwd,
							typeof r.createdAt === "number" ? r.createdAt : Date.parse(r.createdAt),
							deleted,
						),
				)
			: listed;
		// A bot or group row belongs to its own lane alone: the sidebar buckets
		// this tree by cwd/time, so a bot whose workspace IS a project folder
		// would otherwise appear inside that project's block, and a group
		// session would sit in the workbench list's recent bucket (#W421 —
		// observed live). Filtered at the source, not in the client — the
		// owner rule has one home.
		const rows = visible.filter(r => {
			const row = r as { owner?: { kind?: string } | null; kind?: string | null };
			const kind = row.owner?.kind ?? row.kind;
			return kind !== "bot" && kind !== "group";
		});
		const cronIds = this.#deps.cronSessionIds();
		const untitledIds = rows
			.filter(r => !r.title && this.#deps.resolveLive?.(r.sessionId)?.autoTitle !== false)
			.map(r => r.sessionId);
		const firstPrompts =
			this.#deps.firstUserMessages?.(untitledIds) ??
			Object.fromEntries(untitledIds.map(id => [id, this.#deps.firstUserMessage(id)]));
		const nodes = new Map<
			string,
			{
				entry: {
					type: string;
					id: string;
					parentId: string | null;
					/** 子代理 transcript 行:GUI 渲染为父会话下的层级子行。 */
					subagent?: boolean;
					/** 顾问 transcript 行:GUI 渲染顾问标记且保持只读。 */
					advisor?: boolean;
					/** 是哪个子代理(`session_init.agent`)。 */
					agentName?: string;
					timestamp: string;
					label?: string;
					source?: string;
					updatedAt?: string;
				};
				children: unknown[];
			}
		>();
		const roots: unknown[] = [];
		for (const r of rows) {
			const title =
				r.title ??
				(this.#deps.resolveLive?.(r.sessionId)?.autoTitle !== false ? firstPrompts[r.sessionId] : undefined);
			nodes.set(r.sessionId, {
				entry: {
					type: "session",
					id: r.sessionId,
					parentId: r.parentId,
					/** 子代理 transcript 行:GUI 渲染为父会话下的层级子行。 */
					subagent: r.subagent === true,
					/** 顾问 transcript 行:GUI 渲染顾问标记且保持只读。 */
					advisor: r.advisor === true,
					/** 是哪个子代理(`session_init.agent`);行标题只是实例 id。 */
					agentName: r.advisor === true ? undefined : r.agentName,
					timestamp: new Date(r.createdAt).toISOString(),
					updatedAt: new Date(r.updatedAt).toISOString(),
					source: cronIds.has(r.sessionId) ? "cron" : undefined,
					...(title ? { label: title.length > 60 ? `${title.slice(0, 60)}…` : title } : {}),
				},
				children: [],
			});
		}
		for (const r of rows) {
			const node = nodes.get(r.sessionId);
			if (!node) continue;
			const parent = r.parentId ? nodes.get(r.parentId) : undefined;
			if (parent) {
				parent.children.push(node);
			} else {
				roots.push(node);
			}
		}
		return roots;
	}

	/** RPC session.resume：快照 + resumeLive 登记（订阅附着前置状态，
	 *  读取侧在 server.ts 的 catchupIfNeeded）。纯读：不等待也不触发激活
	 *  （opencode 式打开即查询）；已 live 时即时附着并附带水合，历史会话
	 *  快照打开，激活留给首次 send/subscribe。
	 *  compactedThrough = 请求 cursor 早于压缩检查点（期间 delta 已折进快照，
	 *  客户端须刷新派生态）。stream = 发起 resume 的连接 id（live 已就绪时
	 *  的切流凭证）。live 时快照附带 activeTools/agentsProgress 水合（subscribe
	 *  路由的 dock/swarm 首帧等价物）。 */
	async resume(
		params: { sessionId: string; cursor?: number },
		conn: { id: string },
	): Promise<{
		stream: string | null;
		snapshot: {
			entries?: readonly unknown[];
			activeTools?: unknown[];
			agentsProgress?: unknown[];
			projections?: SessionProjectionSnapshot;
		};
		compactedThrough: boolean;
	}> {
		const snapshot = await this.#deps.snapshot(params.sessionId, { tailEntries: TAIL_ENTRIES });
		// Pure read (opencode parity): resume never activates. A live session
		// attaches immediately via catchupIfNeeded; a history session opens
		// snapshot-only and activates on first send/subscribe/pause-action.
		// Live-status reads (pauseStatus/thinkingInfo/contextUsage) answer
		// from persisted state for non-live sessions.
		const live = this.#deps.resolveLive?.(params.sessionId) ?? null;
		this.#deps.setResumeLive(conn, live);
		const checkpointSeq = await this.#deps.checkpointSeq(params.sessionId);
		const compacted = typeof params.cursor === "number" && checkpointSeq > params.cursor;
		const projections = live ? this.#deps.projectionsSnapshot?.(params.sessionId) : undefined;
		return {
			stream: live ? conn.id : null,
			snapshot: {
				...snapshot,
				...(live?.activeToolCalls ? { activeTools: [...live.activeToolCalls.values()] } : {}),
				...(live?.subagentProgress ? { agentsProgress: [...live.subagentProgress.values()] } : {}),
				...(projections ? { projections } : {}),
			},
			compactedThrough: compacted,
		};
	}

	/** RPC session.toolGates：设置页工具开关即时生效——摘掉刚被关闭（或进入
	 *  拒绝名单）的已挂载注册工具；重新启用仍需新会话（本会话从未创建它）。
	 *  未知会话保持原错误文案 `Unknown session: <id>`。 */
	async toolGates(params: unknown): Promise<{ removed: string[]; active: string[] }> {
		const p = (params ?? {}) as { sessionId: string };
		const live = this.#deps.getSession(p.sessionId);
		if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
		const g = live.agentSession;
		const removed = await g.syncRegisteredToolGates();
		return { removed, active: g.getEnabledToolNames() };
	}

	/** RPC session.getEngine: return the session's active runtime (`native` or `local:<engine>`). */
	async getEngine(params: unknown): Promise<SessionEngineResult> {
		const p = (params ?? {}) as { sessionId?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("session.getEngine: sessionId is required");
		if (!this.#deps.getSessionEngine) {
			throw new Error("session.getEngine: host does not support session engine inspection");
		}
		return this.#deps.getSessionEngine(sessionId);
	}

	/** RPC session.setEngine: switch a Workbench session between MusePi Native and a local agent runtime. */
	async setEngine(params: unknown): Promise<SessionEngineResult> {
		const p = (params ?? {}) as {
			sessionId?: unknown;
			engine?: string | null;
			engineId?: string | null;
			profileId?: string | null;
			modelId?: string | null;
			effort?: string | null;
		};
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("session.setEngine: sessionId is required");
		if (!this.#deps.setSessionEngine) {
			throw new Error("session.setEngine: host does not support session engine switching");
		}
		return this.#deps.setSessionEngine({
			sessionId,
			...(p.engine !== undefined ? { engine: p.engine } : {}),
			...(p.engineId !== undefined ? { engineId: p.engineId } : {}),
			...(p.profileId !== undefined ? { profileId: p.profileId } : {}),
			...(p.modelId !== undefined ? { modelId: p.modelId } : {}),
			...(p.effort !== undefined ? { effort: p.effort } : {}),
		});
	}
}

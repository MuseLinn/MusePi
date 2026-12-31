import type { ExtensionNotificationMessage } from "../../extensibility/extensions/types";
import type { BatchedEvent } from "../event-batcher";
import type { DaemonService } from "./types";
import type { SyncedThemePreference } from "./ui-theme-service";

/**
 * EventService — 全局事件面（L2 宿主服务，P1 抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `events.subscribe`（连接级，订阅全局非会话事件）、
 *   `session.catchup`（会话级 gap fill，委托宿主 catchupFrom）；
 *   内部广播入口 broadcastExtensionsChanged / broadcastExtensionNotification。
 * - 输出：全局事件走各连接的事件批处理器（host emitEvent → batcher），
 *   事件载荷为 extensions.changed / extensions.notification；
 *   信封 kind 为 "global-event"（P0-1：与 kind:"event" 的会话 journal
 *   水位空间完全分离，客户端水位门只对 journal 记录生效）；
 *   catchup 的 delta 帧 riding 常规推送通道，响应体轻量。
 * - 生命周期：随 DaemonServer 构造创建、随进程退出销毁；无持久状态
 *   （targets/seq 均为内存态）。连接关闭必须调 dropTarget 防泄漏。
 *
 * 范围边界（有意不包，P1 纪律——碰 session tree 契约需专项评审）：
 * - 会话级事件流（publishWireEvent / journal append / per-connection
 *   EventBatcher 生命周期 / DaemonSessionHost.catchupFrom 实现）仍归
 *   DaemonSessionHost——它们与会话生命周期、leaf 移动广播
 *   （session_leaf_moved）、事件序（seq 水位）纠缠，是 session tree
 *   客户端契约的载体，本轮只转移"全局订阅面 + catchup 路由归属"，
 *   实现委托宿主不动。
 * - 事件驱动纪律：本服务是推送语义的唯一入口，不提供任何轮询式接口。
 */

/** 全局事件订阅连接的最小结构面（DaemonConnection 的子集，防循环依赖）。 */
export interface GlobalEventConnection {
	readonly id: string;
}

export interface EventServiceHostAccess {
	emitEvent(conn: GlobalEventConnection, event: BatchedEvent): void;
	catchupFrom(sessionId: string, afterSeq: number, conn: unknown): Promise<unknown>;
}

export class EventService implements DaemonService {
	readonly key = "events";
	readonly routes = {
		"events.subscribe": "subscribe",
		"session.catchup": "catchup",
	} as const;

	readonly #host: EventServiceHostAccess;
	/** 订阅全局事件的连接（events.subscribe 注册，连接关闭 dropTarget 移除）。 */
	readonly #targets = new Set<GlobalEventConnection>();
	/** 全局事件 seq（与 session 事件水位相互独立的空间）。 */
	#seq = 0;
	/** Timestamp-only broadcasts waiting to flush after a burst. */
	readonly #coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #coalesceDirty = new Set<string>();
	static readonly COALESCE_MS = 200;

	constructor(host: EventServiceHostAccess) {
		this.#host = host;
	}

	/** RPC events.subscribe：注册连接为全局事件目标。 */
	subscribe(conn: GlobalEventConnection): { ok: true } {
		this.#targets.add(conn);
		return { ok: true };
	}

	/** 连接关闭清理（原 DaemonServer.dropGlobalEventTarget，ws-transport 调用）。 */
	dropTarget(connectionId: string): void {
		for (const conn of this.#targets) {
			if (conn.id === connectionId) {
				this.#targets.delete(conn);
				break;
			}
		}
	}

	/** RPC session.catchup：会话事件断档补推，实现委托宿主（journal 序
	 *  语义/session tree 事件序的载体在 DaemonSessionHost，P1 不动）。 */
	catchup(params: { sessionId?: unknown; afterSeq?: unknown }, conn: unknown): Promise<unknown> {
		if (typeof params.sessionId !== "string" || !params.sessionId) throw new Error("sessionId required");
		if (typeof params.afterSeq !== "number" || !Number.isInteger(params.afterSeq) || params.afterSeq < 0) {
			throw new Error("afterSeq must be a non-negative integer");
		}
		return this.#host.catchupFrom(params.sessionId, params.afterSeq, conn);
	}

	/** 广播 extensions.changed（extensions.list 数据变更后调用）：GUI 的
	 *  单例注册表监听此事件即时重拉——mutation RPC 清缓存后必须广播，
	 *  否则 UI 要等下一个轮询周期才看到翻转。 */
	broadcastExtensionsChanged(): void {
		this.broadcast({ type: "extensions.changed", at: Date.now() });
	}

	/** 广播 presets.changed（设置页/输入框 chip 即时刷新；与
	 *  extensions.changed 同 seq 机制）。旧名 `modes.changed` 一并发出，
	 *  让改名之前构建的客户端仍然刷新。 */
	broadcastModesChanged(): void {
		const at = Date.now();
		this.broadcast({ type: "presets.changed", at });
		this.broadcast({ type: "modes.changed", at });
	}

	/** 广播 crons.changed（例行任务列表/运行状态变更后调用）：任务中心页
	 *  与 app 级完成通知监听此事件即时刷新，否则要等下一个 30s 轮询周期。
	 *  payload 只带时间戳，客户端重拉 cron.list（任务/运行数据量小，重拉
	 *  比广播全量更省心）。 */
	broadcastCronsChanged(): void {
		this.broadcast({ type: "crons.changed", at: Date.now() });
	}

	/** Broadcast models.changed（models.add/models.remove 后 GUI 模型选择器
	 *  即时重拉——会话内的选择器常驻挂载，没有这个事件它永远停在旧列表）。 */
	broadcastModelsChanged(): void {
		this.broadcast({ type: "models.changed", at: Date.now() });
	}

	/** Broadcast themes.changed after theme plugin HMR, import, or removal. */
	broadcastThemesChanged(): void {
		this.broadcast({ type: "themes.changed", at: Date.now() });
	}

	/** Broadcast themes.preferenceChanged when paired appearance preferences are updated. */
	broadcastThemesPreferenceChanged(preference: SyncedThemePreference): void {
		this.broadcast({ type: "themes.preferenceChanged", preference, at: Date.now() });
	}

	/** Broadcast bots.changed after an identity, flag or persona write so the
	 *  lane, manage pane and chat header can refresh without waiting for the
	 *  list poll. Payload is only a timestamp; clients re-read bot.list / bot.get. */
	broadcastBotsChanged(): void {
		this.broadcast({ type: "bots.changed", at: Date.now() });
	}

	/** Broadcast bots.activity after a bot's turn starts/ends or a delegation
	 *  it hands out / waits on changes state. Payload is only a timestamp;
	 *  listeners re-read bot.list (lighter than bots.changed, which also
	 *  reloads identities and the session list). */
	broadcastBotsActivity(): void {
		this.broadcast({ type: "bots.activity", at: Date.now() });
	}

	/** Broadcast channels.changed after IM channel state, credentials, bot
	 *  ownership, pairing requests, or paired accounts change so open channel
	 *  managers refresh immediately without waiting for polling or tab switch. */
	broadcastChannelsChanged(): void {
		this.broadcast({ type: "channels.changed", at: Date.now() });
	}

	/** Broadcast knowledge.changed after any project-knowledge write (panel
	 *  RPC, the `knowledge` tool, another window): the project-knowledge
	 *  panel re-reads its lists instead of waiting for a tab switch or
	 *  window refocus. Payload is only a timestamp. */
	broadcastKnowledgeChanged(): void {
		this.broadcast({ type: "knowledge.changed", at: Date.now() });
	}

	/** Broadcast session.reactions.changed when a bot or user adds/removes a
	 *  reaction so open chat views update immediately without a manual refresh. */
	broadcastSessionReactionsChanged(sessionId: string, entryId: string, reactions: readonly unknown[]): void {
		this.broadcast({ type: "session.reactions.changed", sessionId, entryId, reactions, at: Date.now() });
	}

	/** Broadcast agenda.changed when calendar agenda items or ICS feeds change
	 *  so Task Center calendar views refresh immediately. */
	broadcastAgendaChanged(): void {
		this.broadcast({ type: "agenda.changed", at: Date.now() });
	}

	/** Broadcast pair.request.changed when a nearby LAN device asks to pair or
	 *  a pending request resolves (approved, rejected, expired, or cancelled). */
	broadcastPairRequestChanged(detail: {
		action: "pending" | "resolved";
		request?: Record<string, unknown>;
		requestId?: string;
		status?: string;
	}): void {
		this.broadcast({ type: "pair.request.changed", ...detail, at: Date.now() });
	}

	/** 全局事件广播原语：全部全局事件（含 STT/TTS 下载进度等任意载荷）共用
	 *  同一 seq 计数——与原 #globalEventSeq 语义一致。
	 *
	 *  P0-1：信封 kind 是 "global-event" 而非 "event"——"event" 是会话
	 *  journal 记录的专属 kind，客户端对它执行 seq 水位门（重放丢弃/空洞
	 *  补推/整会话 resync）。全局事件有独立计数空间，若以 kind "event"
	 *  下发，seq 恰好接上水位会让客户端把后续 journal 记录误判为重放而
	 *  静默丢弃，seq 越过水位+1 更会触发无意义的 catchup/resync 风暴。
	 *  seq 仍保留（帧识别要求数字 seq），但不进任何会话水位语义。
	 *  原语不捕获发送异常（与原广播方法行为一致）；需要容错清理死连接的
	 *  路径走 broadcastExtensionNotification。 */
	broadcast(payload: Record<string, unknown>): void {
		if (isTimestampOnlyPayload(payload)) {
			const type = payload.type;
			if (this.#coalesceTimers.has(type)) {
				this.#coalesceDirty.add(type);
				return;
			}
			this.#emit(payload);
			const timer = setTimeout(() => {
				this.#coalesceTimers.delete(type);
				if (!this.#coalesceDirty.has(type)) return;
				this.#coalesceDirty.delete(type);
				this.broadcast({ type, at: Date.now() });
			}, EventService.COALESCE_MS);
			timer.unref?.();
			this.#coalesceTimers.set(type, timer);
			return;
		}
		this.#emit(payload);
	}

	#emit(payload: Record<string, unknown>): void {
		const seq = ++this.#seq;
		for (const conn of this.#targets) {
			this.#host.emitEvent(conn, { kind: "global-event", seq, payload });
		}
	}

	/** 广播 extensions.notification（扩展 registerNotificationChannel 推送）：
	 *  转发到 events.subscribe 的客户端。频道消息带 channel + 完整
	 *  message(text/title/kind)，GUI 渲染为通知。同 P0-1：kind 为
	 *  "global-event"，不进会话 journal 水位空间。 */
	broadcastExtensionNotification(channel: string, message: ExtensionNotificationMessage): void {
		const seq = ++this.#seq;
		const payload = { type: "extensions.notification" as const, channel, message, at: Date.now() };
		for (const conn of this.#targets) {
			try {
				this.#host.emitEvent(conn, { kind: "global-event", seq, payload });
			} catch {
				this.#targets.delete(conn);
			}
		}
	}
}

function isTimestampOnlyPayload(payload: Record<string, unknown>): payload is { type: string; at: unknown } {
	if (typeof payload.type !== "string") return false;
	const keys = Object.keys(payload);
	return keys.length === 2 && keys.includes("at");
}

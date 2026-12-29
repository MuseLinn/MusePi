import type { Settings } from "../../config/settings";
import { getHostService } from "../../extensibility/plugins/runtime/host-services";
import {
	createTerminalPtyLauncher,
	SessionTerminals,
	setDefaultSessionTerminals,
	type TerminalDownstream,
} from "../session-terminals";
import { defaultTerminalRegistry, type TerminalRegistry } from "../terminal-registry";
import type { DaemonService } from "./types";

/** The `sessionTerminals` host service published by the musepi-terminal plugin. */
interface HostedSessionTerminals {
	readonly core: SessionTerminals;
	setSink(sink: (conn: unknown, event: TerminalDownstream) => void): void;
}

/**
 * TerminalService — 交互式终端面（L2 宿主服务，P1 抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `terminal.open`（按连接开一个会话终端，cwd/cols/rows，可选
 *   sessionId/title）、`terminal.attach` / `terminal.input`（含 typed 标记，
 *   人键入接管的判定在核心层）/ `terminal.resize` / `terminal.close` /
 *   `terminal.handBack`（三态交还）/ `terminal.list`（按 session 列终端）。
 * - 输出：pty 输出/退出/状态经订阅连接的 envelope 推送（terminal-output /
 *   terminal-exit / terminal-state）；seq 编号沿用 DaemonServer 的共享
 *   计数器（依赖注入 nextSeq，保证编号空间与原实现逐点一致）。
 * - 生命周期：终端记录与进程归 {@link SessionTerminals} 核心持有——本服务
 *   只是它的 RPC 面（provider 解析 + envelope 转发），agent 的 `terminal_*`
 *   工具走同一核心，于是 Agent 开的终端会出现在 GUI dock 里。detach 不杀
 *   进程；close 是唯一清理路径（原语义：未知 id 静默 ok，input/resize/
 *   attach/handBack 未知 id 抛错）。
 * - 范围边界：终端 provider 解析（terminal-provider.ts 的 manifest seam →
 *   settings → auto 三级）仍在服务内，provider 模块图保持动态 import
 *   懒加载；设置读取经 settings() 依赖（宿主 #settingsForRpc）。沙箱包裹
 *   由工具层在创建时决定（confined argv 经 launch 请求传入）。
 */
export interface TerminalServiceDeps {
	/** DaemonServer 共享 envelope 序号（terminal-output / terminal-exit /
	 *  terminal-state 沿用原 #eventSeq 编号空间）。 */
	nextSeq(): number;
	/** 向调用方连接推送 envelope（宿主 emitEvent）。 */
	emit(
		conn: unknown,
		envelope: {
			kind: "terminal-output" | "terminal-exit" | "terminal-state";
			seq: number;
			payload: Record<string, unknown>;
		},
	): void;
	/** 解析设置（宿主 #settingsForRpc；解析失败返回 null，原语义）。 */
	settings(): Promise<Settings | null>;
	/** Load provider component fibers before resolving a backend. */
	prepare?(): Promise<void>;
}

/** 构造选项：backend 注册表注入点（缺省回落 defaultTerminalRegistry）与
 *  核心注入点（缺省自建并登记为进程默认，工具层经同一实例工作）。 */
export interface TerminalServiceOptions {
	registry?: TerminalRegistry;
	sessionTerminals?: SessionTerminals;
}

export class TerminalService implements DaemonService {
	readonly key = "terminal";
	readonly routes = {
		"terminal.attach": "attach",
		"terminal.close": "close",
		"terminal.detach": "detach",
		"terminal.handBack": "handBack",
		"terminal.input": "input",
		"terminal.list": "list",
		"terminal.open": "open",
		"terminal.read": "read",
		"terminal.resize": "resize",
	} as const;

	readonly #deps: TerminalServiceDeps;
	/** backend 注册表（收编第三刀：opts.registry 注入，cordis
	 *  terminal:backends 键提供的同一实例；缺省共享注册表）。 */
	readonly #registry: TerminalRegistry;
	/** Fallback core, used when the musepi-terminal host plugin is not mounted
	 *  (direct TerminalService construction in tests, plugin disabled). */
	readonly terminals: SessionTerminals;
	#resolvedCore: SessionTerminals | undefined;
	#resolving: Promise<SessionTerminals> | undefined;

	constructor(deps: TerminalServiceDeps, opts?: TerminalServiceOptions) {
		this.#deps = deps;
		this.#registry = opts?.registry ?? defaultTerminalRegistry;
		this.terminals =
			opts?.sessionTerminals ??
			new SessionTerminals({
				launch: createTerminalPtyLauncher({
					settings: () => deps.settings(),
					registry: this.#registry,
					prepare: () => deps.prepare?.() ?? Promise.resolve(),
				}),
				sink: (conn, event) => this.#forward(conn, event),
			});
		setDefaultSessionTerminals(this.terminals);
	}

	/**
	 * The live core: the musepi-terminal host plugin's instance when mounted
	 * (after `prepare` mounts host plugins), else our own fallback. Resolved
	 * once; the hosted instance's sink is wired to this service's envelopes.
	 */
	async #core(): Promise<SessionTerminals> {
		if (this.#resolvedCore) return this.#resolvedCore;
		this.#resolving ??= (async () => {
			await this.#deps.prepare?.().catch(() => {});
			const hosted = getHostService<HostedSessionTerminals>("sessionTerminals");
			if (hosted) {
				hosted.setSink((conn, event) => this.#forward(conn, event));
				this.#resolvedCore = hosted.core;
			} else {
				this.#resolvedCore = this.terminals;
			}
			return this.#resolvedCore;
		})();
		return this.#resolving;
	}

	/** Core downstream event → daemon envelope (shared seq space). */
	#forward(conn: unknown, event: TerminalDownstream): void {
		switch (event.kind) {
			case "terminal-output":
				this.#deps.emit(conn, {
					kind: "terminal-output",
					seq: this.#deps.nextSeq(),
					payload: { id: event.id, data: event.data },
				});
				break;
			case "terminal-exit":
				this.#deps.emit(conn, {
					kind: "terminal-exit",
					seq: this.#deps.nextSeq(),
					payload: { id: event.id, code: event.code },
				});
				break;
			case "terminal-state":
				this.#deps.emit(conn, {
					kind: "terminal-state",
					seq: this.#deps.nextSeq(),
					payload: {
						id: event.id,
						origin: event.info.origin,
						control: event.info.control,
						state: event.info.state,
						agentReleased: event.info.agentReleased,
						title: event.info.title,
						...(event.info.sessionId !== undefined ? { sessionId: event.info.sessionId } : {}),
					},
				});
				break;
		}
	}

	/** RPC terminal.open：开一个会话终端并把调用方连接订阅为输出面。 */
	async open(
		params: { cwd?: string; cols?: number; rows?: number; sessionId?: string; title?: string },
		conn: unknown,
	): Promise<{ id: string }> {
		const core = await this.#core();
		const info = await core.createUserTerminal({
			cwd: params?.cwd ?? "",
			cols: params?.cols,
			rows: params?.rows,
			sessionId: params?.sessionId,
			title: params?.title,
		});
		core.attach(info.id, conn);
		return { id: info.id };
	}

	/** RPC terminal.attach：订阅已有终端并重放其原始输出尾部。 */
	async attach(params: { id: string }, conn: unknown): Promise<{ ok: true }> {
		const core = await this.#core();
		const id = params?.id ?? "";
		if (!core.attach(id, conn)) throw new Error(`Unknown terminal: ${id}`);
		const tail = core.rawTail(id);
		if (tail) {
			this.#deps.emit(conn, { kind: "terminal-output", seq: this.#deps.nextSeq(), payload: { id, data: tail } });
		}
		return { ok: true };
	}

	/** RPC terminal.detach：取消本连接的订阅（进程继续运行）。 */
	async detach(params: { id: string }, conn: unknown): Promise<{ ok: true }> {
		const core = await this.#core();
		core.detach(params?.id ?? "", conn);
		return { ok: true };
	}

	/** RPC terminal.input：向指定 pty 写数据（未知 id 抛错，原语义）。
	 *  `typed` 只认人真实键入/粘贴（客户端侧手势标记），协议应答不接管。 */
	async input(params: { id: string; data?: string; typed?: boolean }): Promise<{ ok: true }> {
		const core = await this.#core();
		const id = params?.id ?? "";
		if (!core.get(id)) throw new Error(`Unknown terminal: ${id}`);
		core.input(id, params?.data ?? "", { typed: params?.typed === true });
		return { ok: true };
	}

	/** RPC terminal.resize：改 pty 窗口尺寸（未知 id 抛错，原语义）。 */
	async resize(params: { id: string; cols?: number; rows?: number }): Promise<{ ok: true }> {
		const core = await this.#core();
		const id = params?.id ?? "";
		if (!core.get(id)) throw new Error(`Unknown terminal: ${id}`);
		core.resize(id, params?.cols ?? 100, params?.rows ?? 30);
		return { ok: true };
	}

	/** RPC terminal.close：关 pty 并清记录（未知 id 静默 ok，原语义）。 */
	async close(params: { id: string }): Promise<{ ok: true }> {
		const core = await this.#core();
		await core.closeTerminal(params?.id ?? "");
		return { ok: true };
	}

	/** RPC terminal.list：按 session 列终端（dock 发现 Agent 终端用）。 */
	async list(params: { sessionId?: string }): Promise<{ terminals: ReturnType<SessionTerminals["list"]> }> {
		const core = await this.#core();
		return { terminals: core.list(params?.sessionId) };
	}

	/** RPC terminal.read：读取终端当前状态与最近原始输出尾部（供无推流轮询或 Collab 端读取快照）。 */
	async read(params: { id?: string; maxChars?: number }): Promise<{
		id: string;
		data: string;
		state: "running" | "exited";
		control: "agent" | "user";
		origin: "agent" | "user";
		agentReleased: boolean;
		title: string;
		exitCode?: number;
		sessionId?: string;
	}> {
		const core = await this.#core();
		const id = params?.id ?? "";
		const info = core.get(id);
		if (!info) throw new Error(`Unknown terminal: ${id}`);
		const rawLimit =
			typeof params?.maxChars === "number" && Number.isFinite(params.maxChars) ? params.maxChars : 65_536;
		const maxChars = Math.max(1, Math.min(Math.floor(rawLimit), 262_144));
		const tail = core.rawTail(id);
		const data = tail.length > maxChars ? tail.slice(tail.length - maxChars) : tail;
		return {
			id: info.id,
			data,
			state: info.state,
			control: info.control,
			origin: info.origin,
			agentReleased: info.agentReleased,
			title: info.title,
			...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
			...(info.sessionId !== undefined ? { sessionId: info.sessionId } : {}),
		};
	}

	/** RPC terminal.handBack：三态交还（returned | needs-confirmation | unavailable）。 */
	async handBack(params: { id: string; confirmed?: boolean }): Promise<{ state: string }> {
		const core = await this.#core();
		const id = params?.id ?? "";
		if (!core.get(id)) throw new Error(`Unknown terminal: ${id}`);
		const state = await core.handBack(id, params?.confirmed === true);
		return { state };
	}
}

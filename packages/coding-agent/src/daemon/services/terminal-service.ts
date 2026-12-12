import type { Settings } from "../../config/settings";
import {
	SessionTerminals,
	setDefaultSessionTerminals,
	type TerminalDownstream,
	type TerminalLaunchRequest,
} from "../session-terminals";
import { defaultTerminalRegistry, type TerminalRegistry } from "../terminal-registry";
import type { DaemonService } from "./types";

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
		"terminal.resize": "resize",
	} as const;

	readonly #deps: TerminalServiceDeps;
	/** backend 注册表（收编第三刀：opts.registry 注入，cordis
	 *  terminal:backends 键提供的同一实例；缺省共享注册表）。 */
	readonly #registry: TerminalRegistry;
	/** 会话终端核心（RPC 面与 agent 工具共用同一实例）。 */
	readonly terminals: SessionTerminals;

	constructor(deps: TerminalServiceDeps, opts?: TerminalServiceOptions) {
		this.#deps = deps;
		this.#registry = opts?.registry ?? defaultTerminalRegistry;
		this.terminals =
			opts?.sessionTerminals ??
			new SessionTerminals({
				launch: request => this.#launch(request),
				sink: (conn, event) => this.#forward(conn, event),
			});
		setDefaultSessionTerminals(this.terminals);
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
		const info = await this.terminals.createUserTerminal({
			cwd: params?.cwd ?? "",
			cols: params?.cols,
			rows: params?.rows,
			sessionId: params?.sessionId,
			title: params?.title,
		});
		this.terminals.attach(info.id, conn);
		return { id: info.id };
	}

	/** RPC terminal.attach：订阅已有终端并重放其原始输出尾部。 */
	async attach(params: { id: string }, conn: unknown): Promise<{ ok: true }> {
		const id = params?.id ?? "";
		if (!this.terminals.attach(id, conn)) throw new Error(`Unknown terminal: ${id}`);
		const tail = this.terminals.rawTail(id);
		if (tail) {
			this.#deps.emit(conn, { kind: "terminal-output", seq: this.#deps.nextSeq(), payload: { id, data: tail } });
		}
		return { ok: true };
	}

	/** RPC terminal.detach：取消本连接的订阅（进程继续运行）。 */
	async detach(params: { id: string }, conn: unknown): Promise<{ ok: true }> {
		this.terminals.detach(params?.id ?? "", conn);
		return { ok: true };
	}

	/** RPC terminal.input：向指定 pty 写数据（未知 id 抛错，原语义）。
	 *  `typed` 只认人真实键入/粘贴（客户端侧手势标记），协议应答不接管。 */
	async input(params: { id: string; data?: string; typed?: boolean }): Promise<{ ok: true }> {
		const id = params?.id ?? "";
		if (!this.terminals.get(id)) throw new Error(`Unknown terminal: ${id}`);
		this.terminals.input(id, params?.data ?? "", { typed: params?.typed === true });
		return { ok: true };
	}

	/** RPC terminal.resize：改 pty 窗口尺寸（未知 id 抛错，原语义）。 */
	async resize(params: { id: string; cols?: number; rows?: number }): Promise<{ ok: true }> {
		const id = params?.id ?? "";
		if (!this.terminals.get(id)) throw new Error(`Unknown terminal: ${id}`);
		this.terminals.resize(id, params?.cols ?? 100, params?.rows ?? 30);
		return { ok: true };
	}

	/** RPC terminal.close：关 pty 并清记录（未知 id 静默 ok，原语义）。 */
	async close(params: { id: string }): Promise<{ ok: true }> {
		await this.terminals.closeTerminal(params?.id ?? "");
		return { ok: true };
	}

	/** RPC terminal.list：按 session 列终端（dock 发现 Agent 终端用）。 */
	async list(params: { sessionId?: string }): Promise<{ terminals: ReturnType<SessionTerminals["list"]> }> {
		return { terminals: this.terminals.list(params?.sessionId) };
	}

	/** RPC terminal.handBack：三态交还（returned | needs-confirmation | unavailable）。 */
	async handBack(params: { id: string; confirmed?: boolean }): Promise<{ state: string }> {
		const id = params?.id ?? "";
		if (!this.terminals.get(id)) throw new Error(`Unknown terminal: ${id}`);
		const state = await this.terminals.handBack(id, params?.confirmed === true);
		return { state };
	}

	/**
	 * 核心 spawner：provider 解析（manifest > settings > auto）与 shell/env
	 * 处理对齐 opencode（$SHELL → 平台默认，bash/zsh/sh/dash/ksh 登录 shell，
	 * TERM/COLORTERM 强制）。显式 argv（沙箱包裹后的命令）优先于默认 shell。
	 */
	async #launch(request: TerminalLaunchRequest) {
		await this.#deps.prepare?.();
		const path = await import("node:path");
		const fs = await import("node:fs");
		const platform = process.platform;
		let command = request.command;
		let args: string[] = request.args ? [...request.args] : [];
		if (!command) {
			command = process.env.SHELL || (platform === "win32" ? "powershell.exe" : "bash");
			const base = path.basename(command).toLowerCase();
			args = ["bash", "zsh", "sh", "dash", "ksh"].includes(base) ? ["-l"] : [];
		}
		let realCwd = request.cwd;
		try {
			if (!realCwd || !fs.statSync(realCwd).isDirectory()) realCwd = process.env.HOME || "/";
		} catch {
			realCwd = process.env.HOME || "/";
		}
		const cols = request.cols;
		const rows = request.rows;
		const env: Record<string, string> = {
			...process.env,
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			SHELL: command,
			COLUMNS: String(cols),
			LINES: String(rows),
			// GUI-spawned daemons inherit Electron/node-child artifacts that
			// would leak into every pty shell:
			// ELECTRON_RUN_AS_NODE turns `node`/`npx` into Electron's node,
			// NODE_CHANNEL_FD points at a dead IPC fd, BASH_ENV/ENV silently
			// alter shell startup. APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP stops
			// the "install command line developer tools" dialog from a pty
			// nobody can answer; GIT_TERMINAL_PROMPT keeps git
			// from hanging on credentials.
			APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP: "1",
			GIT_TERMINAL_PROMPT: "0",
		};
		// Caller environment merges under the protected launch variables.
		if (request.extraEnv) {
			for (const [key, value] of Object.entries(request.extraEnv)) {
				if (key === "TERM" || key === "COLORTERM" || key === "SHELL" || key === "COLUMNS" || key === "LINES")
					continue;
				env[key] = value;
			}
		}
		for (const k of [
			"ELECTRON_RUN_AS_NODE",
			"NODE_CHANNEL_FD",
			"BASH_ENV",
			"BASH_XTRACEFD",
			"ENV",
			"ARGV0",
		] as const) {
			delete env[k];
		}
		if (platform === "win32") {
			env.LC_ALL = "C.UTF-8";
			env.LC_CTYPE = "C.UTF-8";
			env.LANG = "C.UTF-8";
		}

		// Resolve provider from manifest seam > settings.raw > default "auto".
		const { getTerminalProvider, resolveTerminalProvider } = await import("../terminal-provider.ts");
		const settings = await this.#deps.settings().catch(() => null);
		const manifestProvider = await (async () => {
			try {
				const { getSessionState } = await import("../../assembly/index.ts");
				return getSessionState().manifest?.seams.terminal?.provider ?? null;
			} catch {
				return null;
			}
		})();
		const provider = getTerminalProvider(
			resolveTerminalProvider(settings ?? ({ getRaw: () => undefined } as never), manifestProvider),
			this.#registry,
		);
		return provider.open(realCwd, cols, rows, command, args, env);
	}
}

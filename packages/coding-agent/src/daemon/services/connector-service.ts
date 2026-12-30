import { getAgentDir } from "@musepi/pi-utils";
import { importGrokAppDrafts } from "../../connectors/import";
import { readConnectorState, setConnectorBotOff } from "../../connectors/state";
import { connectorIdFromServerName } from "../../connectors/types";
import type { MCPResourceEntry } from "../../mcp/manager";
import type { MCPCompletionParams, MCPCompletionResult } from "../../mcp/types";
import type { ConnectorServerInfo } from "../session-host";
import type { DaemonService } from "./types";

const MAX_RESOURCES_RESPONSE = 200;

/**
 * ConnectorService — M4 P1 连接器面（L2 宿主服务）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `connectors.list`（某 live 会话的 MCP 服务器清单 + 健康态 +
 *   该会话的选择态）、`connectors.setSelected`（写会话级白名单）。
 * - 输出：服务器清单（name/transport/status，status 取 manager 权威连接态）；
 *   选择态（null = 未配置存量全量语义，数组可空 = 已配置）。写通道返回
 *   `{ ok, appliedToLive }`。
 * - 生命周期：无自有状态——选择态持久化在 view-store 快照头
 *  （session-host.persistHeaderPatch），激活集过滤在 SessionTools；
 *   本服务只做参数校验 + 宿主委托。
 * - 启停：随 daemon 宿主注册/消亡。冲突：路由唯一归属由 HostServices
 *   routeTable 强制。
 *
 * 安全契约（M4 §4.2）：白名单过滤在 daemon 侧 SessionTools 生效，本服务
 * 与客户端都不承担安全边界；密钥类能力（CredentialService）不在本服务。
 */
export interface ConnectorServiceDeps {
	/** 服务器清单 + 健康态（宿主 session-host.connectorsSnapshot）。 */
	connectorsSnapshot(sessionId: string): { servers: ConnectorServerInfo[] } | null;
	/** 空态半：某 cwd 的清单 + 健康态，无需 live 会话（宿主 session-host.connectorsSnapshotForCwd）。 */
	connectorsSnapshotForCwd(cwd: string): Promise<{ servers: ConnectorServerInfo[] }>;
	/** 选择态读半（宿主 session-host.readSessionConnectors）。 */
	readSelection(sessionId: string): string[] | null;
	/** 写半：应用 + 持久化（宿主 session-host.setSessionConnectors）。 */
	setSelection(sessionId: string, servers: string[] | null): Promise<{ ok: true; appliedToLive: boolean }>;
	/** After a per-bot off/on flip: re-derive the bot's live session selection
	 *  so the change lands without a session restart. Optional (identity-only
	 *  hosts simply persist the state). */
	applyBotConnectorOff?(botId: string, connectorId: string, off: boolean): Promise<boolean>;
	/** Cached MCP resources/templates for a session or cwd. Optional for minimal mock hosts. */
	mcpResourcesSnapshot?(sessionId: string | undefined, cwd: string | undefined): Promise<MCPResourceEntry[]>;
	/** Forward MCP `completion/complete` to one connected server. Optional for minimal mock hosts. */
	mcpComplete?(
		sessionId: string | undefined,
		cwd: string | undefined,
		serverName: string,
		params: MCPCompletionParams,
	): Promise<MCPCompletionResult>;
	/** Broadcast `extensions.changed` after selection/bot-off mutations. Optional for minimal mock hosts. */
	onChanged?(): void;
}

export class ConnectorService implements DaemonService {
	readonly key = "connectors";
	readonly routes = {
		"connectors.list": "list",
		"connectors.setSelected": "setSelected",
		"connectors.setBotOff": "setBotOff",
		"connectors.importAppDrafts": "importAppDrafts",
		"connectors.resources": "resources",
		"connectors.complete": "complete",
	} as const;

	readonly #deps: ConnectorServiceDeps;

	constructor(deps: ConnectorServiceDeps) {
		this.#deps = deps;
	}

	/**
	 * RPC connectors.list：composer 连接器选择浮层的数据面。返回该会话
	 * cwd 的 MCP 服务器（真实健康态）+ 该会话当前选择态。
	 *
	 * 两种问法：live 会话按 sessionId（composer chip 的原生场景）；空态
	 * 输入框/欢迎页没有 live 会话，按 cwd 回退——服务器清单照常返回，
	 * 选择态为 null（客户端把空态选择暂存为 pending，会话创建后写回）。
	 * 两者都给不到时抛错。
	 */
	async list(params: { sessionId?: unknown; cwd?: unknown }): Promise<{
		servers: ConnectorServerInfo[];
		/** null = 未配置（存量全量语义）；数组（可空）= 已配置。 */
		selected: string[] | null;
	}> {
		const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
		const cwd = typeof params?.cwd === "string" ? params.cwd : "";
		if (!sessionId && !cwd) throw new Error("sessionId or cwd required");
		let snapshot = sessionId ? this.#deps.connectorsSnapshot(sessionId) : null;
		// 会话尚未 live（创建中的过渡帧）也能按 cwd 给出清单，客户端不用闪空。
		if (!snapshot && cwd) snapshot = await this.#deps.connectorsSnapshotForCwd(cwd);
		if (!snapshot) throw new Error(`Session not live: ${sessionId}`);
		// Enrich catalog-origin servers with their connector id and per-bot
		// opt-outs (DS Bot `offFor` parity) so the bot panel can render its
		// per-bot switches from this one read.
		const state = await readConnectorState(getAgentDir());
		const servers = snapshot.servers.map(server => {
			const connectorId = connectorIdFromServerName(server.name);
			if (!connectorId) return server;
			return { ...server, connectorId, offForBots: state.connectors[connectorId]?.offFor ?? [] };
		});
		return { servers, selected: sessionId ? this.#deps.readSelection(sessionId) : null };
	}

	/**
	 * RPC connectors.setSelected：写会话级连接器白名单并即时生效。
	 * servers = null 清除（回存量全量语义）；数组（可空 = 会话内零 MCP
	 * 工具）立即过滤。宿主侧持久化失败（未知会话）抛错。
	 */
	async setSelected(params: { sessionId?: unknown; servers?: unknown }): Promise<{
		ok: true;
		appliedToLive: boolean;
	}> {
		const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
		if (!sessionId) throw new Error("sessionId required");
		const raw = params?.servers;
		if (raw !== null && raw !== undefined && !Array.isArray(raw)) {
			throw new Error("servers must be an array of server names or null");
		}
		const servers = raw == null ? null : raw.filter((s): s is string => typeof s === "string" && s.length > 0);
		const result = await this.#deps.setSelection(sessionId, servers);
		this.#deps.onChanged?.();
		return result;
	}

	/**
	 * RPC connectors.importAppDrafts：Grok-style imported `apps` → pending
	 * review drafts. Entries with a URL become disabled catalog entries
	 * (no credential material, no auto-connect); the rest are recorded
	 * names in the result for the import report.
	 */
	async importAppDrafts(params: { apps?: unknown }): Promise<{ created: string[]; recordedOnly: string[] }> {
		const rows = Array.isArray(params?.apps) ? params.apps : [];
		const apps = rows.flatMap(row => {
			if (row === null || typeof row !== "object" || Array.isArray(row)) return [];
			const record = row as Record<string, unknown>;
			const name = typeof record.name === "string" ? record.name.trim() : "";
			const url = typeof record.url === "string" && record.url.trim() ? record.url.trim() : undefined;
			return name ? [{ name, ...(url ? { url } : {}) }] : [];
		});
		return importGrokAppDrafts(apps, { agentDir: getAgentDir() });
	}

	/**
	 * RPC connectors.setBotOff：把某个连接器对某个 bot 开/关（DS Bot `offFor`
	 * 同款）。写状态文件后尝试把该 bot 的 live 会话选择态同步过来。
	 */
	async setBotOff(params: { id?: unknown; botId?: unknown; off?: unknown }): Promise<{
		ok: true;
		appliedToLive: boolean;
	}> {
		const id = typeof params?.id === "string" ? params.id.trim() : "";
		const botId = typeof params?.botId === "string" ? params.botId.trim() : "";
		if (!id || !botId) throw new Error("id and botId required");
		const off = params?.off === true;
		await setConnectorBotOff(id, botId, off, getAgentDir());
		let appliedToLive = false;
		try {
			appliedToLive = (await this.#deps.applyBotConnectorOff?.(botId, id, off)) ?? false;
		} catch {
			// State is persisted; the next session default still picks it up.
		}
		this.#deps.onChanged?.();
		return { ok: true, appliedToLive };
	}

	/**
	 * RPC connectors.resources: aggregated MCP resources and URI templates
	 * across connected servers allowed for this session (Workbench or Bot)
	 * for Composer `@` completion (`mcp://` URIs).
	 */
	async resources(params: { sessionId?: unknown; cwd?: unknown; query?: unknown } = {}): Promise<{
		resources: MCPResourceEntry[];
	}> {
		const sessionId = typeof params?.sessionId === "string" && params.sessionId ? params.sessionId : undefined;
		const cwd = typeof params?.cwd === "string" && params.cwd ? params.cwd : undefined;
		const query = typeof params?.query === "string" ? params.query.trim().toLowerCase() : "";
		const selected = sessionId ? this.#deps.readSelection(sessionId) : null;
		const allowed = selected === null ? null : new Set(selected);
		const all = ((await this.#deps.mcpResourcesSnapshot?.(sessionId, cwd)) ?? []).filter(
			entry => allowed === null || allowed.has(entry.serverName),
		);
		const filtered = query
			? all.filter(entry =>
					`${entry.name}\n${entry.uri}\n${entry.description ?? ""}\n${entry.serverName}`
						.toLowerCase()
						.includes(query),
				)
			: all;
		return { resources: filtered.slice(0, MAX_RESOURCES_RESPONSE) };
	}

	/**
	 * RPC connectors.complete: forward standard MCP `completion/complete` for
	 * a resource URI template or prompt argument.
	 */
	async complete(params: {
		sessionId?: unknown;
		cwd?: unknown;
		serverName?: unknown;
		ref?: unknown;
		argument?: unknown;
		context?: unknown;
	}): Promise<{ values: string[]; total?: number; hasMore?: boolean }> {
		const serverName = typeof params?.serverName === "string" ? params.serverName.trim() : "";
		if (!serverName) throw new Error("serverName required");
		const rawRef = params?.ref;
		if (!rawRef || typeof rawRef !== "object" || Array.isArray(rawRef)) {
			throw new Error("ref required");
		}
		const r = rawRef as Record<string, unknown>;
		let ref: MCPCompletionParams["ref"];
		if (r.type === "ref/resource" && typeof r.uri === "string" && r.uri) {
			ref = { type: "ref/resource", uri: r.uri };
		} else if (r.type === "ref/prompt" && typeof r.name === "string" && r.name) {
			ref = { type: "ref/prompt", name: r.name };
		} else {
			throw new Error('ref must be { type: "ref/resource", uri } or { type: "ref/prompt", name }');
		}
		const rawArg = params?.argument;
		if (!rawArg || typeof rawArg !== "object" || Array.isArray(rawArg)) {
			throw new Error("argument required");
		}
		const arg = rawArg as Record<string, unknown>;
		if (typeof arg.name !== "string" || !arg.name || typeof arg.value !== "string") {
			throw new Error("argument must include string name and value");
		}
		const rawContext =
			params?.context && typeof params.context === "object" && !Array.isArray(params.context)
				? (params.context as Record<string, unknown>).arguments
				: undefined;
		let contextArgs: Record<string, string> | undefined;
		if (rawContext && typeof rawContext === "object" && !Array.isArray(rawContext)) {
			contextArgs = {};
			for (const [k, v] of Object.entries(rawContext)) {
				if (typeof v === "string") contextArgs[k] = v;
			}
		}
		const sessionId = typeof params?.sessionId === "string" && params.sessionId ? params.sessionId : undefined;
		const cwd = typeof params?.cwd === "string" && params.cwd ? params.cwd : undefined;
		const selected = sessionId ? this.#deps.readSelection(sessionId) : null;
		if (selected !== null && !selected.includes(serverName)) {
			return { values: [] };
		}
		const result = await this.#deps.mcpComplete?.(sessionId, cwd, serverName, {
			ref,
			argument: { name: arg.name, value: arg.value },
			...(contextArgs ? { context: { arguments: contextArgs } } : {}),
		});
		const completion = result?.completion;
		return {
			values: completion?.values ?? [],
			...(completion?.total !== undefined ? { total: completion.total } : {}),
			...(completion?.hasMore !== undefined ? { hasMore: completion.hasMore } : {}),
		};
	}
}

/**
 * McpAppsService — daemon RPC bridge for SEP-1865 MCP Apps (`io.modelcontextprotocol/ui`).
 *
 * Capability seam:
 * - Input: RPC `mcp.apps.list`, `mcp.apps.readResource`, `mcp.apps.callTool`,
 *   `mcp.apps.updateModelContext`, `mcp.apps.getModelContext`, `mcp.apps.clearModelContext`.
 * - Output: parsed MCP App tool descriptors, `ui://` resource HTML payloads
 *   (capped at 10 MiB), app-initiated tool call results (visibility-gated by
 *   `isToolCallableByApp`), and per-session silent model context snapshots
 *   (capped at 64 KiB, last-call-wins per `(sessionId, appKey)`).
 * - Lifecycle: in-memory context map keyed by `sessionId`, cleared on `stop()`
 *   or via `mcp.apps.clearModelContext`. Does not mutate `mcp.json` or spawn
 *   connections; delegates to the live cwd-scoped `MCPManager`.
 */

import { extractMCPAppMeta, isToolCallableByApp, type MCPAppMeta, sanitizeMCPAppResourceUri } from "../../mcp/apps";
import { callTool, listTools, readResource } from "../../mcp/client";
import type {
	MCPContent,
	MCPResourceContentItem,
	MCPServerConnection,
	MCPToolCallResult,
	MCPToolDefinition,
} from "../../mcp/types";
import type { DaemonService } from "./types";

/** Maximum HTML / binary payload returned by `mcp.apps.readResource` (10 MiB, matching Antigravity host limits). */
export const MCP_APP_MAX_RESOURCE_BYTES = 10 * 1024 * 1024;

/** Maximum serialized byte length for one `ui/update-model-context` snapshot (64 KiB). */
export const MCP_APP_MAX_MODEL_CONTEXT_BYTES = 64 * 1024;

/** Narrow live manager surface needed by `McpAppsService`. */
export interface MCPAppsManager {
	/** Return a live server connection by name, or `undefined` when not connected. */
	getConnection(name: string): MCPServerConnection | undefined;
	/** Return names of all currently connected servers. */
	getConnectedServers?(): readonly string[];
}

export interface McpAppsServiceDeps {
	/** Resolve the cwd attributed to a request (explicit `cwd`, else session cwd, else default). */
	resolveCwd(request: { sessionId?: string; cwd?: string }): string | undefined;
	/** Resolve the live cwd-scoped MCP manager. */
	getManager(cwd: string): MCPAppsManager | undefined;
}

/** One discovered MCP App tool exposed to the client UI. */
export interface McpAppToolDescriptor {
	readonly serverName: string;
	readonly toolName: string;
	readonly title?: string;
	readonly description?: string;
	readonly ui: MCPAppMeta;
}

/** One silent model context snapshot stored via `ui/update-model-context` (last call wins). */
export interface McpAppModelContextEntry {
	readonly appKey: string;
	readonly serverName?: string;
	readonly toolName?: string;
	readonly content?: readonly MCPContent[];
	readonly structuredContent?: unknown;
	readonly updatedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} must be a non-empty string`);
	}
	return value.trim();
}

function optionalString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function estimateContentBytes(item: MCPResourceContentItem): number {
	if (typeof item.text === "string") return Buffer.byteLength(item.text, "utf8");
	if (typeof item.blob === "string") return Buffer.byteLength(item.blob, "utf8");
	return 0;
}

function normalizeAppKey(params: Record<string, unknown>): string {
	const explicit = optionalString(params.appKey);
	if (explicit) return explicit;
	const serverName = optionalString(params.serverName);
	const toolName = optionalString(params.toolName);
	if (serverName && toolName) return `${serverName}/${toolName}`;
	throw new Error("appKey (or serverName and toolName) must be provided");
}

function enforceModelContextSize(entry: { content?: readonly MCPContent[]; structuredContent?: unknown }): void {
	const serialized = JSON.stringify({
		content: entry.content,
		structuredContent: entry.structuredContent,
	});
	const bytes = Buffer.byteLength(serialized, "utf8");
	if (bytes > MCP_APP_MAX_MODEL_CONTEXT_BYTES) {
		throw new Error(`MCP App model context exceeds ${MCP_APP_MAX_MODEL_CONTEXT_BYTES} bytes (got ${bytes} bytes)`);
	}
}

export class McpAppsService implements DaemonService {
	readonly key = "mcpApps";
	readonly routes = {
		"mcp.apps.list": "list",
		"mcp.apps.readResource": "readResource",
		"mcp.apps.callTool": "callTool",
		"mcp.apps.updateModelContext": "updateModelContext",
		"mcp.apps.getModelContext": "getModelContext",
		"mcp.apps.clearModelContext": "clearModelContext",
	} as const;

	readonly #deps: McpAppsServiceDeps;
	/** sessionId -> appKey -> latest silent snapshot */
	readonly #modelContext = new Map<string, Map<string, McpAppModelContextEntry>>();

	constructor(deps: McpAppsServiceDeps) {
		this.#deps = deps;
	}

	stop(): void {
		this.#modelContext.clear();
	}

	#resolveManager(params: Record<string, unknown>): MCPAppsManager {
		const sessionId = optionalString(params.sessionId);
		const cwd = optionalString(params.cwd);
		const resolvedCwd = this.#deps.resolveCwd({ sessionId, cwd });
		if (!resolvedCwd) {
			throw new Error("Cannot resolve workspace cwd for MCP Apps request");
		}
		const manager = this.#deps.getManager(resolvedCwd);
		if (!manager) {
			throw new Error("No active MCP manager for this workspace");
		}
		return manager;
	}

	#requireConnection(manager: MCPAppsManager, serverName: string): MCPServerConnection {
		const connection = manager.getConnection(serverName);
		if (!connection) {
			throw new Error(`MCP server "${serverName}" is not connected`);
		}
		return connection;
	}

	/**
	 * RPC `mcp.apps.list`: list tools declaring valid `ui://` MCP App metadata
	 * across all live servers for the resolved workspace.
	 */
	async list(params: unknown = {}): Promise<{ apps: McpAppToolDescriptor[] }> {
		const record = isRecord(params) ? params : {};
		const manager = this.#resolveManager(record);
		const serverNames = manager.getConnectedServers?.() ?? [];
		const apps: McpAppToolDescriptor[] = [];

		for (const serverName of serverNames) {
			const connection = manager.getConnection(serverName);
			if (!connection?.capabilities.tools) continue;
			const tools = connection.tools ?? (await listTools(connection));
			for (const tool of tools) {
				const ui = extractMCPAppMeta(tool);
				if (!ui) continue;
				const rawTitle = (tool as { title?: unknown }).title ?? tool.annotations?.title;
				const title = typeof rawTitle === "string" && rawTitle.trim().length > 0 ? rawTitle.trim() : undefined;
				apps.push({
					serverName,
					toolName: tool.name,
					...(title !== undefined ? { title } : {}),
					...(tool.description !== undefined ? { description: tool.description } : {}),
					ui,
				});
			}
		}

		return { apps };
	}

	/**
	 * RPC `mcp.apps.readResource`: read a `ui://` resource from a live MCP server.
	 * Enforces the `ui://` scheme and the 10 MiB payload ceiling.
	 */
	async readResource(params: unknown): Promise<{ contents: MCPResourceContentItem[] }> {
		const record = isRecord(params) ? params : {};
		const serverName = requireNonEmptyString(record.serverName, "serverName");
		const uri = sanitizeMCPAppResourceUri(record.uri);
		if (!uri) {
			throw new Error('uri must be a valid "ui://" resource URI');
		}
		const manager = this.#resolveManager(record);
		const connection = this.#requireConnection(manager, serverName);
		const result = await readResource(connection, uri);

		let totalBytes = 0;
		for (const item of result.contents) {
			totalBytes += estimateContentBytes(item);
			if (totalBytes > MCP_APP_MAX_RESOURCE_BYTES) {
				throw new Error(`MCP App resource exceeds ${MCP_APP_MAX_RESOURCE_BYTES} bytes`);
			}
		}
		return { contents: result.contents };
	}

	/**
	 * RPC `mcp.apps.callTool`: execute an app-originated `tools/call` from a
	 * sandboxed MCP App iframe, enforcing `_meta.ui.visibility` includes `"app"`.
	 */
	async callTool(params: unknown): Promise<MCPToolCallResult> {
		const record = isRecord(params) ? params : {};
		const serverName = requireNonEmptyString(record.serverName, "serverName");
		const toolName = requireNonEmptyString(record.toolName, "toolName");
		const args = isRecord(record.arguments) ? record.arguments : {};

		const manager = this.#resolveManager(record);
		const connection = this.#requireConnection(manager, serverName);
		const tools: MCPToolDefinition[] = connection.tools ?? (await listTools(connection));
		const tool = tools.find(candidate => candidate.name === toolName);
		if (!tool) {
			throw new Error(`MCP tool "${toolName}" not found on server "${serverName}"`);
		}
		if (!isToolCallableByApp(tool)) {
			throw new Error(`MCP tool "${toolName}" on server "${serverName}" is not callable by MCP Apps`);
		}

		return callTool(connection, toolName, args);
	}

	/**
	 * RPC `mcp.apps.updateModelContext`: silently store the latest UI state for
	 * the user's next turn (last-call-wins per `(sessionId, appKey)`). Does not
	 * trigger an LLM turn.
	 */
	updateModelContext(params: unknown): { ok: true; updatedAt: number; appKey: string } {
		const record = isRecord(params) ? params : {};
		const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
		const appKey = normalizeAppKey(record);
		const content = Array.isArray(record.content) ? (record.content as MCPContent[]) : undefined;
		const structuredContent = record.structuredContent;
		enforceModelContextSize({ content, structuredContent });

		const updatedAt = Date.now();
		let sessionEntries = this.#modelContext.get(sessionId);
		if (!sessionEntries) {
			sessionEntries = new Map();
			this.#modelContext.set(sessionId, sessionEntries);
		}
		sessionEntries.set(appKey, {
			appKey,
			...(optionalString(record.serverName) !== undefined ? { serverName: optionalString(record.serverName) } : {}),
			...(optionalString(record.toolName) !== undefined ? { toolName: optionalString(record.toolName) } : {}),
			...(content !== undefined ? { content } : {}),
			...(structuredContent !== undefined ? { structuredContent } : {}),
			updatedAt,
		});
		return { ok: true, updatedAt, appKey };
	}

	/**
	 * RPC `mcp.apps.getModelContext`: read stored silent UI state snapshots for a session.
	 * Pass `consume: true` to atomically clear them when injecting into the next turn.
	 */
	getModelContext(params: unknown): { entries: McpAppModelContextEntry[] } {
		const record = isRecord(params) ? params : {};
		const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
		const sessionEntries = this.#modelContext.get(sessionId);
		if (!sessionEntries || sessionEntries.size === 0) return { entries: [] };
		const entries = Array.from(sessionEntries.values());
		if (record.consume === true) {
			this.#modelContext.delete(sessionId);
		}
		return { entries };
	}

	/**
	 * RPC `mcp.apps.clearModelContext`: clear a single app's or an entire session's
	 * silent UI context (e.g. on `ui/resource-teardown` or session close).
	 */
	clearModelContext(params: unknown): { ok: true } {
		const record = isRecord(params) ? params : {};
		const sessionId = requireNonEmptyString(record.sessionId, "sessionId");
		const appKey = optionalString(record.appKey);
		if (!appKey) {
			this.#modelContext.delete(sessionId);
			return { ok: true };
		}
		const sessionEntries = this.#modelContext.get(sessionId);
		sessionEntries?.delete(appKey);
		if (sessionEntries?.size === 0) {
			this.#modelContext.delete(sessionId);
		}
		return { ok: true };
	}
}

/**
 * Format consumed silent MCP App UI context snapshots into a compact text block
 * appended to the user's next turn so the model sees current UI state without
 * extra LLM turns triggered by UI interactions.
 */
export function formatMcpAppModelContextBlock(entries: readonly McpAppModelContextEntry[]): string | undefined {
	if (entries.length === 0) return undefined;
	const sections: string[] = [];
	for (const entry of entries) {
		const parts: string[] = [];
		if (entry.content && entry.content.length > 0) {
			for (const item of entry.content) {
				if (item.type === "text" && item.text.trim().length > 0) {
					parts.push(item.text.trim());
				}
			}
		}
		if (entry.structuredContent !== undefined) {
			parts.push(JSON.stringify(entry.structuredContent));
		}
		if (parts.length === 0) continue;
		sections.push(`[${entry.appKey}]\n${parts.join("\n")}`);
	}
	if (sections.length === 0) return undefined;
	return `<mcp-app-context>\n${sections.join("\n\n")}\n</mcp-app-context>`;
}

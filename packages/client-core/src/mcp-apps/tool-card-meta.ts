/**
 * Extract SEP-1865 MCP App metadata from a hoisted `ToolResultMessage` so
 * `ToolCard` can render an inline `McpAppFrame` or promote it to `aux_pane`.
 */

export interface McpAppToolCardMeta {
	readonly serverName: string;
	readonly toolName: string;
	readonly resourceUri: string;
	readonly toolInput?: Record<string, unknown>;
	readonly toolResult?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse MCP tool wire names (`mcp__<server>__<tool>` or `<server>/<tool>`).
 * Returns `undefined` when the tool name does not identify a server + tool pair.
 */
export function parseMcpToolIdentity(rawName: string): { serverName: string; toolName: string } | undefined {
	const name = rawName.trim();
	if (!name) return undefined;
	if (name.startsWith("mcp__")) {
		const rest = name.slice("mcp__".length);
		const sep = rest.indexOf("__");
		if (sep > 0 && sep + 2 < rest.length) {
			return { serverName: rest.slice(0, sep), toolName: rest.slice(sep + 2) };
		}
	}
	const slash = name.indexOf("/");
	if (slash > 0 && slash + 1 < name.length) {
		return { serverName: name.slice(0, slash), toolName: name.slice(slash + 1) };
	}
	return undefined;
}

/**
 * Extract a hoistable MCP App descriptor from a tool call's name, arguments,
 * and result (`details.ui.resourceUri` with `ui://` scheme).
 */
export function mcpAppMetaFromResult(toolName: string, args: unknown, result: unknown): McpAppToolCardMeta | undefined {
	if (!isRecord(result)) return undefined;
	const details = isRecord(result.details) ? result.details : undefined;
	const ui = details && isRecord(details.ui) ? details.ui : undefined;
	const rawUri = ui && typeof ui.resourceUri === "string" ? ui.resourceUri.trim() : "";
	if (!rawUri.toLowerCase().startsWith("ui://")) return undefined;

	const detailsServer = details && typeof details.serverName === "string" ? details.serverName.trim() : "";
	const detailsTool = details && typeof details.toolName === "string" ? details.toolName.trim() : "";
	const parsed = parseMcpToolIdentity(toolName);
	const serverName = detailsServer || parsed?.serverName || "mcp";
	const resolvedToolName = detailsTool || parsed?.toolName || toolName.trim();
	if (!resolvedToolName) return undefined;

	return {
		serverName,
		toolName: resolvedToolName,
		resourceUri: rawUri,
		...(isRecord(args) ? { toolInput: args } : {}),
		toolResult: result,
	};
}

/**
 * Production {@link WatchToolPort} over a cwd's shared MCP manager: the
 * connection/call seam (`mcp/client.ts` `listTools`/`callTool`) the
 * session tool bridge already uses, reused here so a tool watch calls
 * exactly the servers a session in that cwd would see — same configs,
 * same auth preparation, read-only verdict from the same annotations.
 *
 * Only already-connected servers are listed (the manager connects in the
 * background after discovery); a server that cannot list tools simply
 * contributes none, and the checker reports the tool as not found rather
 * than guessing.
 */
import { callTool, listTools } from "../mcp/client";
import type { MCPManager } from "../mcp/manager";
import { isReadOnlyMCPTool } from "../mcp/types";
import type { WatchToolPort } from "./crons";

/** Tool-watch call bound (command-watch parity: a check must never pin
 *  the scanner). */
export const WATCH_TOOL_TIMEOUT_MS = 30_000;

export function mcpWatchToolPort(manager: MCPManager): WatchToolPort {
	return {
		async listTools() {
			const out: { server: string; name: string; readOnly: boolean }[] = [];
			for (const server of [...manager.getConnectedServers()].sort()) {
				const connection = manager.getConnection(server);
				if (!connection) continue;
				const tools = await listTools(connection).catch(() => []);
				for (const tool of tools) {
					out.push({ server, name: tool.name, readOnly: isReadOnlyMCPTool(tool) });
				}
			}
			return out;
		},
		async callTool(server, toolName, args) {
			const connection = manager.getConnection(server);
			if (!connection) throw new Error(`MCP server ${server} is not connected`);
			return callTool(connection, toolName, args, { signal: AbortSignal.timeout(WATCH_TOOL_TIMEOUT_MS) });
		},
	};
}

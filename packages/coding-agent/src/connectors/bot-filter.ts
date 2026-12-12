/**
 * Per-bot connector filtering at session tool assembly.
 *
 * A connector's state may list bots it is switched off for (`offFor`, DS
 * Bot parity). Bot sessions drop those connectors' MCP tools before they
 * reach the model; hand-configured (non-connector) MCP servers are never
 * filtered — the `connector:<id>` server-name namespace is the only thing
 * this filter understands.
 */
import { readConnectorState } from "./state";
import { type ConnectorStateFile, connectorIdFromServerName } from "./types";

/** Connector ids switched off for this bot, from a connector state file. */
export function connectorOffSetForBot(state: ConnectorStateFile, botId: string): Set<string> {
	const off = new Set<string>();
	for (const [id, entry] of Object.entries(state.connectors)) {
		if (entry.offFor?.includes(botId)) off.add(id);
	}
	return off;
}

/** Drop tools whose MCP server belongs to a connector in `offSet`. Tools
 *  without an MCP origin (builtins, custom tools) always pass. */
export function filterToolsForBot<T extends { mcpServerName?: string }>(
	tools: readonly T[],
	offSet: ReadonlySet<string>,
): T[] {
	if (offSet.size === 0) return [...tools];
	return tools.filter(tool => {
		const connectorId = tool.mcpServerName ? connectorIdFromServerName(tool.mcpServerName) : undefined;
		return connectorId === undefined || !offSet.has(connectorId);
	});
}

/** The off-set for one bot, read from the persisted connector state. */
export async function botConnectorOffSet(botId: string, agentDir?: string): Promise<Set<string>> {
	const state = await readConnectorState(agentDir);
	return connectorOffSetForBot(state, botId);
}

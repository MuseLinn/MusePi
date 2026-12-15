import { describe, expect, it } from "bun:test";
import type { MCPManager } from "../mcp/manager";
import { mcpWatchToolPort } from "./watch-tool-port";

/**
 * The production watch port over a fake shared manager: tools/list maps
 * each server's tools with the read-only hint verdict, and a call goes
 * out on that server's connection with a timeout signal. The fake
 * connection speaks just enough of the transport surface for
 * `mcp/client.ts` listTools/callTool.
 */
function fakeManager() {
	const calls: { method: string; params: Record<string, unknown> | undefined; signal?: AbortSignal }[] = [];
	const connection = {
		name: "github",
		capabilities: { tools: {} },
		transport: {
			request: async (method: string, params?: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
				calls.push({ method, params, signal: options?.signal });
				if (method === "tools/list") {
					return {
						tools: [
							{ name: "get_status", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
							{ name: "close_issue", inputSchema: { type: "object" } },
						],
					};
				}
				return { content: [{ type: "text", text: "ok" }] };
			},
		},
	};
	const manager = {
		getConnectedServers: () => ["github"],
		getConnection: (name: string) => (name === "github" ? connection : undefined),
	};
	return { port: mcpWatchToolPort(manager as unknown as MCPManager), calls };
}

describe("mcpWatchToolPort", () => {
	it("lists tools per connected server with the readOnlyHint verdict", async () => {
		const { port } = fakeManager();
		expect(await port.listTools()).toEqual([
			{ server: "github", name: "get_status", readOnly: true },
			{ server: "github", name: "close_issue", readOnly: false },
		]);
	});

	it("calls the tool on its server with literal args and a timeout signal", async () => {
		const { port, calls } = fakeManager();
		const result = await port.callTool("github", "get_status", { repo: "x" });
		expect(result).toMatchObject({ content: [{ type: "text", text: "ok" }] });
		const call = calls.find(c => c.method === "tools/call");
		expect(call?.params).toEqual({ name: "get_status", arguments: { repo: "x" } });
		expect(call?.signal).toBeInstanceOf(AbortSignal);
	});

	it("a disconnected server is an explicit error, never a silent no-op", async () => {
		const { port } = fakeManager();
		await expect(port.callTool("missing", "get_status", {})).rejects.toThrow("not connected");
	});
});

import { describe, expect, it } from "bun:test";
import { startMcpBridge } from "../../src/local-agents/mcp-bridge";
import type { ToolSession } from "../../src/tools/contract";

/**
 * The MCP bridge over loopback HTTP: initialize/tools.list/tools/call
 * round-trip with bearer auth enforced, unknown tools refused, and tool
 * execution dispatched through the session's bridge (callSessionTool is
 * stubbed at the session level here — getToolByName answers the registry).
 */

function fakeSession(): ToolSession {
	const tool = {
		name: "echo_tool",
		description: "echoes",
		parameters: { type: "object", properties: { text: { type: "string" } } },
		execute: async (_id: string, params: { text: string }) => ({
			content: [{ type: "text" as const, text: `echo:${params.text}` }],
			details: {},
		}),
	};
	return {
		cwd: "/tmp",
		settings: { get: () => undefined } as never,
		getToolByName: (name: string) => (name === "echo_tool" ? (tool as never) : undefined),
		toolRegistry: new Map([["echo_tool", tool] as never]),
	} as unknown as ToolSession;
}

async function rpc(
	url: string,
	token: string,
	body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
		body: JSON.stringify(body),
	});
	return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

describe("MCP bridge", () => {
	it("serves initialize, tools/list and tools/call; refuses bad tokens and unknown tools", async () => {
		const bridge = await startMcpBridge({
			session: fakeSession(),
			tools: [{ name: "echo_tool", description: "echoes", inputSchema: { type: "object" } }],
		});
		try {
			expect(bridge.url).toContain("http://127.0.0.1:");

			const badAuth = await fetch(bridge.url, { method: "POST", body: "{}" });
			expect(badAuth.status).toBe(401);

			const init = await rpc(bridge.url, bridge.token, {
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2025-03-26" },
			});
			expect(init.status).toBe(200);
			expect((init.json.result as { serverInfo: { name: string } }).serverInfo.name).toBe("musepi-team-bridge");

			const list = await rpc(bridge.url, bridge.token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
			const tools = (list.json.result as { tools: Array<{ name: string }> }).tools;
			expect(tools.map(tool => tool.name)).toEqual(["echo_tool"]);

			const call = await rpc(bridge.url, bridge.token, {
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "echo_tool", arguments: { text: "hello" } },
			});
			const content = (call.json.result as { content: Array<{ text: string }> }).content;
			expect(content[0]?.text).toContain("echo:hello");

			const unknown = await rpc(bridge.url, bridge.token, {
				jsonrpc: "2.0",
				id: 4,
				method: "tools/call",
				params: { name: "nope", arguments: {} },
			});
			expect((unknown.json.error as { message: string }).message).toContain('unknown tool "nope"');
		} finally {
			await bridge.close();
		}
	});
});

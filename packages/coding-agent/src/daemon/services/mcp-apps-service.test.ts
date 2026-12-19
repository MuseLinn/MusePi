import { describe, expect, test } from "bun:test";
import { ANTIGRAVITY_UI_EXTENSION_ID } from "../../mcp/apps";
import {
	MCP_APPS_EXTENSION_ID,
	MCP_APPS_MIME_TYPE,
	type MCPServerConnection,
	type MCPToolDefinition,
} from "../../mcp/types";
import {
	formatMcpAppModelContextBlock,
	MCP_APP_MAX_MODEL_CONTEXT_BYTES,
	MCP_APP_MAX_RESOURCE_BYTES,
	McpAppsService,
} from "./mcp-apps-service";

function makeFixture(
	tools: MCPToolDefinition[],
	responses: Record<string, unknown> = {},
): { service: McpAppsService; calls: Array<{ method: string; params: unknown }> } {
	const calls: Array<{ method: string; params: unknown }> = [];
	const connection: MCPServerConnection = {
		name: "acme",
		config: { type: "http", url: "https://example.com/mcp" },
		serverInfo: { name: "acme-server", version: "1.0.0" },
		capabilities: {
			tools: {},
			resources: {},
			extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APPS_MIME_TYPE] } },
		},
		tools,
		transport: {
			connected: true,
			async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
				calls.push({ method, params });
				return responses[method] as T;
			},
			async notify() {},
			async close() {},
		},
	};

	const service = new McpAppsService({
		resolveCwd: req => req.cwd ?? "/workspace",
		getManager: () => ({
			getConnection: name => (name === "acme" ? connection : undefined),
			getConnectedServers: () => ["acme"],
		}),
	});
	return { service, calls };
}

describe("McpAppsService", () => {
	test("lists only tools declaring valid ui:// MCP App metadata", async () => {
		const { service } = makeFixture([
			{
				name: "plain_tool",
				inputSchema: { type: "object" },
			},
			{
				name: "deployments",
				description: "Live deployments",
				inputSchema: { type: "object" },
				_meta: {
					ui: { resourceUri: "ui://acme/deployments.html" },
					[ANTIGRAVITY_UI_EXTENSION_ID]: {
						entrypoints: [{ type: "aux_pane", title: "Deployments" }],
					},
				},
			},
		]);

		const res = await service.list({ cwd: "/workspace" });
		expect(res.apps).toEqual([
			{
				serverName: "acme",
				toolName: "deployments",
				description: "Live deployments",
				ui: {
					resourceUri: "ui://acme/deployments.html",
					visibility: ["model", "app"],
					entrypoints: [{ type: "aux_pane", title: "Deployments" }],
				},
			},
		]);
	});

	test("reads ui:// resources and rejects non-ui schemes or oversized payloads", async () => {
		const { service } = makeFixture([], {
			"resources/read": {
				contents: [{ uri: "ui://acme/app.html", mimeType: MCP_APPS_MIME_TYPE, text: "<html>ok</html>" }],
			},
		});

		const ok = await service.readResource({ serverName: "acme", uri: "ui://acme/app.html" });
		expect(ok.contents[0]?.text).toBe("<html>ok</html>");

		await expect(service.readResource({ serverName: "acme", uri: "https://evil.example/app.html" })).rejects.toThrow(
			"ui://",
		);

		const huge = makeFixture([], {
			"resources/read": {
				contents: [{ uri: "ui://acme/big.html", text: "x".repeat(MCP_APP_MAX_RESOURCE_BYTES + 1) }],
			},
		});
		await expect(huge.service.readResource({ serverName: "acme", uri: "ui://acme/big.html" })).rejects.toThrow(
			"exceeds",
		);
	});

	test("enforces visibility: [app] gate on app-originated tools/call", async () => {
		const { service, calls } = makeFixture(
			[
				{
					name: "app_refresh",
					inputSchema: { type: "object" },
					_meta: { ui: { resourceUri: "ui://acme/x.html", visibility: ["app"] } },
				},
				{
					name: "model_only",
					inputSchema: { type: "object" },
					_meta: { ui: { resourceUri: "ui://acme/x.html", visibility: ["model"] } },
				},
			],
			{
				"tools/call": {
					content: [{ type: "text", text: "refreshed" }],
					structuredContent: { count: 3 },
				},
			},
		);

		const res = await service.callTool({
			serverName: "acme",
			toolName: "app_refresh",
			arguments: { page: 2 },
		});
		expect(res.structuredContent).toEqual({ count: 3 });
		expect(calls).toEqual([{ method: "tools/call", params: { name: "app_refresh", arguments: { page: 2 } } }]);

		await expect(service.callTool({ serverName: "acme", toolName: "model_only", arguments: {} })).rejects.toThrow(
			"not callable by MCP Apps",
		);
	});

	test("stores silent model context with last-call-wins, consume, clear, and size cap", () => {
		const { service } = makeFixture([]);

		service.updateModelContext({
			sessionId: "s1",
			serverName: "acme",
			toolName: "deployments",
			structuredContent: { filter: "staging" },
		});
		service.updateModelContext({
			sessionId: "s1",
			serverName: "acme",
			toolName: "deployments",
			structuredContent: { filter: "prod" },
		});

		const peek = service.getModelContext({ sessionId: "s1" });
		expect(peek.entries).toHaveLength(1);
		expect(peek.entries[0]?.structuredContent).toEqual({ filter: "prod" });

		const consumed = service.getModelContext({ sessionId: "s1", consume: true });
		expect(consumed.entries).toHaveLength(1);
		expect(service.getModelContext({ sessionId: "s1" }).entries).toEqual([]);

		service.updateModelContext({
			sessionId: "s1",
			appKey: "acme/deployments",
			structuredContent: { ok: true },
		});
		service.clearModelContext({ sessionId: "s1", appKey: "acme/deployments" });
		expect(service.getModelContext({ sessionId: "s1" }).entries).toEqual([]);

		expect(() =>
			service.updateModelContext({
				sessionId: "s1",
				appKey: "acme/big",
				structuredContent: { pad: "a".repeat(MCP_APP_MAX_MODEL_CONTEXT_BYTES + 1) },
			}),
		).toThrow("exceeds");
	});

	test("formats consumed silent model context into a compact XML block", () => {
		expect(formatMcpAppModelContextBlock([])).toBeUndefined();
		const block = formatMcpAppModelContextBlock([
			{
				appKey: "acme/deployments",
				content: [{ type: "text", text: "Selected region: us-east" }],
				structuredContent: { env: "prod" },
				updatedAt: 1,
			},
			{
				appKey: "acme/empty",
				content: [{ type: "text", text: "   " }],
				updatedAt: 2,
			},
		]);
		expect(block).toBe(
			'<mcp-app-context>\n[acme/deployments]\nSelected region: us-east\n{"env":"prod"}\n</mcp-app-context>',
		);
	});
});

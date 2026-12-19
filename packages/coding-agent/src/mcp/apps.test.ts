import { describe, expect, test } from "bun:test";
import {
	ANTIGRAVITY_UI_EXTENSION_ID,
	buildMCPAppsClientCapability,
	extractMCPAppMeta,
	isToolCallableByApp,
	isToolVisibleToModel,
	matchMCPAppsForFile,
	normalizeMCPAppFileExtension,
	sanitizeMCPAppResourceUri,
	serverSupportsMCPApps,
} from "./apps";
import { MCPTool } from "./tool-bridge";
import { MCP_APPS_EXTENSION_ID, MCP_APPS_MIME_TYPE, type MCPServerConnection, type MCPToolDefinition } from "./types";

function makeTool(overrides: Partial<MCPToolDefinition> = {}): MCPToolDefinition {
	return {
		name: "deployments",
		description: "Show deployments",
		inputSchema: { type: "object", properties: {} },
		...overrides,
	};
}

function makeConnection(responses: Record<string, unknown>): MCPServerConnection {
	return {
		name: "acme",
		config: { type: "http", url: "https://example.com/mcp" },
		serverInfo: { name: "acme-server", version: "1.0.0" },
		capabilities: {
			tools: {},
			extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APPS_MIME_TYPE] } },
		},
		transport: {
			connected: true,
			async request<T>(method: string): Promise<T> {
				return responses[method] as T;
			},
			async notify() {},
			async close() {},
		},
	};
}

describe("MCP Apps (SEP-1865)", () => {
	test("advertises io.modelcontextprotocol/ui capability with text/html;profile=mcp-app", () => {
		const capability = buildMCPAppsClientCapability();
		expect(capability).toEqual({
			[MCP_APPS_EXTENSION_ID]: {
				mimeTypes: [MCP_APPS_MIME_TYPE],
			},
		});
		expect(serverSupportsMCPApps({ extensions: capability })).toBe(true);
		expect(serverSupportsMCPApps({ tools: {} })).toBe(false);
		expect(serverSupportsMCPApps(undefined)).toBe(false);
	});

	test("validates ui:// resource URIs strictly", () => {
		expect(sanitizeMCPAppResourceUri("ui://acme/deployments.html")).toBe("ui://acme/deployments.html");
		expect(sanitizeMCPAppResourceUri("  ui://acme/view.html  ")).toBe("ui://acme/view.html");
		expect(sanitizeMCPAppResourceUri("https://example.com/app.html")).toBeUndefined();
		expect(sanitizeMCPAppResourceUri("ui://")).toBeUndefined();
		expect(sanitizeMCPAppResourceUri("")).toBeUndefined();
		expect(sanitizeMCPAppResourceUri(123)).toBeUndefined();
	});

	test("extracts resourceUri, default visibility, and Antigravity entrypoints", () => {
		const tool = makeTool({
			_meta: {
				ui: { resourceUri: "ui://acme/deployments.html" },
				[ANTIGRAVITY_UI_EXTENSION_ID]: {
					entrypoints: [
						{ type: "aux_pane", title: "Deployments" },
						{ type: "global", title: "Deployments Home" },
						{ type: "file", title: "Topology", extensions: ["ACMETOPO", ".jsonc", ".acmetopo", ""] },
					],
				},
			},
		});

		expect(extractMCPAppMeta(tool)).toEqual({
			resourceUri: "ui://acme/deployments.html",
			visibility: ["model", "app"],
			entrypoints: [
				{ type: "aux_pane", title: "Deployments" },
				{ type: "global", title: "Deployments Home" },
				{ type: "file", title: "Topology", extensions: [".acmetopo", ".jsonc"] },
			],
		});
	});

	test("fails closed on empty or invalid visibility declarations", () => {
		const emptyVis = makeTool({
			_meta: { ui: { resourceUri: "ui://acme/x.html", visibility: [] } },
		});
		const unknownVis = makeTool({
			_meta: { ui: { resourceUri: "ui://acme/x.html", visibility: ["invalid"] } },
		});
		const nonArrayVis = makeTool({
			_meta: { ui: { resourceUri: "ui://acme/x.html", visibility: "model" } },
		});

		for (const tool of [emptyVis, unknownVis, nonArrayVis]) {
			expect(extractMCPAppMeta(tool)?.visibility).toEqual([]);
			expect(isToolVisibleToModel(tool)).toBe(false);
			expect(isToolCallableByApp(tool)).toBe(false);
		}
	});

	test("hides app-only and file entrypoint tools from model tool list", () => {
		const visible = makeTool({
			name: "list_deployments",
			_meta: { ui: { resourceUri: "ui://acme/list.html", visibility: ["model", "app"] } },
		});
		const appOnly = makeTool({
			name: "refresh_draft",
			_meta: { ui: { resourceUri: "ui://acme/draft.html", visibility: ["app"] } },
		});
		const fileViewer = makeTool({
			name: "open_topology",
			_meta: {
				ui: { resourceUri: "ui://acme/topo.html", visibility: ["model", "app"] },
				[ANTIGRAVITY_UI_EXTENSION_ID]: {
					entrypoints: [{ type: "file", extensions: [".acmetopo"] }],
				},
			},
		});

		expect(isToolVisibleToModel(visible)).toBe(true);
		expect(isToolVisibleToModel(appOnly)).toBe(false);
		expect(isToolCallableByApp(appOnly)).toBe(true);
		expect(isToolVisibleToModel(fileViewer)).toBe(false);

		const bridged = MCPTool.fromTools(makeConnection({}), [visible, appOnly, fileViewer]);
		expect(bridged.map(t => t.mcpToolName)).toEqual(["list_deployments"]);
	});

	test("preserves structuredContent and parsed ui metadata on MCPTool.execute result", async () => {
		const tool = makeTool({
			name: "deployments",
			_meta: {
				ui: { resourceUri: "ui://acme/deployments.html" },
				[ANTIGRAVITY_UI_EXTENSION_ID]: {
					entrypoints: [{ type: "aux_pane", title: "Deployments" }],
				},
			},
		});
		const conn = makeConnection({
			"tools/call": {
				content: [{ type: "text", text: "2 deployments active" }],
				structuredContent: { total: 2, status: "healthy" },
			},
		});
		const mcpTool = new MCPTool(conn, tool);
		const res = await mcpTool.execute("call-1", {}, undefined, {
			sessionManager: { getSessionId: () => "sess-1" },
		} as never);

		expect(res.details?.structuredContent).toEqual({ total: 2, status: "healthy" });
		expect(res.details?.ui).toEqual({
			resourceUri: "ui://acme/deployments.html",
			visibility: ["model", "app"],
			entrypoints: [{ type: "aux_pane", title: "Deployments" }],
		});
	});

	test("matches file entrypoints by normalized extension", () => {
		const apps = [
			{
				name: "topo",
				ui: {
					resourceUri: "ui://acme/topo.html",
					visibility: ["app"] as const,
					entrypoints: [{ type: "file" as const, extensions: [".acmetopo", ".topo"] }],
				},
			},
			{
				name: "dashboard",
				ui: {
					resourceUri: "ui://acme/dash.html",
					visibility: ["model", "app"] as const,
					entrypoints: [{ type: "aux_pane" as const, title: "Dashboard" }],
				},
			},
		];
		expect(normalizeMCPAppFileExtension("C:\\work\\net.ACMETOPO")).toBe(".acmetopo");
		expect(normalizeMCPAppFileExtension("README")).toBeUndefined();
		expect(matchMCPAppsForFile(apps, "/repo/graph.TOPO").map(a => a.name)).toEqual(["topo"]);
		expect(matchMCPAppsForFile(apps, "/repo/data.json")).toEqual([]);
	});
});

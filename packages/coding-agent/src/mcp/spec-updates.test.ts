import { describe, expect, it } from "bun:test";
import type { AgentStorage } from "../session/agent-storage";
import { callTool, complete, connectToServer, getLastToolsCacheHint, listenForToolChanges, listTools } from "./client";
import { MCPToolCache } from "./tool-cache";
import {
	buildModernRequestMeta,
	isModernOnlyHandshakeError,
	isSupportedMCPProtocolVersion,
	MCP_MODERN_PROTOCOL_VERSION,
	MCP_PROTOCOL_VERSION,
	type MCPServerConfig,
	type MCPServerConnection,
	type MCPToolDefinition,
	negotiateMCPProtocolVersion,
} from "./types";

function memoryStorage(): AgentStorage {
	const store = new Map<string, string>();
	return {
		getCache: (key: string) => store.get(key) ?? null,
		setCache: (key: string, value: string) => {
			store.set(key, value);
		},
	} as unknown as AgentStorage;
}

describe("MCP protocol negotiation and cache hints", () => {
	it("negotiates supported protocol revisions and falls back to latest stable", () => {
		expect(negotiateMCPProtocolVersion("2025-11-25")).toBe("2025-11-25");
		expect(negotiateMCPProtocolVersion("2025-03-26")).toBe("2025-03-26");
		expect(negotiateMCPProtocolVersion("2099-01-01")).toBe(MCP_PROTOCOL_VERSION);
		expect(negotiateMCPProtocolVersion(undefined)).toBe(MCP_PROTOCOL_VERSION);
		expect(isSupportedMCPProtocolVersion("2024-11-05")).toBe(true);
		expect(isSupportedMCPProtocolVersion("2099-01-01")).toBe(false);
	});

	it("stops pagination on repeated nextCursor and exposes ttlMs/cacheScope hints", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const connection = {
			name: "cyclic-server",
			config: { type: "stdio", command: "x" },
			serverInfo: { name: "cyclic", version: "1" },
			capabilities: { tools: {} },
			transport: {
				request: async (_method: string, params: Record<string, unknown>) => {
					calls.push(params);
					if (!params.cursor) {
						return {
							tools: [{ name: "a", inputSchema: { type: "object" } }],
							nextCursor: "c1",
							ttlMs: 120_000,
							cacheScope: "shared",
						};
					}
					return {
						tools: [{ name: "b", inputSchema: { type: "object" } }],
						nextCursor: "c1",
						ttlMs: 60_000,
						cacheScope: "private",
					};
				},
			},
		} as unknown as MCPServerConnection;

		const tools = await listTools(connection);
		expect(tools.map(t => t.name)).toEqual(["a", "b"]);
		expect(calls).toHaveLength(2);
		expect(getLastToolsCacheHint(connection)).toEqual({ ttlMs: 60_000, cacheScope: "private" });
	});

	it("honors cacheScope private and ttlMs expiration in MCPToolCache", async () => {
		const cache = new MCPToolCache(memoryStorage());
		const config: MCPServerConfig = { type: "stdio", command: "node" };
		const tools: MCPToolDefinition[] = [{ name: "ping", inputSchema: { type: "object" } }];

		await cache.set("srv", config, tools, { cacheScope: "private", ttlMs: 60_000 });
		expect(await cache.get("srv", config)).toBeNull();

		await cache.set("srv", config, tools, { ttlMs: 0 });
		expect(await cache.get("srv", config)).toBeNull();

		await cache.set("srv", config, tools, { ttlMs: 60_000 });
		expect(await cache.get("srv", config)).toEqual(tools);
	});
});

describe("MCP 2026-07-28 dual-stack negotiation", () => {
	it("builds modern _meta envelopes and detects modern-only handshake errors", () => {
		const meta = buildModernRequestMeta({ roots: { listChanged: false } }, { name: "musepi", version: "1.0.0" });
		expect(meta).toEqual({
			"io.modelcontextprotocol/protocolVersion": MCP_MODERN_PROTOCOL_VERSION,
			"io.modelcontextprotocol/clientCapabilities": { roots: { listChanged: false } },
			"io.modelcontextprotocol/clientInfo": { name: "musepi", version: "1.0.0" },
		});
		expect(isModernOnlyHandshakeError(new Error("initialize is not supported"))).toBe(true);
		expect(isModernOnlyHandshakeError(new Error("Method not found (-32601)"))).toBe(true);
		expect(isModernOnlyHandshakeError(new Error("Server requires 2026-07-28"))).toBe(true);
		expect(isModernOnlyHandshakeError(new Error("ECONNREFUSED"))).toBe(false);
		expect(isSupportedMCPProtocolVersion(MCP_MODERN_PROTOCOL_VERSION)).toBe(true);
		expect(negotiateMCPProtocolVersion(MCP_MODERN_PROTOCOL_VERSION)).toBe(MCP_PROTOCOL_VERSION);
	});

	it("auto falls back to server/discover and attaches _meta on stateless requests", async () => {
		const seen: Array<{ method: string; protocolHeader: string | null; metaVersion: unknown }> = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: async request => {
				const body = (await request.json()) as {
					id?: string | number;
					method: string;
					params?: { _meta?: Record<string, unknown> };
				};
				const metaVersion = body.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
				seen.push({
					method: body.method,
					protocolHeader: request.headers.get("mcp-protocol-version"),
					metaVersion,
				});
				if (body.method === "initialize") {
					return Response.json({
						jsonrpc: "2.0",
						id: body.id,
						error: { code: -32601, message: "initialize is not supported; use server/discover" },
					});
				}
				if (body.method === "server/discover") {
					return Response.json({
						jsonrpc: "2.0",
						id: body.id,
						result: {
							resultType: "ok",
							supportedVersions: [MCP_MODERN_PROTOCOL_VERSION],
							capabilities: { tools: { listChanged: true } },
							serverInfo: { name: "modern-srv", version: "2.0.0" },
						},
					});
				}
				if (body.method === "tools/list") {
					return Response.json({
						jsonrpc: "2.0",
						id: body.id,
						result: { resultType: "ok", tools: [{ name: "echo", inputSchema: { type: "object" } }] },
					});
				}
				if (body.method === "tools/call") {
					return Response.json({
						jsonrpc: "2.0",
						id: body.id,
						result: { resultType: "ok", content: [{ type: "text", text: "ok" }] },
					});
				}
				if (body.method === "subscriptions/listen") {
					return Response.json({ jsonrpc: "2.0", id: body.id, result: { resultType: "ok" } });
				}
				return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } });
			},
		});
		try {
			const conn = await connectToServer("modern", {
				type: "http",
				url: `http://127.0.0.1:${server.port}/mcp`,
				protocol: "auto",
			});
			try {
				expect(conn.stateless).toBe(true);
				expect(conn.protocolVersion).toBe(MCP_MODERN_PROTOCOL_VERSION);
				expect(conn.serverInfo.name).toBe("modern-srv");

				const tools = await listTools(conn);
				expect(tools.map(t => t.name)).toEqual(["echo"]);
				await callTool(conn, "echo", { msg: "hi" });
				expect(await listenForToolChanges(conn)).toBe(true);

				expect(seen.map(entry => entry.method)).toEqual([
					"initialize",
					"server/discover",
					"tools/list",
					"tools/call",
					"subscriptions/listen",
				]);
				for (const entry of seen.slice(1)) {
					expect(entry.metaVersion).toBe(MCP_MODERN_PROTOCOL_VERSION);
				}
				for (const entry of seen.slice(2)) {
					expect(entry.protocolHeader).toBe(MCP_MODERN_PROTOCOL_VERSION);
				}
			} finally {
				await conn.transport.close();
			}
		} finally {
			await server.stop(true);
		}
	});

	it("listenForToolChanges returns false for legacy connections and sends subscriptions/listen when stateless", async () => {
		const legacyCalls: string[] = [];
		const legacy = {
			name: "legacy",
			stateless: false,
			transport: {
				request: async (method: string) => {
					legacyCalls.push(method);
					return {};
				},
			},
		} as unknown as MCPServerConnection;
		expect(await listenForToolChanges(legacy)).toBe(false);
		expect(legacyCalls).toEqual([]);

		const statelessCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const stateless = {
			name: "modern",
			stateless: true,
			transport: {
				request: async (method: string, params: Record<string, unknown>) => {
					statelessCalls.push({ method, params });
					return {};
				},
			},
		} as unknown as MCPServerConnection;
		expect(await listenForToolChanges(stateless)).toBe(true);
		expect(statelessCalls).toHaveLength(1);
		expect(statelessCalls[0].method).toBe("subscriptions/listen");
		expect(
			(statelessCalls[0].params._meta as Record<string, unknown>)["io.modelcontextprotocol/protocolVersion"],
		).toBe(MCP_MODERN_PROTOCOL_VERSION);
	});

	it("complete() forwards completion/complete, filters non-strings, and degrades cleanly when unsupported", async () => {
		const withoutCap = {
			name: "no-cap",
			capabilities: { resources: {} },
			transport: {
				request: async () => {
					throw new Error("should not be called");
				},
			},
		} as unknown as MCPServerConnection;
		expect(
			await complete(withoutCap, {
				ref: { type: "ref/resource", uri: "gdrive://files/{id}" },
				argument: { name: "id", value: "q3" },
			}),
		).toEqual({ completion: { values: [] } });

		const notFound = {
			name: "no-method",
			capabilities: { completions: {} },
			transport: {
				request: async () => {
					throw new Error("Method not found (-32601)");
				},
			},
		} as unknown as MCPServerConnection;
		expect(
			await complete(notFound, {
				ref: { type: "ref/resource", uri: "gdrive://files/{id}" },
				argument: { name: "id", value: "q3" },
			}),
		).toEqual({ completion: { values: [] } });

		const captured: Array<{ method: string; params: Record<string, unknown> }> = [];
		const supported = {
			name: "with-cap",
			capabilities: { completions: {} },
			transport: {
				request: async (method: string, params: Record<string, unknown>) => {
					captured.push({ method, params });
					return { completion: { values: ["q3-report", 42, "q3-budget"], total: 2, hasMore: false } };
				},
			},
		} as unknown as MCPServerConnection;
		expect(
			await complete(supported, {
				ref: { type: "ref/resource", uri: "gdrive://files/{id}" },
				argument: { name: "id", value: "q3" },
			}),
		).toEqual({ completion: { values: ["q3-report", "q3-budget"], total: 2, hasMore: false } });
		expect(captured[0]?.method).toBe("completion/complete");
	});
});

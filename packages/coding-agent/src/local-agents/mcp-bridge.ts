/**
 * MCP bridge for ACP-driven local agents.
 *
 * A local ACP agent executes tools by calling MCP servers the client
 * offered at `session/new`. This bridge stands up ONE loopback HTTP MCP
 * server per driven bot session and registers that bot's team tools on it:
 * the bot's own profile tools (message_bot, post_to_group, manage_skill…)
 * plus the session's native tool surface, filtered by the same names the
 * bot session itself would offer. Tool execution goes through
 * `callSessionTool` — the eval bridge that dispatches into the session
 * registry with approvals and sandboxing intact — so there is no second,
 * weaker dispatch path.
 *
 * Streamable-HTTP transport (POST JSON-RPC, GET SSE keepalive) mirrors the
 * shape dsbot's LoopbackMcp uses; bearer-token auth uses a per-bridge
 * random token handed to the agent process via its env (`MUSEPI_MCP_URL`
 * / `MUSEPI_MCP_TOKEN`), never logged.
 */
import * as crypto from "node:crypto";
import { callSessionTool } from "../eval/js/tool-bridge";
import type { ToolSession } from "../tools";
import { ToolError } from "../tools/tool-errors";

export interface BridgeToolSpec {
	name: string;
	description?: string;
	inputSchema?: unknown;
}

export interface McpBridgeHandle {
	/** Server name to offer in session/new. */
	name: string;
	url: string;
	token: string;
	close(): Promise<void>;
}

const KEEPALIVE_MS = 20_000;

function toolToSpec(tool: { name: string; description?: string; parameters?: unknown }): BridgeToolSpec {
	return {
		name: tool.name,
		...(tool.description ? { description: tool.description } : {}),
		...(tool.parameters !== undefined ? { inputSchema: tool.parameters } : {}),
	};
}

interface JsonRpcRequest {
	jsonrpc: "2.0";
	id?: string | number;
	method: string;
	params?: Record<string, unknown>;
}

function rpcResult(id: string | number | undefined, result: unknown): string {
	return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result });
}

function rpcError(id: string | number | undefined, code: number, message: string): string {
	return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function textFromResult(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * Start one loopback MCP bridge for one bot session. `tools` is the
 * session's offered tool specs (already lane-filtered by the caller).
 */
export async function startMcpBridge(opts: {
	session: ToolSession;
	tools: readonly BridgeToolSpec[];
	name?: string;
}): Promise<McpBridgeHandle> {
	const token = crypto.randomBytes(32).toString("hex");
	const byName = new Map(opts.tools.map(tool => [tool.name, tool]));
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const auth = request.headers.get("authorization") ?? "";
			if (auth !== `Bearer ${token}`) {
				return new Response("unauthorized", { status: 401 });
			}
			const url = new URL(request.url);
			if (url.pathname !== "/mcp") return new Response("not found", { status: 404 });
			if (request.method === "GET") {
				// SSE keepalive channel (streamable-HTTP): holds the
				// connection open with periodic comments.
				const stream = new ReadableStream({
					start(controller) {
						const encoder = new TextEncoder();
						const tick = (): void => {
							try {
								controller.enqueue(encoder.encode(": keep-alive\n\n"));
							} catch {
								clearInterval(timer);
							}
						};
						const timer = setInterval(tick, KEEPALIVE_MS);
						tick();
						request.signal.addEventListener("abort", () => {
							clearInterval(timer);
							try {
								controller.close();
							} catch {
								// already closed
							}
						});
					},
				});
				return new Response(stream, {
					headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
				});
			}
			if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
			let body: JsonRpcRequest;
			try {
				body = (await request.json()) as JsonRpcRequest;
			} catch {
				return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
			}
			const id = body.id;
			const params = (body.params ?? {}) as Record<string, unknown>;
			try {
				switch (body.method) {
					case "initialize": {
						return new Response(
							rpcResult(id, {
								protocolVersion:
									typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
								capabilities: { tools: {} },
								serverInfo: { name: opts.name ?? "musepi-team-bridge", version: "1" },
							}),
							{ headers: { "content-type": "application/json" } },
						);
					}
					case "notifications/initialized": {
						return new Response(null, { status: 202 });
					}
					case "ping": {
						return new Response(rpcResult(id, {}), { headers: { "content-type": "application/json" } });
					}
					case "tools/list": {
						return new Response(
							rpcResult(id, {
								tools: [...byName.values()].map(tool => ({
									name: tool.name,
									...(tool.description ? { description: tool.description } : {}),
									inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
								})),
							}),
							{ headers: { "content-type": "application/json" } },
						);
					}
					case "tools/call": {
						const name = typeof params.name === "string" ? params.name : "";
						const args = (params.arguments ?? {}) as Record<string, unknown>;
						if (!byName.has(name)) {
							return new Response(rpcError(id, -32602, `unknown tool "${name}"`), {
								headers: { "content-type": "application/json" },
							});
						}
						try {
							const value = await callSessionTool(name, args, { session: opts.session });
							return new Response(
								rpcResult(id, {
									content: [{ type: "text", text: textFromResult(value) }],
									isError: false,
								}),
								{ headers: { "content-type": "application/json" } },
							);
						} catch (error) {
							const message = error instanceof ToolError ? error.message : String(error);
							return new Response(
								rpcResult(id, {
									content: [{ type: "text", text: message }],
									isError: true,
								}),
								{ headers: { "content-type": "application/json" } },
							);
						}
					}
					default: {
						return new Response(rpcError(id, -32601, `Method not found: ${body.method}`), {
							headers: { "content-type": "application/json" },
						});
					}
				}
			} catch (error) {
				return new Response(rpcError(id, -32603, error instanceof Error ? error.message : String(error)), {
					headers: { "content-type": "application/json" },
				});
			}
		},
	});
	const handle: McpBridgeHandle = {
		name: opts.name ?? "musepi-team-bridge",
		url: `http://127.0.0.1:${server.port}/mcp`,
		token,
		close: async () => {
			server.stop(true);
		},
	};
	return handle;
}

/** Tool specs for a bridge: the session's offered tools, lane-filtered by
 *  the caller (names only here — execution re-checks nothing, the session
 *  registry + approval wrapper are the enforcement). */
export function bridgeToolSpecs(
	tools: readonly { name: string; description?: string; parameters?: unknown }[],
): BridgeToolSpec[] {
	return tools.map(toolToSpec);
}

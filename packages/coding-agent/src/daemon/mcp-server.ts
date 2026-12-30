/**
 * Legacy per-bot loopback Bot MCP server (`mcp.port`).
 *
 * New external integrations should use the unified external API gateway
 * (`daemon/external-api/gateway.ts`, Settings → External API & MCP). This
 * listener remains for backwards compatibility with existing per-bot
 * `mcp-token` sidecars and supports dual-stack MCP (`2026-07-28`
 * `server/discover` + `2024-11-05`–`2025-11-25` `initialize`).
 *
 * Every caller authenticates with its own bot's bearer token
 * (`Authorization: Bearer mp_…`, stored per bot directory — see
 * `bots/store.ts` MCP token helpers). The token IS the sender identity: tools
 * execute through the same `BotTeamHandle`/`MessageBotHandle`/
 * `ScheduledTaskHandle` faces a live bot session gets from the host, so
 * privacy reachability, main-bot gates and schedule validation are the
 * existing rules, not a second write path. Minimal surface by design:
 * list_bots, message_bot, delegate_bot, check_work, post_to_group,
 * schedule_task (create/list) and bot_get.
 *
 * Transport: Streamable HTTP with `GET` keepalive SSE; browser `Origin`
 * headers and non-loopback `Host` headers are rejected with `403`.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getBotMcpPortFile, logger } from "@musepi/pi-utils";
import { listBots, readBotMcpToken } from "../bots/store";
import {
	isSupportedMCPProtocolVersion,
	MCP_MODERN_PROTOCOL_VERSION,
	MCP_SUPPORTED_PROTOCOL_VERSIONS,
	type MCPToolAnnotations,
	negotiateMCPProtocolVersion,
} from "../mcp/types";
import type { BotTeamHandle } from "../tools/bot-team";
import {
	createCheckWorkTool,
	createDelegateBotTool,
	createListBotsTool,
	createPostToGroupTool,
} from "../tools/bot-team";
import { createMessageBotTool, type MessageBotHandle } from "../tools/message-bot";
import { type ScheduledTaskHandle, scheduleTaskTool } from "../tools/schedule-task";

export interface BotMcpHandles {
	team: BotTeamHandle;
	message: MessageBotHandle;
	schedule: ScheduledTaskHandle | null;
}

export interface BotMcpServerDeps {
	agentDir(): string;
	/** The host's tool-handle factory, acting as the authenticated bot. */
	handlesFor(botId: string): BotMcpHandles;
}

export interface BotMcpServerHandle {
	readonly url: string;
	readonly port: number;
	close(): Promise<void>;
}

const SERVER_INFO = { name: "musepi", version: "1" } as const;

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown): string {
	return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function rpcError(id: JsonRpcId, code: number, message: string): string {
	return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

function jsonResponse(body: string, status = 200, extraHeaders: Record<string, string> = {}): Response {
	return new Response(body, {
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
	});
}

function tokenEquals(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

/** Resolve a bearer token to its bot id by scanning the bot directory
 *  tokens. Local scale (a team's worth of bots), so a scan is fine and
 *  rotation/revocation take effect on the very next request. */
export function botIdForMcpToken(token: string, agentDir: string): string | null {
	if (!token) return null;
	for (const bot of listBots(agentDir)) {
		const issued = readBotMcpToken(bot.id, agentDir);
		if (issued && tokenEquals(issued, token)) return bot.id;
	}
	return null;
}

function inputSchemaOf(parameters: unknown): Record<string, unknown> {
	const candidate = parameters as { toJsonSchema?: () => unknown } | undefined;
	try {
		const schema = candidate?.toJsonSchema?.();
		if (schema !== null && typeof schema === "object") return schema as Record<string, unknown>;
	} catch {
		// A schema we cannot render beats no tool listing: fall through.
	}
	return { type: "object" };
}

interface McpToolDef {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: MCPToolAnnotations;
	call(args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

async function callCustomTool(
	// Each creator's params type is its own schema output; the MCP boundary
	// validates presence at the tool layer, so dispatch stays structural.
	tool: { execute(...args: any[]): Promise<any> },
	args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
	const result = (await tool.execute(`mcp-${crypto.randomUUID()}`, args as never)) as {
		content?: Array<{ type?: string; text?: string }>;
		isError?: boolean;
	};
	const text = result.content?.map(part => part.text ?? "").join("\n") ?? "";
	let parsed: { ok?: unknown } | undefined;
	try {
		parsed = JSON.parse(text) as { ok?: unknown };
	} catch {
		// Non-JSON tool text (schedule summaries) passes through as-is.
	}
	return { text, isError: result.isError === true || parsed?.ok === false };
}

function buildTools(botId: string, deps: BotMcpServerDeps): McpToolDef[] {
	const handles = deps.handlesFor(botId);
	const team = handles.team;
	const listBotsTool = createListBotsTool(team);
	const messageBotTool = createMessageBotTool(handles.message);
	const delegateBotTool = createDelegateBotTool(team);
	const checkWorkTool = createCheckWorkTool(team);
	const postToGroupTool = createPostToGroupTool(team);
	return [
		{
			name: listBotsTool.name,
			description: listBotsTool.description.trim(),
			inputSchema: inputSchemaOf(listBotsTool.parameters),
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
			call: args => callCustomTool(listBotsTool, args),
		},
		{
			name: messageBotTool.name,
			description: messageBotTool.description,
			inputSchema: inputSchemaOf(messageBotTool.parameters),
			annotations: { readOnlyHint: false, openWorldHint: false },
			call: args => callCustomTool(messageBotTool, args),
		},
		{
			name: delegateBotTool.name,
			description: delegateBotTool.description.trim(),
			inputSchema: inputSchemaOf(delegateBotTool.parameters),
			annotations: { readOnlyHint: false, openWorldHint: false },
			call: args => callCustomTool(delegateBotTool, args),
		},
		{
			name: checkWorkTool.name,
			description: checkWorkTool.description.trim(),
			inputSchema: inputSchemaOf(checkWorkTool.parameters),
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
			call: args => callCustomTool(checkWorkTool, args),
		},
		{
			name: postToGroupTool.name,
			description: postToGroupTool.description.trim(),
			inputSchema: inputSchemaOf(postToGroupTool.parameters),
			annotations: { readOnlyHint: false, openWorldHint: false },
			call: args => callCustomTool(postToGroupTool, args),
		},
		{
			name: "schedule_task",
			description:
				"Create or list scheduled tasks for this bot (create/list only over MCP; toggle/runNow stay in-session).",
			inputSchema: inputSchemaOf(scheduleTaskTool.parameters),
			annotations: { readOnlyHint: false, openWorldHint: false },
			call: async args => {
				const action = typeof args.action === "string" ? args.action : "create";
				if (action !== "create" && action !== "list")
					return {
						text: JSON.stringify({
							ok: false,
							error: `schedule_task action "${action}" is not offered over MCP`,
						}),
						isError: true,
					};
				if (!handles.schedule)
					return { text: JSON.stringify({ ok: false, error: "scheduled tasks are unavailable" }), isError: true };
				const result = await scheduleTaskTool.execute("mcp", args as never, undefined, {
					scheduledTasks: handles.schedule,
				} as never);
				const text = result.content?.map(part => (part as { text?: string }).text ?? "").join("\n") ?? "";
				return { text, isError: result.isError === true };
			},
		},
		{
			name: "bot_get",
			description:
				"Read one bot's full identity and persona notes. Only the main bot may read another bot; every bot may read itself.",
			inputSchema: {
				type: "object",
				properties: { bot: { type: "string", description: "Bot id or display name (from list_bots)." } },
				required: ["bot"],
			},
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
			call: async args => {
				const target = typeof args.bot === "string" ? args.bot.trim() : "";
				if (!target) return { text: JSON.stringify({ ok: false, error: "bot is required" }), isError: true };
				const resolved = team.resolveBot(target);
				if ("error" in resolved)
					return { text: JSON.stringify({ ok: false, error: resolved.error }), isError: true };
				if (resolved.botId !== botId && !team.isMain()) {
					return {
						text: JSON.stringify({
							ok: false,
							error: "only the main bot may read another bot's full profile; ask it with message_bot",
						}),
						isError: true,
					};
				}
				const got = team.getBot(resolved.botId);
				if ("error" in got) return { text: JSON.stringify({ ok: false, error: got.error }), isError: true };
				return { text: JSON.stringify({ ok: true, bot: got.bot, persona: got.persona }), isError: false };
			},
		},
	];
}

function readPortFile(file: string): number | undefined {
	try {
		const port = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
		return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
	} catch {
		return undefined;
	}
}

function writePortFile(file: string, port: number): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, String(port), "utf8");
	} catch (error) {
		logger.warn("mcp port file write failed", { error: String(error) });
	}
}

/** Start the loopback MCP listener. Binding the recorded port first keeps
 *  the endpoint stable across daemon restarts; any failure falls back to
 *  an ephemeral port (and a null handle when even that fails). */
export async function startBotMcpServer(
	deps: BotMcpServerDeps,
	options: { portFile?: string } = {},
): Promise<BotMcpServerHandle | null> {
	const portFile = options.portFile ?? getBotMcpPortFile();
	let boundPort = 0;
	const fetchHandler = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
		// Guard loopback listener against browser-origin DNS rebinding attacks.
		if (request.headers.get("origin") !== null) {
			return jsonResponse(rpcError(null, -32003, "Forbidden: browser Origin headers are not permitted"), 403);
		}
		const host = request.headers.get("host")?.toLowerCase();
		if (
			boundPort > 0 &&
			(!host ||
				(host !== `127.0.0.1:${boundPort}` && host !== `localhost:${boundPort}` && host !== `[::1]:${boundPort}`))
		) {
			return jsonResponse(rpcError(null, -32003, "Forbidden: invalid Host header"), 403);
		}
		const auth = request.headers.get("authorization") ?? "";
		const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
		const botId = botIdForMcpToken(token, deps.agentDir());
		if (!botId)
			return jsonResponse(rpcError(null, -32001, "Unauthorized: a valid per-bot bearer token is required"), 401);

		const protocolHeader = request.headers.get("mcp-protocol-version");
		if (protocolHeader !== null && !isSupportedMCPProtocolVersion(protocolHeader)) {
			return jsonResponse(rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${protocolHeader}`), 400);
		}

		if (request.method === "GET") {
			// Server→client SSE stream: no unsolicited messages yet, so the
			// stream is a keepalive comment until the client goes away.
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(": musepi-mcp\n\n"));
					const timer = setInterval(() => {
						try {
							controller.enqueue(new TextEncoder().encode(": keepalive\n\n"));
						} catch {
							clearInterval(timer);
						}
					}, 15_000);
					request.signal.addEventListener("abort", () => {
						clearInterval(timer);
						try {
							controller.close();
						} catch {
							// Already closed by the transport.
						}
					});
				},
			});
			return new Response(stream, {
				headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
			});
		}
		if (request.method === "DELETE") return new Response(null, { status: 200 });
		if (request.method !== "POST") return new Response(null, { status: 405 });

		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return jsonResponse(rpcError(null, -32700, "Parse error"), 400);
		}
		const message = body as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
		const id = (typeof message.id === "string" || typeof message.id === "number" ? message.id : null) as JsonRpcId;
		const method = typeof message.method === "string" ? message.method : "";
		const params = (message.params ?? {}) as Record<string, unknown>;
		const meta =
			params._meta !== null && typeof params._meta === "object"
				? (params._meta as Record<string, unknown>)
				: undefined;
		const metaVersion =
			typeof meta?.["io.modelcontextprotocol/protocolVersion"] === "string"
				? (meta["io.modelcontextprotocol/protocolVersion"] as string)
				: undefined;
		const isModern = protocolHeader === MCP_MODERN_PROTOCOL_VERSION || metaVersion === MCP_MODERN_PROTOCOL_VERSION;
		const responseHeaders: Record<string, string> = isModern
			? { "mcp-protocol-version": MCP_MODERN_PROTOCOL_VERSION }
			: protocolHeader
				? { "mcp-protocol-version": protocolHeader }
				: {};
		if (message.jsonrpc !== "2.0" || !method) return jsonResponse(rpcError(id, -32600, "Invalid Request"), 400);
		// Notifications carry no id and never get a response body.
		if (message.id === undefined) return new Response(null, { status: 202 });

		if (method === "server/discover") {
			// Legacy probes omit 2026-07-28 _meta; answer 404 / -32601 so they fall back to initialize.
			if (metaVersion !== MCP_MODERN_PROTOCOL_VERSION) {
				return jsonResponse(rpcError(id, -32601, "Method not found: server/discover"), 404);
			}
			return jsonResponse(
				rpcResult(id, {
					resultType: "ok",
					supportedVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS,
					capabilities: { tools: {} },
					serverInfo: SERVER_INFO,
					cacheScope: "public",
					ttlMs: 60_000,
				}),
				200,
				{ "mcp-protocol-version": MCP_MODERN_PROTOCOL_VERSION },
			);
		}

		if (isModern && method !== "initialize" && metaVersion !== MCP_MODERN_PROTOCOL_VERSION) {
			return jsonResponse(
				rpcError(
					id,
					-32602,
					`MCP ${MCP_MODERN_PROTOCOL_VERSION} requests must include params._meta["io.modelcontextprotocol/protocolVersion"]`,
				),
				400,
				responseHeaders,
			);
		}

		try {
			switch (method) {
				case "initialize": {
					const sessionId = randomBytes(16).toString("hex");
					const negotiatedVersion = negotiateMCPProtocolVersion(params.protocolVersion);
					return jsonResponse(
						rpcResult(id, {
							protocolVersion: negotiatedVersion,
							capabilities: { tools: {} },
							serverInfo: SERVER_INFO,
						}),
						200,
						{ "mcp-session-id": sessionId, "mcp-protocol-version": negotiatedVersion },
					);
				}
				case "ping":
					return jsonResponse(rpcResult(id, isModern ? { resultType: "ok" } : {}), 200, responseHeaders);
				case "tools/list": {
					const tools = buildTools(botId, deps).map(tool => ({
						name: tool.name,
						description: tool.description,
						inputSchema: tool.inputSchema,
						...(tool.annotations ? { annotations: tool.annotations } : {}),
					}));
					return jsonResponse(
						rpcResult(id, {
							tools,
							ttlMs: 60_000,
							cacheScope: "private",
							...(isModern ? { resultType: "ok" } : {}),
						}),
						200,
						responseHeaders,
					);
				}
				case "tools/call": {
					const name = typeof params.name === "string" ? params.name : "";
					if (
						params.arguments !== undefined &&
						(params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))
					) {
						return jsonResponse(
							rpcError(id, -32602, "Invalid params: arguments must be an object"),
							200,
							responseHeaders,
						);
					}
					const args = (params.arguments ?? {}) as Record<string, unknown>;
					const tool = buildTools(botId, deps).find(candidate => candidate.name === name);
					if (!tool)
						return jsonResponse(
							rpcError(id, -32602, `Unknown tool: ${name || "(missing)"}`),
							200,
							responseHeaders,
						);
					const outcome = await tool.call(args);
					return jsonResponse(
						rpcResult(id, {
							content: [{ type: "text", text: outcome.text }],
							...(outcome.isError ? { isError: true } : {}),
							...(isModern ? { resultType: "ok" } : {}),
						}),
						200,
						responseHeaders,
					);
				}
				default:
					return jsonResponse(rpcError(id, -32601, `Method not found: ${method}`), 200, responseHeaders);
			}
		} catch (error) {
			logger.warn("mcp tool call failed", { botId, method, error: String(error) });
			return jsonResponse(rpcError(id, -32603, error instanceof Error ? error.message : String(error)));
		}
	};

	const recorded = readPortFile(portFile);
	for (const port of recorded === undefined ? [0] : [recorded, 0]) {
		try {
			const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: fetchHandler });
			const bound = server.port;
			if (bound === undefined) continue;
			boundPort = bound;
			if (bound !== recorded) writePortFile(portFile, bound);
			return {
				url: `http://127.0.0.1:${bound}/mcp`,
				port: bound,
				async close() {
					await server.stop(true);
				},
			};
		} catch {
			// Recorded port taken by a stale daemon: fall through to ephemeral.
		}
	}
	logger.warn("bot MCP server could not bind; MCP surface unavailable");
	return null;
}

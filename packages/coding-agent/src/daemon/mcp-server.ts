/**
 * Bot MCP server — the loopback streamable-HTTP face of the bot team.
 *
 * One endpoint (`POST`/`GET /mcp`) on a daemon-owned loopback listener.
 * Every caller authenticates with its own bot's bearer token
 * (`Authorization: Bearer mp_…`, stored per bot directory — see
 * `bots/store.ts` MCP token helpers; the settings face can show, rotate
 * and revoke it). The token IS the sender identity: tools execute through
 * the same `BotTeamHandle`/`MessageBotHandle`/`ScheduledTaskHandle` faces a
 * live bot session gets from the host, so privacy reachability, main-bot
 * gates and schedule validation are the existing rules, not a second
 * write path. Minimal surface by design: list_bots, message_bot,
 * delegate_bot, check_work, post_to_group, schedule_task (create/list)
 * and bot_get.
 *
 * Protocol: MCP streamable HTTP, stateless flavour — `initialize` issues a
 * session id header but requests are not required to present a live
 * session; `GET` opens the server→client SSE stream (kept alive with
 * comments; this server pushes no unsolicited notifications yet).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getBotMcpPortFile, logger } from "@musepi/pi-utils";
import { listBots, readBotMcpToken } from "../bots/store";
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

const MCP_PROTOCOL_VERSION = "2025-03-26";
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
		headers: { "content-type": "application/json", ...extraHeaders },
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
			call: args => callCustomTool(listBotsTool, args),
		},
		{
			name: messageBotTool.name,
			description: messageBotTool.description,
			inputSchema: inputSchemaOf(messageBotTool.parameters),
			call: args => callCustomTool(messageBotTool, args),
		},
		{
			name: delegateBotTool.name,
			description: delegateBotTool.description.trim(),
			inputSchema: inputSchemaOf(delegateBotTool.parameters),
			call: args => callCustomTool(delegateBotTool, args),
		},
		{
			name: checkWorkTool.name,
			description: checkWorkTool.description.trim(),
			inputSchema: inputSchemaOf(checkWorkTool.parameters),
			call: args => callCustomTool(checkWorkTool, args),
		},
		{
			name: postToGroupTool.name,
			description: postToGroupTool.description.trim(),
			inputSchema: inputSchemaOf(postToGroupTool.parameters),
			call: args => callCustomTool(postToGroupTool, args),
		},
		{
			name: "schedule_task",
			description:
				"Create or list scheduled tasks for this bot (create/list only over MCP; toggle/runNow stay in-session).",
			inputSchema: inputSchemaOf(scheduleTaskTool.parameters),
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
	const fetchHandler = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
		const auth = request.headers.get("authorization") ?? "";
		const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
		const botId = botIdForMcpToken(token, deps.agentDir());
		if (!botId)
			return jsonResponse(rpcError(null, -32001, "Unauthorized: a valid per-bot bearer token is required"), 401);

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
		if (message.jsonrpc !== "2.0" || !method) return jsonResponse(rpcError(id, -32600, "Invalid Request"), 400);
		// Notifications carry no id and never get a response body.
		if (message.id === undefined) return new Response(null, { status: 202 });

		try {
			switch (method) {
				case "initialize": {
					const sessionId = randomBytes(16).toString("hex");
					return jsonResponse(
						rpcResult(id, {
							protocolVersion: MCP_PROTOCOL_VERSION,
							capabilities: { tools: {} },
							serverInfo: SERVER_INFO,
						}),
						200,
						{ "mcp-session-id": sessionId },
					);
				}
				case "ping":
					return jsonResponse(rpcResult(id, {}));
				case "tools/list": {
					const tools = buildTools(botId, deps).map(tool => ({
						name: tool.name,
						description: tool.description,
						inputSchema: tool.inputSchema,
					}));
					return jsonResponse(rpcResult(id, { tools }));
				}
				case "tools/call": {
					const name = typeof params.name === "string" ? params.name : "";
					const args = (params.arguments ?? {}) as Record<string, unknown>;
					const tool = buildTools(botId, deps).find(candidate => candidate.name === name);
					if (!tool) return jsonResponse(rpcError(id, -32602, `Unknown tool: ${name || "(missing)"}`));
					const outcome = await tool.call(args);
					return jsonResponse(
						rpcResult(id, {
							content: [{ type: "text", text: outcome.text }],
							...(outcome.isError ? { isError: true } : {}),
						}),
					);
				}
				default:
					return jsonResponse(rpcError(id, -32601, `Method not found: ${method}`));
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

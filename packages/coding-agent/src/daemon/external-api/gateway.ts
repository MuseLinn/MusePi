/**
 * Unified external API gateway (Rakazo + ds-bot architecture).
 *
 * One daemon-owned `Bun.serve` listener (default OFF, `127.0.0.1:17830`)
 * sharing a single Bearer auth, scope matrix, privacy filter, rate limiter,
 * metadata-only audit log, and persistent Run ledger across:
 * - REST + SSE (`/v1/health`, `/v1/openapi.json`, `/v1/capabilities`,
 *   `/v1/bots`, `/v1/groups`, `/v1/runs*`)
 * - OpenAI-compatible chat (`/compat/openai/v1/models`,
 *   `/compat/openai/v1/chat/completions`)
 * - Dual-stack MCP Streamable HTTP (`/mcp`, `2026-07-28` + `2024-11-05`–`2025-11-25`)
 */

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { getExternalApiDiscoveryFile, getExternalApiPortFile, logger } from "@musepi/pi-utils";
import {
	EXTERNAL_API_SCOPES,
	type ExternalApiConfig,
	type ExternalApiRunRecord,
	type ExternalApiScope,
	type ExternalApiStatus,
	type ExternalApiTokenMeta,
} from "@musepi/pi-wire";
import { type BotIdentity, listBots } from "../../bots/store";
import {
	isSupportedMCPProtocolVersion,
	MCP_MODERN_PROTOCOL_VERSION,
	MCP_SUPPORTED_PROTOCOL_VERSIONS,
	type MCPToolAnnotations,
	negotiateMCPProtocolVersion,
} from "../../mcp/types";
import type { BotTeamGroup, BotTeamHandle } from "../../tools/bot-team";
import type { MessageBotHandle } from "../../tools/message-bot";
import { buildExternalApiOpenApi } from "./openapi";
import {
	appendExternalApiAudit,
	authenticateExternalApiToken,
	canTokenAccessBot,
	canTokenAccessGroup,
	computeRequestDigest,
	ExternalApiRunStore,
	hasTokenScope,
	isLoopbackHost,
	listExternalApiTokens,
	readExternalApiConfig,
	removeExternalApiDiscoveryIfOwned,
	writeExternalApiDiscovery,
} from "./store";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SERVER_INFO = { name: "musepi-external-api", version: "1.0.0" } as const;

export interface ExternalApiGatewayHandles {
	team: BotTeamHandle;
	message: MessageBotHandle;
}

export interface ExternalApiGatewayDeps {
	agentDir(): string;
	handlesFor(senderBotId: string): ExternalApiGatewayHandles;
	cancelWork?(workId: string): Promise<{ ok: boolean; error?: string }>;
	portFile?: string;
	discoveryFile?: string;
}

export interface ExternalApiGatewayController {
	status(): ExternalApiStatus;
	runs(): ExternalApiRunStore;
	reconfigure(next: ExternalApiConfig): Promise<ExternalApiStatus>;
	close(): Promise<void>;
}

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
	return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
	return { jsonrpc: "2.0", id, error: { code, message } };
}

function jsonRes(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
	});
}

function openAiError(status: number, message: string, type = "invalid_request_error"): Response {
	return jsonRes({ error: { message, type, code: status } }, status);
}

function formatHostForUrl(host: string): string {
	const clean = host.trim();
	if (clean === "0.0.0.0") return "127.0.0.1";
	if (clean === "::" || clean === "[::]") return "[::1]";
	return clean.includes(":") && !clean.startsWith("[") ? `[${clean}]` : clean;
}

function isAllowedLoopbackHostHeader(hostHeader: string | null, boundPort: number): boolean {
	if (!hostHeader) return false;
	const lower = hostHeader.toLowerCase();
	return lower === `127.0.0.1:${boundPort}` || lower === `localhost:${boundPort}` || lower === `[::1]:${boundPort}`;
}

function hasForbiddenQueryToken(url: URL): boolean {
	return url.searchParams.has("token") || url.searchParams.has("api_key") || url.searchParams.has("access_token");
}

async function readBoundedText(request: Request, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
	const lenHeader = request.headers.get("content-length");
	if (lenHeader) {
		const declared = Number(lenHeader);
		if (Number.isFinite(declared) && declared > maxBytes) return null;
	}
	if (!request.body) return "";
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) {
				total += value.byteLength;
				if (total > maxBytes) {
					void reader.cancel();
					return null;
				}
				chunks.push(value);
			}
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(combined);
}

class SlidingRateLimiter {
	readonly #hits = new Map<string, number[]>();

	allow(
		tokenId: string,
		limitPerMin: number | undefined,
		now: number = Date.now(),
	): { ok: boolean; retryAfterSec: number } {
		if (!limitPerMin || limitPerMin <= 0) return { ok: true, retryAfterSec: 0 };
		const windowStart = now - 60_000;
		const existing = (this.#hits.get(tokenId) ?? []).filter(ts => ts > windowStart);
		if (existing.length >= limitPerMin) {
			this.#hits.set(tokenId, existing);
			const retryAfterSec = Math.max(1, Math.ceil((existing[0]! + 60_000 - now) / 1000));
			return { ok: false, retryAfterSec };
		}
		existing.push(now);
		this.#hits.set(tokenId, existing);
		return { ok: true, retryAfterSec: 0 };
	}
}

interface McpToolEntry {
	name: string;
	scope: ExternalApiScope;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations: MCPToolAnnotations;
	execute(
		args: Record<string, unknown>,
	): Promise<{ text: string; isError: boolean; targetId?: string; targetName?: string }>;
}

function extractLatestUserText(messages: unknown): string {
	if (!Array.isArray(messages)) return "";
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i] as { role?: unknown; content?: unknown } | null;
		if (msg?.role !== "user") continue;
		if (typeof msg.content === "string") return msg.content.trim();
		if (Array.isArray(msg.content)) {
			const parts: string[] = [];
			for (const block of msg.content) {
				if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
					const text = (block as { text?: unknown }).text;
					if (typeof text === "string") parts.push(text);
				}
			}
			const joined = parts.join("\n").trim();
			if (joined) return joined;
		}
	}
	return "";
}

function formatRunEventSse(run: ExternalApiRunRecord, event = "run"): string {
	return `event: ${event}\ndata: ${JSON.stringify(run)}\n\n`;
}

function buildStatus(
	agentDir: string,
	config: ExternalApiConfig,
	server: Bun.Server<undefined> | null,
	error: string | undefined,
): ExternalApiStatus {
	const boundPort = server?.port ?? null;
	const running = server !== null && boundPort !== null;
	const urlHost = formatHostForUrl(config.host);
	const baseUrl = running ? `http://${urlHost}:${boundPort}` : null;
	return {
		enabled: config.enabled,
		running,
		host: config.host,
		port: config.port,
		boundPort,
		openaiCompat: config.openaiCompat,
		baseUrl,
		mcpUrl: baseUrl ? `${baseUrl}/mcp` : null,
		openaiUrl: baseUrl && config.openaiCompat ? `${baseUrl}/compat/openai/v1` : null,
		openapiUrl: baseUrl ? `${baseUrl}/v1/openapi.json` : null,
		lanExposed: !isLoopbackHost(config.host),
		...(error ? { error } : {}),
		tokens: listExternalApiTokens(agentDir),
	};
}

export async function startExternalApiServer(deps: ExternalApiGatewayDeps): Promise<ExternalApiGatewayController> {
	const portFile = deps.portFile ?? getExternalApiPortFile();
	const discoveryFile = deps.discoveryFile ?? getExternalApiDiscoveryFile();
	const instanceId = randomUUID();
	const rateLimiter = new SlidingRateLimiter();
	const runStore = new ExternalApiRunStore(deps.agentDir());
	runStore.settleStaleOnBoot();

	let currentConfig = readExternalApiConfig(deps.agentDir());
	let activeServer: Bun.Server<undefined> | null = null;
	let activeBoundPort = 0;
	let bindError: string | undefined;

	const getBots = (): { list: BotIdentity[]; byId: Map<string, BotIdentity> } => {
		const list = listBots(deps.agentDir());
		return { list, byId: new Map(list.map(bot => [bot.id, bot])) };
	};

	const pickSenderBotId = (preferredBotId?: string): string => {
		if (preferredBotId) return preferredBotId;
		const { list } = getBots();
		return list.find(b => b.main)?.id ?? list[0]?.id ?? "";
	};

	const authorizedBotsFor = (meta: ExternalApiTokenMeta): BotIdentity[] => {
		return getBots().list.filter(bot => canTokenAccessBot(meta, bot));
	};

	const resolveAuthorizedBot = (meta: ExternalApiTokenMeta, target: string): BotIdentity | null => {
		const trimmed = target.trim();
		const clean = trimmed.startsWith("musepi/") ? trimmed.slice("musepi/".length) : trimmed;
		if (!clean) return null;
		const allowed = authorizedBotsFor(meta);
		const byId = allowed.find(b => b.id === clean);
		if (byId) return byId;
		const byName = allowed.filter(b => b.name === clean);
		return byName.length === 1 ? byName[0]! : null;
	};

	const authorizedGroupsFor = (meta: ExternalApiTokenMeta): BotTeamGroup[] => {
		const { byId } = getBots();
		const sender = pickSenderBotId();
		if (!sender) return [];
		const handles = deps.handlesFor(sender);
		const groups = handles.team.roster().groups;
		return groups.filter(group => canTokenAccessGroup(meta, group, byId));
	};

	const resolveAuthorizedGroup = (meta: ExternalApiTokenMeta, target: string): BotTeamGroup | null => {
		const clean = target.trim();
		if (!clean) return null;
		const allowed = authorizedGroupsFor(meta);
		const byId = allowed.find(g => g.id === clean);
		if (byId) return byId;
		const byName = allowed.filter(g => g.name === clean);
		return byName.length === 1 ? byName[0]! : null;
	};

	const waitForRun = async (
		runId: string,
		waitSeconds: number,
		signal?: AbortSignal,
	): Promise<ExternalApiRunRecord> => {
		const current = runStore.get(runId);
		if (!current || current.status === "completed" || current.status === "failed" || current.status === "stopped") {
			return current!;
		}
		const waitMs = Math.max(0, Math.min(300, waitSeconds)) * 1000;
		if (waitMs <= 0) return current;
		return new Promise(resolve => {
			let settled = false;
			const finish = (rec: ExternalApiRunRecord) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				unsubscribe();
				signal?.removeEventListener("abort", onAbort);
				resolve(rec);
			};
			const unsubscribe = runStore.subscribe(runId, rec => {
				if (
					rec.status === "completed" ||
					rec.status === "failed" ||
					rec.status === "stopped" ||
					rec.status === "waiting_human"
				) {
					finish(rec);
				}
			});
			const timer = setTimeout(() => finish(runStore.get(runId) ?? current), waitMs);
			const onAbort = () => finish(runStore.get(runId) ?? current);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	};

	const executeRun = async (
		meta: ExternalApiTokenMeta,
		input: {
			targetKind: "bot" | "group" | "delegate";
			target: string;
			text: string;
			mode?: "chat" | "task";
			idempotencyKey?: string;
		},
	): Promise<{ run: ExternalApiRunRecord; replayed?: boolean } | { status: number; error: string }> => {
		const text = input.text.trim();
		if (!text) return { status: 400, error: "text is required" };
		const digest = computeRequestDigest({
			targetKind: input.targetKind,
			target: input.target,
			text,
			mode: input.mode ?? "chat",
		});
		if (input.idempotencyKey) {
			const existing = runStore.findByIdempotencyKey(meta.id, input.idempotencyKey);
			if (existing) {
				if (existing.requestDigest && existing.requestDigest !== digest) {
					return { status: 409, error: "Idempotency-Key already used with a different request payload" };
				}
				return { run: existing, replayed: true };
			}
		}
		if (meta.maxConcurrentRuns && runStore.activeCount(meta.id) >= meta.maxConcurrentRuns) {
			return { status: 429, error: "Token maxConcurrentRuns limit reached" };
		}

		if (input.targetKind === "group") {
			const group = resolveAuthorizedGroup(meta, input.target);
			if (!group) return { status: 404, error: `Group not found or not authorized: ${input.target}` };
			const senderId = pickSenderBotId();
			if (!senderId) return { status: 400, error: "No sender bot available" };
			const run = runStore.create({
				status: "running",
				kind: "group",
				targetId: group.id,
				targetName: group.name,
				input: text,
				tokenId: meta.id,
				...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey, requestDigest: digest } : {}),
			});
			void (async () => {
				try {
					const handles = deps.handlesFor(senderId);
					const res = await handles.team.postToGroup({ groupId: group.id, fromBotId: senderId, text });
					const output = res.spoke.map(s => `[${s.botId}] ${s.text}`).join("\n\n");
					if (res.failed.length > 0 && res.spoke.length === 0) {
						runStore.update(run.id, {
							status: "failed",
							error: res.failed.map(f => `${f.botId}: ${f.reason}`).join("; "),
						});
					} else {
						runStore.update(run.id, { status: "completed", output: output || res.skipped || "" });
					}
				} catch (error) {
					runStore.update(run.id, {
						status: "failed",
						error: error instanceof Error ? error.message : String(error),
					});
				}
			})();
			return { run };
		}

		const bot = resolveAuthorizedBot(meta, input.target);
		if (!bot) return { status: 404, error: `Bot not found or not authorized: ${input.target}` };

		if (input.targetKind === "delegate" || input.mode === "task") {
			const senderId = pickSenderBotId(bot.id);
			const handles = deps.handlesFor(senderId);
			const delegated = handles.team.delegateBot({ fromBotId: senderId, toBotId: bot.id, task: text });
			if ("error" in delegated) return { status: 400, error: delegated.error };
			const run = runStore.create({
				status: "running",
				kind: "delegation",
				targetId: bot.id,
				targetName: bot.name,
				input: text,
				workId: delegated.workId,
				tokenId: meta.id,
				...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey, requestDigest: digest } : {}),
			});
			return { run };
		}

		const run = runStore.create({
			status: "running",
			kind: "bot",
			targetId: bot.id,
			targetName: bot.name,
			input: text,
			tokenId: meta.id,
			...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey, requestDigest: digest } : {}),
		});
		void (async () => {
			try {
				const handles = deps.handlesFor(pickSenderBotId(bot.id));
				const res = await handles.message.send({
					botId: bot.id,
					mode: "ask",
					message: text,
					context: `via API · ${meta.name}`,
					requestIdentity: `api-${run.id}`,
				});
				runStore.update(run.id, { status: "completed", output: res.reply ?? "" });
			} catch (error) {
				runStore.update(run.id, {
					status: "failed",
					error: error instanceof Error ? error.message : String(error),
				});
			}
		})();
		return { run };
	};

	const buildMcpTools = (meta: ExternalApiTokenMeta): McpToolEntry[] => {
		const tools: McpToolEntry[] = [
			{
				name: "musepi_list_bots",
				scope: "read",
				description: "List MusePi bots authorized for this API token.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
				execute: async () => ({
					text: JSON.stringify({
						bots: authorizedBotsFor(meta).map(b => ({
							id: b.id,
							name: b.name,
							title: b.title,
							description: b.description,
							main: b.main === true,
							private: b.private === true,
						})),
					}),
					isError: false,
				}),
			},
			{
				name: "musepi_list_groups",
				scope: "read",
				description: "List MusePi group chats authorized for this API token.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
				execute: async () => ({
					text: JSON.stringify({ groups: authorizedGroupsFor(meta) }),
					isError: false,
				}),
			},
			{
				name: "musepi_get_run",
				scope: "read",
				description: "Read status and output for an external API run.",
				inputSchema: {
					type: "object",
					properties: { runId: { type: "string" } },
					required: ["runId"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
				execute: async args => {
					const runId = typeof args.runId === "string" ? args.runId : "";
					const run = runStore.get(runId);
					if (!run || (run.tokenId !== meta.id && !hasTokenScope(meta, "team:manage"))) {
						return { text: JSON.stringify({ ok: false, error: `Unknown run: ${runId}` }), isError: true };
					}
					return { text: JSON.stringify(run), isError: false, targetId: run.targetId, targetName: run.targetName };
				},
			},
			{
				name: "musepi_check_work",
				scope: "read",
				description: "Inspect a tracked bot delegation work record.",
				inputSchema: {
					type: "object",
					properties: { workId: { type: "string" } },
					required: ["workId"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
				execute: async args => {
					const workId = typeof args.workId === "string" ? args.workId : "";
					const sender = pickSenderBotId();
					if (!sender)
						return { text: JSON.stringify({ ok: false, error: "No sender bot available" }), isError: true };
					const work = deps.handlesFor(sender).team.readWork(workId);
					if (!work)
						return { text: JSON.stringify({ ok: false, error: `Unknown work: ${workId}` }), isError: true };
					const target = getBots().byId.get(work.toBotId);
					if (target && !canTokenAccessBot(meta, target)) {
						return { text: JSON.stringify({ ok: false, error: "Not authorized" }), isError: true };
					}
					return { text: JSON.stringify(work), isError: false };
				},
			},
			{
				name: "musepi_send_to_bot",
				scope: "message",
				description: "Send a message to an authorized bot and optionally wait for completion.",
				inputSchema: {
					type: "object",
					properties: {
						bot: { type: "string" },
						text: { type: "string" },
						waitSeconds: { type: "number" },
						idempotencyKey: { type: "string" },
					},
					required: ["bot", "text"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: false, openWorldHint: false },
				execute: async args => {
					const started = await executeRun(meta, {
						targetKind: "bot",
						target: typeof args.bot === "string" ? args.bot : "",
						text: typeof args.text === "string" ? args.text : "",
						idempotencyKey: typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
					});
					if ("error" in started) {
						return { text: JSON.stringify({ ok: false, error: started.error }), isError: true };
					}
					const waitSeconds = typeof args.waitSeconds === "number" ? args.waitSeconds : 0;
					const settled = waitSeconds > 0 ? await waitForRun(started.run.id, waitSeconds) : started.run;
					return {
						text: JSON.stringify(settled),
						isError: settled.status === "failed",
						targetId: settled.targetId,
						targetName: settled.targetName,
					};
				},
			},
			{
				name: "musepi_send_to_group",
				scope: "message",
				description: "Post a message to an authorized group chat and track it as a run.",
				inputSchema: {
					type: "object",
					properties: {
						group: { type: "string" },
						text: { type: "string" },
						waitSeconds: { type: "number" },
						idempotencyKey: { type: "string" },
					},
					required: ["group", "text"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: false, openWorldHint: false },
				execute: async args => {
					const started = await executeRun(meta, {
						targetKind: "group",
						target: typeof args.group === "string" ? args.group : "",
						text: typeof args.text === "string" ? args.text : "",
						idempotencyKey: typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
					});
					if ("error" in started) {
						return { text: JSON.stringify({ ok: false, error: started.error }), isError: true };
					}
					const waitSeconds = typeof args.waitSeconds === "number" ? args.waitSeconds : 0;
					const settled = waitSeconds > 0 ? await waitForRun(started.run.id, waitSeconds) : started.run;
					return {
						text: JSON.stringify(settled),
						isError: settled.status === "failed",
						targetId: settled.targetId,
						targetName: settled.targetName,
					};
				},
			},
			{
				name: "musepi_delegate_bot",
				scope: "message",
				description: "Start a tracked delegation task on an authorized bot.",
				inputSchema: {
					type: "object",
					properties: {
						bot: { type: "string" },
						task: { type: "string" },
						idempotencyKey: { type: "string" },
					},
					required: ["bot", "task"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: false, openWorldHint: false },
				execute: async args => {
					const started = await executeRun(meta, {
						targetKind: "delegate",
						target: typeof args.bot === "string" ? args.bot : "",
						text: typeof args.task === "string" ? args.task : "",
						mode: "task",
						idempotencyKey: typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
					});
					if ("error" in started) {
						return { text: JSON.stringify({ ok: false, error: started.error }), isError: true };
					}
					return {
						text: JSON.stringify(started.run),
						isError: false,
						targetId: started.run.targetId,
						targetName: started.run.targetName,
					};
				},
			},
			{
				name: "musepi_cancel_run",
				scope: "message",
				description: "Cancel a running delegation or mark a run stopped.",
				inputSchema: {
					type: "object",
					properties: { runId: { type: "string" } },
					required: ["runId"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: false, openWorldHint: false },
				execute: async args => {
					const runId = typeof args.runId === "string" ? args.runId : "";
					const run = runStore.get(runId);
					if (!run || (run.tokenId !== meta.id && !hasTokenScope(meta, "team:manage"))) {
						return { text: JSON.stringify({ ok: false, error: `Unknown run: ${runId}` }), isError: true };
					}
					if (run.workId && deps.cancelWork) {
						await deps.cancelWork(run.workId).catch(() => {});
					}
					const updated = runStore.update(runId, { status: "stopped" }) ?? run;
					return {
						text: JSON.stringify(updated),
						isError: false,
						targetId: run.targetId,
						targetName: run.targetName,
					};
				},
			},
			{
				name: "musepi_bot_get",
				scope: "team:manage",
				description: "Read full identity and persona notes of an authorized bot (requires team:manage).",
				inputSchema: {
					type: "object",
					properties: { bot: { type: "string" } },
					required: ["bot"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
				execute: async args => {
					const bot = resolveAuthorizedBot(meta, typeof args.bot === "string" ? args.bot : "");
					if (!bot)
						return {
							text: JSON.stringify({ ok: false, error: "Bot not found or not authorized" }),
							isError: true,
						};
					const sender = pickSenderBotId();
					const got = deps.handlesFor(sender).team.getBot(bot.id);
					if ("error" in got) return { text: JSON.stringify({ ok: false, error: got.error }), isError: true };
					return {
						text: JSON.stringify({ ok: true, ...got }),
						isError: false,
						targetId: bot.id,
						targetName: bot.name,
					};
				},
			},
		];
		return tools.filter(tool => hasTokenScope(meta, tool.scope));
	};

	const fetchHandler = async (request: Request): Promise<Response> => {
		const startedAt = Date.now();
		const url = new URL(request.url);
		const method = request.method.toUpperCase();
		const path = url.pathname;
		let tokenMeta: ExternalApiTokenMeta | null = null;
		let auditTargetId: string | undefined;
		let auditTargetName: string | undefined;
		let response: Response;

		try {
			// Guard against cross-origin browser requests and loopback DNS rebinding.
			if (request.headers.get("origin") !== null) {
				response = jsonRes({ error: "Forbidden: browser Origin headers are not permitted" }, 403);
				return response;
			}
			if (
				isLoopbackHost(currentConfig.host) &&
				activeBoundPort > 0 &&
				!isAllowedLoopbackHostHeader(request.headers.get("host"), activeBoundPort)
			) {
				response = jsonRes({ error: "Forbidden: invalid Host header" }, 403);
				return response;
			}

			// Public health probe & OpenAPI spec (no secret info).
			if (method === "GET" && path === "/v1/health") {
				response = jsonRes({ ok: true, service: "musepi" });
				return response;
			}
			if (method === "GET" && path === "/v1/openapi.json") {
				const base = `http://${formatHostForUrl(currentConfig.host)}:${activeBoundPort || currentConfig.port}`;
				response = jsonRes(buildExternalApiOpenApi(base));
				return response;
			}

			// Bearer header only: query-string credentials are always refused.
			if (hasForbiddenQueryToken(url)) {
				response = jsonRes({ error: "Unauthorized: pass tokens via Authorization: Bearer header only" }, 401);
				return response;
			}
			const auth = request.headers.get("authorization") ?? "";
			const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
			tokenMeta = authenticateExternalApiToken(bearer, deps.agentDir());
			if (!tokenMeta) {
				response = jsonRes({ error: "Unauthorized: valid external API bearer token required" }, 401, {
					"www-authenticate": 'Bearer realm="musepi"',
				});
				return response;
			}

			const rate = rateLimiter.allow(tokenMeta.id, tokenMeta.rateLimitPerMin);
			if (!rate.ok) {
				response = jsonRes({ error: "Rate limit exceeded" }, 429, { "retry-after": String(rate.retryAfterSec) });
				return response;
			}

			// Capabilities manifest.
			if (method === "GET" && path === "/v1/capabilities") {
				response = jsonRes({
					service: "musepi",
					scopes: EXTERNAL_API_SCOPES,
					grantedScopes: tokenMeta.scopes,
					protocols: {
						rest: true,
						sse: true,
						mcp: { versions: MCP_SUPPORTED_PROTOCOL_VERSIONS, path: "/mcp" },
						openaiCompat: currentConfig.openaiCompat ? "/compat/openai/v1" : null,
						openapi: "/v1/openapi.json",
					},
				});
				return response;
			}

			// REST read routes.
			if (method === "GET" && path === "/v1/bots") {
				if (!hasTokenScope(tokenMeta, "read")) {
					response = jsonRes({ error: "Forbidden: missing scope read" }, 403);
					return response;
				}
				response = jsonRes({
					bots: authorizedBotsFor(tokenMeta).map(b => ({
						id: b.id,
						name: b.name,
						title: b.title,
						description: b.description,
						main: b.main === true,
						private: b.private === true,
					})),
				});
				return response;
			}
			if (method === "GET" && path === "/v1/groups") {
				if (!hasTokenScope(tokenMeta, "read")) {
					response = jsonRes({ error: "Forbidden: missing scope read" }, 403);
					return response;
				}
				response = jsonRes({ groups: authorizedGroupsFor(tokenMeta) });
				return response;
			}
			if (method === "GET" && path === "/v1/runs") {
				if (!hasTokenScope(tokenMeta, "read")) {
					response = jsonRes({ error: "Forbidden: missing scope read" }, 403);
					return response;
				}
				const limit = Number(url.searchParams.get("limit") ?? 50);
				response = jsonRes({
					runs: runStore.list({
						tokenId: hasTokenScope(tokenMeta, "team:manage") ? undefined : tokenMeta.id,
						limit: Number.isFinite(limit) ? limit : 50,
					}),
				});
				return response;
			}

			const runEventsMatch = /^\/v1\/runs\/([^/]+)\/events$/.exec(path);
			if (method === "GET" && runEventsMatch) {
				if (!hasTokenScope(tokenMeta, "read")) {
					response = jsonRes({ error: "Forbidden: missing scope read" }, 403);
					return response;
				}
				const run = runStore.get(decodeURIComponent(runEventsMatch[1]!));
				if (!run || (run.tokenId !== tokenMeta.id && !hasTokenScope(tokenMeta, "team:manage"))) {
					response = jsonRes({ error: "Run not found" }, 404);
					return response;
				}
				auditTargetId = run.targetId;
				auditTargetName = run.targetName;
				const encoder = new TextEncoder();
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						let closed = false;
						const safeClose = () => {
							if (closed) return;
							closed = true;
							clearInterval(keepalive);
							unsubscribe();
							try {
								controller.close();
							} catch {
								// Closed by peer.
							}
						};
						const emit = (rec: ExternalApiRunRecord) => {
							if (closed) return;
							try {
								controller.enqueue(encoder.encode(formatRunEventSse(rec)));
								if (rec.status === "completed" || rec.status === "failed" || rec.status === "stopped") {
									controller.enqueue(encoder.encode("event: done\ndata: {}\n\n"));
									safeClose();
								}
							} catch {
								safeClose();
							}
						};
						const unsubscribe = runStore.subscribe(run.id, emit);
						const keepalive = setInterval(() => {
							if (closed) return;
							try {
								controller.enqueue(encoder.encode(": keepalive\n\n"));
							} catch {
								safeClose();
							}
						}, 15_000);
						request.signal.addEventListener("abort", safeClose, { once: true });
						emit(run);
					},
				});
				response = new Response(stream, {
					status: 200,
					headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
				});
				return response;
			}

			const runCancelMatch = /^\/v1\/runs\/([^/]+)\/cancel$/.exec(path);
			if (method === "POST" && runCancelMatch) {
				if (!hasTokenScope(tokenMeta, "message")) {
					response = jsonRes({ error: "Forbidden: missing scope message" }, 403);
					return response;
				}
				const run = runStore.get(decodeURIComponent(runCancelMatch[1]!));
				if (!run || (run.tokenId !== tokenMeta.id && !hasTokenScope(tokenMeta, "team:manage"))) {
					response = jsonRes({ error: "Run not found" }, 404);
					return response;
				}
				auditTargetId = run.targetId;
				auditTargetName = run.targetName;
				if (run.workId && deps.cancelWork) {
					await deps.cancelWork(run.workId).catch(() => {});
				}
				const updated = runStore.update(run.id, { status: "stopped" }) ?? run;
				response = jsonRes(updated);
				return response;
			}

			const runGetMatch = /^\/v1\/runs\/([^/]+)$/.exec(path);
			if (method === "GET" && runGetMatch) {
				if (!hasTokenScope(tokenMeta, "read")) {
					response = jsonRes({ error: "Forbidden: missing scope read" }, 403);
					return response;
				}
				const run = runStore.get(decodeURIComponent(runGetMatch[1]!));
				if (!run || (run.tokenId !== tokenMeta.id && !hasTokenScope(tokenMeta, "team:manage"))) {
					response = jsonRes({ error: "Run not found" }, 404);
					return response;
				}
				auditTargetId = run.targetId;
				auditTargetName = run.targetName;
				response = jsonRes(run);
				return response;
			}

			if (method === "POST" && path === "/v1/runs") {
				if (!hasTokenScope(tokenMeta, "message")) {
					response = jsonRes({ error: "Forbidden: missing scope message" }, 403);
					return response;
				}
				const raw = await readBoundedText(request);
				if (raw === null) {
					response = jsonRes({ error: "Payload too large" }, 413);
					return response;
				}
				let body: Record<string, unknown>;
				try {
					body = JSON.parse(raw) as Record<string, unknown>;
				} catch {
					response = jsonRes({ error: "Invalid JSON body" }, 400);
					return response;
				}
				const targetKind = body.targetKind === "group" || body.targetKind === "delegate" ? body.targetKind : "bot";
				const target =
					typeof body.target === "string"
						? body.target
						: typeof body.bot === "string"
							? body.bot
							: typeof body.group === "string"
								? body.group
								: "";
				const text = typeof body.text === "string" ? body.text : "";
				const idempotencyKey =
					request.headers.get("idempotency-key")?.trim() ||
					(typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : undefined);
				const waitSeconds = typeof body.waitSeconds === "number" ? body.waitSeconds : 0;
				const started = await executeRun(tokenMeta, {
					targetKind,
					target,
					text,
					mode: body.mode === "task" ? "task" : "chat",
					idempotencyKey,
				});
				if ("error" in started) {
					response = jsonRes(
						{ error: started.error },
						started.status,
						started.status === 429 ? { "retry-after": "5" } : {},
					);
					return response;
				}
				auditTargetId = started.run.targetId;
				auditTargetName = started.run.targetName;
				if (body.stream === true || request.headers.get("accept")?.includes("text/event-stream")) {
					const encoder = new TextEncoder();
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							let closed = false;
							const safeClose = () => {
								if (closed) return;
								closed = true;
								unsubscribe();
								try {
									controller.close();
								} catch {
									// Closed by peer.
								}
							};
							const emit = (rec: ExternalApiRunRecord) => {
								if (closed) return;
								try {
									controller.enqueue(encoder.encode(formatRunEventSse(rec)));
									if (rec.status === "completed" || rec.status === "failed" || rec.status === "stopped") {
										controller.enqueue(encoder.encode("event: done\ndata: {}\n\n"));
										safeClose();
									}
								} catch {
									safeClose();
								}
							};
							const unsubscribe = runStore.subscribe(started.run.id, emit);
							request.signal.addEventListener("abort", safeClose, { once: true });
							emit(started.run);
						},
					});
					response = new Response(stream, {
						status: 200,
						headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
					});
					return response;
				}
				if (waitSeconds > 0) {
					const settled = await waitForRun(started.run.id, waitSeconds, request.signal);
					response = jsonRes(settled, settled.status === "completed" ? 200 : 202, {
						"x-musepi-run-id": settled.id,
						"x-musepi-status": settled.status,
					});
					return response;
				}
				response = jsonRes(started.run, started.replayed ? 200 : 202, {
					"x-musepi-run-id": started.run.id,
					"x-musepi-status": started.run.status,
				});
				return response;
			}

			// OpenAI-compatible routes.
			if (path.startsWith("/compat/openai/v1/")) {
				if (!currentConfig.openaiCompat) {
					response = openAiError(404, "OpenAI compatibility layer is disabled", "not_found_error");
					return response;
				}
				if (method === "GET" && path === "/compat/openai/v1/models") {
					if (!hasTokenScope(tokenMeta, "read")) {
						response = openAiError(403, "Missing scope: read", "permission_error");
						return response;
					}
					response = jsonRes({
						object: "list",
						data: authorizedBotsFor(tokenMeta).map(bot => ({
							id: `musepi/${bot.id}`,
							object: "model",
							created: 0,
							owned_by: "musepi",
							name: bot.name,
						})),
					});
					return response;
				}
				if (method === "POST" && path === "/compat/openai/v1/chat/completions") {
					if (!hasTokenScope(tokenMeta, "message")) {
						response = openAiError(403, "Missing scope: message", "permission_error");
						return response;
					}
					const raw = await readBoundedText(request);
					if (raw === null) {
						response = openAiError(413, "Payload too large");
						return response;
					}
					let body: Record<string, unknown>;
					try {
						body = JSON.parse(raw) as Record<string, unknown>;
					} catch {
						response = openAiError(400, "Invalid JSON body");
						return response;
					}
					const model = typeof body.model === "string" ? body.model : "";
					const text = extractLatestUserText(body.messages);
					if (!text) {
						response = openAiError(400, "messages must include a non-empty user message");
						return response;
					}
					const started = await executeRun(tokenMeta, {
						targetKind: "bot",
						target: model,
						text,
						idempotencyKey: request.headers.get("idempotency-key")?.trim() || undefined,
					});
					if ("error" in started) {
						response = openAiError(started.status, started.error);
						return response;
					}
					auditTargetId = started.run.targetId;
					auditTargetName = started.run.targetName;
					const created = Math.floor(Date.now() / 1000);
					const modelLabel = `musepi/${started.run.targetId}`;
					if (body.stream === true) {
						const encoder = new TextEncoder();
						const stream = new ReadableStream<Uint8Array>({
							start(controller) {
								void (async () => {
									try {
										const settled = await waitForRun(started.run.id, 300, request.signal);
										const content = settled.output ?? settled.error ?? "";
										controller.enqueue(
											encoder.encode(
												`data: ${JSON.stringify({
													id: `chatcmpl-${settled.id}`,
													object: "chat.completion.chunk",
													created,
													model: modelLabel,
													choices: [
														{ index: 0, delta: { role: "assistant", content }, finish_reason: null },
													],
												})}\n\n`,
											),
										);
										controller.enqueue(
											encoder.encode(
												`data: ${JSON.stringify({
													id: `chatcmpl-${settled.id}`,
													object: "chat.completion.chunk",
													created,
													model: modelLabel,
													choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
												})}\n\n`,
											),
										);
										controller.enqueue(encoder.encode("data: [DONE]\n\n"));
									} finally {
										try {
											controller.close();
										} catch {
											// Closed by peer.
										}
									}
								})();
							},
						});
						response = new Response(stream, {
							status: 200,
							headers: {
								"content-type": "text/event-stream; charset=utf-8",
								"cache-control": "no-store",
								"x-musepi-run-id": started.run.id,
								"x-musepi-status": started.run.status,
							},
						});
						return response;
					}
					const settled = await waitForRun(started.run.id, 300, request.signal);
					if (settled.status === "failed") {
						response = openAiError(502, settled.error || "Bot execution failed", "server_error");
						return response;
					}
					response = jsonRes(
						{
							id: `chatcmpl-${settled.id}`,
							object: "chat.completion",
							created,
							model: modelLabel,
							choices: [
								{
									index: 0,
									message: { role: "assistant", content: settled.output ?? "" },
									finish_reason: "stop",
								},
							],
							usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
						},
						200,
						{ "x-musepi-run-id": settled.id, "x-musepi-status": settled.status },
					);
					return response;
				}
				response = openAiError(404, "Endpoint not found", "not_found_error");
				return response;
			}

			// Dual-stack MCP Streamable HTTP endpoint (/mcp).
			if (path === "/mcp") {
				const protocolHeader = request.headers.get("mcp-protocol-version");
				if (protocolHeader !== null && !isSupportedMCPProtocolVersion(protocolHeader)) {
					response = jsonRes(rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${protocolHeader}`), 400);
					return response;
				}
				if (method === "GET") {
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new TextEncoder().encode(": musepi-external-mcp\n\n"));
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
									// Closed by peer.
								}
							});
						},
					});
					response = new Response(stream, {
						headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
					});
					return response;
				}
				if (method === "DELETE") {
					response = new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
					return response;
				}
				if (method !== "POST") {
					response = new Response(null, { status: 405 });
					return response;
				}
				const raw = await readBoundedText(request);
				if (raw === null) {
					response = jsonRes(rpcError(null, -32600, "Payload too large"), 413);
					return response;
				}
				let message: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
				try {
					message = JSON.parse(raw) as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
				} catch {
					response = jsonRes(rpcError(null, -32700, "Parse error"), 400);
					return response;
				}
				const id = (
					typeof message.id === "string" || typeof message.id === "number" ? message.id : null
				) as JsonRpcId;
				const rpcMethod = typeof message.method === "string" ? message.method : "";
				const params = (message.params ?? {}) as Record<string, unknown>;
				const meta =
					params._meta !== null && typeof params._meta === "object"
						? (params._meta as Record<string, unknown>)
						: undefined;
				const metaVersion =
					typeof meta?.["io.modelcontextprotocol/protocolVersion"] === "string"
						? (meta["io.modelcontextprotocol/protocolVersion"] as string)
						: undefined;
				const isModern =
					protocolHeader === MCP_MODERN_PROTOCOL_VERSION || metaVersion === MCP_MODERN_PROTOCOL_VERSION;
				const extraHeaders: Record<string, string> = isModern
					? { "mcp-protocol-version": MCP_MODERN_PROTOCOL_VERSION }
					: protocolHeader
						? { "mcp-protocol-version": protocolHeader }
						: {};
				if (message.jsonrpc !== "2.0" || !rpcMethod) {
					response = jsonRes(rpcError(id, -32600, "Invalid Request"), 400);
					return response;
				}
				if (message.id === undefined) {
					response = new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
					return response;
				}
				if (rpcMethod === "server/discover") {
					if (metaVersion !== MCP_MODERN_PROTOCOL_VERSION) {
						response = jsonRes(rpcError(id, -32601, "Method not found: server/discover"), 404);
						return response;
					}
					response = jsonRes(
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
					return response;
				}
				if (isModern && rpcMethod !== "initialize" && metaVersion !== MCP_MODERN_PROTOCOL_VERSION) {
					response = jsonRes(
						rpcError(
							id,
							-32602,
							`MCP ${MCP_MODERN_PROTOCOL_VERSION} requests must include params._meta["io.modelcontextprotocol/protocolVersion"]`,
						),
						400,
						extraHeaders,
					);
					return response;
				}
				switch (rpcMethod) {
					case "initialize": {
						const negotiatedVersion = negotiateMCPProtocolVersion(params.protocolVersion);
						response = jsonRes(
							rpcResult(id, {
								protocolVersion: negotiatedVersion,
								capabilities: { tools: {} },
								serverInfo: SERVER_INFO,
							}),
							200,
							{ "mcp-session-id": randomUUID(), "mcp-protocol-version": negotiatedVersion },
						);
						return response;
					}
					case "ping":
						response = jsonRes(rpcResult(id, isModern ? { resultType: "ok" } : {}), 200, extraHeaders);
						return response;
					case "tools/list": {
						const tools = buildMcpTools(tokenMeta).map(tool => ({
							name: tool.name,
							description: tool.description,
							inputSchema: tool.inputSchema,
							annotations: tool.annotations,
						}));
						response = jsonRes(
							rpcResult(id, {
								tools,
								ttlMs: 60_000,
								cacheScope: "private",
								...(isModern ? { resultType: "ok" } : {}),
							}),
							200,
							extraHeaders,
						);
						return response;
					}
					case "tools/call": {
						const name = typeof params.name === "string" ? params.name : "";
						if (
							params.arguments !== undefined &&
							(params.arguments === null ||
								typeof params.arguments !== "object" ||
								Array.isArray(params.arguments))
						) {
							response = jsonRes(
								rpcError(id, -32602, "Invalid params: arguments must be an object"),
								200,
								extraHeaders,
							);
							return response;
						}
						const tool = buildMcpTools(tokenMeta).find(candidate => candidate.name === name);
						if (!tool) {
							response = jsonRes(
								rpcError(id, -32602, `Unknown or unauthorized tool: ${name || "(missing)"}`),
								200,
								extraHeaders,
							);
							return response;
						}
						const outcome = await tool.execute((params.arguments ?? {}) as Record<string, unknown>);
						auditTargetId = outcome.targetId;
						auditTargetName = outcome.targetName;
						response = jsonRes(
							rpcResult(id, {
								content: [{ type: "text", text: outcome.text }],
								...(outcome.isError ? { isError: true } : {}),
								...(isModern ? { resultType: "ok" } : {}),
							}),
							200,
							extraHeaders,
						);
						return response;
					}
					default:
						response = jsonRes(rpcError(id, -32601, `Method not found: ${rpcMethod}`), 200, extraHeaders);
						return response;
				}
			}

			response = jsonRes({ error: "Not found" }, 404);
			return response;
		} catch (error) {
			logger.warn("external API request failed", { path, method, error: String(error) });
			response = jsonRes({ error: error instanceof Error ? error.message : String(error) }, 500);
			return response;
		} finally {
			appendExternalApiAudit(deps.agentDir(), {
				time: startedAt,
				...(tokenMeta ? { tokenId: tokenMeta.id, tokenName: tokenMeta.name } : {}),
				method,
				path,
				...(auditTargetId ? { targetId: auditTargetId } : {}),
				...(auditTargetName ? { targetName: auditTargetName } : {}),
				status: response!.status,
				durationMs: Math.max(0, Date.now() - startedAt),
			});
		}
	};

	const stopActive = async (): Promise<void> => {
		const prev = activeServer;
		activeServer = null;
		activeBoundPort = 0;
		removeExternalApiDiscoveryIfOwned(discoveryFile, process.pid, instanceId);
		if (prev) {
			await prev.stop(true);
		}
	};

	const applyConfig = async (nextConfig: ExternalApiConfig): Promise<ExternalApiStatus> => {
		currentConfig = { ...nextConfig };
		bindError = undefined;
		await stopActive();
		if (!nextConfig.enabled) {
			return buildStatus(deps.agentDir(), currentConfig, null, undefined);
		}
		try {
			const server = Bun.serve({ hostname: nextConfig.host, port: nextConfig.port, fetch: fetchHandler });
			const bound = server.port;
			if (bound === undefined) {
				await server.stop(true);
				bindError = "Failed to determine bound port";
				return buildStatus(deps.agentDir(), currentConfig, null, bindError);
			}
			activeServer = server;
			activeBoundPort = bound;
			const status = buildStatus(deps.agentDir(), currentConfig, activeServer, undefined);
			try {
				writeFileSync(portFile, String(bound), "utf8");
			} catch {
				// Best-effort port discovery write.
			}
			writeExternalApiDiscovery(discoveryFile, {
				baseUrl: status.baseUrl!,
				mcpUrl: status.mcpUrl!,
				openaiUrl: status.openaiUrl,
				openapiUrl: status.openapiUrl!,
				pid: process.pid,
				instanceId,
				startedAt: Date.now(),
			});
			return status;
		} catch (error) {
			bindError = error instanceof Error ? error.message : String(error);
			logger.warn("external API gateway failed to bind", {
				host: nextConfig.host,
				port: nextConfig.port,
				error: bindError,
			});
			return buildStatus(deps.agentDir(), currentConfig, null, bindError);
		}
	};

	await applyConfig(currentConfig);

	return {
		status: () => buildStatus(deps.agentDir(), currentConfig, activeServer, bindError),
		runs: () => runStore,
		reconfigure: async next => applyConfig(next),
		close: async () => {
			await stopActive();
		},
	};
}

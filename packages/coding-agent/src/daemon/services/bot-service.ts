/**
 * BotService — bot identity CRUD as an L2 daemon service.
 *
 * Seam:
 * - Input: `bot.list` / `bot.get` / `bot.upsert` / `bot.delete`; the bot store
 *   under `<agentDir>/bots/` (`listBots` / `readBot` / `writeBot`, plus a
 *   directory removal this service owns because the store has no `deleteBot`);
 *   the daemon session host's row list, live-streaming predicate and tear-down.
 * - Output: `BotIdentity[]` for list, `BotIdentity | null` for get, `{ ok: true }`
 *   for upsert, `{ ok: boolean }` for delete. Nothing is broadcast: the panel
 *   that owns the bot list polls it, and the lane's only cross-cutting surface
 *   (`session.list`'s `botName`) reads the store on its own TTL.
 * - Lifecycle: stateless at rest — `agentDir` is read per call so a settings
 *   change lands without a remount; `start`/`stop` are unimplemented.
 *
 * `bot.delete` removes the identity directory and the bot's own session, then
 * stops. The workspace is **left alone**: a bot may point `workspace` at a real
 * project directory, so deleting it would destroy the person's files, and a
 * default `<botWorkspaceRoot>/<id>` holds exactly the files the bot was told to
 * keep. A live session is the failure this must not orphan — it is resolved
 * through the session host's own lookup (the one owner of "which session belongs
 * to this bot", matched on the owner marking, never on a directory) and torn
 * down through the host's own `deleteSession` (journal, materialized row,
 * transcript, subagent children). That teardown already refuses a streaming
 * session, so a running turn leaves both the identity and its session intact.
 *
 * Without a host the service is identity-only and cannot see sessions; the
 * daemon always supplies one, so that mode exists for tests and for a future
 * surface that only edits `bot.json`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { type BotIdentity, botsDir, isValidBotId, listBots, readBot, writeBot } from "../../bots/store";
import type { DaemonService } from "./types";

/** The host surface delete needs; structural so the service stays unit-testable. */
export interface BotServiceDeps {
	/** The bot's own session, resolved by the host (owner marking, not cwd). */
	botSession(botId: string): string | null;
	/** Host teardown: journal, materialized row, transcript, subagent children.
	 *  Refuses a streaming session — deleting under a live turn is the host's
	 *  rule, not a second check here. */
	deleteSession(sessionId: string): Promise<void>;
}

/** No host: identity-only mode. `bot.delete` then leaves sessions untouched,
 *  which is why every daemon registration supplies {@link BotServiceDeps}. */
const IDENTITY_ONLY: BotServiceDeps = {
	botSession: () => null,
	deleteSession: async () => {},
};

/** Validate at the RPC boundary: a bad id is a request error naming the route,
 *  not a stack trace from `writeBot` or a null from `readBot`. */
function assertBotId(route: string, id: unknown): string {
	if (typeof id !== "string" || !isValidBotId(id)) {
		throw new Error(`${route}: invalid bot id "${String(id)}"`);
	}
	return id;
}

export class BotService implements DaemonService {
	readonly key = "bots";
	readonly routes = {
		"bot.list": "list",
		"bot.get": "get",
		"bot.upsert": "upsert",
		"bot.delete": "delete",
	} as const;

	readonly #agentDir: () => string;
	readonly #deps: BotServiceDeps;

	constructor(agentDir: string | (() => string) = getAgentDir, deps: BotServiceDeps = IDENTITY_ONLY) {
		this.#agentDir = typeof agentDir === "function" ? agentDir : () => agentDir;
		this.#deps = deps;
	}

	list(): BotIdentity[] {
		return listBots(this.#agentDir());
	}

	get(params: { id?: unknown } = {}): BotIdentity | null {
		return readBot(assertBotId("bot.get", params.id), this.#agentDir());
	}

	upsert(params: { id?: unknown; name?: unknown } & Record<string, unknown> = {}): { ok: true } {
		assertBotId("bot.upsert", params.id);
		if (typeof params.name !== "string" || !params.name.trim()) throw new Error("bot.upsert: name required");
		writeBot(params as BotIdentity, this.#agentDir());
		return { ok: true };
	}

	async delete(params: { id?: unknown } = {}): Promise<{ ok: boolean }> {
		const botId = assertBotId("bot.delete", params.id);
		const agentDir = this.#agentDir();
		// Nothing to delete is an answer, not an error: the panel may delete a
		// row another window already removed. Read before any teardown so an
		// unknown id never deletes a lookalike session.
		if (!readBot(botId, agentDir)) return { ok: false };
		// The host resolves the bot's session on the owner marking (never on a
		// directory, which a project session could share) and its own teardown
		// refuses a streaming turn — so an in-flight delete removes nothing.
		const sessionId = this.#deps.botSession(botId);
		if (sessionId) await this.#deps.deleteSession(sessionId);
		// `writeBot` owns the `<bots>/<id>` layout; the id is already validated.
		fs.rmSync(path.join(botsDir(agentDir), botId), { recursive: true, force: true });
		return { ok: true };
	}
}

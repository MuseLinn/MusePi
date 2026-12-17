/**
 * Pending learnings, per bot: managed-skill writes a bot session proposed
 * that have NOT landed anywhere yet, waiting for the person's approve /
 * reject on the island (DS Bot's learning-proposal shape).
 *
 * Why a queue at all: a bot's autolearn writes used to land in the GLOBAL
 * managed-skills dir beside every other bot's (and the workbench's) —
 * one bot's hard-won procedure silently became every bot's skill, with no
 * review. Now a bot session's learn/manage_skill writes park here instead;
 * approval writes the skill into the bot's OWN skills dir (its workspace's
 * project skills, discovered only in that bot's sessions), rejection drops
 * it. Workbench (coder) sessions keep writing the global managed dir
 * directly — global learning stays global, bot learning stays the bot's.
 *
 * Memory facts are NOT gated here: they already write into the bot's scoped
 * memory (`bot:<id>`) and are reviewed per fact in the memory dialog.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@musepi/pi-utils";
import { listSkillNamesInDir, sanitizeSkillName } from "../autolearn/managed-skills";
import { readBot, resolveBotWorkspace } from "./store";

export interface PendingLearning {
	id: string;
	action: "create" | "update";
	name: string;
	description: string;
	body: string;
	/** Epoch ms when the bot proposed it. */
	at: number;
}

/** Cap on one bot's pending queue; beyond it parking refuses (the bot is
 *  told to stop proposing until the person reviews). */
const MAX_PENDING_LEARNINGS = 50;

function learningsPath(botId: string, agentDir: string): string {
	return join(agentDir, "bots", botId, "learnings.json");
}

function learningFrom(value: unknown): PendingLearning | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as {
		id?: unknown;
		action?: unknown;
		name?: unknown;
		description?: unknown;
		body?: unknown;
		at?: unknown;
	};
	if (typeof row.id !== "string" || !row.id) return null;
	if (row.action !== "create" && row.action !== "update") return null;
	if (typeof row.name !== "string" || typeof row.description !== "string" || typeof row.body !== "string") return null;
	return {
		id: row.id,
		action: row.action,
		name: row.name,
		description: row.description,
		body: row.body,
		at: typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0,
	};
}

/** A bot's pending learnings, oldest first; missing/corrupt reads as none. */
export function readPendingLearnings(botId: string, agentDir: string = getAgentDir()): PendingLearning[] {
	const path = learningsPath(botId, agentDir);
	if (!existsSync(path)) return [];
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as { learnings?: unknown };
		if (!Array.isArray(parsed.learnings)) return [];
		return parsed.learnings.flatMap(entry => {
			const learning = learningFrom(entry);
			return learning ? [learning] : [];
		});
	} catch {
		return [];
	}
}

function writePendingLearnings(botId: string, learnings: readonly PendingLearning[], agentDir: string): void {
	const path = learningsPath(botId, agentDir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ learnings }, null, 2)}\n`, "utf8");
}

/**
 * Park one proposed managed-skill write for a bot. Validates the name with
 * the managed-skills grammar (the same refusal the write itself would
 * give) so the queue never holds unapprovable entries. Returns the queued
 * record, or throws with the reason the caller (the tool) reports.
 */
export function parkPendingLearning(
	botId: string,
	input: { action: "create" | "update"; name: string; description: string; body: string },
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): PendingLearning {
	const name = sanitizeSkillName(input.name);
	const current = readPendingLearnings(botId, agentDir);
	if (current.length >= MAX_PENDING_LEARNINGS) {
		throw new Error(
			`Too many pending learnings (${MAX_PENDING_LEARNINGS}); the person needs to review the queue on the island first.`,
		);
	}
	const learning: PendingLearning = {
		id: `learn-${randomBytes(3).toString("hex")}`,
		action: input.action,
		name,
		description: input.description,
		body: input.body,
		at: now,
	};
	writePendingLearnings(botId, [...current, learning], agentDir);
	return learning;
}

/** Remove one pending learning; returns it, or null when it was not queued. */
export function removePendingLearning(
	botId: string,
	learningId: string,
	agentDir: string = getAgentDir(),
): PendingLearning | null {
	const current = readPendingLearnings(botId, agentDir);
	const found = current.find(entry => entry.id === learningId) ?? null;
	if (!found) return null;
	writePendingLearnings(
		botId,
		current.filter(entry => entry.id !== learningId),
		agentDir,
	);
	return found;
}

/**
 * Where an approved learning lands: the bot workspace's own project skills
 * dir (`<workspace>/.musepi/skills`), discovered only in sessions whose
 * cwd is that workspace — i.e. this bot's. Null when the bot is gone or
 * its workspace no longer resolves.
 */
/** Approved skill names on disk in a bot's own skills dir (dirs holding a SKILL.md). */
export function listBotSkillNames(botId: string, agentDir: string = getAgentDir()): string[] {
	const rootDir = botSkillsDir(botId, agentDir);
	return rootDir ? listSkillNamesInDir(rootDir) : [];
}

export interface BotSkillsSnapshot {
	approved: string[];
	pending: Array<Pick<PendingLearning, "id" | "action" | "name" | "description">>;
}

/**
 * The shared `bot.skills` data source: approved skill names on disk plus the
 * pending queue (ids, actions, names, descriptions — the decide surface stays
 * the island / centre). The RPC and the library catalogue both call this, so
 * the two surfaces cannot drift into different reads.
 */
export function readBotSkills(botId: string, agentDir: string = getAgentDir()): BotSkillsSnapshot {
	return {
		approved: listBotSkillNames(botId, agentDir),
		pending: readPendingLearnings(botId, agentDir).map(learning => ({
			id: learning.id,
			action: learning.action,
			name: learning.name,
			description: learning.description,
		})),
	};
}

export function botSkillsDir(botId: string, agentDir: string = getAgentDir()): string | null {
	const identity = readBot(botId, agentDir);
	if (!identity) return null;
	const resolved = resolveBotWorkspace(identity, agentDir);
	if ("error" in resolved) return null;
	return join(resolved.path, CONFIG_DIR_NAME, "skills");
}

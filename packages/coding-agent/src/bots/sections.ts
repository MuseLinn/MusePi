/**
 * The lane's custom sections: named groups of bots, in panel order.
 *
 * One JSON document under the agent dir (`bot-sections.json`) holding the
 * whole arrangement — sections are a presentation fact about the fleet, not
 * an identity fact, so they deliberately do NOT live in `bot.json` (a bot
 * moving sections must not rewrite its identity, and a whole-identity
 * upsert must never silently re-home it). The document replaces wholesale
 * on save (read-modify-write by the caller, like `bot.upsert`): two windows
 * editing sections at once resolve last-write-wins, which for a list
 * organisation is the right granularity of conflict.
 *
 * Invariants enforced here, at the one write path:
 * - a bot belongs to at most one section (first section in order wins);
 * - empty sections are the caller's to keep or drop — read filters nothing,
 *   because an empty section being renamed is a real state.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@musepi/pi-utils";

export interface BotSection {
	id: string;
	name: string;
	botIds: string[];
}

export const BOT_SECTION_NAME_MAX = 40;

/** Same normalization the reference uses for a section name: one line, trimmed. */
export function normalizeBotSectionName(raw: string): string {
	return raw.trim().replace(/\s+/g, " ").slice(0, BOT_SECTION_NAME_MAX).trim();
}

/** Mint a section id from its name, avoiding ids already in use (shared by the
 *  UI's `bot.sectionsSave` and the model-side `section` tool parameter). */
export function nextBotSectionId(name: string, taken: ReadonlySet<string>): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "section";
	let id = base;
	for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
	return id;
}

export type BotSectionPlacement =
	| {
			ok: true;
			sections: BotSection[];
			sectionId: string | null;
			sectionName: string | null;
			/** True when a new section had to be created for the name. */
			created: boolean;
			/** False when the bot already was in exactly this state (no write needed). */
			changed: boolean;
	  }
	| { ok: false; error: string };

/**
 * Compute the arrangement after moving one bot into a section (or out of all
 * sections).
 *
 * `rawSection` is a section id, an existing section name (one unambiguous
 * match), or a new name — created at the end of the list, exactly like the
 * reference's `update_bot(section: ...)` and `create_bot(section: ...)`. An
 * empty string removes the bot from every section, keeping the now-empty
 * section in place (sections are the caller's to keep). A bot belongs to at most
 * one section; moving it out of its previous one is part of the same atomic
 * computation, so a failed/refused call changes nothing on disk.
 */
export function placeBotInSection(
	sections: readonly BotSection[],
	botId: string,
	rawSection: string,
): BotSectionPlacement {
	const raw = rawSection.trim();
	const normalized = normalizeBotSectionName(raw);
	if (!raw) {
		const changed = sections.some(section => section.botIds.includes(botId));
		return {
			ok: true,
			sections: sections.map(section => ({ ...section, botIds: section.botIds.filter(id => id !== botId) })),
			sectionId: null,
			sectionName: null,
			created: false,
			changed,
		};
	}
	let target = sections.find(section => section.id === raw);
	if (!target) {
		if (!normalized) return { ok: false, error: "section name must contain a visible character" };
		const matches = sections.filter(
			section => normalizeBotSectionName(section.name).toLowerCase() === normalized.toLowerCase(),
		);
		if (matches.length > 1) {
			return {
				ok: false,
				error: `several sections are named "${normalized}"; pass the section id instead`,
			};
		}
		target = matches[0];
	}
	if (target) {
		if (target.botIds.includes(botId)) {
			// Already in the target: never reorder it to the end or bump mtime.
			return {
				ok: true,
				sections: sections.map(section => ({ ...section, botIds: [...section.botIds] })),
				sectionId: target.id,
				sectionName: target.name,
				created: false,
				changed: false,
			};
		}
		const targetId = target.id;
		let changed = false;
		const next = sections.map(section => {
			const filtered = section.botIds.filter(id => id !== botId);
			if (filtered.length !== section.botIds.length) changed = true;
			const botIds = section.id === targetId ? [...filtered, botId] : filtered;
			if (section.id === targetId) changed = true;
			return { ...section, botIds };
		});
		return {
			ok: true,
			sections: next,
			sectionId: targetId,
			sectionName: target.name,
			created: false,
			changed,
		};
	}
	const created: BotSection = {
		id: nextBotSectionId(normalized, new Set(sections.map(section => section.id))),
		name: normalized,
		botIds: [botId],
	};
	return {
		ok: true,
		sections: [
			...sections.map(section => ({
				...section,
				botIds: section.botIds.filter(id => id !== botId),
			})),
			created,
		],
		sectionId: created.id,
		sectionName: created.name,
		created: true,
		changed: true,
	};
}

const SECTIONS_FILE = "bot-sections.json";

function sectionsPath(agentDir: string): string {
	return join(agentDir, SECTIONS_FILE);
}

/** Shape-check one raw entry; a malformed section never hides the rest. */
function sectionFrom(value: unknown): BotSection | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as { id?: unknown; name?: unknown; botIds?: unknown };
	if (typeof row.id !== "string" || !row.id || typeof row.name !== "string" || !row.name.trim()) return null;
	const botIds = Array.isArray(row.botIds)
		? row.botIds.filter((id): id is string => typeof id === "string" && id.length > 0)
		: [];
	return { id: row.id, name: row.name.trim(), botIds };
}

/** Every section in panel order; a missing or corrupt document reads as none. */
export function readBotSections(agentDir: string = getAgentDir()): BotSection[] {
	const path = sectionsPath(agentDir);
	if (!existsSync(path)) return [];
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as { sections?: unknown };
		if (!Array.isArray(parsed.sections)) return [];
		const seenIds = new Set<string>();
		const claimed = new Set<string>();
		const sections: BotSection[] = [];
		for (const raw of parsed.sections) {
			const section = sectionFrom(raw);
			if (!section || seenIds.has(section.id)) continue;
			seenIds.add(section.id);
			// First section wins a bot claimed twice (hand-edited file).
			section.botIds = section.botIds.filter(id => {
				if (claimed.has(id)) return false;
				claimed.add(id);
				return true;
			});
			sections.push(section);
		}
		return sections;
	} catch {
		return [];
	}
}

/**
 * Replace the whole arrangement. Normalises before writing (trimmed names,
 * first-section-wins membership, duplicate strings dropped) so what is on
 * disk is always the shape the reader returns. Returns the stored document.
 */
export function writeBotSections(sections: readonly BotSection[], agentDir: string = getAgentDir()): BotSection[] {
	const claimed = new Set<string>();
	const seenIds = new Set<string>();
	const normalized: BotSection[] = [];
	for (const raw of sections) {
		const section = sectionFrom(raw);
		if (!section || seenIds.has(section.id)) continue;
		seenIds.add(section.id);
		const botIds: string[] = [];
		for (const id of section.botIds) {
			if (claimed.has(id)) continue;
			claimed.add(id);
			botIds.push(id);
		}
		normalized.push({ ...section, botIds });
	}
	writeFileSync(sectionsPath(agentDir), `${JSON.stringify({ sections: normalized }, null, 2)}\n`, "utf8");
	return normalized;
}

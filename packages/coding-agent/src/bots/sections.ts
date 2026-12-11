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

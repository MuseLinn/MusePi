/**
 * Message reactions store (W372): the wire-side storage behind the bot
 * chat reaction strip.
 *
 * One reaction per reactor per message (the person's own pick and each
 * bot's pick coexist as separate entries): setting replaces the
 * reactor's previous emoji, clearing removes only theirs. Entries key
 * by the canonical `${sessionId}:${entryId}` the transcript already
 * uses, so a reaction survives part rollovers exactly like the legacy
 * device-local picks did. Persisted as one JSON file in the agent dir;
 * writes are whole-file (the map is small and session-host is the only
 * writer), reads are tolerant (corrupt/missing = empty).
 *
 * Validation is structural (#W373): exactly one emoji grapheme in the
 * shared wire normalizer (`normalizeReactionEmoji` in @musepi/pi-wire) —
 * skin tones / variation selectors fold away there, ZWJ sequences count
 * as one, anything else is refused. The six quick picks
 * (BOT_REACTION_EMOJI in client-core) are a UI shortcut, not a gate.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeReactionEmoji } from "@musepi/pi-wire";

/** The six quick picks (UI shortcut set; validation itself is structural). */
export const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
export type ReactionEmoji = string;

/** The canonical reaction a raw pick means, or null when it is not exactly
 *  one emoji grapheme. Delegates to the shared wire normalizer. */
export function normalizeReaction(raw: unknown): ReactionEmoji | null {
	return normalizeReactionEmoji(raw);
}

export interface ReactionEntry {
	emoji: ReactionEmoji;
	/** Reactor identity: `"user"` for the person, else the reacting bot's id. */
	by: string;
	name?: string;
	at: number;
}

export function reactionKey(sessionId: string, entryId: string): string {
	return `${sessionId}:${entryId}`;
}

export class ReactionsStore {
	readonly #file: () => string;
	#cache: Map<string, ReactionEntry[]> | null = null;

	constructor(file: () => string) {
		this.#file = file;
	}

	#load(): Map<string, ReactionEntry[]> {
		if (this.#cache) return this.#cache;
		const out = new Map<string, ReactionEntry[]>();
		try {
			const parsed = JSON.parse(fs.readFileSync(this.#file(), "utf8")) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				for (const [key, value] of Object.entries(parsed)) {
					if (!Array.isArray(value)) continue;
					const entries = value.flatMap(item => {
						if (!item || typeof item !== "object") return [];
						const record = item as Record<string, unknown>;
						const emoji = normalizeReaction(record.emoji);
						if (!emoji || typeof record.by !== "string" || !record.by) return [];
						return [
							{
								emoji,
								by: record.by,
								...(typeof record.name === "string" && record.name ? { name: record.name } : {}),
								at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
							} satisfies ReactionEntry,
						];
					});
					if (entries.length > 0) out.set(key, entries);
				}
			}
		} catch {
			// Missing/corrupt store reads as empty; next write rewrites it.
		}
		this.#cache = out;
		return out;
	}

	#save(): void {
		const file = this.#file();
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const record = Object.fromEntries(this.#cache ?? []);
		fs.writeFileSync(file, JSON.stringify(record));
	}

	/** Entries for one canonical key (copy). */
	forKey(key: string): ReactionEntry[] {
		return [...(this.#load().get(key) ?? [])];
	}

	/** All entries for one session, keyed by entry id (RPC projection). */
	forSession(sessionId: string): Record<string, ReactionEntry[]> {
		const prefix = `${sessionId}:`;
		const out: Record<string, ReactionEntry[]> = {};
		for (const [key, entries] of this.#load()) {
			if (key.startsWith(prefix)) out[key.slice(prefix.length)] = [...entries];
		}
		return out;
	}

	/**
	 * Set (`emoji`) or clear (`null`) one reactor's pick on one entry.
	 * Returns the resulting entries and whether anything changed —
	 * repeating the same state is a safe no-op (changed:false).
	 */
	set(
		key: string,
		reactor: { by: string; name?: string },
		emoji: ReactionEmoji | null,
		at: number = Date.now(),
	): { entries: ReactionEntry[]; changed: boolean } {
		const map = this.#load();
		const current = map.get(key) ?? [];
		const previous = current.find(entry => entry.by === reactor.by);
		if ((previous?.emoji ?? null) === emoji) return { entries: [...current], changed: false };
		const rest = current.filter(entry => entry.by !== reactor.by);
		const next = emoji
			? [
					...rest,
					{
						emoji,
						by: reactor.by,
						...(reactor.name ? { name: reactor.name } : {}),
						at,
					} satisfies ReactionEntry,
				]
			: rest;
		if (next.length > 0) map.set(key, next);
		else map.delete(key);
		this.#save();
		return { entries: next, changed: true };
	}

	/** Person toggle semantics: same emoji clears, a different one replaces. */
	toggleUser(
		key: string,
		emoji: ReactionEmoji,
		at: number = Date.now(),
	): { entries: ReactionEntry[]; changed: boolean } {
		const previous = (this.#load().get(key) ?? []).find(entry => entry.by === "user")?.emoji ?? null;
		return this.set(key, { by: "user" }, previous === emoji ? null : emoji, at);
	}
}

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
 * as one, anything else is refused. The quick picks
 * (BOT_REACTION_EMOJI in client-core) are a UI shortcut, not a gate.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeReactionEmoji } from "@musepi/pi-wire";

/** The quick picks (UI shortcut set; validation itself is structural). */
export const REACTION_EMOJI = ["👍", "👎", "❤️", "😂", "😮", "😢", "🙏"] as const;
type ReactionEmoji = string;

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

/** One reaction toggle's model-visible note, queued until it reaches a live
 *  session (or a persisted transcript during activation). */
export interface ReactionNote {
	id: string;
	sessionId: string;
	entryId: string;
	/** The picked emoji, or the one that was removed. */
	emoji: ReactionEmoji;
	removed: boolean;
	excerpt: string;
	content: string;
	at: number;
}

/** The message text a reaction note carries; an empty excerpt omits the quote. */
export function reactionNoteContent(own: ReactionEmoji | undefined, excerpt: string): string {
	const quote = excerpt ? ` “${excerpt}”` : "";
	return own
		? `(The user reacted ${own} to your message${quote}.)`
		: `(The user removed their reaction from your message${quote}.)`;
}

/** `details` payload shared by live appends and activation-time appends. */
export function reactionNoteDetails(note: ReactionNote): {
	entryId: string;
	emoji: ReactionEmoji;
	removed?: true;
	noteId: string;
} {
	return {
		entryId: note.entryId,
		emoji: note.emoji,
		...(note.removed ? { removed: true as const } : {}),
		noteId: note.id,
	};
}

/**
 * Durable outbox for reaction notes whose session was not live (idle-closed /
 * daemon restart / LRU-evicted) when the person toggled the reaction. Lives in
 * its own JSON file next to `reactions.json` (the reactions file is a plain
 * key→entries map and must not gain a second record shape).
 */
export class ReactionNotesStore {
	readonly #file: () => string;
	#cache: Record<string, ReactionNote[]> | null = null;

	constructor(file: () => string) {
		this.#file = file;
	}

	#load(): Record<string, ReactionNote[]> {
		if (this.#cache) return this.#cache;
		const out: Record<string, ReactionNote[]> = {};
		try {
			const parsed = JSON.parse(fs.readFileSync(this.#file(), "utf8")) as Record<string, unknown>;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				for (const [sessionId, value] of Object.entries(parsed)) {
					if (!Array.isArray(value)) continue;
					const notes = value.flatMap(item => {
						if (!item || typeof item !== "object") return [];
						const record = item as Record<string, unknown>;
						const emoji = normalizeReaction(record.emoji);
						if (
							!emoji ||
							typeof record.id !== "string" ||
							!record.id ||
							typeof record.entryId !== "string" ||
							!record.entryId
						) {
							return [];
						}
						const removed = record.removed === true;
						const excerpt = typeof record.excerpt === "string" ? record.excerpt : "";
						const content =
							typeof record.content === "string" && record.content
								? record.content
								: reactionNoteContent(removed ? undefined : emoji, excerpt);
						return [
							{
								id: record.id,
								sessionId,
								entryId: record.entryId,
								emoji,
								removed,
								excerpt,
								content,
								at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
							} satisfies ReactionNote,
						];
					});
					if (notes.length > 0) out[sessionId] = notes;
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
		const body = JSON.stringify(this.#cache ?? {});
		// Atomic replace so a crash mid-write never leaves a truncated outbox
		// (losing a note here means silently dropping a reaction later).
		const temp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(temp, body);
		try {
			fs.renameSync(temp, file);
		} catch (error) {
			try {
				fs.rmSync(temp, { force: true });
			} catch {
				// best effort cleanup
			}
			throw error;
		}
	}

	/** Pending notes for one session, oldest first (copy). */
	forSession(sessionId: string): ReactionNote[] {
		return [...(this.#load()[sessionId] ?? [])];
	}

	/** Queue one note. Writing the same id again replaces it (no duplicate). */
	append(note: ReactionNote): void {
		const map = this.#load();
		const current = map[note.sessionId] ?? [];
		const next = current.filter(existing => existing.id !== note.id);
		next.push(note);
		map[note.sessionId] = next;
		this.#save();
	}

	remove(sessionId: string, noteId: string): void {
		this.removeMany(sessionId, [noteId]);
	}

	removeMany(sessionId: string, noteIds: readonly string[]): void {
		if (noteIds.length === 0) return;
		const map = this.#load();
		const current = map[sessionId];
		if (!current || current.length === 0) return;
		const drop = new Set(noteIds);
		const next = current.filter(note => !drop.has(note.id));
		if (next.length === current.length) return;
		if (next.length > 0) map[sessionId] = next;
		else delete map[sessionId];
		this.#save();
	}
}

/** Minimal SessionManager surface needed to flush pending notes into a
 *  persisted transcript before a session is resumed. */
export interface ReactionNoteManager {
	getEntries(): readonly { type: string; customType?: string; details?: unknown }[];
	appendCustomMessageEntry(
		customType: string | undefined,
		content: string | undefined,
		display: boolean | undefined,
		details?: unknown,
		attribution?: "user" | "agent",
	): string;
}

/**
 * Append a session's pending reaction notes to its reopened transcript.
 * Idempotent: a note whose `details.noteId` already exists as a
 * `bot-reaction` custom_message entry is only cleared, never re-appended.
 */
export function appendPendingReactionNotesToManager(
	store: ReactionNotesStore,
	sessionId: string,
	manager: ReactionNoteManager,
): string[] {
	const pending = store.forSession(sessionId);
	if (pending.length === 0) return [];
	const existing = new Set<string>();
	for (const entry of manager.getEntries()) {
		if (entry.type !== "custom_message" || entry.customType !== "bot-reaction") continue;
		const noteId = (entry.details as { noteId?: unknown } | undefined)?.noteId;
		if (typeof noteId === "string" && noteId) existing.add(noteId);
	}
	const delivered: string[] = [];
	for (const note of pending) {
		if (existing.has(note.id)) {
			delivered.push(note.id);
			continue;
		}
		manager.appendCustomMessageEntry("bot-reaction", note.content, false, reactionNoteDetails(note));
		delivered.push(note.id);
	}
	store.removeMany(sessionId, delivered);
	return delivered;
}

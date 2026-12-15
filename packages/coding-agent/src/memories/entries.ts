/**
 * Listing and editing the saved facts in a memory root.
 *
 * The memory dialog needs to show one saved fact per row, and let a person point
 * at one and say "that is wrong" or "remove that". MusePi's memory is Markdown —
 * `learned.md` bullets per project, `archive.md` for the ones past the cap, and a
 * conversation's own notes — so there is no row id to hand out.
 *
 * The id is therefore derived, not stored: the file it lives in plus a digest of
 * its normalized text. That survives a list call and a reload, which is all the
 * dialog needs, and it needs no schema change to files people may have edited by
 * hand. The trade is stated plainly: editing an entry changes its id, because the
 * text is what the id is made of. The dialog reloads after every edit, so it never
 * acts on an id it computed from text that has since changed.
 *
 * Text is matched on a normalized form (trimmed, whitespace collapsed) so a line
 * someone re-wrapped by hand is still the same entry.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { MemoryEntry, MemoryEntryEdit, MemoryEntryEditResult } from "../memory-backend/types";

/** The bullets are the entries; anything else in the file is the person's prose. */
const BULLET = /^\s*-\s+/;

/** Normalized form used for identity and for matching an edit back to its line. */
function normalize(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

/** The digest half of an entry id. */
function digestOf(text: string): string {
	return crypto.createHash("sha256").update(normalize(text)).digest("hex").slice(0, 16);
}

/** `file:digest`, where the digest covers the normalized text. */
function entryId(file: string, text: string): string {
	return `${file}:${digestOf(text)}`;
}

/** Strip the bullet marker and return the fact itself. */
function factOf(line: string): string {
	return line.replace(BULLET, "").trim();
}

/**
 * The pin suffix `learned.md` already carries (#W360 item 2): tidy keeps
 * pinned rows first and never evicts them. Same grammar as the tidy's, so
 * a hand-pinned line and a dialog-pinned line are the same fact.
 */
const PIN_SUFFIX = /_\(pinned(?::\s*[^)]*)?\)_/;

/** Split a fact into its display text and pin state. The id still digests
 *  the FULL fact (suffix included), so matching an edit back to its line
 *  is unchanged by what the dialog shows. */
function pinStateOf(fact: string): { text: string; pinned: boolean } {
	if (!PIN_SUFFIX.test(fact)) return { text: fact, pinned: false };
	return { text: fact.replace(PIN_SUFFIX, "").replace(/\s+$/, ""), pinned: true };
}

async function readIfPresent(file: string): Promise<string> {
	try {
		return await fs.readFile(file, "utf8");
	} catch {
		return "";
	}
}

/**
 * Every saved fact under one memory root, newest first within each file.
 *
 * Order matters for reading: `learned.md` is written newest-first, so the list
 * shows the agent's most recent conclusions at the top.
 */
export async function listMemoryEntries(
	memoryRoot: string,
	options: { threadFile?: string; learnedScope?: MemoryEntry["scope"] } = {},
): Promise<MemoryEntry[]> {
	const entries: MemoryEntry[] = [];
	// An identity root's learned.md is the bot's (or group's) own store, not
	// the project's — label it with the owner scope the caller derived.
	const learnedScope = options.learnedScope ?? "project";
	const sources: Array<{ file: string; scope: MemoryEntry["scope"]; source: string }> = [
		{ file: path.join(memoryRoot, "learned.md"), scope: learnedScope, source: "learned.md" },
		{ file: path.join(memoryRoot, "archive.md"), scope: learnedScope, source: "archive.md" },
	];
	if (options.threadFile) {
		sources.push({ file: options.threadFile, scope: "thread", source: "thread notes" });
	}
	// Topic files share the resident scope label; their source names them.
	try {
		const names = (await fs.readdir(path.join(memoryRoot, "memory")))
			.filter(n => n.endsWith(".md") && n !== "archive.md")
			.sort();
		for (const name of names.slice(0, 64)) {
			sources.push({ file: path.join(memoryRoot, "memory", name), scope: learnedScope, source: `memory/${name}` });
		}
	} catch {
		// No topics directory yet — the common case.
	}
	for (const source of sources) {
		const raw = await readIfPresent(source.file);
		if (!raw) continue;
		for (const line of raw.split("\n")) {
			if (!BULLET.test(line)) continue;
			const fact = factOf(line);
			if (!fact) continue;
			const { text, pinned } = pinStateOf(fact);
			if (!text) continue;
			entries.push({
				id: entryId(source.source, fact),
				text,
				scope: source.scope,
				source: source.source,
				...(pinned ? { pinned: true } : {}),
			});
		}
	}
	// Pinned first (DS `isPinned` sort), stable within each run so the
	// newest-first file order survives among equals.
	return entries.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
}

/**
 * Rewrite one file with the target bullet changed or removed.
 *
 * Every other byte is preserved: headings, prose, and blank lines keep their
 * position, which is the same contract `appendLearnedLine` holds. A file whose
 * entry is not found is left untouched and reported — silently rewriting it would
 * be worse than failing, since the person asked for a change that did not happen.
 */
async function rewriteEntry(
	file: string,
	match: (fact: string) => boolean,
	replacement: string | null | ((fact: string) => string | null),
): Promise<MemoryEntryEditResult> {
	const raw = await readIfPresent(file);
	if (!raw) return { ok: false, error: "That entry is no longer there." };
	const lines = raw.split("\n");
	let hit = false;
	const next: string[] = [];
	for (const line of lines) {
		if (!hit && BULLET.test(line) && match(factOf(line))) {
			hit = true;
			const resolved = typeof replacement === "function" ? replacement(factOf(line)) : replacement;
			// `null` means forget: the whole line goes, marker included.
			if (resolved !== null) next.push(line.replace(/^(\s*-\s+).*$/, `$1${resolved}`));
			continue;
		}
		next.push(line);
	}
	if (!hit) return { ok: false, error: "That entry is no longer there." };
	// Preserve the file's trailing newline convention rather than normalizing it;
	// a file that did not end in one is not a file this writer should reformat.
	const endsWithNewline = raw.endsWith("\n");
	let body = next.join("\n");
	if (endsWithNewline && !body.endsWith("\n")) body += "\n";
	if (!endsWithNewline && body.endsWith("\n")) body = body.slice(0, -1);
	const { writeFileAtomic } = await import("@musepi/pi-utils");
	await writeFileAtomic(file, body, { private: true });
	return { ok: true };
}

/** Apply one edit to the memory root's files. */
export async function editMemoryEntry(
	memoryRoot: string,
	edit: MemoryEntryEdit,
	options: { threadFile?: string } = {},
): Promise<MemoryEntryEditResult> {
	const nextText = edit.op === "update" ? normalize(edit.text) : undefined;
	if (edit.op === "update" && !nextText) return { ok: false, error: "An entry cannot be empty." };
	// The id names the file it came from; resolve it back to a real path rather
	// than trusting anything else the caller sent.
	const source = edit.id.slice(0, edit.id.indexOf(":"));
	const file =
		source === "thread notes"
			? options.threadFile
			: source === "archive.md"
				? path.join(memoryRoot, "archive.md")
				: source === "learned.md"
					? path.join(memoryRoot, "learned.md")
					: source.startsWith("memory/") && path.basename(source) === source.slice("memory/".length)
						? path.join(memoryRoot, source)
						: undefined;
	if (!file) return { ok: false, error: "That entry is no longer there." };
	// Match by recomputing the id from each candidate's text. That is what makes a
	// stale id safe: after an edit the text changes, so the old id matches nothing
	// and the caller is told so instead of silently hitting a neighbour.
	const wantedDigest = edit.id.slice(edit.id.indexOf(":") + 1);
	// Match by recomputing the digest from each candidate's text. That is what
	// makes a stale id safe: after an edit the text changes, so the old id matches
	// nothing and the caller is told so instead of silently hitting a neighbour.
	if (edit.op === "pin") {
		return rewriteEntry(
			file,
			fact => digestOf(fact) === wantedDigest,
			fact => (PIN_SUFFIX.test(fact) ? fact : `${fact} _(pinned)_`),
		);
	}
	if (edit.op === "unpin") {
		return rewriteEntry(
			file,
			fact => digestOf(fact) === wantedDigest,
			fact => fact.replace(PIN_SUFFIX, "").replace(/\s+$/, ""),
		);
	}
	return rewriteEntry(
		file,
		fact => digestOf(fact) === wantedDigest,
		edit.op === "forget" ? null : (nextText as string),
	);
}

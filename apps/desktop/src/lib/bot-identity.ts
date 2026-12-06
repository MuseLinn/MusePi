/**
 * Reading bot identities from files.
 *
 * The import rule used to exist three times — the bot lane's panel, the
 * first-run page and the settings dialog each had their own copy — which meant
 * an import could be accepted by one entry point and rejected by another. It
 * lives here so a field the store gains is added once.
 *
 * The id grammar is not desktop-only: the phone's session sheet mints ids with
 * the same rule, so it lives in `@musepi/pi-utils/bot-id` and is re-exported
 * here for the desktop callers that already import from this module.
 *
 * Why `lib/` and not the plugin: a host component must not reach into a plugin,
 * and the first-run page is a host component. `lib/` is the seam both sides may
 * depend on.
 */
import { freeBotId } from "@musepi/pi-utils/bot-id";

export { freeBotId };

/** The fields an imported file may set. Everything else is dropped: a file is
 *  input, and an identity carries exactly what `bot.upsert` accepts. */
const IMPORTABLE: ReadonlySet<string> = new Set([
	"name",
	"avatar",
	"color",
	"preset",
	"model",
	"workspace",
	"pinned",
	"hidden",
]);

/**
 * A bot identity read from a file, ready to be written.
 *
 * Accepts either a bare identity (`{ name, model, … }`, what export writes) or
 * the whole `bot.upsert` request wrapped in `{ bot: … }`, so a hand-written file
 * and an exported one both work. The id is never taken from the file: an
 * imported identity must not be able to overwrite an existing bot, and the
 * file's id may be from another profile — a fresh slug from the name is the
 * safe reading of "import".
 *
 * `main` is deliberately not importable: there is at most one, and a file
 * claiming it would silently re-order somebody's fleet.
 */
export function identityFromImport(
	raw: unknown,
	taken: readonly string[],
): { id: string; identity: Record<string, unknown> } {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw))
		throw new Error("The file does not contain a bot.");
	const source = raw as Record<string, unknown>;
	const record =
		source.bot !== null && typeof source.bot === "object" && !Array.isArray(source.bot)
			? (source.bot as Record<string, unknown>)
			: source;
	const name = typeof record.name === "string" ? record.name.trim() : "";
	if (!name) throw new Error("The file has no bot name.");
	const identity: Record<string, unknown> = { name };
	for (const key of IMPORTABLE) {
		const value = record[key];
		// Only the declared shapes: a `model: 42` would be accepted by JSON and
		// then dropped by the store's own read-back, which reads as "imported".
		if (key === "pinned" || key === "hidden") {
			if (typeof value === "boolean") identity[key] = value;
			continue;
		}
		if (typeof value === "string" && value.trim()) identity[key] = value.trim();
	}
	return { id: freeBotId(name, taken), identity };
}

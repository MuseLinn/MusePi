/**
 * Reading and minting bot identities from files.
 *
 * This logic used to exist three times — the bot lane's panel, the first-run
 * page and the settings dialog each had their own copy of the import rule and
 * the id slug — which meant an import could be accepted by one entry point and
 * rejected by another. It lives here so the daemon-facing grammar has one
 * author, and so a field the store gains is added once.
 *
 * Why `lib/` and not the plugin: a host component must not reach into a plugin,
 * and the first-run page is a host component. `lib/` is the seam both sides may
 * depend on.
 */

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
 * Slug a name into a free id, suffixing until it does not collide.
 *
 * One rule for every entry point: a created bot and an imported one must land
 * on the same id grammar, or an import could mint a bot the create path would
 * have refused. The store's grammar is letters, digits, dot, dash and
 * underscore, and an id may not start with a dot.
 */
export function freeBotId(name: string, taken: readonly string[]): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "bot";
	let id = base;
	for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${suffix}`;
	return id;
}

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

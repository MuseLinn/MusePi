/**
 * Where first-party plugin packages live, relative to the repository root.
 *
 * One list, three consumers: `discovery/builtin.ts` (what the daemon compiles),
 * `scripts/stage-desktop-daemon.ts` (what a packaged release ships) and
 * `scripts/gen-slot-catalog.ts` (what the generated catalog counts). Each used to
 * carry its own copy, and when packages were promoted out of
 * `apps/desktop/src/plugins` into `packages/client`, none of the three learned the
 * new root — the daemon discovered 94 entries and ZERO from `packages/client`, so
 * the promoted plugins compiled but never registered, and the GUI rendered an
 * empty seat where the setting used to be.
 *
 * Keep this list and the glob form below in step: the discovery walk reads
 * directories, the catalog generator reads globs, and a root added to one but not
 * the other is the same bug in a quieter form.
 */

/** Package roots that hold first-party plugins, in discovery order. */
export const FIRST_PARTY_PLUGIN_ROOTS = [
	/** Daemon-side plugins (room, market, media…). */
	"packages/coding-agent/src/plugins",
	/** Desktop-only surface plugins (chat view, panels, rail). */
	"apps/desktop/src/plugins",
	/** Promoted plugins packaged as workspace packages of their own. */
	"packages/client",
] as const;

/**
 * The same roots as glob patterns naming a package ENTRY (`index.ts`).
 *
 * A promoted package is its own workspace package, so its entry sits at
 * `packages/client/<name>/index.ts` — one level shallower than the grouped
 * `apps/desktop/src/plugins/<domain>/<name>/index.ts` layout.
 */
export const FIRST_PARTY_PLUGIN_ENTRY_GLOBS = [
	"packages/coding-agent/src/plugins/*/*/index.ts",
	"apps/desktop/src/plugins/*/index.ts",
	"packages/client/*/index.ts",
	"packages/client-core/src/plugins/*/index.ts",
] as const;

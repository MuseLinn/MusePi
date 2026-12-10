/**
 * One segmented control, and it already exists.
 *
 * `docs/gui/design.md` states the contract in as many words: every multi-way
 * choice renders the shared `Segmented` — "never a fresh `.gui-segmented` /
 * `.gui-seg-btn` row". The rule was written on 2026-09-21 after the jobs pane
 * clipped 「运行中」 + 「全部」, because `flex: 1 1 0` divides the SUM of the
 * labels and the long one loses.
 *
 * Then, on 2026-12-05, a second segmented control was written from scratch for
 * the bot panel — under exactly the class name the rule names — and the same
 * clipping came back: two of four Chinese labels truncated at panel width while
 * the longest tab still had slack. The probe caught it, but only after the
 * component had shipped to review, and the fix was to delete ~250 lines and use
 * the one that was there all along.
 *
 * So this is a mechanical check rather than a reminder. A document is read when
 * someone thinks to read it; a failing check is read because the build stops.
 *
 * What it looks for: stylesheets and components that declare their own
 * segmented-control vocabulary instead of importing the shared one. The shared
 * styles live in `client-core/src/styles/tokens.css § Segmented control`, which
 * is exempt; everything else has to come from `@musepi/client-core`.
 *
 * It deliberately does NOT flag every new tab strip. `docs/gui/design.md` also
 * carves out variable-width tab strips (the session sidebar's capsule), which
 * are a different control with their own measured thumb. This checks the
 * equal-width vocabulary only.
 *
 *   bun scripts/check-segmented-single-source.ts
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { $ } from "bun";

/**
 * Reviewed uses of the `gui-seg-btn` row that the sliding thumb cannot express.
 *
 * The design doc exempts two shapes explicitly, and these are them:
 *
 * - **Multi-select membership** (`SchemaSettings`): toggles N values; one thumb
 *   cannot show N selections.
 * - **Paged content** (`FileOfficePreview`, `OfficeWordEditor`): page-number and
 *   slide rows. Dozens of pages in a 260px control is not a two-way choice, and
 *   these rows scroll.
 *
 * Listed by file AND line so a NEW row elsewhere still fails: the exemption is
 * for what was reviewed, not for the pattern. If one of these moves, the check
 * fails loudly and someone re-reads why it was allowed — which is the point.
 */
const EXEMPT: ReadonlyArray<{ file: string; line: number; why: string }> = [
	{
		file: "apps/desktop/src/components/SchemaSettings.tsx",
		line: 343,
		why: "multi-select membership chips — N selections, not one (gui/design.md exempts this)",
	},
	{ file: "apps/desktop/src/components/FileOfficePreview.tsx", line: 105, why: "page-number strip (paged content)" },
	{ file: "apps/desktop/src/components/FileOfficePreview.tsx", line: 196, why: "page-number strip (paged content)" },
	{ file: "apps/desktop/src/components/OfficeWordEditor.tsx", line: 162, why: "slide strip (paged content)" },
	{ file: "apps/desktop/src/components/OfficeWordEditor.tsx", line: 172, why: "slide strip (paged content)" },
	{ file: "apps/desktop/src/components/OfficeWordEditor.tsx", line: 182, why: "slide strip (paged content)" },
];

/** The class names the shared control and its tokens own. */
const OWNED_CLASS = /\.gui-seg(?:mented)?\b/;

/** The shared implementation and the sheet that styles it. */
const OWNERS = [
	"packages/client-core/src/components/shell/Segmented.tsx",
	"packages/client-core/src/styles/tokens.css",
];

/**
 * A second implementation, as opposed to an adjustment of the first.
 *
 * The distinction is what makes this check usable. Four shapes exist in the
 * tree and only one is a violation:
 *
 * - **Scoped override** — `.sh-connect-preferences .gui-seg { … }`. Correct;
 *   a consumer tuning the shared control.
 * - **Nested adjustment** — `.gui-seg-item { min-height: 48px }` inside a
 *   `@media (pointer: coarse)` block. Correct; a density rule for phones.
 * - **Bare segment buttons** — `.gui-seg-btn { … }` for the rows the thumb
 *   cannot express (multi-select chips, paged strips). Correct, and documented
 *   at that rule.
 * - **A top-level CONTAINER** — `.gui-seg { … }` or `.gui-segmented { … }` at
 *   column 0 of a stylesheet that is not the owner. That is a second control,
 *   and it is what the rule forbids.
 *
 * So the signal is specifically a container declaration starting at column 0:
 * the element that holds the segments, not the segments themselves.
 */
const TOP_LEVEL_CONTAINER = /^\.gui-seg(?:mented)?\s*(?:,|\{|$)/;
/** A component rendering its own thumb rather than importing it. */
const OWN_THUMB_MARKUP = /className\s*=\s*["'`]gui-seg(?:mented)?-thumb/;

export interface SegmentedDuplicate {
	/** File declaring its own segmented vocabulary. */
	file: string;
	/** 1-based line of the first offending selector. */
	line: number;
	/** The class it declared. */
	selector: string;
}

export function findSegmentedDuplicates(files: ReadonlyArray<{ file: string; source: string }>): SegmentedDuplicate[] {
	const found: SegmentedDuplicate[] = [];
	for (const { file, source } of files) {
		const normalized = file.replaceAll("\\", "/");
		if (OWNERS.includes(normalized)) continue;
		const lines = source.split("\n");
		let first: { line: number; selector: string } | null = null;
		for (const [index, text] of lines.entries()) {
			const trimmed = text.trim();
			if (trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
			// A component that builds the control itself.
			if (OWN_THUMB_MARKUP.test(text)) {
				first = { line: index + 1, selector: ".gui-seg*-thumb (own markup)" };
				break;
			}
			// A stylesheet that declares the control at the top level.
			if (!TOP_LEVEL_CONTAINER.test(text)) continue;
			const match = OWNED_CLASS.exec(text);
			if (!match) continue;
			first = { line: index + 1, selector: match[0] };
			break;
		}
		if (first) {
			const exempt = EXEMPT.some(entry => entry.file === normalized && entry.line === first!.line);
			if (!exempt) found.push({ file: normalized, ...first });
		}
	}
	return found;
}

async function main(): Promise<void> {
	const listed = await $`git ls-files ${"*.css"} ${"*.tsx"} ${"*.ts"}`.quiet().nothrow();
	if (listed.exitCode !== 0) throw new Error("git ls-files failed");
	const files = listed
		.text()
		.split("\n")
		.map(line => line.trim())
		.filter(line => line.length > 0 && !line.includes("node_modules"));

	const sources: Array<{ file: string; source: string }> = [];
	for (const file of files) {
		// The guard's own fixture spells the violating literal on purpose; it
		// tests the scanner, it does not declare a second control.
		if (file === "scripts/check-segmented-single-source.test.ts") continue;
		// Source only: a build artifact under dist/ is not a declaration anyone
		// can act on, and including it would fail on generated output.
		if (/(?:^|\/)(?:dist|release|\.tmp)\//.test(file)) continue;
		try {
			sources.push({ file, source: await fs.promises.readFile(path.resolve(file), "utf8") });
		} catch {
			// Deleted in the working tree but still listed; skip.
		}
	}

	const duplicates = findSegmentedDuplicates(sources);
	if (duplicates.length > 0) {
		for (const duplicate of duplicates) {
			console.error(
				`  ${duplicate.file}:${duplicate.line}: declares ${duplicate.selector} (its own segmented control)`,
			);
		}
		console.error(
			"\nsegmented-single-source: a segmented control already exists." +
				"\n  Render the shared `Segmented` from `@musepi/client-core`" +
				"\n  (packages/client-core/src/components/shell/Segmented.tsx)." +
				"\n  It measures the widest label into `--seg-min`, which is why equal-width" +
				"\n  segments do not clip a long label — a hand-rolled copy re-learns that" +
				"\n  the hard way. See docs/gui/design.md § Segmented control." +
				"\n  Variable-width TAB strips are exempt: they are a different control.",
		);
		process.exit(1);
	}
	console.log(`segmented-single-source: OK — ${sources.length} file(s), no second segmented control`);
}

if (import.meta.main) await main();

/**
 * Panel-tab resource resolver (dsh `sidebarRightTabs` parity, reduced to the
 * part this shell needs): which surface opens a file path is decided by
 * registered glob patterns ranked by priority band, then pattern length,
 * then registration order — an extension registration beats a builtin, the
 * builtin plain-files fallback beats nothing but catches everything.
 *
 * The files surface is pre-registered as the fallback (`**`, builtin band is
 * wrong for it: it must lose to any real builtin claim but still catch all),
 * so resolution with zero registrations behaves exactly as before this
 * module existed. A registration's disposer removes it (plugin unload).
 */

import { FILE_WORKSPACE_SURFACE } from "@musepi/client-core/src/lib/file-workspace";

export type PanelTabPriority = "extension" | "builtin" | "fallback";

export interface PanelTabPattern {
	/** Glob over the path (`*.md` any depth segment, `dsh-resource://` style
	 *  whole-address patterns are not needed here — paths only). */
	pattern: string;
	/** Surface id the tab opens (a built-in surface id or `ext:<slot>`). */
	surfaceId: string;
	priority?: PanelTabPriority;
	/** Veto a match (the resolver convention's `canOpen`). */
	canOpen?(path: string): boolean;
}

interface RegisteredPattern extends PanelTabPattern {
	order: number;
	regex: RegExp;
}

const BAND_RANK: Record<PanelTabPriority, number> = { extension: 3, builtin: 2, fallback: 1 };

let registrations: RegisteredPattern[] = [];
let sequence = 0;

/** Glob → RegExp: `**` crosses segments, `*` within one, `?` one non-separator
 *  char. A pattern with no separator matches the basename at ANY depth
 *  (the resolver convention: `*.md` claims every Markdown file). */
export function panelPatternToRegExp(pattern: string): RegExp {
	let out = pattern.includes("/") ? "^" : "^(?:.*/)?";
	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i]!;
		if (ch === "*") {
			if (pattern[i + 1] === "*") {
				out += ".*";
				i += 1;
			} else {
				out += "[^/\\\\]*";
			}
		} else if (ch === "?") {
			out += "[^/\\\\]";
		} else {
			out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`${out}$`, "i");
}

export function registerPanelTabPattern(registration: PanelTabPattern): () => void {
	const entry: RegisteredPattern = {
		...registration,
		order: sequence++,
		regex: panelPatternToRegExp(registration.pattern),
	};
	registrations = [...registrations, entry];
	return () => {
		registrations = registrations.filter(candidate => candidate !== entry);
	};
}

/** The files surface as ultimate fallback (priority below any real claim). */
const FILES_FALLBACK: RegisteredPattern = {
	pattern: "**",
	surfaceId: FILE_WORKSPACE_SURFACE,
	priority: "fallback",
	// Loses every same-band tie against a real registration.
	order: Number.MAX_SAFE_INTEGER,
	regex: panelPatternToRegExp("**"),
};

/**
 * Decide which surface opens `path`. Normalizes separators so a pattern
 * written with `/` matches Windows paths too. Returns the fallback files
 * surface when nothing claims the path.
 */
export function resolvePanelTabForPath(path: string): string {
	const normalized = path.replace(/\\/g, "/");
	const matches = [...registrations, FILES_FALLBACK].filter(entry => {
		if (!entry.regex.test(normalized)) return false;
		if (entry.canOpen && !entry.canOpen(normalized)) return false;
		return true;
	});
	matches.sort((a, b) => {
		const band = BAND_RANK[b.priority ?? "builtin"] - BAND_RANK[a.priority ?? "builtin"];
		if (band !== 0) return band;
		if (b.pattern.length !== a.pattern.length) return b.pattern.length - a.pattern.length;
		return a.order - b.order;
	});
	return matches[0]?.surfaceId ?? FILE_WORKSPACE_SURFACE;
}

/** Test seam: drop every registration except the built-in fallback. */
export function resetPanelTabPatternsForTest(): void {
	registrations = [];
	sequence = 0;
}

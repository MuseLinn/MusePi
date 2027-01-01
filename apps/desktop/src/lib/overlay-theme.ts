/**
 * Side-effect-free theme helper for floating transparent overlay windows
 * (pet.html, bubbles.html, point.html).
 *
 * Importing `@musepi/client-core/src/lib/theme` runs `initThemeModule()` at
 * module load, stamping cached main-window plugin theme inline CSS variables
 * (`--fg`, `--bg*`) onto `<html style="...">`. Later `pet:activity` theme
 * pushes only flip `data-theme`/`data-color-scheme`, leaving a stale light
 * plugin theme's dark `--fg` poisoning dark-mode pet bubbles and controls.
 * Keeping overlay theme application isolated here guarantees atomic scheme
 * flips with zero stale inline variables.
 */
import { applyCompanionPalette } from "@musepi/client-core/src/lib/companion-palette";
import { readVersionedOneOf, type VersionedKey } from "@musepi/client-core/src/lib/storage-keys";

export const OVERLAY_THEME_KEY: VersionedKey = {
	key: "musepi.theme.preference.v1",
	legacy: ["omp-collab-theme"],
};

const STALE_INLINE_THEME_VARS = [
	"--bg",
	"--bg-raised",
	"--bg-inset",
	"--bg-overlay",
	"--fg",
	"--fg-muted",
	"--fg-faint",
	"--color-text",
	"--color-text-muted",
	"--color-text-faint",
	"--border",
	"--border-strong",
	"--glass-bg",
	"--glass-bg-strong",
	"--glass-border",
] as const;

function readStoredOverlayTheme(): "light" | "dark" {
	let pref: "system" | "light" | "dark" = "system";
	try {
		const stored = readVersionedOneOf(OVERLAY_THEME_KEY, ["system", "light", "dark"] as const);
		if (stored !== null) pref = stored;
	} catch {
		/* storage unavailable — follow the system */
	}
	if (pref !== "system") return pref;
	try {
		return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	} catch {
		return "dark";
	}
}

function clearStaleOverlayThemeState(doc: HTMLElement): void {
	for (const name of STALE_INLINE_THEME_VARS) {
		doc.style.removeProperty(name);
	}
	delete doc.dataset.uiTheme;
	delete doc.dataset.uiThemeId;
	doc.classList.remove("gui-glass-adaptive");
}

export interface OverlayThemeOptions {
	theme?: "light" | "dark";
	accent?: string | null;
	applyPetPalette?: boolean;
}

export function applyOverlayTheme(doc: HTMLElement, opts: OverlayThemeOptions = {}): "light" | "dark" {
	const scheme = opts.theme === "light" || opts.theme === "dark" ? opts.theme : readStoredOverlayTheme();
	clearStaleOverlayThemeState(doc);
	doc.dataset.theme = scheme;
	doc.dataset.colorScheme = scheme;
	doc.style.colorScheme = scheme;
	if (typeof opts.accent === "string" && opts.accent.trim()) {
		const accent = opts.accent.trim();
		doc.style.setProperty("--accent", accent);
		doc.style.setProperty("--color-accent", accent);
	}
	if (opts.applyPetPalette) {
		applyCompanionPalette(doc);
	}
	return scheme;
}

#!/usr/bin/env bun
/**
 * Turn a list of changed paths into the CI surfaces that need to run.
 *
 * Why a script and not a `case` in the workflow: the classification has a
 * dependency direction that a shell block cannot express without becoming
 * unreadable, and getting it wrong is silent — a skipped job looks exactly like
 * a passing one. This runs from the `changes` job and is unit-tested against the
 * same rules the workflow consumes.
 *
 * Read `git diff --name-only` output (newline separated) on stdin; print
 * `key=value` lines ready for `$GITHUB_OUTPUT`.
 *
 *   git diff --name-only HEAD~1 HEAD | bun scripts/ci-change-surfaces.ts
 */

/** A surface whose own tests and builds can run independently of the others. */
export type Surface = "engine" | "gui" | "desktop_pet" | "mobile" | "tui" | "native" | "rust" | "tla";

export interface Surfaces {
	/** True when any path is not documentation, matching the historical `code` flag. */
	code: boolean;
	[key: string]: boolean;
}

const ALL_SURFACES: readonly Surface[] = ["engine", "gui", "desktop_pet", "mobile", "tui", "native", "rust", "tla"];

/** Paths that are documentation only; a push of just these runs no matrix. */
export function isDocumentation(path: string): boolean {
	return path.startsWith("docs/") || path === "README.md" || path === "README.zh-CN.md" || path === "README.i18n.yaml";
}

/**
 * The surfaces one path belongs to.
 *
 * A path selects the surface that owns it, and `dependents` adds the surfaces
 * that consume it — the desktop app imports the engine packages, the engine
 * imports the terminal renderer, and everything that links the native addons
 * depends on `packages/natives`. Without that direction a break would be
 * skipped by the reader that would have caught it.
 * @param path - repository-relative changed path.
 * @returns Surface keys this path requires.
 */
export function classify(path: string): readonly Surface[] {
	if (isDocumentation(path)) return [];
	if (path.startsWith("spec/") || path === "scripts/verify-tla.ts" || path === "scripts/verify-tla.test.ts") {
		return ["tla"];
	}
	if (
		path.startsWith("web/") ||
		path.startsWith("assets/") ||
		path.startsWith("changelog.d/") ||
		path.startsWith(".agents/") ||
		path === "packages/coding-agent/CHANGELOG.musepi.md" ||
		path === "packages/coding-agent/CHANGELOG.recent.md" ||
		path === "packages/coding-agent/CHANGELOG.archive.md"
	) {
		return [];
	}
	if (
		path.startsWith("apps/harmony/") ||
		path === ".github/workflows/harmony-contract.yml" ||
		path === ".github/workflows/harmony-release.yml"
	) {
		return [];
	}
	if (path.startsWith(".github/workflows/") && path.endsWith(".yml") && path !== ".github/workflows/ci.yml") {
		return ["engine"];
	}
	if (path === "scripts/run-rs-task.ts") return ["rust", "engine"];
	if (path === "scripts/ci-change-surfaces.ts") return [...ALL_SURFACES];
	if (path.startsWith("scripts/ci-release-")) return ["engine", "native"];
	if (path.startsWith("scripts/")) return ["engine"];
	if (path.startsWith("apps/mobile/")) return ["mobile"];
	if (isDesktopPetPath(path)) return ["gui", "desktop_pet"];
	if (path.startsWith("apps/desktop/") || path.startsWith("packages/client/")) return ["gui"];
	// The shared renderer is bundled into both the desktop and the mobile shell
	// (the Capacitor build copies its `dist`), so a change here needs both.
	if (path.startsWith("packages/client-core/")) return ["gui", "mobile"];
	if (path.startsWith("packages/tui/")) return ["tui", "engine"];
	if (path.startsWith("packages/natives/")) return ["native", "engine", "gui"];
	if (isRustPath(path)) return path.startsWith("crates/") ? ["rust", "native", "engine", "gui"] : ["rust"];
	if (path.startsWith("packages/")) return ["engine", "gui"];
	if (path.startsWith("tools/")) return ["engine", "gui"];
	// Anything unrecognized (root manifests, the lockfile, CI itself, patches)
	// can affect every surface; running too much is the safe failure.
	return [...ALL_SURFACES];
}

/** Whether a path affects the Electron desktop pet windows or their smoke script. */
function isDesktopPetPath(path: string): boolean {
	return (
		path.startsWith("apps/desktop/electron/") ||
		path === "apps/desktop/src/companion-bubbles.tsx" ||
		path === "apps/desktop/src/bubbles-main.tsx" ||
		path.startsWith("apps/desktop/src/pet-") ||
		path.startsWith("apps/desktop/src/lib/pet-") ||
		path.startsWith("apps/desktop/src/lib/companion") ||
		path === "apps/desktop/src/styles/pet-window.css" ||
		path === "apps/desktop/src/styles/gui-pet.css" ||
		path === "apps/desktop/src/styles/gui-pixel-pet.css" ||
		path === "apps/desktop/pet.html" ||
		path === "apps/desktop/bubbles.html" ||
		path === "apps/desktop/scripts/verify-desktop-companion-electron.mjs" ||
		path === "apps/desktop/package.json"
	);
}

/** Whether a path takes part in the Rust or native build. */
function isRustPath(path: string): boolean {
	return (
		path.startsWith("crates/") ||
		path.startsWith("bazel/") ||
		path === "Cargo.toml" ||
		path === "Cargo.lock" ||
		path === "rust-toolchain.toml" ||
		path === "rustfmt.toml" ||
		path === "MODULE.bazel" ||
		path === "MODULE.bazel.lock" ||
		path === "BUILD.bazel" ||
		path.startsWith(".bazel")
	);
}

/**
 * Compute the surface set for a list of changed paths.
 * @param paths - repository-relative changed paths.
 * @returns Every surface flag, plus `code`.
 */
export function surfacesFor(paths: readonly string[]): Surfaces {
	const result: Surfaces = { code: false };
	for (const surface of ALL_SURFACES) result[surface] = false;
	if (paths.length === 0) {
		// An empty range proves nothing shipped, so run everything rather than
		// guess that the push was empty.
		result.code = true;
		for (const surface of ALL_SURFACES) result[surface] = true;
		return result;
	}
	for (const path of paths) {
		if (!isDocumentation(path)) result.code = true;
		for (const surface of classify(path)) result[surface] = true;
	}
	return result;
}

/** The `key=value` lines the `changes` job appends to `$GITHUB_OUTPUT`. */
export function outputLines(surfaces: Surfaces): string[] {
	return Object.keys(surfaces)
		.sort()
		.map(key => `${key}=${surfaces[key] ? "true" : "false"}`);
}

if (import.meta.main) {
	const input = await Bun.stdin.text();
	// `git diff -z` separates NUL; plain `--name-only` separates newlines. `-z`
	// matters because git quotes non-ASCII paths by default, and a quoted name
	// no longer starts with the directory the classification keys on.
	const separator = process.argv.includes("--null") ? "\u0000" : "\n";
	const paths = input
		.split(separator)
		.map(line => line.trim())
		.filter(Boolean);
	for (const line of outputLines(surfacesFor(paths))) console.log(line);
}

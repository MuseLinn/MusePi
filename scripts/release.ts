#!/usr/bin/env bun
/**
 * Release script for pi-mono
 *
 * Usage:
 *   bun scripts/release.ts <version|major|minor|patch>   Full release (preflight, version, changelog, commit, push, watch)
 *   bun scripts/release.ts watch                         Watch CI for current commit
 *
 * Example: bun scripts/release.ts minor
 */
import { $, Glob } from "bun";
import { compareVersions } from "../packages/utils/src/version.ts";
import { consumeFragmentsForRelease, enforceChangelogArchiveBudget } from "./changelog-fragments";
import { runChangelogFixer } from "./fix-changelogs";
import { generateNixBunDeps, resolveNixBunDepsGenerator } from "./gen-nix-bun";
import { writeRecentChangelog } from "./gen-recent-changelog";
import { cmdTag, TAG_USAGE } from "./release-tag";
import {
	familyVersion,
	RELEASED_FAMILY,
	type ReleaseSurface,
	releaseTargets,
	VERSION_FAMILIES,
} from "./version-families";

const changelogGlob = new Glob("packages/coding-agent/CHANGELOG.musepi.md");
const cargoTomlGlob = new Glob("crates/*/Cargo.toml");
/** Android app manifest — versionName/versionCode live here, hardcoded (see 3c). */
const gradlePath = "apps/mobile/android/app/build.gradle";
/**
 * Returns a normalized stable or numbered-beta version. Other prerelease
 * channels are rejected so they cannot enter the stable or beta feeds.
 */
export function validateExplicitVersion(version: string): string | null {
	const match = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.[1-9]\d*)?)$/.exec(version);
	return match ? match[1] : null;
}

/**
 * Rewrite the landing page's static release-version fallbacks to `v<version>`.
 * The optional suffix group matters both ways: a beta release writes the full
 * numbered-beta string (never a truncated `vX.Y.Z`), and a later stable
 * release consumes a beta placeholder whole instead of leaving `-beta.N`
 * dangling behind the new number.
 */
export function syncWebFallback(html: string, version: string): string {
	return html.replace(/(data-release-version[^>]*>)v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, `$1v${version}`);
}

function git(args: readonly string[]) {
	return $`git -c core.fsmonitor=false -c core.untrackedCache=false -c fetch.pruneTags=false ${args}`;
}

// =============================================================================
// Shared functions
// =============================================================================

async function watchCI(): Promise<boolean> {
	const commitSha = (await git(["rev-parse", "HEAD"]).text()).trim();
	console.log(`  Commit: ${commitSha.slice(0, 8)}`);

	while (true) {
		const runsOutput = await $`gh run list --commit ${commitSha} --json databaseId,status,conclusion,name`.text();
		const runs: Array<{ databaseId: number; status: string; conclusion: string | null; name: string }> =
			JSON.parse(runsOutput);

		if (runs.length === 0) {
			console.log("  Waiting for CI to start...");
			await Bun.sleep(3000);
			continue;
		}

		// Check job-level status for in-progress runs (fail fast on first job failure)
		const failedJobs: Array<{ workflow: string; job: string; jobId: number; conclusion: string }> = [];
		const inProgressRuns = runs.filter(r => r.status === "in_progress" || r.status === "queued");

		for (const run of inProgressRuns) {
			const jobsOutput = await $`gh run view ${run.databaseId} --json jobs`.quiet().nothrow().text();
			try {
				const { jobs } = JSON.parse(jobsOutput) as {
					jobs: Array<{ name: string; databaseId: number; status: string; conclusion: string | null }>;
				};
				for (const job of jobs) {
					if (job.status === "completed" && job.conclusion !== "success" && job.conclusion !== "skipped") {
						failedJobs.push({
							workflow: run.name,
							job: job.name,
							jobId: job.databaseId,
							conclusion: job.conclusion ?? "unknown",
						});
					}
				}
			} catch {
				// Ignore parse errors
			}
		}

		if (failedJobs.length > 0) {
			console.error("\nCI job failed:");
			for (const f of failedJobs) {
				console.error(`  - ${f.workflow} / ${f.job} (job ${f.jobId}): ${f.conclusion}`);
				// Tail the failed job's log
				const log = await $`gh run view --job ${f.jobId} --log-failed`.quiet().nothrow().text();
				if (log.trim()) {
					const lines = log.trimEnd().split("\n");
					const tail = lines.slice(-20).join("\n");
					console.error(`\n--- Last 20 lines of ${f.job} ---\n${tail}\n`);
				}
			}
			return false;
		}

		// Check workflow-level status
		const pending = runs.filter(r => r.status !== "completed");
		const failed = runs.filter(r => r.status === "completed" && r.conclusion !== "success");
		const passed = runs.filter(r => r.status === "completed" && r.conclusion === "success");

		console.log(`  ${passed.length} passed, ${pending.length} pending, ${failed.length} failed`);

		if (failed.length > 0) {
			console.error("\nCI failed:");
			for (const r of failed) {
				console.error(`  - ${r.name}: ${r.conclusion}`);
				// Fetch failed jobs and tail their logs
				const jobsOutput = await $`gh run view ${r.databaseId} --json jobs`.quiet().nothrow().text();
				try {
					const { jobs } = JSON.parse(jobsOutput) as {
						jobs: Array<{ name: string; databaseId: number; status: string; conclusion: string | null }>;
					};
					for (const job of jobs) {
						if (job.conclusion !== "success" && job.conclusion !== "skipped") {
							const log = await $`gh run view --job ${job.databaseId} --log-failed`.quiet().nothrow().text();
							if (log.trim()) {
								const lines = log.trimEnd().split("\n");
								const tail = lines.slice(-20).join("\n");
								console.error(`\n--- Last 20 lines of ${job.name} (job ${job.databaseId}) ---\n${tail}\n`);
							}
						}
					}
				} catch {
					// Ignore parse errors
				}
			}
			return false;
		}

		if (pending.length === 0) {
			console.log("  All CI checks passed!\n");
			return true;
		}

		await Bun.sleep(5000);
	}
}

function hasUnreleasedContent(content: string): boolean {
	const unreleasedMatch = content.match(/## \[Unreleased\]\s*\n([\s\S]*?)(?=## \[\d|$)/);
	if (!unreleasedMatch) return false;
	const sectionContent = unreleasedMatch[1].trim();
	return sectionContent.length > 0;
}

function removeEmptyVersionEntries(content: string): string {
	// Remove version entries that have no content (just whitespace until next ## [ or EOF)
	return content.replace(/## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}\s*\n(?=## \[|\s*$)/g, "");
}

/**
 * Re-create the empty `## [Unreleased]` heading that a release just consumed.
 *
 * Anchored on the first `## [` heading rather than on the file's title line:
 * CHANGELOG.musepi.md carries a description paragraph between its title and the
 * first section, so the old `# MusePi Changelog\n\n` anchor never matched. The
 * file came out of the release with no [Unreleased] section at all, the NEXT
 * release then skipped it silently ("no [Unreleased] section"), and the
 * what's-new panel kept serving the previous version's notes — which is how
 * v0.4.31 (2026-09-17) shipped.
 */
export function insertFreshUnreleased(content: string): string {
	if (content.includes("## [Unreleased]")) return content;
	const idx = content.search(/^## \[/m);
	if (idx === -1) return `${content.trimEnd()}\n\n## [Unreleased]\n\n`;
	return `${content.slice(0, idx)}## [Unreleased]\n\n${content.slice(idx)}`;
}

async function updateChangelogsForRelease(version: string): Promise<void> {
	const date = new Date().toISOString().split("T")[0];

	for await (const changelog of changelogGlob.scan(".")) {
		let content = await Bun.file(changelog).text();

		if (!content.includes("## [Unreleased]")) {
			console.log(`  Skipping ${changelog}: no [Unreleased] section`);
			continue;
		}

		// Only create version entry if [Unreleased] has content
		if (hasUnreleasedContent(content)) {
			content = content.replace("## [Unreleased]", `## [${version}] - ${date}`);
			content = insertFreshUnreleased(content);
		}

		// Clean up any existing empty version entries
		content = removeEmptyVersionEntries(content);

		await Bun.write(changelog, content);
		console.log(`  Updated ${changelog}`);
	}
}

// =============================================================================
// Subcommands
// =============================================================================

async function cmdWatch(): Promise<void> {
	console.log("\n=== Watching CI ===\n");
	const success = await watchCI();
	process.exit(success ? 0 : 1);
}

function parseVersion(v: string): [number, number, number] {
	const match = v.replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)/);
	if (!match) throw new Error(`Invalid version: ${v}`);
	return [parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10)];
}

function bumpVersion(current: string, bump: "major" | "minor" | "patch"): string {
	const [major, minor, patch] = parseVersion(current);
	switch (bump) {
		case "major":
			return `${major + 1}.0.0`;
		case "minor":
			return `${major}.${minor + 1}.0`;
		case "patch":
			return `${major}.${minor}.${patch + 1}`;
	}
}

async function cmdRelease(versionOrBump: string, familyId: string = RELEASED_FAMILY): Promise<void> {
	console.log("\n=== Release Script ===\n");

	// Resolve the line first: every later step — which manifests are rewritten,
	// which tag is cut, whether the mobile or TUI line moves at all — depends on
	// it, and an unknown or non-releasable family must fail before anything is
	// written.
	const family = VERSION_FAMILIES.find(candidate => candidate.id === familyId);
	if (family === undefined) {
		console.error(
			`Error: unknown version family "${familyId}". Expected one of: ${VERSION_FAMILIES.map(candidate => candidate.id).join(", ")}.`,
		);
		process.exit(1);
	}
	if (!family.released) {
		console.error(`Error: version family "${familyId}" is not releasable — ${family.rationale}.`);
		process.exit(1);
	}
	console.log(`  Family: ${family.id} (${family.rationale})`);

	// Validate explicit versions before any compare: the shared compareVersions
	// never throws, so without this guard garbage like "999.bad" would be
	// accepted and written into every package.json / Cargo.toml / tag. The
	// validator also normalizes a leading `v` to the bare version so every
	// downstream write (manifests, Cargo.toml, tag) uses `17.2.8`, not `v17.2.8`.
	if (versionOrBump !== "major" && versionOrBump !== "minor" && versionOrBump !== "patch") {
		const normalized = validateExplicitVersion(versionOrBump);
		if (normalized === null) {
			console.error(
				`Error: Invalid version "${versionOrBump}". Expected 17.2.8, v17.2.8, or a numbered beta like 17.2.8-beta.1, or a bump keyword (major/minor/patch).`,
			);
			process.exit(1);
		}
		versionOrBump = normalized;
	}

	// 1. Pre-flight checks
	console.log("Pre-flight checks...");

	const branch = await git(["branch", "--show-current"]).text();
	if (branch.trim() !== "main") {
		console.error(`Error: Must be on main branch (currently on '${branch.trim()}')`);
		process.exit(1);
	}
	console.log("  On main branch");

	const status = await git(["status", "--porcelain"]).text();
	if (status.trim()) {
		console.error("Error: Uncommitted changes detected. Commit or stash first.");
		console.error(status);
		process.exit(1);
	}
	console.log("  Working directory clean");

	const nixBunDepsGenerator = resolveNixBunDepsGenerator();
	console.log(`  Nix dependency generator: ${nixBunDepsGenerator.kind}`);

	// The baseline is the latest tag *of this line*. Each line tags under its own
	// prefix, so looking at `v*` while releasing mobile would compare a mobile
	// version against the desktop's history and either refuse a valid bump or
	// accept one that goes backwards.
	let latestTag = "";
	try {
		latestTag = (
			await git(["describe", "--tags", "--abbrev=0", "--match", `${family.tagPrefix}[0-9]*`]).text()
		).trim();
	} catch {
		// A family that has never been released has no tag yet; its anchor
		// manifest's current version is the baseline instead.
		latestTag = "";
	}
	const compareBase = latestTag
		? latestTag.startsWith(family.tagPrefix)
			? latestTag.slice(family.tagPrefix.length)
			: latestTag
		: await familyVersion(".", family.id);
	const latestLabel = latestTag || `(no ${family.id} tag yet; anchor ${compareBase})`;
	let version = versionOrBump;
	if (version === "major" || version === "minor" || version === "patch") {
		version = bumpVersion(compareBase, version);
		console.log(`Bumping ${versionOrBump} version from ${compareBase} -> ${version}`);
	}

	if (compareVersions(version, compareBase) <= 0) {
		console.error(`Error: Version ${version} must be greater than latest ${family.id} tag ${latestLabel}`);
		process.exit(1);
	}
	console.log(`  Version ${version} > ${latestLabel}\n`);

	// 2. Update package versions
	//
	// The set comes from the version family, not from a glob list written here.
	// A private package is still a member: private means npm never sees it, not
	// that its version is invisible — the GUI client packages are bundled into
	// the desktop renderer and every bundled plugin's version shows in the
	// plugin list, so skipping them shipped that stale number for fourteen
	// releases while this script reported a clean bump.
	console.log(`Updating package versions to ${version}…`);
	const familyTargets = await releaseTargets(".", family.id);

	await $`sd '"version": "[^"]+"' ${`"version": "${version}"`} ${familyTargets}`;

	// Verify
	console.log("  Verifying versions:");
	for (const pkgPath of familyTargets) {
		const pkgJson = await Bun.file(pkgPath).json();
		console.log(`    ${pkgJson.name}: ${pkgJson.version}`);
	}
	console.log();

	// Update catalog entries that belong to this family. A blanket
	// `@musepi/*` rewrite would also move other lines that happen to share
	// the catalog (the TUI renderer is one: it is excluded from product
	// and has its own tag prefix), and bun install then fails looking for
	// a version that package does not have.
	console.log("Updating root catalog versions...");
	const familyNames = new Set<string>();
	for (const pkgPath of familyTargets) {
		const pkgJson = await Bun.file(pkgPath).json();
		if (typeof pkgJson.name === "string") familyNames.add(pkgJson.name);
	}
	let rootPkgRaw = await Bun.file("package.json").text();
	rootPkgRaw = rootPkgRaw.replace(/("@musepi\/[^"]+":\s*)"[^"]+"/g, (match, prefix: string) => {
		const name = prefix.match(/"(@musepi\/[^"]+)":/)?.[1];
		if (name !== undefined && familyNames.has(name)) return `${prefix}"${version}"`;
		return match;
	});
	await Bun.write("package.json", rootPkgRaw);
	console.log("  Updated root catalog entries in this family");

	// Steps 3–4 write surfaces that belong to particular lines. A release syncs
	// only its own family's surfaces: the terminal renderer shipping a patch must
	// not move the Rust workspace version or the website's fallback, and the
	// mobile shell's number lives in gradle rather than in any of them.
	const syncs = (surface: ReleaseSurface) => family.surfaces.includes(surface);

	if (syncs("rust-workspace")) {
		// 3. Update Rust workspace version
		console.log(`Updating Rust workspace version to ${version}…`);
		await $`sd '^version = "[^"]+"' ${`version = "${version}"`} Cargo.toml`;

		// Verify
		const cargoToml = await Bun.file("Cargo.toml").text();
		const versionMatch = cargoToml.match(/^\[workspace\.package\][\s\S]*?^version = "([^"]+)"/m);
		if (versionMatch) {
			console.log(`  workspace: ${versionMatch[1]}`);
		}

		// List crates using workspace version
		for await (const cargoPath of cargoTomlGlob.scan(".")) {
			const content = await Bun.file(cargoPath).text();
			if (content.includes("version.workspace = true")) {
				const nameMatch = content.match(/^name = "([^"]+)"/m);
				if (nameMatch) {
					console.log(`  ${nameMatch[1]}: ${version} (workspace)`);
				}
			}
		}
		console.log();
	}

	if (syncs("natives-sentinel")) {
		// 3b. Rename the pi-natives version sentinel so any `.node` left on disk from
		// a previous release physically cannot expose the symbol the new `index.js`
		// expects. The JS loader derives `VERSION_SENTINEL_EXPORT` from `package.json`
		// at runtime, so the only thing that has to move on the Rust side is the
		// `js_name = "__piNativesV…"` literal. `gen-enums.ts` regenerates the matching
		// entries in `packages/natives/native/{index.d.ts,index.js}` on the next napi
		// build, but bump them here too so the committed surface tracks the version
		// without waiting for a local rebuild on the release host.
		console.log(`Bumping pi-natives version sentinel to v${version}…`);
		const sentinelJsId = version.replace(/[^A-Za-z0-9]/g, "_");
		const sentinelName = `__piNativesV${sentinelJsId}`;
		const sentinelFiles = [
			"crates/pi-natives/src/lib.rs",
			"packages/natives/native/index.d.ts",
			"packages/natives/native/index.js",
		];
		await $`sd '__piNativesV[A-Za-z0-9_]+' ${sentinelName} ${sentinelFiles}`;
		const libRs = await Bun.file("crates/pi-natives/src/lib.rs").text();
		if (!libRs.includes(`js_name = "${sentinelName}"`)) {
			console.error(
				`Error: pi-natives version sentinel did not move to ${sentinelName} in crates/pi-natives/src/lib.rs. ` +
					"The `__piNativesV…` literal may have been removed or renamed; restore it before releasing.",
			);
			process.exit(1);
		}
		console.log(`  sentinel: ${sentinelName}\n`);
	}

	if (syncs("android")) {
		// 3c. Sync the Android app version. apps/mobile/android/app/build.gradle
		// hardcodes versionCode/versionName — nothing else writes it, so every
		// release used to ship an APK whose versionName lagged the main version
		// (0.4.20's APK still said 0.4.4; 0.4.21's said 0.4.20). This is the
		// mobile line's own surface: versionName follows the mobile family's
		// version, versionCode bumps monotonically (required by Play; the debug
		// APK consumers adb-install also need a strictly larger code to replace).
		console.log(`Syncing Android app version (${gradlePath})…`);
		const gradleRaw = await Bun.file(gradlePath).text();
		const gradleVersionName = gradleRaw.match(/versionName\s+"([^"]+)"/)?.[1];
		const gradleVersionCode = gradleRaw.match(/versionCode\s+(\d+)/)?.[1];
		if (gradleVersionCode === undefined) {
			console.error(
				`Error: versionCode not found in ${gradlePath} — the build.gradle layout may have changed; sync it manually before releasing.`,
			);
			process.exit(1);
		}
		if (gradleVersionName === version) {
			// Idempotent rerun guard: a release that died after this step (e.g.
			// lockfile EPERM) and was re-run must not bump versionCode twice.
			// versionName already at the target means this step already ran.
			console.log(`  already at versionName "${version}", skipping (rerun-safe)\n`);
		} else {
			const nextGradleCode = Number(gradleVersionCode) + 1;
			const gradleNext = gradleRaw
				.replace(/versionCode\s+\d+/, `versionCode ${nextGradleCode}`)
				.replace(/versionName\s+"[^"]+"/, `versionName "${version}"`);
			// The real failure mode is the versionName regex missing after a
			// layout change (versionCode would bump while versionName stays put —
			// a `=== raw` comparison can't see that since versionCode always
			// changes). Verify the written file actually carries the target.
			if (!gradleNext.includes(`versionName "${version}"`)) {
				console.error(
					`Error: gradle versionName literal not replaced in ${gradlePath} (regex mismatch?) — expected "${version}".`,
				);
				process.exit(1);
			}
			await Bun.write(gradlePath, gradleNext);
			console.log(`  versionName "${version}", versionCode ${nextGradleCode}\n`);
		}
	}

	if (syncs("web-fallback")) {
		// 4. Sync the web landing's static version fallback. The page prefers the
		// GitHub API at runtime, but the placeholder is what visitors see when that
		// call is blocked; release checks fail if it lags the app version. It names
		// the desktop release, so only the product line writes it.
		const webIndexPath = "web/index.html";
		const webIndex = await Bun.file(webIndexPath).text();
		const webNext = syncWebFallback(webIndex, version);
		if (webNext !== webIndex) {
			await Bun.write(webIndexPath, webNext);
			console.log(`  web/index.html release placeholder -> v${version}\n`);
		}
	}

	// 4. Regenerate lockfiles
	console.log("Regenerating lockfiles...");
	// 不删 bun.lock：bun 对全新 lockfile 写 lockfileVersion 2，而 bun2nix
	// （nix/bun.nix 的生成器）只支持 v1——删除后重生成会让发版卡死。原位
	// `bun install` 同样全量重解析并按既有格式（v1）回写。
	await $`bun install`;
	// `--workspace`, not `generate-lockfile`. The workspace version bump above
	// changes member manifests, and the lock has to record that — but a release
	// is not the place to re-resolve the dependency graph.
	//
	// `cargo generate-lockfile` re-resolves EVERY dependency to the newest
	// compatible version. That is how 0.5.3 shipped pdf-inspector 1.20.0 ->
	// 1.25.2 with nobody deciding it: the new version widened that crate's
	// OCR-need detection and started discarding text from flagged pages, which
	// changed how PDFs convert. A patch release silently changed native
	// behaviour; the only reason it was caught at all is that a test happened to
	// encode the old answer.
	//
	// `cargo update --workspace` syncs the bumped member versions into
	// Cargo.lock and leaves every third-party pin exactly where it was. Moving
	// one of those is now a separate, reviewable change.
	await $`cargo update --workspace`;
	await generateNixBunDeps(nixBunDepsGenerator);
	console.log();

	if (syncs("changelog")) {
		// 5. Update changelogs
		//
		// The changelog is the product's release notes: the what's-new panel, the
		// OTA notes and the GitHub release body all read its sections. A library
		// release has no section to promote, so promoting one would consume
		// unreleased product notes under a version no user-facing surface ships.
		console.log("Updating CHANGELOGs...");
		const consumed = await consumeFragmentsForRelease();
		if (consumed.consumedFiles.length > 0) {
			console.log(
				`  Consumed ${consumed.consumedFiles.length} fragment(s): ${consumed.addedCount} added, ` +
					`${consumed.skippedDuplicates} duplicate(s) skipped`,
			);
		}
		// Omit `since` so the fixer resolves its own baseline: the `clog` tag (last
		// authoritative rewrite) when newer than `latestTag`, else `latestTag`. This
		// keeps a release run from re-promoting bullets a prior `--recover` restored.
		const fixResult = await runChangelogFixer({});
		for (const fixed of fixResult.changedFiles) {
			console.log(
				`  Fixed ${fixed.path}: ${fixed.promotedItems} promoted, ` +
					`${fixed.mergedDuplicateHeadings} duplicate heading(s) merged, ` +
					`${fixed.removedEmptyHeadings} empty heading(s) removed`,
			);
		}
		await updateChangelogsForRelease(version);
		const archived = await enforceChangelogArchiveBudget();
		if (archived.movedVersions.length > 0) {
			console.log(
				`  Archived ${archived.movedVersions.join(", ")} -> CHANGELOG.archive.md ` +
					`(main: ${Math.round(archived.mainBytes / 1024)} KB)`,
			);
		}
		const recent = await writeRecentChangelog();
		console.log(`  Generated ${recent.path} (${Math.round(recent.bytes / 1024)} KB)`);
		console.log();
	}

	// 6. Run checks
	console.log("Running checks...");
	await $`bun run check`;
	console.log();

	// 7. Commit
	console.log("Committing...");
	await git(["add", "."]);
	if ((await git(["diff", "--cached", "--name-only"]).text()).trim()) {
		await git(["commit", "-m", `chore: bump version to ${version}`]);
	} else {
		console.log("  Version already committed; skipping empty commit");
	}
	console.log();

	// 8. Tag, then push branch + tag atomically — pushing the tag by object id.
	//
	// This repo is in the global `[maintenance] repo = …` list, so a scheduled
	// `git maintenance run` fetches origin with `fetch.pruneTags=true` (set
	// globally) and deletes any local tag not yet on the remote — i.e. the
	// brand-new release tag. The `-c fetch.pruneTags=false` on our git wrapper
	// only governs our own git calls, not the concurrent maintenance process, so
	// a local tag ref may vanish before or while the push resolves it.
	//
	// A bare push refspec (`refs/tags/v…` with no `:dst`) re-resolves the tag on
	// disk during refspec matching (git's remote.c:match_explicit); if the prune
	// lands in that window git dies with
	// "refs/tags/v… cannot be resolved to branch", and if it lands before the
	// push it dies with "src refspec … does not match any". We sidestep both by
	// pushing the HEAD commit object id straight into the remote tag ref
	// (`<sha>:refs/tags/v…`): the push has no dependency on a local tag, and the
	// commit is reachable from main so maintenance cannot prune it. The local
	// tag we still create is only for `git describe`; losing it is harmless. The
	// default Git LFS pre-push hook uploads the branch's LFS objects as part of
	// this same atomic push — no separate `git lfs push` is needed.
	console.log("Tagging and pushing to remote...");
	// The tag carries the line's prefix so two lines cannot collide on one ref.
	// `product` keeps the bare `v` its download URLs and OTA feed already use;
	// the others publish under their own name (`mobile-v`, `tui-v`).
	const tagRef = `${family.tagPrefix}${version}`;
	const sha = (await git(["rev-parse", "HEAD"]).text()).trim();
	await git(["tag", "-f", tagRef]);
	await git(["push", "--atomic", "origin", "refs/heads/main:refs/heads/main", `${sha}:refs/tags/${tagRef}`]);
	console.log();

	// 9. Watch CI
	console.log("Watching CI...");
	const success = await watchCI();

	if (success) {
		console.log(`=== Released ${tagRef} ===`);
		if (family.id === "product" && !tagRef.includes("-beta.")) {
			// CI success is not the finish line: the TUI upload, the desktop
			// publish and the OTA manifest come from different jobs and tags.
			// A missing final surface is better caught here than by a user.
			console.log("Verifying the published release surfaces...");
			const verified = await $`bun scripts/release-verify.ts ${tagRef}`.nothrow();
			if (verified.exitCode !== 0) {
				console.error("Release verification failed for the surfaces listed above.");
				process.exit(1);
			}
		}
	} else {
		// CI's `concurrency` block (.github/workflows/ci.yml) recognizes a
		// release run by its `chore: bump version to vX.Y.Z` subject (#2564),
		// so retries that keep that subject also get the per-sha, never-cancel
		// group. Reword the body, not the subject.
		console.log("\nTo retry after fixing (repeat until CI passes):");
		console.log(`  git commit -m "chore: bump version to ${version}" -m "<what was fixed>"`);
		console.log(`  git tag -f ${tagRef}`);
		console.log(
			`  git push --atomic origin refs/heads/main:refs/heads/main "+$(git rev-parse HEAD):refs/tags/${tagRef}"`,
		);
		console.log("  bun scripts/release.ts watch");
		process.exit(1);
	}
}

// =============================================================================
// Main
// =============================================================================

if (import.meta.main) {
	const argv = process.argv.slice(2);
	const familyAt = argv.indexOf("--family");
	const family = familyAt === -1 ? undefined : argv[familyAt + 1];

	if (familyAt !== -1) {
		if (family === undefined) {
			console.error("Error: --family requires a version family id");
			process.exit(1);
		}
		argv.splice(familyAt, 2);
	}

	const arg = argv[0];

	if (!arg) {
		console.error("Usage:");
		console.error("  bun scripts/release.ts <version|major|minor|patch> [--family <id>]");
		console.error("  bun scripts/release.ts watch");
		console.error(`  ${TAG_USAGE}`);
		console.error("");
		console.error(`  --family advances one version line instead of the default (${RELEASED_FAMILY}):`);
		for (const candidate of VERSION_FAMILIES) {
			console.error(
				`    ${candidate.id.padEnd(14)} ${candidate.released ? "releasable" : "not releasable"} — ${candidate.rationale}`,
			);
		}
		process.exit(1);
	}

	if (arg === "watch") {
		await cmdWatch();
	} else if (arg === "tag") {
		// Retagging is the path that skips the atomic bump+tag push, so it is
		// the one that needs a pre-tag gate: only a commit whose own main CI
		// run already passed may receive the tag.
		const tag = argv[1];
		if (!tag) {
			console.error(`Usage: ${TAG_USAGE}`);
			process.exit(1);
		}
		await cmdTag(tag, argv[2]);
	} else if (arg === "major" || arg === "minor" || arg === "patch" || validateExplicitVersion(arg) !== null) {
		await cmdRelease(arg, family);
	} else {
		console.error(`Unknown command or invalid version: ${arg}`);
		console.error("Usage:");
		console.error("  bun scripts/release.ts <version|major|minor|patch> [--family <id>]");
		console.error("  bun scripts/release.ts watch");
		console.error(`  ${TAG_USAGE}`);
		process.exit(1);
	}
}

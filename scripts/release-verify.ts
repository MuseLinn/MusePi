#!/usr/bin/env bun
/**
 * Verify that a published release agrees with every surface that describes it,
 * and recover the one gap that can be repaired without a new release.
 *
 * A release is not done when one workflow reports success. The same version
 * has to line up across several publishers that can finish apart or be moved
 * independently: the GitHub release's own assets and notes, the OTA manifest
 * (`update-manifest.json`), the CHANGELOG section on main, and the website's
 * static `data-release-version` fallback (which Pages serves verbatim). In the
 * v0.8.2 cycle the release was published without its TUI binaries because a
 * surface-skipped CI run never reached the release jobs; nothing looked at the
 * published release afterwards, so the gap was found by hand.
 *
 * `verifyRelease` is the pure check; the CLI runs it against GitHub and the
 * checked-out main tree. With `--recover-tui`, and only when every problem is a
 * missing TUI bundle asset (the standalone binaries, the browser-relay zip,
 * `SHA256SUMS.txt`), it hands the tag to `ci-tui-release-recover.ts`, which
 * dispatches `ci.yml` on the tag when no run is publishing and the assets are
 * still absent. Everything else is reported and exits non-zero; this script
 * never edits main and never creates or replaces a release.
 */

import { recoverTuiRelease } from "./ci-tui-release-recover";

export interface ReleaseProblem {
	code: string;
	message: string;
	/** Set on `missing-asset` problems: the asset's release file name. */
	asset?: string;
}

export interface ReleaseSnapshot {
	tag: string;
	isDraft: boolean;
	isPrerelease: boolean;
	assets: string[];
	body: string;
}

export interface ReleaseManifest {
	version?: string;
	notes?: string;
}

export interface ReleaseEvidence {
	release: ReleaseSnapshot | null;
	/** `tag_name` of the latest published (non-draft, non-prerelease) release. Undefined when unknown. */
	latestTag?: string;
	manifest: ReleaseManifest | null;
	/** Texts of the `data-release-version` placeholders in the site's index.html on main. */
	webFallbacks: readonly string[];
	/** Whether `CHANGELOG.musepi.md` on main carries the `## [<version>] - …` heading. */
	changelogHasHeading: boolean;
}

/**
 * Assets that ride with the standalone TUI binaries in `release_github`.
 * Losing any of them means the TUI upload did not happen and the release job
 * can be re-dispatched on the tag.
 */
export const TUI_BUNDLE_ASSETS = [
	"musepi-darwin-arm64",
	"musepi-linux-x64",
	"musepi-linux-arm64",
	"musepi-linux-musl-x64",
	"musepi-linux-musl-arm64",
	"musepi-windows-x64.exe",
	"musepi-browser-relay-extension.zip",
	"SHA256SUMS.txt",
] as const;

export function isTuiBundleAsset(name: string): boolean {
	return (TUI_BUNDLE_ASSETS as readonly string[]).includes(name);
}

/** Every asset a stable `v<version>` release must carry. */
export function expectedReleaseAssets(version: string): string[] {
	return [
		`MusePi-${version}-arm64.dmg`,
		`MusePi-${version}-arm64-mac.zip`,
		`MusePi-${version}-setup.exe`,
		`MusePi-${version}-arm64-setup.exe`,
		`MusePi-${version}-x86_64.AppImage`,
		`MusePi-${version}-arm64.AppImage`,
		`MusePi-${version}-amd64.deb`,
		`MusePi-${version}-arm64.deb`,
		"latest.yml",
		"latest-linux.yml",
		"latest-linux-arm64.yml",
		"latest-mac.yml",
		"update-manifest.json",
		...TUI_BUNDLE_ASSETS,
	];
}

/** `<version>` of a stable `v<X.Y.Z>` release tag, or null for anything else. */
export function stableReleaseVersion(tag: string): string | null {
	const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
	return match ? match[1]! : null;
}

/**
 * Compare a published release against the evidence from the other surfaces.
 * Returns an empty list only when every surface agrees.
 */
export function verifyRelease(tag: string, evidence: ReleaseEvidence): ReleaseProblem[] {
	const version = stableReleaseVersion(tag);
	if (version === null) {
		return [
			{
				code: "unsupported-tag",
				message: `Only stable v<X.Y.Z> releases are verified here; ${tag} is a beta or another release line.`,
			},
		];
	}
	const problems: ReleaseProblem[] = [];
	const push = (code: string, message: string, asset?: string) =>
		problems.push({ code, message, ...(asset ? { asset } : {}) });

	const release = evidence.release;
	if (release === null) {
		push("release-missing", `No GitHub release exists for ${tag}.`);
		return problems;
	}
	if (release.tag !== tag) {
		push("release-tag", `The release lookup returned ${release.tag} instead of ${tag}.`);
	}
	if (release.isDraft) push("draft", `${tag} is still a draft.`);
	if (release.isPrerelease) push("prerelease", `${tag} is marked as a prerelease.`);
	if (evidence.latestTag !== undefined && evidence.latestTag !== tag) {
		push("not-latest", `The latest published release is ${evidence.latestTag}, not ${tag}.`);
	}

	const present = new Set(release.assets);
	for (const asset of expectedReleaseAssets(version)) {
		if (!present.has(asset)) push("missing-asset", `Missing release asset: ${asset}`, asset);
	}

	if (evidence.manifest === null) {
		push("manifest-missing", "update-manifest.json is missing or unreadable.");
	} else {
		if (evidence.manifest.version !== version) {
			push(
				"manifest-version",
				`update-manifest.json says version ${evidence.manifest.version ?? "(none)"}, expected ${version}.`,
			);
		}
		const notes = evidence.manifest.notes ?? "";
		if (!notes.includes(`## [${version}]`)) {
			push("manifest-notes", `update-manifest.json notes do not carry the "## [${version}]" heading.`);
		}
		if (!notes.includes("本次发布：")) {
			push("manifest-notes", "update-manifest.json notes have no 本次发布 counts line.");
		}
	}

	if (!release.body.includes("What's in this release:") && !release.body.includes("本次发布：")) {
		push("body-counts", "The release body has no release summary counts line.");
	}
	if (!release.body.includes(`mobile-v${version}/`)) {
		push("body-android-link", `The release body does not link the Android package under mobile-v${version}/.`);
	}

	if (evidence.webFallbacks.length === 0) {
		push("web-fallback", "web/index.html carries no data-release-version placeholder.");
	} else {
		const stale = evidence.webFallbacks.filter(value => value !== `v${version}`);
		if (stale.length > 0) {
			push(
				"web-fallback",
				`web/index.html on main advertises ${[...new Set(stale)].join(", ")}, expected v${version}.`,
			);
		}
	}

	if (!evidence.changelogHasHeading) {
		push("changelog-heading", `CHANGELOG.musepi.md on main has no "## [${version}] - " section.`);
	}

	return problems;
}

/** True when the only gaps are missing TUI bundle assets (the recoverable case). */
export function isTuiOnlyGap(problems: readonly ReleaseProblem[]): boolean {
	return (
		problems.length > 0 &&
		problems.every(problem => problem.code === "missing-asset" && isTuiBundleAsset(problem.asset ?? ""))
	);
}

export interface VerifyCliOptions {
	tag?: string;
	latest: boolean;
	recoverTui: boolean;
}

export function parseVerifyArgs(argv: readonly string[]): VerifyCliOptions | string {
	let tag: string | undefined;
	let latest = false;
	let recoverTui = false;
	for (const arg of argv) {
		if (arg === "--latest") latest = true;
		else if (arg === "--recover-tui") recoverTui = true;
		else if (arg.startsWith("-")) return `Unknown option: ${arg}`;
		else if (tag === undefined) tag = arg;
		else return `Unexpected argument: ${arg}`;
	}
	if (latest && tag !== undefined) return "Pass either a tag or --latest, not both.";
	if (!latest && tag === undefined) return "Pass a release tag (v<X.Y.Z>) or --latest.";
	return { tag, latest, recoverTui };
}

const WEB_FALLBACK = /data-release-version[^>]*>(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;

function releaseFromApi(payload: Record<string, unknown>): ReleaseSnapshot {
	const assets = Array.isArray(payload.assets)
		? payload.assets
				.filter(
					(asset): asset is { name: string } =>
						typeof asset === "object" && asset !== null && typeof (asset as { name?: unknown }).name === "string",
				)
				.map(asset => asset.name)
		: [];
	return {
		tag: typeof payload.tag_name === "string" ? payload.tag_name : "",
		isDraft: payload.draft === true,
		isPrerelease: payload.prerelease === true,
		assets,
		body: typeof payload.body === "string" ? payload.body : "",
	};
}

async function resolveTagCommit(
	repository: string,
	tag: string,
	headers: Record<string, string>,
	fetchImpl: typeof fetch,
): Promise<string> {
	const base = `https://api.github.com/repos/${repository}`;
	const refResponse = await fetchImpl(`${base}/git/ref/tags/${encodeURIComponent(tag)}`, { headers });
	if (!refResponse.ok) throw new Error(`tag ref lookup for ${tag} failed with HTTP ${refResponse.status}`);
	const ref = (await refResponse.json()) as { object?: { type?: string; sha?: string } };
	let sha = ref.object?.sha;
	if (ref.object?.type === "tag" && sha !== undefined) {
		const tagResponse = await fetchImpl(`${base}/git/tags/${sha}`, { headers });
		if (!tagResponse.ok) throw new Error(`annotated tag lookup for ${tag} failed with HTTP ${tagResponse.status}`);
		const annotated = (await tagResponse.json()) as { object?: { sha?: string } };
		sha = annotated.object?.sha;
	}
	if (sha === undefined) throw new Error(`tag ${tag} did not resolve to a commit`);
	return sha;
}

/** One value from the local `gh` CLI; empty when gh is unavailable or unauthenticated. */
async function ghOutput(args: readonly string[]): Promise<string> {
	const result = await Bun.$`gh ${args}`.quiet().nothrow();
	return result.exitCode === 0 ? result.stdout.toString().trim() : "";
}

async function main(): Promise<void> {
	const options = parseVerifyArgs(process.argv.slice(2));
	if (typeof options === "string") {
		console.error(`Error: ${options}`);
		console.error("Usage: bun scripts/release-verify.ts <tag|--latest> [--recover-tui]");
		process.exit(2);
	}
	const repository =
		Bun.env.GITHUB_REPOSITORY ||
		(await ghOutput(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]));
	const token = Bun.env.GH_TOKEN ?? Bun.env.GITHUB_TOKEN ?? (await ghOutput(["auth", "token"]));
	if (!repository || !token) {
		console.error(
			"Error: GITHUB_REPOSITORY and GH_TOKEN (or GITHUB_TOKEN) are required (or an authenticated gh CLI).",
		);
		process.exit(2);
	}
	const headers = {
		Accept: "application/vnd.github+json",
		Authorization: `Bearer ${token}`,
		"X-GitHub-Api-Version": "2022-11-28",
	};
	const base = `https://api.github.com/repos/${repository}`;
	const getJson = async (url: string): Promise<{ status: number; payload: Record<string, unknown> | null }> => {
		const response = await fetch(url, { headers });
		if (response.status === 404) return { status: 404, payload: null };
		if (!response.ok)
			throw new Error(`${url} failed with HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
		return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
	};

	const latestLookup = await getJson(`${base}/releases/latest`);
	const latestTag =
		typeof latestLookup.payload?.tag_name === "string" ? (latestLookup.payload.tag_name as string) : undefined;
	let tag = options.tag;
	let releasePayload: Record<string, unknown> | null = null;
	if (options.latest) {
		tag = latestTag;
		releasePayload = latestLookup.payload;
		if (tag === undefined) {
			console.error("Error: no published (non-prerelease) release exists to verify.");
			process.exit(1);
		}
	} else if (tag !== undefined) {
		const lookup = await getJson(`${base}/releases/tags/${encodeURIComponent(tag)}`);
		releasePayload = lookup.payload;
	}
	if (tag === undefined) {
		console.error("Error: could not determine which release to verify.");
		process.exit(2);
	}

	let manifest: ReleaseManifest | null = null;
	const manifestAsset = Array.isArray(releasePayload?.assets)
		? (releasePayload.assets as { name?: string; browser_download_url?: string }[]).find(
				asset => asset?.name === "update-manifest.json",
			)
		: undefined;
	if (manifestAsset?.browser_download_url) {
		const manifestResponse = await fetch(manifestAsset.browser_download_url, { headers });
		if (manifestResponse.ok) {
			try {
				const parsed = (await manifestResponse.json()) as ReleaseManifest;
				manifest = { version: parsed.version, notes: parsed.notes };
			} catch {
				manifest = null;
			}
		}
	}

	const version = stableReleaseVersion(tag);
	let webFallbacks: string[] = [];
	let changelogHasHeading = false;
	if (version !== null) {
		const html = await Bun.file("web/index.html").text();
		webFallbacks = [...html.matchAll(WEB_FALLBACK)].map(match => match[1]!);
		const changelog = await Bun.file("packages/coding-agent/CHANGELOG.musepi.md").text();
		changelogHasHeading = changelog.split("\n").some(line => line.startsWith(`## [${version}] - `));
	}

	const problems = verifyRelease(tag, {
		release: releasePayload === null ? null : releaseFromApi(releasePayload),
		latestTag,
		manifest,
		webFallbacks,
		changelogHasHeading,
	});

	if (problems.length === 0) {
		console.log(
			`Release ${tag} verified: all expected assets, update manifest, release body, changelog section and website fallback agree.`,
		);
		return;
	}

	console.log(`Release ${tag} has ${problems.length} problem(s):`);
	for (const problem of problems) console.log(`  - [${problem.code}] ${problem.message}`);

	if (options.recoverTui && isTuiOnlyGap(problems)) {
		const sha = await resolveTagCommit(repository, tag, headers, fetch);
		const decision = await recoverTuiRelease({ sha, tag, repository, token });
		console.log(`TUI recovery: ${decision.action} — ${decision.reason}`);
		if (decision.action === "dispatch" || /already carries the TUI assets/.test(decision.reason)) return;
		process.exit(1);
	}
	process.exit(1);
}

if (import.meta.main) {
	await main();
}

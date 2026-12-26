/**
 * The version lines this repository carries, and what holds each one together.
 *
 * One version per package is not one version per repository, and one version
 * per app is not one version per surface either. Each line below is a set of
 * artefacts that must agree with each other; nothing constrains two lines to
 * agree, so a change to one never renumbers another.
 *
 * - `product` — the engine packages, the GUI's client packages, the bundled
 *   plugins and the desktop app. These ship as one artefact: the shell injects
 *   its own version into the daemon it spawns (`daemon.cjs` passes
 *   `MUSEPI_VERSION`), and `shouldRestartDaemon` compares the two and restarts
 *   on a mismatch, so a daemon and a shell from different lines would restart
 *   each other forever. The OTA feed and the installer names are keyed to the
 *   same number.
 * - `mobile` — the Capacitor shell. It bundles the client packages rather than
 *   depending on them (its build copies `packages/client-core/dist` into the
 *   app's `webDir`), and its only version contract is Android's own
 *   `versionName`/`versionCode` pair. Nothing reads the desktop's OTA feed for
 *   updates: the app shows notes from it, and Capgo drives the install.
 * - `tui` — the terminal renderer. It is a library the engine imports; a
 *   library's version is not contractually equal to its consumer's.
 * - `tooling` — developer tooling. Never published, never shipped.
 * - `harmony-shell` — packaged by its own toolchain, on its own cadence.
 *
 * `scripts/release.ts` advances the family it is told to, and
 * `scripts/check-version-coherence.ts` enforces every family's invariant; both
 * read the families from here, so a member added to one is covered by the other
 * without a second list to keep in sync.
 */

import { Glob } from "bun";

/** One version line and the manifests that belong to it. */
export interface VersionFamily {
	/** Identifier used in output and error messages. */
	readonly id: string;
	/** Manifest globs, relative to the repository root. */
	readonly patterns: readonly string[];
	/**
	 * Manifests this family's globs would otherwise select but which belong to
	 * another line. `packages/*` reaches every package, including ones a narrower
	 * line owns, so a family that selects a directory tree states what it hands
	 * over. The gate refuses a manifest claimed by two lines, which is what keeps
	 * this list honest.
	 */
	readonly excludes?: readonly string[];
	/**
	 * Whether every member must carry one version. A lockstep family names its
	 * release with a single tag, so a member on another version would ship
	 * bytes that tag does not describe.
	 */
	readonly lockstep: boolean;
	/**
	 * The member whose version the rest of a lockstep family follows. An
	 * explicit anchor beats a majority vote: most members of the product family
	 * are bundled plugins, so a bump that skipped one nested glob leaves the
	 * plugins in the majority and the shipped app in the minority.
	 */
	readonly anchor?: string;
	/** Whether a release may advance this family. */
	readonly released: boolean;
	/**
	 * Tag prefix a release of this family cuts, without the version. Each line
	 * tags its own artefacts: `v0.8.0` names the desktop release, and a mobile
	 * release must not reuse that name because the tag is what download URLs and
	 * the OTA feed resolve against.
	 */
	readonly tagPrefix: string;
	/**
	 * Surfaces outside `patterns` whose version this line also drives. A release
	 * syncs only its own family's surfaces, which is why advancing the terminal
	 * renderer cannot rewrite the Rust workspace version or the website fallback.
	 */
	readonly surfaces: readonly ReleaseSurface[];
	/** Why the line exists; printed when a member drifts. */
	readonly rationale: string;
}

/** A version written somewhere other than a workspace manifest. */
export type ReleaseSurface =
	/** `apps/mobile/android/app/build.gradle` — `versionName` follows, `versionCode` increments. */
	| "android"
	/** `apps/harmony/AppScope/app.json5` — `versionName` follows, `versionCode` is a positive integer. */
	| "harmony"
	/** `Cargo.toml` `[workspace.package]` version. */
	| "rust-workspace"
	/** The `__piNativesV…` sentinel that rejects a stale `.node` on disk. */
	| "natives-sentinel"
	/** The `data-release-version` fallback in `web/index.html`. */
	| "web-fallback"
	/** The single `CHANGELOG.musepi.md` release section. */
	| "changelog";

export const HARMONY_APP_CONFIG_PATH = "apps/harmony/AppScope/app.json5";

export interface HarmonyAppVersion {
	readonly versionName: string | null;
	readonly versionCode: number | null;
}

/**
 * Read `versionName` and `versionCode` from `apps/harmony/AppScope/app.json5`.
 * Returns `null` when the file is absent (e.g. minimal workspace fixtures).
 */
export async function readHarmonyAppVersion(root: string): Promise<HarmonyAppVersion | null> {
	const file = Bun.file(`${root}/${HARMONY_APP_CONFIG_PATH}`);
	if (!(await file.exists())) return null;
	const text = await file.text();
	const versionName = /"versionName"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? null;
	const rawCode = /"versionCode"\s*:\s*(-?\d+)/.exec(text)?.[1];
	const versionCode = rawCode !== undefined ? Number.parseInt(rawCode, 10) : null;
	return { versionName, versionCode };
}

/** One manifest a family selects. */
interface FamilyMember {
	/** Repository-relative path, with forward slashes. */
	readonly path: string;
	readonly name: string;
	readonly version: string;
	readonly private: boolean;
}

/** A member whose version breaks its family's invariant. */
export interface VersionViolation {
	readonly family: string;
	readonly member: FamilyMember;
	/** The version the family agrees on, or `null` when it agrees on none. */
	readonly expected: string | null;
	readonly rationale: string;
}

/**
 * Every version line.
 *
 * `product` is the only line a release advances by default. `mobile` and `tui`
 * exist as separate lines precisely so a client-only week does not renumber
 * them: neither has a contractual version relationship with the desktop app or
 * with each other, and forcing one would make every client change a release of
 * three artefacts.
 */
export const VERSION_FAMILIES: readonly VersionFamily[] = [
	{
		id: "product",
		patterns: [
			"packages/*/package.json",
			"packages/client/*/package.json",
			"packages/coding-agent/src/plugins/*/*/package.json",
			"apps/desktop/package.json",
		],
		// `packages/*` reaches these too; they are their own lines below.
		excludes: ["packages/tui/package.json"],
		lockstep: true,
		anchor: "packages/coding-agent/package.json",
		released: true,
		tagPrefix: "v",
		surfaces: ["rust-workspace", "natives-sentinel", "web-fallback", "changelog"],
		rationale:
			"the shell injects its version into the daemon it spawns and restarts a daemon that disagrees, so the engine, the GUI packages, the bundled plugins and the desktop app are one release",
	},
	{
		id: "mobile",
		patterns: ["apps/mobile/package.json"],
		lockstep: true,
		anchor: "apps/mobile/package.json",
		released: true,
		tagPrefix: "mobile-v",
		// Android is the only surface: versionName is what the installed app and
		// the store report, and versionCode is what a reinstall compares. The
		// manifest's version mirrors it so the workspace stays uniform, but the
		// gradle file is the one the release writes last and verifies.
		surfaces: ["android"],
		rationale:
			"the Capacitor shell bundles the client packages instead of depending on them, and Android's versionName/versionCode pair is its only version contract",
	},
	{
		id: "tui",
		patterns: ["packages/tui/package.json"],
		lockstep: true,
		anchor: "packages/tui/package.json",
		released: true,
		tagPrefix: "tui-v",
		// The renderer ships as a library on npm and inside the engine; neither
		// reads the Rust workspace version, the website fallback or the product
		// changelog, so a renderer release touches none of them.
		surfaces: [],
		rationale:
			"the terminal renderer is a library the engine imports; a library's version is not contractually equal to its consumer's",
	},
	{
		id: "tooling",
		patterns: ["tools/*/package.json"],
		lockstep: false,
		released: false,
		tagPrefix: "tooling-v",
		surfaces: [],
		rationale: "developer tooling is never published or shipped, so it does not move with the product",
	},
	{
		id: "harmony-shell",
		patterns: ["apps/harmony/package.json"],
		lockstep: true,
		anchor: "apps/harmony/package.json",
		released: false,
		tagPrefix: "harmony-v",
		surfaces: ["harmony"],
		rationale:
			"the HarmonyOS shell is packaged by its own toolchain on its own cadence, and AppScope/app.json5 carries its versionName/versionCode contract",
	},
] as const;

/** The family a plain `release` run advances. */
export const RELEASED_FAMILY = "product";

/** A version npm and the release tag can both spell. */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Read one family's members.
 *
 * Private members are included: they are bundled into the shipped artefacts,
 * so their version is what a user sees in the plugin list even though npm
 * never sees them.
 * @param root - repository root.
 * @param family - the family to resolve.
 * @returns Members sorted by path.
 */
async function familyMembers(root: string, family: VersionFamily): Promise<FamilyMember[]> {
	const paths = new Set<string>();
	for (const pattern of family.patterns) {
		for await (const relative of new Glob(pattern).scan(root)) paths.add(relative.replaceAll("\\", "/"));
	}
	for (const excluded of family.excludes ?? []) paths.delete(excluded);
	const members: FamilyMember[] = [];
	for (const relative of [...paths].sort()) {
		const manifest = (await Bun.file(`${root}/${relative}`).json()) as {
			name?: unknown;
			version?: unknown;
			private?: unknown;
		};
		members.push({
			path: relative,
			name: typeof manifest.name === "string" ? manifest.name : relative,
			version: typeof manifest.version === "string" ? manifest.version : "",
			private: manifest.private === true,
		});
	}
	if (members.length === 0) throw new Error(`version family ${family.id} matched no manifests`);
	return members;
}

/**
 * Manifests a release rewrites for one family.
 *
 * Private members are included because they are bundled rather than published;
 * excluding them is what left `packages/client/*` and every bundled plugin on
 * an older version while the rest of the workspace advanced.
 * @param root - repository root.
 * @param familyId - the family to bump; defaults to the default release family.
 * @returns Repository-relative manifest paths.
 */
export async function releaseTargets(root: string, familyId: string = RELEASED_FAMILY): Promise<string[]> {
	const family = VERSION_FAMILIES.find(candidate => candidate.id === familyId);
	if (family === undefined) {
		const known = VERSION_FAMILIES.map(candidate => candidate.id).join(", ");
		throw new Error(`unknown version family "${familyId}"; expected one of ${known}`);
	}
	if (!family.released) throw new Error(`version family ${familyId} is not releasable; ${family.rationale}`);
	return (await familyMembers(root, family)).map(member => member.path);
}

/**
 * The version a family carries, read from its anchor.
 *
 * A release refuses to guess: the anchor is the single manifest that says what
 * the line is on, and a family without one has no authoritative number.
 * @param root - repository root.
 * @param familyId - the family to read.
 * @returns The anchor's version.
 */
export async function familyVersion(root: string, familyId: string = RELEASED_FAMILY): Promise<string> {
	const family = VERSION_FAMILIES.find(candidate => candidate.id === familyId);
	if (family === undefined) throw new Error(`unknown version family "${familyId}"`);
	if (family.anchor === undefined) throw new Error(`version family ${familyId} has no anchor version`);
	const members = await familyMembers(root, family);
	return lockstepTarget(family, members) ?? "";
}

/**
 * Every way the tree currently breaks a family invariant.
 *
 * Three failures are reported: an unpublishable version string, a lockstep
 * family whose members disagree, and a manifest claimed by two lines. The
 * second names the version the rest of the family agrees on, so the fix is one
 * edit rather than a search; the third names both claimants, because a package
 * in two lines is bumped by whichever release runs and drifts from the other.
 * @param root - repository root.
 * @returns Violations in family order, then path order.
 */
export async function findVersionViolations(root: string): Promise<VersionViolation[]> {
	const violations: VersionViolation[] = [];
	const claims = new Map<string, string[]>();
	for (const family of VERSION_FAMILIES) {
		const members = await familyMembers(root, family);
		const agreed = lockstepTarget(family, members);
		for (const member of members) {
			const owners = claims.get(member.path);
			if (owners === undefined) claims.set(member.path, [family.id]);
			else owners.push(family.id);

			const unpublishable = !SEMVER.test(member.version);
			if (unpublishable || (family.lockstep && agreed !== null && member.version !== agreed)) {
				violations.push({ family: family.id, member, expected: agreed, rationale: family.rationale });
			}
		}
		if (family.surfaces.includes("harmony") && agreed !== null) {
			const harmonyApp = await readHarmonyAppVersion(root);
			if (harmonyApp !== null) {
				if (harmonyApp.versionName !== agreed) {
					violations.push({
						family: family.id,
						member: {
							path: HARMONY_APP_CONFIG_PATH,
							name: HARMONY_APP_CONFIG_PATH,
							version: harmonyApp.versionName
								? `versionName=${harmonyApp.versionName}`
								: "(missing versionName)",
							private: true,
						},
						expected: agreed,
						rationale: family.rationale,
					});
				}
				if (
					harmonyApp.versionCode === null ||
					!Number.isInteger(harmonyApp.versionCode) ||
					harmonyApp.versionCode <= 0
				) {
					violations.push({
						family: family.id,
						member: {
							path: HARMONY_APP_CONFIG_PATH,
							name: HARMONY_APP_CONFIG_PATH,
							version: `versionCode=${harmonyApp.versionCode ?? "(missing)"}`,
							private: true,
						},
						expected: "positive integer versionCode",
						rationale: family.rationale,
					});
				}
			}
		}
	}
	for (const [path, owners] of [...claims].sort(([left], [right]) => left.localeCompare(right))) {
		if (owners.length < 2) continue;
		violations.push({
			family: owners.join(" + "),
			member: { path, name: path, version: "", private: false },
			expected: null,
			rationale: `claimed by ${owners.join(" and ")}; a manifest belongs to exactly one line, or whichever release runs first renumbers it away from the other`,
		});
	}
	return violations;
}

/**
 * The version a lockstep family should settle on.
 *
 * The anchor decides when the family names one, because the largest group is
 * not the authority: a bump that skips a nested glob leaves the bundled
 * plugins — the bulk of the product family — on the old line while the shipped
 * app sits on the new one, and a vote would drag every consumer backwards. A
 * family without an anchor has no better answer than its majority; an even
 * split has none at all.
 * @param family - the family being checked.
 * @param members - the family's members.
 * @returns The target version, or `null` when nothing can decide it.
 */
function lockstepTarget(family: VersionFamily, members: readonly FamilyMember[]): string | null {
	if (family.anchor !== undefined) {
		const anchor = members.find(member => member.path === family.anchor);
		if (anchor === undefined) throw new Error(`version family ${family.id}: anchor ${family.anchor} is not a member`);
		return anchor.version;
	}
	const counts = new Map<string, number>();
	for (const member of members) counts.set(member.version, (counts.get(member.version) ?? 0) + 1);
	const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1]);
	if (ranked.length === 0) return null;
	if (ranked.length > 1 && ranked[0]![1] === ranked[1]![1]) return null;
	return ranked[0]![0];
}

/**
 * The version lines this repository carries, and what holds each one together.
 *
 * One version per package is not one version per repository. The product
 * surface — engine packages, the desktop and mobile apps, the GUI's client
 * packages, and the bundled plugins — ships as one artefact set, so it carries
 * one version that the GUI/daemon staleness check (`shouldRestartDaemon`) and
 * the OTA feed can compare. Tools are never shipped, and the HarmonyOS shell is
 * packaged by its own toolchain, so each keeps its own line instead of being
 * dragged along by every product release.
 *
 * `scripts/release.ts` bumps the released family and
 * `scripts/check-version-coherence.ts` enforces the invariant; both read the
 * families from here, so a member added to one is covered by the other without
 * a second list to keep in sync.
 */

import { Glob } from "bun";

/** One version line and the manifests that belong to it. */
export interface VersionFamily {
	/** Identifier used in output and error messages. */
	readonly id: string;
	/** Manifest globs, relative to the repository root. */
	readonly patterns: readonly string[];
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
	/** Whether `scripts/release.ts` advances this family. */
	readonly released: boolean;
	/** Why the line exists; printed when a member drifts. */
	readonly rationale: string;
}

/** One manifest a family selects. */
export interface FamilyMember {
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
 * Every version line, in bump order.
 *
 * `product` is the only released line: it is stamped into the desktop and
 * mobile artefacts, the daemon binary, the OTA manifest and the website
 * fallback, so all of them must agree. `tooling` and `harmony-shell` advance
 * on their own schedule and are never touched by a product bump.
 */
export const VERSION_FAMILIES: readonly VersionFamily[] = [
	{
		id: "product",
		patterns: [
			"packages/*/package.json",
			"packages/client/*/package.json",
			"packages/coding-agent/src/plugins/*/*/package.json",
			"apps/desktop/package.json",
			"apps/mobile/package.json",
		],
		lockstep: true,
		anchor: "packages/coding-agent/package.json",
		released: true,
		rationale:
			"one product release ships the engine, both apps, the GUI client packages and the bundled plugins together, and the GUI compares its own version against the daemon's",
	},
	{
		id: "tooling",
		patterns: ["tools/*/package.json"],
		lockstep: false,
		released: false,
		rationale: "developer tooling is never published or shipped, so it does not move with the product",
	},
	{
		id: "harmony-shell",
		patterns: ["apps/harmony/package.json"],
		lockstep: true,
		anchor: "apps/harmony/package.json",
		released: false,
		rationale: "the HarmonyOS shell is packaged by its own toolchain and ships on its own cadence",
	},
] as const;

/** The family the release script advances. */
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
export async function familyMembers(root: string, family: VersionFamily): Promise<FamilyMember[]> {
	const paths = new Set<string>();
	for (const pattern of family.patterns) {
		for await (const relative of new Glob(pattern).scan(root)) paths.add(relative.replaceAll("\\", "/"));
	}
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
 * Manifests the release script rewrites for the released family.
 *
 * Private members are included because they are bundled rather than published;
 * excluding them is what left `packages/client/*` and every bundled plugin on
 * an older version while the rest of the workspace advanced.
 * @param root - repository root.
 * @returns Repository-relative manifest paths.
 */
export async function releaseTargets(root: string): Promise<string[]> {
	const family = VERSION_FAMILIES.find(candidate => candidate.id === RELEASED_FAMILY);
	if (family === undefined) throw new Error(`no version family ${RELEASED_FAMILY}`);
	return (await familyMembers(root, family)).map(member => member.path);
}

/**
 * Every way the tree currently breaks a family invariant.
 *
 * Two failures are reported: an unpublishable version string, and a lockstep
 * family whose members disagree. The second names the version the rest of the
 * family agrees on, so the fix is one edit rather than a search.
 * @param root - repository root.
 * @returns Violations in family order, then path order.
 */
export async function findVersionViolations(root: string): Promise<VersionViolation[]> {
	const violations: VersionViolation[] = [];
	for (const family of VERSION_FAMILIES) {
		const members = await familyMembers(root, family);
		const agreed = lockstepTarget(family, members);
		for (const member of members) {
			const unpublishable = !SEMVER.test(member.version);
			if (unpublishable || (family.lockstep && agreed !== null && member.version !== agreed)) {
				violations.push({ family: family.id, member, expected: agreed, rationale: family.rationale });
			}
		}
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

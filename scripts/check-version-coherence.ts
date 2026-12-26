#!/usr/bin/env bun
/**
 * Gate: every version line holds together.
 *
 * Why a gate: a release bump rewrites manifests from a list of globs, and a
 * glob that misses a directory fails silently — the publish succeeds, the
 * artefact ships, and the only symptom is a version a user reads somewhere else.
 * That is how `packages/coding-agent/src/plugins` stayed on 0.7.7 for
 * fourteen releases while the app moved to 0.7.9: the bundled plugins are not a
 * workspace package pattern, so no list written for `packages/*` ever covered
 * them, and the plugin list shows that stale number to the user.
 *
 * Two invariants are checked, both of which the tree currently violates:
 * every version is one npm and a tag can spell, and every member of a lockstep
 * family carries the family's version. Which families exist, and which member
 * each one follows, lives in `scripts/version-families.ts` so the release
 * script and this gate cannot disagree about the set.
 *
 * `--tag v<version>` checks one more thing the release workflow needs: the tag
 * names a version the released family actually carries. Artefact names come
 * from the manifest while download URLs and update feeds come from the tag, so a
 * tag that names another version ships a build whose own reported version
 * disagrees with the feed — the desktop updater then offers the same "update"
 * forever.
 *
 *   bun scripts/check-version-coherence.ts
 *   bun scripts/check-version-coherence.ts --tag v0.7.9
 *   bun scripts/check-version-coherence.ts --family harmony-shell --tag harmony-v1.0.0
 */
import {
	familyVersion,
	findVersionViolations,
	HARMONY_APP_CONFIG_PATH,
	RELEASED_FAMILY,
	readHarmonyAppVersion,
	VERSION_FAMILIES,
} from "./version-families.ts";

/**
 * Check a release tag against the version the family actually carries.
 *
 * A tag reserves a version for the bytes built from that commit. Without this
 * check, a tag pushed onto a commit whose manifests say another version ships
 * artefacts named after one number and code reporting another: the desktop
 * updater compares `app.getVersion()` against the feed, so a mismatch is a
 * permanent "update available" prompt, and the OTA manifest's download URLs are
 * built from the manifest version while the assets are named after the tag.
 * @param tag - the tag being released, carrying the family's tag prefix.
 * @param familyId - version family to validate against; defaults to the product family.
 * @returns Violations describing the mismatch, empty when the tag is coherent.
 */
async function findTagViolations(root: string, tag: string, familyId: string = RELEASED_FAMILY): Promise<string[]> {
	const family = VERSION_FAMILIES.find(candidate => candidate.id === familyId);
	if (family === undefined) {
		const known = VERSION_FAMILIES.map(candidate => candidate.id).join(", ");
		return [`unknown version family "${familyId}"; expected one of ${known}`];
	}
	const expectedPrefix = family.tagPrefix;
	if (!tag.startsWith(expectedPrefix)) {
		return [`tag "${tag}" must use the ${family.id} release form "${expectedPrefix}<version>"`];
	}
	const tagged = tag.slice(expectedPrefix.length);
	const anchor = await familyVersion(root, family.id);
	const violations: string[] = [];
	// Agreement across the family is the default mode's job; this mode answers one
	// question, whether the tag names the version the line is on.
	if (anchor !== tagged) {
		violations.push(`tag ${tag} names ${tagged}, but version family ${family.id} is on ${anchor}`);
	}
	if (family.surfaces.includes("harmony")) {
		const harmonyApp = await readHarmonyAppVersion(root);
		if (harmonyApp !== null) {
			if (harmonyApp.versionName !== tagged) {
				violations.push(
					`${HARMONY_APP_CONFIG_PATH} says versionName "${harmonyApp.versionName ?? "(missing)"}", expected "${tagged}"`,
				);
			}
			if (
				harmonyApp.versionCode === null ||
				!Number.isInteger(harmonyApp.versionCode) ||
				harmonyApp.versionCode <= 0
			) {
				violations.push(
					`${HARMONY_APP_CONFIG_PATH} has invalid versionCode (${harmonyApp.versionCode ?? "missing"}); expected a positive integer`,
				);
			}
		}
	}
	return violations;
}

const root = process.cwd();
const tagFlag = process.argv.indexOf("--tag");
const requestedTag = tagFlag === -1 ? undefined : process.argv[tagFlag + 1];
const familyFlag = process.argv.indexOf("--family");
const requestedFamily = familyFlag === -1 ? RELEASED_FAMILY : process.argv[familyFlag + 1];

if (familyFlag !== -1 && (requestedFamily === undefined || requestedFamily.startsWith("--"))) {
	console.error("usage: bun scripts/check-version-coherence.ts [--family <id>] [--tag <prefix><version>]");
	process.exit(2);
}

if (tagFlag !== -1) {
	if (requestedTag === undefined || requestedTag.startsWith("--")) {
		console.error("usage: bun scripts/check-version-coherence.ts [--family <id>] [--tag <prefix><version>]");
		process.exit(2);
	}
	const tagViolations = await findTagViolations(root, requestedTag, requestedFamily);
	if (tagViolations.length > 0) {
		console.error("release tag does not match the tree:");
		for (const violation of tagViolations) console.error(`  ${violation}`);
		process.exit(1);
	}
	console.log(`tag ${requestedTag} matches the ${requestedFamily} family`);
	process.exit(0);
}

const violations = await findVersionViolations(root);

if (violations.length === 0) {
	console.log("version families coherent");
	process.exit(0);
}

const byFamily = new Map<string, typeof violations>();
for (const violation of violations) {
	const bucket = byFamily.get(violation.family);
	if (bucket === undefined) byFamily.set(violation.family, [violation]);
	else bucket.push(violation);
}

console.error("version families disagree:");
for (const [family, entries] of byFamily) {
	const expected = entries[0]!.expected;
	console.error(`\n  ${family}: expected ${expected ?? "(no agreed version)"} — ${entries[0]!.rationale}`);
	for (const entry of entries) {
		console.error(`    ${entry.member.path}  ${entry.member.version}`);
	}
}
console.error(
	"\nFix by bumping the family through the release script, or by aligning the listed\n" +
		"manifests when the change is not a release. A new package directory belongs in\n" +
		"the family's globs in scripts/version-families.ts.",
);
process.exit(1);

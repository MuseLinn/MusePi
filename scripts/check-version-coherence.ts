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
 */
import { familyMembers, findVersionViolations, RELEASED_FAMILY, VERSION_FAMILIES } from "./version-families.ts";

/**
 * Check a release tag against the version the family actually carries.
 *
 * A tag reserves a version for the bytes built from that commit. Without this
 * check, a tag pushed onto a commit whose manifests say another version ships
 * artefacts named after one number and code reporting another: the desktop
 * updater compares `app.getVersion()` against the feed, so a mismatch is a
 * permanent "update available" prompt, and the OTA manifest's download URLs are
 * built from the manifest version while the assets are named after the tag.
 * @param tag - the tag being released, with or without its `v` prefix.
 * @returns Violations describing the mismatch, empty when the tag is coherent.
 */
async function findTagViolations(root: string, tag: string): Promise<string[]> {
	const family = VERSION_FAMILIES.find(candidate => candidate.id === RELEASED_FAMILY);
	if (family === undefined) throw new Error(`no version family ${RELEASED_FAMILY}`);
	if (!tag.startsWith("v")) return [`tag "${tag}" must use the release form "v<version>"`];
	const tagged = tag.slice(1);
	const members = await familyMembers(root, family);
	const versions = new Set(members.map(member => member.version));
	const violations: string[] = [];
	if (versions.size !== 1) {
		violations.push(
			`the ${RELEASED_FAMILY} family carries ${versions.size} versions (${[...versions].sort().join(", ")}), so no tag names it`,
		);
	}
	if (!versions.has(tagged)) {
		violations.push(
			`tag ${tag} names ${tagged}, but the ${RELEASED_FAMILY} family carries ${[...versions].sort().join(", ")}`,
		);
	}
	return violations;
}

const root = process.cwd();
const tagFlag = process.argv.indexOf("--tag");
const requestedTag = tagFlag === -1 ? undefined : process.argv[tagFlag + 1];

if (tagFlag !== -1) {
	if (requestedTag === undefined) {
		console.error("usage: bun scripts/check-version-coherence.ts [--tag v<version>]");
		process.exit(2);
	}
	const tagViolations = await findTagViolations(root, requestedTag);
	if (tagViolations.length > 0) {
		console.error("release tag does not match the tree:");
		for (const violation of tagViolations) console.error(`  ${violation}`);
		process.exit(1);
	}
	console.log(`tag ${requestedTag} matches the ${RELEASED_FAMILY} family`);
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

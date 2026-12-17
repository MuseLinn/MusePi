#!/usr/bin/env bun
/**
 * Move (or create) a release tag only onto a commit whose main CI is green.
 *
 * `release.ts` cuts a fresh release by pushing the version-bump commit and the
 * tag in one atomic push: that run validates the tagged tree and publishes in
 * the same workflow. Retagging is the other path — after a fix lands on main,
 * the tag is moved onto the newer, already-pushed commit. Nothing validates
 * that commit before the tag push starts the release builds, so tagging a
 * commit whose own main-push CI is red or still running is how a release was
 * once built from a tree that failed a static check, then force-moved again
 * and again.
 *
 * This command is the supported retag path. It refuses unless:
 *
 * 1. the tag names a release line this repository publishes (`v*`,
 *    `mobile-v*`, `tui-v*` plus a version, optionally a numbered beta);
 * 2. the target commit is reachable from `origin/main`;
 * 3. a completed, successful `CI` workflow run for a push to `main` at that
 *    exact commit exists (the ordinary validation run), so the tree has
 *    passed the required check before a tag is put on it.
 *
 * It then creates or moves the local tag and force-pushes only that tag ref
 * (`<sha>:refs/tags/<tag>`), never main. The tag push triggers the release
 * workflows for that line.
 */

/** One row of `gh run list --json …`. */
export interface MainCiRun {
	databaseId: number;
	workflowName: string;
	event: string;
	status: string;
	conclusion: string | null;
	headBranch: string;
	headSha: string;
	url?: string;
}

/** `v0.8.2`, `mobile-v0.8.2`, `tui-v0.1.0`, or a numbered beta of any of them. */
const RELEASE_TAG_PATTERN = /^(?:mobile-v|tui-v|v)\d+\.\d+\.\d+(?:-beta\.\d+)?$/;

export function isReleaseTagName(tag: string): boolean {
	return RELEASE_TAG_PATTERN.test(tag);
}

/**
 * The newest completed, successful main-push `CI` run for exactly `sha`, if
 * one exists. Pull-request runs, tag/matrix dispatches and runs for another
 * commit never qualify: the point is that this exact tree passed the required
 * check on main without a tag.
 */
export function findVerifiedMainCiRun(runs: readonly MainCiRun[], sha: string): MainCiRun | undefined {
	const matching = runs.filter(
		run =>
			run.workflowName === "CI" &&
			run.event === "push" &&
			run.headBranch === "main" &&
			run.headSha === sha &&
			run.status === "completed" &&
			run.conclusion === "success",
	);
	return matching.sort((a, b) => b.databaseId - a.databaseId)[0];
}

/** Why `findVerifiedMainCiRun` found nothing, in terms an operator can act on. */
export function explainUnverifiedMainCi(runs: readonly MainCiRun[], sha: string): string {
	const forCommit = runs.filter(
		run => run.workflowName === "CI" && run.headSha === sha && run.event !== "pull_request",
	);
	if (forCommit.length === 0) {
		return `No CI run exists for ${sha}. Push the commit to main and wait for its CI run before tagging it.`;
	}
	const pending = forCommit.find(run => run.status !== "completed");
	if (pending) {
		return `CI run ${pending.databaseId} for ${sha} is still ${pending.status}: ${pending.url ?? ""}`.trim();
	}
	const failed = forCommit.find(run => run.conclusion !== "success");
	if (failed) {
		return `CI run ${failed.databaseId} for ${sha} concluded ${failed.conclusion ?? "unknown"}: ${failed.url ?? ""}`.trim();
	}
	return `No completed successful CI push run on main exists for ${sha}.`;
}

/** Usage text shared by the CLI and `release.ts tag`. */
export const TAG_USAGE = "bun scripts/release.ts tag <tag> [<sha>]";

export async function cmdTag(tag: string, shaArg: string | undefined): Promise<void> {
	if (!isReleaseTagName(tag)) {
		console.error(
			`Error: "${tag}" is not a release tag (expected v<X.Y.Z>, mobile-v<X.Y.Z> or tui-v<X.Y.Z>, optionally -beta.N).`,
		);
		console.error(`Usage: ${TAG_USAGE}`);
		process.exit(1);
	}
	const git = (args: readonly string[]) =>
		Bun.$`git -c core.fsmonitor=false -c core.untrackedCache=false -c fetch.pruneTags=false ${args}`;

	await git(["fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]).quiet().nothrow();

	let sha: string;
	if (shaArg === undefined) {
		sha = (await git(["rev-parse", "HEAD"]).text()).trim();
	} else {
		const resolved = await git(["rev-parse", "--verify", `${shaArg}^{commit}`])
			.quiet()
			.nothrow()
			.text();
		sha = resolved.trim();
		if (!sha) {
			console.error(`Error: cannot resolve commit "${shaArg}".`);
			process.exit(1);
		}
	}

	const ancestry = await git(["merge-base", "--is-ancestor", sha, "origin/main"]).quiet().nothrow();
	if (ancestry.exitCode !== 0) {
		console.error(`Error: commit ${sha} is not on origin/main. Tags are only moved onto commits already on main.`);
		process.exit(1);
	}

	// No `--workflow` filter: gh resolves that to a workflow id over an extra
	// API call, and the run list is filtered here anyway (workflow name, push
	// event, main branch, exact commit).
	const listed =
		await Bun.$`gh run list --commit ${sha} --limit 50 --json databaseId,workflowName,event,status,conclusion,headBranch,headSha,url`
			.quiet()
			.nothrow();
	const raw = listed.stdout.toString().trim();
	if (listed.exitCode !== 0 || raw === "") {
		console.error(`Error: could not list CI runs for ${sha} (gh run list failed). Is gh authenticated?`);
		console.error(listed.stderr.toString().trim());
		process.exit(1);
	}
	let runs: MainCiRun[];
	try {
		runs = JSON.parse(raw) as MainCiRun[];
	} catch {
		console.error("Error: could not parse the CI run list returned by gh.");
		process.exit(1);
	}

	const verified = findVerifiedMainCiRun(runs, sha);
	if (verified === undefined) {
		console.error(`Refusing to tag ${tag}: ${explainUnverifiedMainCi(runs, sha)}`);
		process.exit(1);
	}

	const before = (
		await git(["rev-parse", "-q", "--verify", `refs/tags/${tag}`])
			.quiet()
			.nothrow()
			.text()
	).trim();
	await git(["tag", "-f", tag, sha]).quiet();
	const pushed = await git(["push", "--force", "origin", `${sha}:refs/tags/${tag}`])
		.quiet()
		.nothrow();
	if (pushed.exitCode !== 0) {
		console.error(`Error: pushing ${tag} failed.`);
		console.error(pushed.stderr.toString().trim());
		process.exit(1);
	}

	console.log(
		before === sha
			? `${tag} already points at ${sha.slice(0, 9)} (CI run ${verified.databaseId} passed); tag re-pushed.`
			: `${tag} moved ${before ? `from ${before.slice(0, 9)} ` : ""}to ${sha.slice(0, 9)}, verified by CI run ${verified.databaseId}: ${verified.url ?? ""}`.trim(),
	);
	console.log("The tag push now starts the release workflows for this tag.");
}

if (import.meta.main) {
	const [tag, sha] = process.argv.slice(2);
	if (!tag) {
		console.error(`Usage: ${TAG_USAGE}`);
		process.exit(1);
	}
	await cmdTag(tag, sha);
}

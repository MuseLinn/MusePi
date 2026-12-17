import { describe, expect, test } from "bun:test";
import { explainUnverifiedMainCi, findVerifiedMainCiRun, isReleaseTagName, type MainCiRun } from "./release-tag";

function run(overrides: Partial<MainCiRun> = {}): MainCiRun {
	return {
		databaseId: 100,
		workflowName: "CI",
		event: "push",
		status: "completed",
		conclusion: "success",
		headBranch: "main",
		headSha: "a".repeat(40),
		url: "https://example.test/actions/runs/100",
		...overrides,
	};
}

describe("isReleaseTagName", () => {
	test("accepts the tags the release workflows publish", () => {
		for (const tag of ["v0.8.2", "mobile-v0.8.2", "tui-v0.1.0", "v0.8.2-beta.1", "mobile-v0.8.2-beta.12"]) {
			expect(isReleaseTagName(tag), tag).toBe(true);
		}
	});

	test("rejects anything that is not a release tag", () => {
		for (const tag of ["", "0.8.2", "v0.8", "v0.8.2-rc.1", "v0.8.2-beta", "nightly", "release-v1.0.0", "v1.2.3.4"]) {
			expect(isReleaseTagName(tag), tag).toBe(false);
		}
	});
});

describe("findVerifiedMainCiRun", () => {
	const sha = "a".repeat(40);

	test("accepts a completed successful CI push run on main for the exact commit", () => {
		const verified = findVerifiedMainCiRun([run({ databaseId: 7, headSha: sha })], sha);
		expect(verified?.databaseId).toBe(7);
	});

	test("picks the newest qualifying run when an older failure exists", () => {
		const runs = [run({ databaseId: 5, headSha: sha, conclusion: "failure" }), run({ databaseId: 9, headSha: sha })];
		expect(findVerifiedMainCiRun(runs, sha)?.databaseId).toBe(9);
	});

	test("refuses a still-running run", () => {
		const runs = [run({ status: "in_progress", conclusion: null })];
		expect(findVerifiedMainCiRun(runs, sha)).toBeUndefined();
	});

	test("refuses a failed or cancelled run", () => {
		for (const conclusion of ["failure", "cancelled", "timed_out", "skipped"]) {
			expect(findVerifiedMainCiRun([run({ conclusion })], sha), conclusion).toBeUndefined();
		}
	});

	test("ignores runs for another commit, another branch, another event or another workflow", () => {
		expect(findVerifiedMainCiRun([run({ headSha: "b".repeat(40) })], sha)).toBeUndefined();
		expect(findVerifiedMainCiRun([run({ headBranch: "feature" })], sha)).toBeUndefined();
		expect(findVerifiedMainCiRun([run({ event: "pull_request" })], sha)).toBeUndefined();
		expect(findVerifiedMainCiRun([run({ event: "workflow_dispatch" })], sha)).toBeUndefined();
		expect(findVerifiedMainCiRun([run({ workflowName: "GUI Desktop Release" })], sha)).toBeUndefined();
	});

	test("explains what is missing so the operator knows what to do next", () => {
		expect(explainUnverifiedMainCi([], sha)).toContain("No CI run exists");
		expect(explainUnverifiedMainCi([run({ status: "in_progress", conclusion: null })], sha)).toContain(
			"still in_progress",
		);
		expect(explainUnverifiedMainCi([run({ conclusion: "failure" })], sha)).toContain("concluded failure");
		expect(explainUnverifiedMainCi([run({ event: "pull_request" })], sha)).toContain("No CI run exists");
	});
});

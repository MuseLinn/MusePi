import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { $ } from "bun";
import * as git from "../src/utils/git";

describe("head.resolveSync stamp cache", () => {
	let repoDir: string | undefined;

	afterEach(async () => {
		if (repoDir) await fs.rm(repoDir, { recursive: true, force: true });
		repoDir = undefined;
	});

	test("a later commit on the same branch is visible without waiting for HEAD to move", async () => {
		repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-head-cache-"));
		await $`git init --initial-branch=main`.cwd(repoDir).quiet();
		await $`git config user.name "Test User"`.cwd(repoDir).quiet();
		await $`git config user.email "test@example.com"`.cwd(repoDir).quiet();
		await fs.writeFile(path.join(repoDir, "file.txt"), "one");
		await $`git add file.txt`.cwd(repoDir).quiet();
		await $`git commit -m "first"`.cwd(repoDir).quiet();

		const first = git.head.resolveSync(repoDir);
		expect(first?.kind).toBe("ref");
		if (first?.kind !== "ref") throw new Error("expected ref head");
		const firstCommit = first.commit;
		expect(firstCommit).toHaveLength(40);

		const cached = git.head.resolveSync(repoDir);
		expect(cached?.commit).toBe(firstCommit);

		await fs.writeFile(path.join(repoDir, "file.txt"), "two");
		await $`git add file.txt`.cwd(repoDir).quiet();
		await $`git commit -m "second"`.cwd(repoDir).quiet();
		const secondSha = (await $`git rev-parse HEAD`.cwd(repoDir).quiet().text()).trim();

		const second = git.head.resolveSync(repoDir);
		expect(second?.kind).toBe("ref");
		expect(second?.commit).toBe(secondSha);
		expect(second?.commit).not.toBe(firstCommit);
	});
});

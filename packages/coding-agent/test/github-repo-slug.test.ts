import { describe, expect, test } from "bun:test";
import { ghRepoFlag, validRepoSlug } from "../src/daemon/services/github-service";

describe("validRepoSlug / ghRepoFlag", () => {
	test("accepts a plain owner/repo slug", () => {
		expect(validRepoSlug("MuseLinn/MusePi")).toBe("MuseLinn/MusePi");
		expect(ghRepoFlag({ repo: "owner/repo.name_1-2" })).toEqual(["--repo", "owner/repo.name_1-2"]);
	});

	test("trims surrounding whitespace", () => {
		expect(validRepoSlug("  owner/repo  ")).toBe("owner/repo");
	});

	test("rejects anything that is not one owner/repo pair", () => {
		for (const bad of ["", "repo", "a/b/c", "/repo", "owner/", "a b/c", "owner/re po", "../etc", "owner//repo"]) {
			expect(validRepoSlug(bad)).toBeNull();
		}
		expect(validRepoSlug(undefined)).toBeNull();
		expect(validRepoSlug(42)).toBeNull();
		expect(validRepoSlug(null)).toBeNull();
	});

	test("flag is empty (cwd resolution) for absent/invalid slugs", () => {
		expect(ghRepoFlag({})).toEqual([]);
		expect(ghRepoFlag({ repo: "not a slug" })).toEqual([]);
		expect(ghRepoFlag({ repo: undefined })).toEqual([]);
	});
});

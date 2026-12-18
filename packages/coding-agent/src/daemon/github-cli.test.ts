import { describe, expect, test } from "bun:test";
import { parseGhUserOutput, parseRemoteOrigin, parseRepoList } from "./github-cli";

describe("parseGhUserOutput (W528)", () => {
	test("reads id, login and email from the three-field NUL output", () => {
		expect(parseGhUserOutput("42\u0000bot\u0000bot@example.com\n")).toEqual({
			userId: 42,
			login: "bot",
			email: "bot@example.com",
		});
	});

	test("keeps login/email when the id is missing or the legacy two-field shape arrives", () => {
		expect(parseGhUserOutput("bot\u0000bot@example.com")).toEqual({
			login: "bot",
			email: "bot@example.com",
		});
		expect(parseGhUserOutput("0\u0000bot\u0000")).toEqual({ login: "bot" });
		expect(parseGhUserOutput("")).toBeNull();
	});
});

describe("parseRemoteOrigin", () => {
	test("https URL with .git suffix", () => {
		expect(parseRemoteOrigin("https://github.com/MuseLinn/MusePi.git")).toEqual({
			host: "github.com",
			slug: "MuseLinn/MusePi",
		});
	});

	test("https URL without suffix and with trailing slash", () => {
		expect(parseRemoteOrigin("https://github.com/owner/repo/")).toEqual({ host: "github.com", slug: "owner/repo" });
	});

	test("ssh scp-like URL", () => {
		expect(parseRemoteOrigin("git@github.com:owner/repo.git")).toEqual({ host: "github.com", slug: "owner/repo" });
	});

	test("ssh URL form", () => {
		expect(parseRemoteOrigin("ssh://git@github.com/owner/repo.git")).toEqual({
			host: "github.com",
			slug: "owner/repo",
		});
	});

	test("enterprise host preserved, credentials stripped", () => {
		expect(parseRemoteOrigin("https://user@ghe.example.com/team/proj.git")).toEqual({
			host: "ghe.example.com",
			slug: "team/proj",
		});
	});

	test("local path and junk fall back to github.com with null slug", () => {
		expect(parseRemoteOrigin("/local/path/repo")).toEqual({ host: "github.com", slug: null });
		expect(parseRemoteOrigin("")).toEqual({ host: "github.com", slug: null });
		expect(parseRemoteOrigin("../relative/repo")).toEqual({ host: "github.com", slug: null });
	});

	test("single-segment path has no slug", () => {
		expect(parseRemoteOrigin("https://github.com/owneronly")).toEqual({ host: "github.com", slug: null });
	});
});

describe("parseRepoList", () => {
	test("maps nameWithOwner rows and drops invalid slugs", () => {
		const stdout = JSON.stringify([
			{
				nameWithOwner: "MuseLinn/MusePi",
				updatedAt: "2026-12-13T00:00:00Z",
				url: "https://github.com/MuseLinn/MusePi",
			},
			{ nameWithOwner: "not a slug", updatedAt: "2026-12-01T00:00:00Z", url: "" },
			{ nameWithOwner: "owner/repo", updatedAt: 42, url: null },
			"junk",
			null,
		]);
		expect(parseRepoList(stdout)).toEqual([
			{
				slug: "MuseLinn/MusePi",
				updatedAt: "2026-12-13T00:00:00Z",
				url: "https://github.com/MuseLinn/MusePi",
			},
			{ slug: "owner/repo", updatedAt: "", url: "" },
		]);
	});

	test("non-array payload parses to an empty list", () => {
		expect(parseRepoList("{}")).toEqual([]);
		expect(parseRepoList("[]")).toEqual([]);
	});

	test("invalid JSON throws so the caller fail-softs with a readable error", () => {
		expect(() => parseRepoList("not json")).toThrow();
	});
});

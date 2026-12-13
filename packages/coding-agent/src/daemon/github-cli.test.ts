import { describe, expect, test } from "bun:test";
import { parseRemoteOrigin } from "./github-cli";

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

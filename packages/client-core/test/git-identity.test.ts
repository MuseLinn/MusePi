import { describe, expect, it } from "bun:test";
import { githubCommitIdentity, githubNoreplyEmail, isValidGitEmail } from "../src/lib/git-identity";

describe("GitHub commit identity helpers", () => {
	it("builds the id-prefixed noreply email when userId is present", () => {
		expect(githubNoreplyEmail({ login: "bot", userId: 42 })).toBe("42+bot@users.noreply.github.com");
		expect(githubCommitIdentity({ login: "bot", userId: 42 })).toEqual({
			name: "bot",
			email: "42+bot@users.noreply.github.com",
		});
	});

	it("falls back to login-only noreply and returns null without a login", () => {
		expect(githubNoreplyEmail({ login: "bot" })).toBe("bot@users.noreply.github.com");
		expect(githubNoreplyEmail({ login: "bot", userId: null })).toBe("bot@users.noreply.github.com");
		expect(githubNoreplyEmail({ login: "  " })).toBeNull();
		expect(githubCommitIdentity({ login: undefined })).toBeNull();
	});

	it("validates manual commit emails", () => {
		expect(isValidGitEmail("42+bot@users.noreply.github.com")).toBe(true);
		expect(isValidGitEmail("alice@example.com")).toBe(true);
		expect(isValidGitEmail("not-an-email")).toBe(false);
		expect(isValidGitEmail("a b@example.com")).toBe(false);
		expect(isValidGitEmail("")).toBe(false);
	});
});

import { describe, expect, test } from "bun:test";
import { buildGithubSummaryPrompt, GitHubService } from "../src/daemon/services/github-service";

describe("GitHubService.summary", () => {
	test("fails fast with no model configured and never reaches gh", async () => {
		const service = new GitHubService({ cwd: () => "/nonexistent-repo" });
		const res = (await service.summary({ kind: "pr", number: 7 })) as { error?: string };
		expect(res.error).toContain("no summary model");
	});

	test("rejects an unknown kind and a non-positive number", async () => {
		const service = new GitHubService({ cwd: () => "/repo" });
		expect(await service.summary({ kind: "wat", number: 1 })).toEqual({ error: "kind required" });
		expect(await service.summary({ kind: "issue", number: 0 })).toEqual({ error: "number required" });
	});
});

describe("buildGithubSummaryPrompt", () => {
	test("carries title, state, diff size and capped body/comments", () => {
		const prompt = buildGithubSummaryPrompt("pr", {
			title: "Fix tray restore",
			state: "OPEN",
			author: { login: "octocat" },
			additions: 209,
			deletions: 65,
			changedFiles: 9,
			body: "x".repeat(7000),
			comments: Array.from({ length: 15 }, (_, i) => ({
				author: { login: `u${i}` },
				body: "y".repeat(800),
			})),
		});
		expect(prompt).toContain("Pull request: Fix tray restore");
		expect(prompt).toContain("+209 −65 across 9 file(s)");
		expect(prompt).toContain("…(truncated)");
		// Body capped at 6000 chars, comments at 10 × ~600 chars.
		expect(prompt.length).toBeLessThan(13_000);
		expect(prompt).not.toContain("@u14");
	});

	test("omits diff line for issues", () => {
		const prompt = buildGithubSummaryPrompt("issue", {
			title: "Bug report",
			state: "CLOSED",
			author: { login: "octocat" },
			body: "It broke.",
			comments: [],
		});
		expect(prompt).toContain("Issue: Bug report");
		expect(prompt).not.toContain("Diff:");
	});
});

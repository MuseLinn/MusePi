import { afterEach, describe, expect, test, vi } from "bun:test";
import { handleGitLab } from "../../../src/web/scrapers/gitlab";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("handleGitLab merge request scraper", () => {
	test("awaits HTML-to-Markdown conversion for MR descriptions instead of printing [object Promise]", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(
			Object.assign(
				async (input: string | Request | URL): Promise<Response> => {
					const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
					if (url.endsWith("/api/v4/projects/org%2Frepo")) {
						return new Response(JSON.stringify({ id: 7 }), {
							status: 200,
							headers: { "content-type": "application/json" },
						});
					}
					if (url.endsWith("/api/v4/projects/7/merge_requests/42")) {
						return new Response(
							JSON.stringify({
								title: "Fix auth flow",
								description: "<p>Fix <strong>auth</strong> flow</p>",
								state: "opened",
								author: { name: "Alice", username: "alice" },
								created_at: "2026-01-01T00:00:00Z",
								updated_at: "2026-01-02T00:00:00Z",
								source_branch: "fix/auth",
								target_branch: "main",
								labels: [],
								upvotes: 1,
								downvotes: 0,
								user_notes_count: 2,
								draft: false,
								merge_status: "can_be_merged",
							}),
							{
								status: 200,
								headers: { "content-type": "application/json" },
							},
						);
					}
					return new Response("not found", { status: 404 });
				},
				{ preconnect: () => {} },
			) as typeof fetch,
		);

		const result = await handleGitLab("https://gitlab.com/org/repo/-/merge_requests/42", 5000);
		expect(result !== null).toBe(true);
		expect(result?.content).toContain("# MR !42: Fix auth flow");
		expect(result?.content).toContain("Fix **auth** flow");
		expect(result?.content).not.toContain("[object Promise]");
	});
});

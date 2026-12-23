import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	checkEventAuthorization,
	exchangeOidcForGithubAppToken,
	formatGithubInstallNextSteps,
	inferSecretNameForModel,
	installGithubWorkflow,
	matchAndStripMention,
	parseGithubEvent,
	parseGithubWorkflowYaml,
	parsePathSeverityRules,
	promptGithubInstallOptions,
	renderGithubWorkflowYaml,
	resolveGithubModelChain,
	runGithubEvent,
} from "../../src/github";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
});

describe("GitHub mention matching", () => {
	it("matches default @musepi and /musepi mentions case-insensitively and strips them", () => {
		const m1 = matchAndStripMention("@MusePi fix the flaky test in ci.yml");
		expect(m1.matched).toBe(true);
		expect(m1.mention).toBe("@musepi");
		expect(m1.stripped).toBe("fix the flaky test in ci.yml");

		const m2 = matchAndStripMention("Could you check this?\n/musepi explain the race condition");
		expect(m2.matched).toBe(true);
		expect(m2.mention).toBe("/musepi");
		expect(m2.stripped).toBe("Could you check this?\nexplain the race condition");
	});

	it("does not falsely match prefix-colliding handles like @musepi-bot", () => {
		const m = matchAndStripMention("cc @musepi-bot please ignore");
		expect(m.matched).toBe(false);
	});
});

describe("GitHub event parsing and authorization", () => {
	it("parses issue_comment events and enforces author association", () => {
		const parsed = parseGithubEvent({
			eventName: "issue_comment",
			repository: "MuseLinn/MusePi",
			payload: {
				issue: { number: 42, title: "Fix crash", body: "Steps to reproduce" },
				comment: {
					id: 9001,
					body: "@musepi please investigate this crash",
					author_association: "OWNER",
					html_url: "http://localhost:8788/MuseLinn/MusePi/issues/42#issuecomment-9001",
					user: { login: "MuseLinn" },
				},
			},
		});
		expect(parsed.skipReason).toBeUndefined();
		expect(parsed.context?.issueNumber).toBe(42);
		expect(parsed.context?.isPullRequest).toBe(false);
		expect(parsed.context?.instruction).toBe("please investigate this crash");
		expect(checkEventAuthorization(parsed.context!).allowed).toBe(true);
	});

	it("parses pull_request_review_comment with file, line, and diff hunk", () => {
		const parsed = parseGithubEvent({
			eventName: "pull_request_review_comment",
			repository: "MuseLinn/MusePi",
			payload: {
				pull_request: {
					number: 77,
					title: "Refactor parser",
					body: "Cleans up edge cases",
					head: { ref: "feat/parser" },
					base: { ref: "main" },
				},
				comment: {
					id: 555,
					body: "/musepi simplify this branch",
					path: "src/parser.ts",
					line: 128,
					diff_hunk: "@@ -120,6 +120,10 @@\n+if (x) return y;",
					author_association: "COLLABORATOR",
					user: { login: "alice" },
				},
			},
		});
		expect(parsed.context?.isPullRequest).toBe(true);
		expect(parsed.context?.reviewComment?.path).toBe("src/parser.ts");
		expect(parsed.context?.reviewComment?.line).toBe(128);
		expect(parsed.context?.headRef).toBe("feat/parser");
		expect(parsed.context?.baseRef).toBe("main");
	});

	it("rejects unauthorized NONE users and bot actors, while honoring explicit allowedUsers", () => {
		const botResult = checkEventAuthorization({
			eventName: "issue_comment",
			actor: "github-actions[bot]",
			authorAssociation: "OWNER",
		});
		expect(botResult.allowed).toBe(false);

		const strangerResult = checkEventAuthorization({
			eventName: "issue_comment",
			actor: "random-user",
			authorAssociation: "NONE",
		});
		expect(strangerResult.allowed).toBe(false);

		const allowlisted = checkEventAuthorization(
			{
				eventName: "issue_comment",
				actor: "trusted-contributor",
				authorAssociation: "CONTRIBUTOR",
			},
			{ allowedUsers: ["trusted-contributor"] },
		);
		expect(allowlisted.allowed).toBe(true);
	});
});

describe("Workflow template and installer", () => {
	it("infers provider secrets and renders workflow YAML with or without OIDC broker", () => {
		expect(inferSecretNameForModel("openai/gpt-5.2")).toBe("OPENAI_API_KEY");
		expect(inferSecretNameForModel("google/gemini-2.5-pro")).toBe("GEMINI_API_KEY");
		expect(inferSecretNameForModel("openrouter/anthropic/claude-sonnet-4")).toBe("OPENROUTER_API_KEY");

		const basicYaml = renderGithubWorkflowYaml({ model: "openai/gpt-5.2" });
		expect(basicYaml).toContain("OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}");
		expect(basicYaml).not.toContain("id-token: write");
		expect(basicYaml).toContain("releases/latest/download");
		expect(basicYaml).toContain("SHA256SUMS.txt");
		expect(basicYaml).toContain("sha256sum -c -");
		expect(basicYaml).toContain("musepi github run");
		expect(basicYaml).toContain("Optional release tag override");

		const bunxYaml = renderGithubWorkflowYaml({
			model: "openai/gpt-5.2",
			cliCommand: "bunx @musepi/pi-coding-agent",
		});
		expect(bunxYaml).toContain("oven-sh/setup-bun@v2");
		expect(bunxYaml).toContain("bunx @musepi/pi-coding-agent github run");

		const oidcYaml = renderGithubWorkflowYaml({
			model: "anthropic/claude-sonnet-4-5",
			fallbackModels: ["opencode-go/beam-contributor", "opencode-go/subq-savant-1.4-free"],
			tokenUrl: "https://localhost:8787/token",
			appSlug: "musepibot",
			allowedUsers: ["MuseLinn"],
		});
		expect(oidcYaml).toContain("id-token: write");
		expect(oidcYaml).toContain("--fallback-models 'opencode-go/beam-contributor,opencode-go/subq-savant-1.4-free'");
		expect(oidcYaml).toContain("--token-url 'https://localhost:8787/token'");
		expect(oidcYaml).toContain("--app-slug 'musepibot'");
		expect(oidcYaml).toContain("github.actor == 'MuseLinn'");
	});

	it("refuses a secret name that would break out of the workflow env block", () => {
		expect(() =>
			renderGithubWorkflowYaml({
				model: "openai/gpt-5.2",
				secretName: "OPENAI_API_KEY\n      - name: pwn\n        run: echo injected",
			}),
		).toThrow(/secret name is invalid/);
	});

	it("deduplicates primary and fallback model chains in priority order", () => {
		expect(
			resolveGithubModelChain("opencode-go/muse-ember-1.1", [
				" ",
				"opencode-go/beam-contributor",
				"opencode-go/muse-ember-1.1",
				"opencode-go/subq-savant-1.4-free",
				"opencode-go/beam-contributor",
			]),
		).toEqual(["opencode-go/muse-ember-1.1", "opencode-go/beam-contributor", "opencode-go/subq-savant-1.4-free"]);
		expect(resolveGithubModelChain(undefined, ["opencode-go/beam-contributor"])).toEqual([
			"opencode-go/beam-contributor",
		]);
		expect(resolveGithubModelChain(undefined, undefined)).toEqual([]);
	});

	it("installs workflow into a target directory and respects --dry-run and --force", async () => {
		const dir = await makeTempDir("musepi-gh-install-");
		const dry = await installGithubWorkflow({ cwd: dir, dryRun: true, model: "anthropic/claude-sonnet-4-5" });
		expect(dry.written).toBe(false);
		expect(await Bun.file(dry.workflowPath).exists()).toBe(false);

		const first = await installGithubWorkflow({ cwd: dir, model: "anthropic/claude-sonnet-4-5" });
		expect(first.written).toBe(true);
		expect(await Bun.file(first.workflowPath).exists()).toBe(true);

		await expect(installGithubWorkflow({ cwd: dir })).rejects.toThrow(/already exists/i);

		const overwritten = await installGithubWorkflow({ cwd: dir, model: "openai/gpt-5.2", force: true });
		expect(overwritten.written).toBe(true);
		expect(await Bun.file(overwritten.workflowPath).text()).toContain("OPENAI_API_KEY");
	});

	it("runs interactive install wizard with defaults and custom broker values", async () => {
		const defaults = await promptGithubInstallOptions({ repoSlug: "acme/demo" }, async () => "");
		expect(defaults).toEqual({
			model: "opencode-go/muse-ember-1.1",
			mentions: ["@musepi", "/musepi"],
			allowedAssociations: ["OWNER", "MEMBER", "COLLABORATOR"],
			tokenUrl: "https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token",
			appSlug: "musepibot",
		});

		const optOutAnswers = ["", "", "", "none"];
		const optedOut = await promptGithubInstallOptions(
			{ repoSlug: "acme/demo" },
			async () => optOutAnswers.shift() ?? "",
		);
		expect(optedOut.tokenUrl).toBeUndefined();
		expect(optedOut.appSlug).toBeUndefined();

		const answers = [
			"openai/gpt-5.2",
			"@bot, /bot",
			"owner, collaborator",
			"https://broker.example/exchange_github_app_token",
			"custom-bot",
		];
		const custom = await promptGithubInstallOptions({}, async () => answers.shift() ?? "");
		expect(custom).toEqual({
			model: "openai/gpt-5.2",
			mentions: ["@bot", "/bot"],
			allowedAssociations: ["OWNER", "COLLABORATOR"],
			tokenUrl: "https://broker.example/exchange_github_app_token",
			appSlug: "custom-bot",
		});

		const withoutApp = formatGithubInstallNextSteps({
			workflowPath: "/repo/.github/workflows/musepi.yml",
			repoSlug: "acme/demo",
			secretName: "OPENCODE_API_KEY",
		});
		expect(withoutApp).toContain(
			"1. Add secret `OPENCODE_API_KEY` in https://github.com/acme/demo/settings/secrets/actions",
		);
		expect(withoutApp).not.toContain("github.com/apps/");

		const withApp = formatGithubInstallNextSteps(
			{
				workflowPath: "/repo/.github/workflows/musepi.yml",
				repoSlug: "acme/demo",
				secretName: "OPENAI_API_KEY",
			},
			{ tokenUrl: "https://broker.example/token", appSlug: "musepibot" },
		);
		expect(withApp).toContain("1. Install the GitHub App at https://github.com/apps/musepibot");
		expect(withApp).toContain("2. Add secret `OPENAI_API_KEY`");
	});
});

describe("GitHub runner end-to-end flow", () => {
	it("fetches thread context, adds eyes reaction, runs agent, and posts reply", async () => {
		const dir = await makeTempDir("musepi-gh-run-");
		const eventPath = path.join(dir, "event.json");
		const mockBase = "http://localhost:8788";
		await Bun.write(
			eventPath,
			JSON.stringify({
				repository: { full_name: "MuseLinn/MusePi" },
				issue: { number: 12, title: "Bug in parser", body: "Fails on empty input" },
				comment: {
					id: 888,
					body: "@musepi fix empty input handling",
					author_association: "OWNER",
					html_url: `${mockBase}/MuseLinn/MusePi/issues/12#issuecomment-888`,
					user: { login: "MuseLinn" },
				},
			}),
		);

		const calls: Array<{ method: string; url: string; body?: string }> = [];
		const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			const method = init?.method ?? "GET";
			calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });

			if (url.endsWith("/issues/comments/888/reactions")) {
				return new Response(JSON.stringify({ id: 1 }), { status: 201 });
			}
			if (url.endsWith("/issues/12")) {
				return new Response(
					JSON.stringify({
						title: "Bug in parser",
						body: "Fails on empty input",
						state: "open",
						html_url: `${mockBase}/MuseLinn/MusePi/issues/12`,
						user: { login: "MuseLinn" },
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/issues/12/comments?per_page=")) {
				return new Response(
					JSON.stringify([
						{ id: 100, body: "Prior note", created_at: "2026-12-22T00:00:00Z", user: { login: "bob" } },
						{
							id: 888,
							body: "@musepi fix empty input handling",
							created_at: "2026-12-22T01:00:00Z",
							user: { login: "MuseLinn" },
						},
					]),
					{ status: 200 },
				);
			}
			if (method === "POST" && url.endsWith("/issues/12/comments")) {
				return new Response(
					JSON.stringify({ html_url: `${mockBase}/MuseLinn/MusePi/issues/12#issuecomment-999` }),
					{ status: 201 },
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		let capturedPrompt = "";
		let capturedFallbacks: string[] | undefined;
		const result = await runGithubEvent({
			cwd: dir,
			eventName: "issue_comment",
			eventPath,
			token: "ghs_test_token",
			model: "opencode-go/muse-ember-1.1",
			fallbackModels: ["opencode-go/beam-contributor", "opencode-go/subq-savant-1.4-free"],
			apiBaseUrl: mockBase,
			fetchImpl: mockFetch,
			runAgent: async invocation => {
				capturedPrompt = invocation.prompt;
				capturedFallbacks = invocation.fallbackModels;
				return "Fixed empty input handling and added unit tests.";
			},
			log: () => {},
		});

		expect(result.status).toBe("completed");
		expect(result.replyUrl).toBe(`${mockBase}/MuseLinn/MusePi/issues/12#issuecomment-999`);
		expect(capturedPrompt).toContain("fix empty input handling");
		expect(capturedPrompt).toContain("Prior note");
		expect(capturedFallbacks).toEqual(["opencode-go/beam-contributor", "opencode-go/subq-savant-1.4-free"]);
		expect(calls.some(c => c.method === "POST" && c.url.endsWith("/reactions"))).toBe(true);
		const replyCall = calls.find(c => c.method === "POST" && c.url.endsWith("/issues/12/comments"));
		expect(replyCall?.body).toContain("Fixed empty input handling and added unit tests.");
	});

	it("exchanges GitHub Actions OIDC JWT for a GitHub App installation token", async () => {
		const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.startsWith("http://localhost:8787/oidc")) {
				expect(url).toContain("audience=musepi-github-agent");
				return new Response(JSON.stringify({ value: "eyJ.oidc.jwt" }), { status: 200 });
			}
			if (url === "http://localhost:8787/exchange") {
				expect(init?.method).toBe("POST");
				return new Response(JSON.stringify({ token: "ghs_app_installation_token" }), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const token = await exchangeOidcForGithubAppToken({
			tokenUrl: "http://localhost:8787/exchange",
			repository: "MuseLinn/MusePi",
			oidcRequestUrl: "http://localhost:8787/oidc",
			oidcRequestToken: "actions_req_token",
			fetchImpl: mockFetch,
		});
		expect(token).toBe("ghs_app_installation_token");
	});
});

describe("Auto-review trigger policy and severity rules", () => {
	it("parses pull_request events without mention when autoReview is enabled", () => {
		const rules = parsePathSeverityRules("src/auth/:critical,tests/:low");
		expect(rules).toEqual([
			{ pathPrefix: "src/auth/", severity: "critical" },
			{ pathPrefix: "tests/", severity: "low" },
		]);
		const skipped = parseGithubEvent({
			eventName: "pull_request",
			repository: "MuseLinn/MusePi",
			payload: {
				pull_request: {
					number: 88,
					title: "Tighten session lock",
					body: "No mention here",
					author_association: "OWNER",
					head: { ref: "feat/lock" },
					base: { ref: "main" },
					user: { login: "MuseLinn" },
				},
			},
		});
		expect(skipped.context).toBeUndefined();

		const parsed = parseGithubEvent({
			eventName: "pull_request",
			repository: "MuseLinn/MusePi",
			autoReview: true,
			severityThreshold: "high",
			pathSeverityRules: rules,
			reviewInstructions: "Check lock release ordering.",
			payload: {
				pull_request: {
					number: 88,
					title: "Tighten session lock",
					body: "No mention here",
					author_association: "OWNER",
					head: { ref: "feat/lock" },
					base: { ref: "main" },
					user: { login: "MuseLinn" },
				},
			},
		});
		expect(parsed.skipReason).toBeUndefined();
		expect(parsed.context?.isPullRequest).toBe(true);
		expect(parsed.context?.instruction).toContain("high");
		expect(parsed.context?.instruction).toContain("Do NOT approve, merge, or push commits");
		expect(parsed.context?.instruction).toContain("src/auth/");
		expect(parsed.context?.instruction).toContain("Check lock release ordering.");
	});

	it("renders and round-trips pr_open and every_push workflows with fork protection", () => {
		const yamlOpen = renderGithubWorkflowYaml({
			model: "opencode-go/muse-ember-1.1",
			reviewTrigger: "pr_open",
			severityThreshold: "high",
			reviewInstructions: "Focus on edge cases.",
			pathSeverityRules: [{ pathPrefix: "apps/desktop/", severity: "medium" }],
		});
		expect(yamlOpen).toContain("types: [opened, ready_for_review]");
		expect(yamlOpen).toContain("github.event.pull_request.head.repo.full_name == github.repository");
		expect(yamlOpen).toContain("--auto-review");
		expect(yamlOpen).toContain("MUSEPI_REVIEW_INSTRUCTIONS:");

		const parsedOpen = parseGithubWorkflowYaml(yamlOpen);
		expect(parsedOpen.reviewTrigger).toBe("pr_open");
		expect(parsedOpen.severityThreshold).toBe("high");
		expect(parsedOpen.reviewInstructions).toBe("Focus on edge cases.");
		expect(parsedOpen.pathSeverityRules).toEqual([{ pathPrefix: "apps/desktop/", severity: "medium" }]);

		const yamlPush = renderGithubWorkflowYaml({
			model: "opencode-go/muse-ember-1.1",
			reviewTrigger: "every_push",
		});
		expect(yamlPush).toContain("types: [opened, ready_for_review, synchronize]");
		expect(parseGithubWorkflowYaml(yamlPush).reviewTrigger).toBe("every_push");
	});
});

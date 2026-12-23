import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	checkoutGithubPrWorktree,
	DEFAULT_GITHUB_APP_SLUG,
	DEFAULT_GITHUB_INSTALL_MODEL,
	DEFAULT_GITHUB_TOKEN_URL,
	installGithubWorkflow,
	parseGithubWorkflowYaml,
	parsePrNumber,
	resolveGithubInstallIdentity,
} from "../../src/github";
import { lookupBuiltinSlashCommand } from "../../src/slash-commands/builtin-registry";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await fs.rm(dir, { recursive: true, force: true });
	}
});

describe("GitHub install non-interactive defaults & workflow round-trip", () => {
	it("preserves MusePiBot OIDC broker defaults when non-interactive", async () => {
		const dir = await makeTempDir("musepi-gh-defaults-");
		const res = await installGithubWorkflow({ cwd: dir, model: "openai/gpt-5.2" });
		expect(res.identityMode).toBe("app");
		expect(res.tokenUrl).toBe(DEFAULT_GITHUB_TOKEN_URL);
		expect(res.appSlug).toBe(DEFAULT_GITHUB_APP_SLUG);
		expect(res.content).toContain("id-token: write");
		expect(res.content).toContain(`--token-url '${DEFAULT_GITHUB_TOKEN_URL}'`);
		expect(res.content).toContain(`--app-slug '${DEFAULT_GITHUB_APP_SLUG}'`);

		const parsed = parseGithubWorkflowYaml(res.content);
		expect(parsed.model).toBe("openai/gpt-5.2");
		expect(parsed.secretName).toBe("OPENAI_API_KEY");
		expect(parsed.identityMode).toBe("app");
		expect(parsed.tokenUrl).toBe(DEFAULT_GITHUB_TOKEN_URL);
		expect(parsed.appSlug).toBe(DEFAULT_GITHUB_APP_SLUG);
	});

	it("opts out cleanly when useGithubToken or tokenUrl=none is passed", async () => {
		const dir = await makeTempDir("musepi-gh-optout-");
		const res = await installGithubWorkflow({ cwd: dir, useGithubToken: true });
		expect(res.model).toBe(DEFAULT_GITHUB_INSTALL_MODEL);
		expect(res.identityMode).toBe("github-token");
		expect(res.tokenUrl).toBeUndefined();
		expect(res.content).not.toContain("id-token: write");
		expect(res.content).not.toContain("--token-url");

		const parsed = parseGithubWorkflowYaml(res.content);
		expect(parsed.identityMode).toBe("github-token");
		expect(parsed.model).toBe(DEFAULT_GITHUB_INSTALL_MODEL);
		expect(parsed.secretName).toBe("OPENCODE_API_KEY");

		expect(resolveGithubInstallIdentity({ tokenUrl: "none" })).toEqual({ identityMode: "github-token" });
	});
});

describe("GitHub PR worktree helper & /github slash command", () => {
	it("parses PR numbers and rejects invalid inputs", () => {
		expect(parsePrNumber("42")).toBe(42);
		expect(parsePrNumber("#128")).toBe(128);
		expect(parsePrNumber(7)).toBe(7);
		expect(parsePrNumber("0")).toBeNull();
		expect(parsePrNumber("-3")).toBeNull();
		expect(parsePrNumber("abc")).toBeNull();
	});

	it("reuses an existing worktree or fetches and adds a new linked worktree", async () => {
		const dir = await makeTempDir("musepi-gh-wt-");
		const existingWt = path.join(dir, ".worktrees", "pr-42");
		await fs.mkdir(existingWt, { recursive: true });

		const reused = await checkoutGithubPrWorktree({
			cwd: dir,
			number: 42,
			runGhImpl: async () => ({
				exitCode: 0,
				stdout: JSON.stringify({
					number: 42,
					title: "Fix flaky test",
					url: "https://github.com/acme/demo/pull/42",
					headRefName: "fix/flaky",
					baseRefName: "main",
				}),
				stderr: "",
			}),
			listWorktrees: async () => [{ path: existingWt, head: "abc", branch: "refs/heads/pr/42", detached: false }],
		});
		expect("ok" in reused && reused.reused).toBe(true);

		const fetchedArgs: string[][] = [];
		const addedArgs: Array<{ path: string; branch: string; startPoint?: string }> = [];
		const created = await checkoutGithubPrWorktree({
			cwd: dir,
			number: 77,
			runGhImpl: async () => ({
				exitCode: 0,
				stdout: JSON.stringify({
					number: 77,
					title: "Bot PR",
					url: "https://github.com/acme/demo/pull/77",
					headRefName: "musepibot/fix-77",
					baseRefName: "main",
				}),
				stderr: "",
			}),
			listWorktrees: async () => [],
			runGitReadImpl: async (_cwd, args) => {
				fetchedArgs.push([...args]);
				return { exitCode: 0, stdout: "", stderr: "" };
			},
			addWorktree: async (_cwd, wtPath, branch, opts) => {
				addedArgs.push({ path: wtPath, branch, startPoint: opts?.startPoint });
			},
		});
		expect("ok" in created && created.reused).toBe(false);
		expect(fetchedArgs[0]).toEqual(["fetch", "origin", "pull/77/head:refs/remotes/origin/pr-77"]);
		expect(addedArgs[0]?.branch).toBe("pr/77");
		expect(addedArgs[0]?.startPoint).toBe("refs/remotes/origin/pr-77");
	});

	it("registers the built-in /github slash command with install, status, and pr subcommands", () => {
		const spec = lookupBuiltinSlashCommand("github");
		expect(spec?.name).toBe("github");
		expect(spec?.allowArgs).toBe(true);
		expect(spec?.subcommands?.map(s => s.name)).toEqual(["install", "status", "pr"]);
	});
});

import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { GitHubService } from "../../src/daemon/services/github-service";
import {
	checkoutGithubPrWorktree,
	DEFAULT_GITHUB_APP_SLUG,
	DEFAULT_GITHUB_INSTALL_MODEL,
	DEFAULT_GITHUB_TOKEN_URL,
	installGithubWorkflow,
	normalizeGithubTokenUrl,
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

	it("accepts a custom https token URL and writes it into the workflow", async () => {
		const dir = await makeTempDir("musepi-gh-token-url-ok-");
		const tokenUrl = "https://broker.example/exchange_github_app_token";
		expect(normalizeGithubTokenUrl(tokenUrl)).toBe(tokenUrl);
		expect(resolveGithubInstallIdentity({ tokenUrl })).toEqual({
			identityMode: "app",
			tokenUrl,
			appSlug: DEFAULT_GITHUB_APP_SLUG,
		});
		const res = await installGithubWorkflow({ cwd: dir, tokenUrl });
		expect(res.tokenUrl).toBe(tokenUrl);
		expect(res.content).toContain(`--token-url '${tokenUrl}'`);
		expect(await fs.readFile(path.join(dir, ".github", "workflows", "musepi.yml"), "utf8")).toContain(
			`--token-url '${tokenUrl}'`,
		);
	});

	it("rejects non-https, invalid, and YAML-injectable token URLs before writing the workflow", async () => {
		const rejected = [
			"http://127.0.0.1:9/exchange",
			"file:///tmp/exchange",
			"javascript:alert(1)",
			"not a url",
			"https://broker.example/exchange\npermissions: write-all",
			"https://broker.example/exchange\r\nrun: evil",
			"https://broker.example/ex change",
			"https://user:pass@broker.example/exchange",
			"https://broker.example/exchange'",
		];
		for (const tokenUrl of rejected) {
			expect(() => normalizeGithubTokenUrl(tokenUrl)).toThrow(/https URL/);
			expect(() => resolveGithubInstallIdentity({ tokenUrl })).toThrow(/https URL/);
		}

		const dir = await makeTempDir("musepi-gh-token-url-bad-");
		await expect(installGithubWorkflow({ cwd: dir, tokenUrl: "http://127.0.0.1:9/exchange" })).rejects.toThrow(
			/https URL/,
		);
		expect(await fs.exists(path.join(dir, ".github", "workflows", "musepi.yml"))).toBe(false);

		const svc = new GitHubService(
			{ cwd: () => dir, registry: () => undefined },
			{
				ghPath: () => "gh",
				runGh: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			},
		);
		const setup = (await svc.runnerSetup({
			cwd: dir,
			identityMode: "app",
			tokenUrl: "http://127.0.0.1:9/exchange",
			deliveryMode: "write-only",
		})) as { error?: string };
		expect(setup.error).toMatch(/https URL/);
		expect(await fs.exists(path.join(dir, ".github", "workflows", "musepi.yml"))).toBe(false);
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

	it("checks out and reuses a real local linked worktree from origin pull/<n>/head", async () => {
		const root = await makeTempDir("musepi-gh-real-git-");
		const originDir = path.join(root, "origin.git");
		const cloneDir = path.join(root, "clone");
		const git = (cwd: string, args: string[]) => {
			const res = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
			if (res.exitCode !== 0) {
				throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
			}
			return res.stdout.toString().trim();
		};

		await fs.mkdir(originDir, { recursive: true });
		git(originDir, ["init", "--bare", "--initial-branch=main"]);
		git(root, ["clone", originDir, cloneDir]);
		git(cloneDir, ["config", "user.email", "test@example.com"]);
		git(cloneDir, ["config", "user.name", "Test User"]);
		await fs.writeFile(path.join(cloneDir, "README.md"), "base\n");
		git(cloneDir, ["add", "README.md"]);
		git(cloneDir, ["commit", "-m", "initial"]);
		git(cloneDir, ["push", "-u", "origin", "main"]);

		// Publish a PR commit at refs/pull/42/head on the bare origin
		git(cloneDir, ["checkout", "-b", "musepibot/fix-42"]);
		await fs.writeFile(path.join(cloneDir, "pr-change.txt"), "fixed-by-bot\n");
		git(cloneDir, ["add", "pr-change.txt"]);
		git(cloneDir, ["commit", "-m", "bot fix"]);
		const prSha = git(cloneDir, ["rev-parse", "HEAD"]);
		git(cloneDir, ["push", "origin", `${prSha}:refs/pull/42/head`]);
		git(cloneDir, ["checkout", "main"]);

		const mockGh = async () => ({
			exitCode: 0,
			stdout: JSON.stringify({
				number: 42,
				title: "Bot fix",
				url: "https://github.com/acme/demo/pull/42",
				headRefName: "musepibot/fix-42",
				baseRefName: "main",
			}),
			stderr: "",
		});

		const first = await checkoutGithubPrWorktree({ cwd: cloneDir, number: 42, runGhImpl: mockGh });
		expect("ok" in first && first.ok).toBe(true);
		if (!("ok" in first)) return;
		expect(first.reused).toBe(false);
		expect(first.branch).toBe("pr/42");
		expect((await fs.readFile(path.join(first.worktreePath, "pr-change.txt"), "utf8")).trim()).toBe("fixed-by-bot");

		const second = await checkoutGithubPrWorktree({ cwd: cloneDir, number: 42, runGhImpl: mockGh });
		expect("ok" in second && second.ok).toBe(true);
		if (!("ok" in second)) return;
		expect(second.reused).toBe(true);
		expect(path.resolve(second.worktreePath)).toBe(path.resolve(first.worktreePath));

		git(cloneDir, ["worktree", "remove", "--force", first.worktreePath]);
	});

	it("rejects a worktreeDir that resolves outside the repository root", async () => {
		const dir = await makeTempDir("musepi-gh-wt-escape-");
		const added: string[] = [];
		const res = await checkoutGithubPrWorktree({
			cwd: dir,
			number: 1,
			worktreeDir: "../outside-wt",
			runGhImpl: async () => ({
				exitCode: 0,
				stdout: JSON.stringify({
					number: 1,
					title: "escape",
					url: "https://github.com/acme/demo/pull/1",
					headRefName: "escape",
					baseRefName: "main",
				}),
				stderr: "",
			}),
			listWorktrees: async () => [],
			runGitReadImpl: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			addWorktree: async (_cwd, wtPath) => {
				added.push(wtPath);
			},
		});
		expect("error" in res).toBe(true);
		if ("error" in res) expect(res.error).toContain("inside the repository root");
		expect(added).toEqual([]);
	});

	it("reports an empty branch when falling back to a detached PR worktree", async () => {
		const dir = await makeTempDir("musepi-gh-wt-detach-");
		let attempts = 0;
		const res = await checkoutGithubPrWorktree({
			cwd: dir,
			number: 9,
			runGhImpl: async () => ({
				exitCode: 0,
				stdout: JSON.stringify({
					number: 9,
					title: "detach",
					url: "https://github.com/acme/demo/pull/9",
					headRefName: "feat/detach",
					baseRefName: "main",
				}),
				stderr: "",
			}),
			listWorktrees: async () => [],
			runGitReadImpl: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			addWorktree: async (_cwd, _wtPath, _branch, opts) => {
				attempts += 1;
				if (!opts?.detach) throw new Error("branch pr/9 already exists");
			},
		});
		expect(attempts).toBe(2);
		expect("ok" in res && res.ok).toBe(true);
		if (!("ok" in res)) return;
		expect(res.branch).toBe("");
	});
});

describe("GitHubService runnerStatus & runnerSetup CLI contracts", () => {
	it("passes repo slug positionally to `gh repo view` and detects branch protection", async () => {
		const dir = await makeTempDir("musepi-gh-status-");
		const init = Bun.spawnSync(["git", "init"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
		expect(init.exitCode).toBe(0);
		Bun.spawnSync(["git", "remote", "add", "origin", "https://github.com/acme/demo.git"], {
			cwd: dir,
			stdout: "pipe",
			stderr: "pipe",
		});

		const seenArgs: string[][] = [];
		const svc = new GitHubService(
			{ cwd: () => dir, registry: () => undefined },
			{
				ghPath: () => "gh",
				runGh: async (_cwd, args) => {
					seenArgs.push([...args]);
					if (args[0] === "secret" && args[1] === "list") {
						return { exitCode: 0, stdout: JSON.stringify([{ name: "OPENCODE_API_KEY" }]), stderr: "" };
					}
					if (args[0] === "repo" && args[1] === "view") {
						if (args.includes("--repo")) {
							return { exitCode: 1, stdout: "", stderr: "unknown flag: --repo" };
						}
						return {
							exitCode: 0,
							stdout: JSON.stringify({ defaultBranchRef: { name: "main" }, nameWithOwner: "acme/demo" }),
							stderr: "",
						};
					}
					if (args[0] === "api" && args[1] === "repos/acme/demo/branches/main/protection") {
						return { exitCode: 0, stdout: "{}", stderr: "" };
					}
					return { exitCode: 1, stdout: "", stderr: `unexpected gh call: ${args.join(" ")}` };
				},
			},
		);

		const status = (await svc.runnerStatus({ cwd: dir })) as {
			slug: string | null;
			defaultBranch: string | null;
			defaultBranchProtected: boolean | null;
			secretConfigured: boolean | null;
		};
		expect(status.slug).toBe("acme/demo");
		expect(status.defaultBranch).toBe("main");
		expect(status.defaultBranchProtected).toBe(true);
		expect(status.secretConfigured).toBe(true);
		expect(seenArgs).toContainEqual(["repo", "view", "acme/demo", "--json", "defaultBranchRef,nameWithOwner"]);
	});

	it("pipes secretValue exclusively via stdin to `gh secret set` and never in argv", async () => {
		const dir = await makeTempDir("musepi-gh-secret-");
		Bun.spawnSync(["git", "init"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
		Bun.spawnSync(["git", "remote", "add", "origin", "https://github.com/acme/demo.git"], {
			cwd: dir,
			stdout: "pipe",
			stderr: "pipe",
		});

		const calls: Array<{ args: string[]; stdinText?: string }> = [];
		const svc = new GitHubService(
			{ cwd: () => dir, registry: () => undefined },
			{
				ghPath: () => "gh",
				runGh: async (_cwd, args, _timeoutMs, stdinText) => {
					calls.push({ args: [...args], stdinText });
					return { exitCode: 0, stdout: "", stderr: "" };
				},
			},
		);

		const fakeSecret = "sk-test-never-in-argv-123456";
		const res = (await svc.runnerSetup({
			cwd: dir,
			model: "opencode-go/muse-ember-1.1",
			identityMode: "app",
			secretValue: fakeSecret,
			deliveryMode: "write-only",
		})) as { ok: boolean; secretSynced: boolean; secretName: string };

		expect(res.ok).toBe(true);
		expect(res.secretSynced).toBe(true);
		expect(res.secretName).toBe("OPENCODE_API_KEY");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.args).toEqual(["secret", "set", "OPENCODE_API_KEY", "--repo", "acme/demo"]);
		expect(calls[0]?.args.join(" ")).not.toContain(fakeSecret);
		expect(calls[0]?.stdinText).toBe(fakeSecret);
	});
});

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	activeTokenForHost,
	clearRepoBinding,
	listGitAccounts,
	listRepoBindings,
	markGitAccountInvalid,
	removeAllGitAccounts,
	removeGitAccount,
	repoBindingAccount,
	setActiveGitAccount,
	setRepoBinding,
	updateGitAccountIdentity,
	upsertGitAccount,
} from "../src/daemon/git-accounts";
import {
	canonicalRepoPathKey,
	canonicalRepoRemoteKey,
	parseRepoRemoteKey,
	repoBindingKeyForUrl,
} from "../src/daemon/git-origin";
import { GitService } from "../src/daemon/services/git-service";
import { GitHubService } from "../src/daemon/services/github-service";
import { resetForTests, resolveGithubCacheAuthKey } from "../src/tools/github-cache";
import { push as gitPush } from "../src/utils/git";
import {
	clearGithubOriginCacheForTests,
	githubAuthEnvDelta,
	resolveAgentGithubAuth,
	resolveBoundGithubAccount,
	resolveRepoAccount,
} from "../src/utils/github-agent-auth";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let agentDir: string;
const dirs: string[] = [];

function tempDir(prefix = "musepi-repo-binding-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function git(cwd: string, args: string[]): { exitCode: number; stdout: string; stderr: string } {
	const res = spawnSync("git", args, { cwd, encoding: "utf8" });
	return { exitCode: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function tempRepo(origin?: string): string {
	const dir = tempDir("musepi-repo-binding-repo-");
	git(dir, ["init", "-q"]);
	if (origin) git(dir, ["remote", "add", "origin", origin]);
	return dir;
}

function fakeProcess(exitCode = 0) {
	const empty = () => new ReadableStream<Uint8Array>({ start: controller => controller.close() });
	return {
		pid: 1,
		stdout: empty(),
		stderr: empty(),
		exited: Promise.resolve(exitCode),
	} as never;
}

const host = { cwd: () => process.cwd() } as never;

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("musepi-w543-repo-identity-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}, 30000);

afterEach(() => {
	removeAllGitAccounts();
	clearGithubOriginCacheForTests();
	resetForTests();
});

describe("canonical repository keys", () => {
	it("unifies HTTPS, SSH scp, ssh:// and git:// origins of one repository", () => {
		const urls = [
			"https://github.com/Acme/Repo.git",
			"https://github.com/acme/repo/",
			"https://user:sekret@github.com/Acme/Repo.git",
			"git@github.com:Acme/Repo.git",
			"ssh://git@github.com/Acme/Repo.git",
			"ssh://git@github.com:22/Acme/Repo.git",
			"git://github.com/acme/repo.git",
		];
		for (const url of urls) {
			expect(repoBindingKeyForUrl(url)).toBe("remote:github.com/acme/repo");
		}
		// Credentials from the URL never enter the binding key.
		expect(repoBindingKeyForUrl("https://user:ghp_secret@github.com/acme/repo.git")).not.toContain("ghp_secret");
		expect(parseRepoRemoteKey("remote:github.com/Acme/Repo")).toEqual({ host: "github.com", slug: "acme/repo" });
		expect(parseRepoRemoteKey("path:C:/repo")).toBeNull();
		expect(repoBindingKeyForUrl("https://github.com/owneronly")).toBeNull();
		expect(repoBindingKeyForUrl("/local/path/repo")).toBeNull();
	});

	it("canonicalRepoRemoteKey lowercases host and slug and strips .git", () => {
		expect(canonicalRepoRemoteKey("GitHub.com", "Acme/Repo.git")).toBe("remote:github.com/acme/repo");
		expect(canonicalRepoPathKey(tempDir()).startsWith("path:")).toBe(true);
	});
});

describe("git-accounts repo binding store", () => {
	it("binds a canonical key to a same-host account without copying the token", () => {
		const dir = tempDir();
		const bot = upsertGitAccount(
			{ host: "github.com", kind: "github", token: "ghp_store_bot_1111", login: "bot" },
			dir,
		);
		const human = upsertGitAccount(
			{ host: "github.com", kind: "github", token: "ghp_store_human_2222", login: "human" },
			dir,
		);
		const view = setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id }, dir);
		expect(view).toMatchObject({
			key: "remote:github.com/acme/repo",
			kind: "remote",
			host: "github.com",
			accountId: human.id,
			accountLogin: "human",
			accountActive: true,
		});
		expect(listRepoBindings(dir)).toHaveLength(1);
		expect(repoBindingAccount("remote:github.com/acme/repo", dir)?.token).toBe("ghp_store_human_2222");
		const stored = JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8"));
		expect(JSON.stringify(stored.repoBindings)).not.toContain("ghp_store_human_2222");
		expect(stored.repoBindings["remote:github.com/acme/repo"]).toMatchObject({
			host: "github.com",
			accountId: human.id,
		});
		expect(Object.keys(stored.repoBindings["remote:github.com/acme/repo"])).toEqual([
			"host",
			"accountId",
			"createdAt",
		]);
		// list output never leaks tokens either.
		expect(JSON.stringify(listRepoBindings(dir))).not.toContain("ghp_store_human_2222");
		// Rebinding keeps one row and the original createdAt.
		const firstCreatedAt = view!.createdAt;
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: bot.id }, dir);
		expect(listRepoBindings(dir)).toHaveLength(1);
		expect(listRepoBindings(dir)[0]).toMatchObject({ accountId: bot.id, createdAt: firstCreatedAt });
		// clear is idempotent.
		expect(clearRepoBinding("remote:github.com/acme/repo", dir)).toBe(true);
		expect(clearRepoBinding("remote:github.com/acme/repo", dir)).toBe(false);
		expect(listRepoBindings(dir)).toEqual([]);
	});

	it("rejects unknown accounts, host mismatches and malformed keys", () => {
		const dir = tempDir();
		const gh = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_host_gh_1111", login: "gh" }, dir);
		const ghe = upsertGitAccount(
			{ host: "ghe.example.com", kind: "github", token: "ghp_host_ghe_2222", login: "corp" },
			dir,
		);
		expect(
			setRepoBinding({ key: "remote:github.com/acme/repo", host: "ghe.example.com", accountId: ghe.id }, dir),
		).toBeNull();
		expect(
			setRepoBinding({ key: "remote:ghe.example.com/org/proj", host: "github.com", accountId: ghe.id }, dir),
		).toBeNull();
		expect(
			setRepoBinding(
				{ key: "remote:github.com/acme/repo", host: "github.com", accountId: "github.com/missing" },
				dir,
			),
		).toBeNull();
		expect(setRepoBinding({ key: "bogus:key", host: "github.com", accountId: gh.id }, dir)).toBeNull();
		expect(listRepoBindings(dir)).toEqual([]);
	});

	it("cascades bindings on account removal and clears everything on disconnect-all", () => {
		const dir = tempDir();
		const bot = upsertGitAccount(
			{ host: "github.com", kind: "github", token: "ghp_cascade_bot_1111", login: "bot" },
			dir,
		);
		const human = upsertGitAccount(
			{ host: "github.com", kind: "github", token: "ghp_cascade_human_2222", login: "human" },
			dir,
		);
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id }, dir);
		setRepoBinding({ key: "remote:github.com/acme/other", host: "github.com", accountId: bot.id }, dir);
		// Remove the account the binding points at: the binding disappears and
		// the repo falls back to the host active account (bot).
		expect(removeGitAccount(human.id, dir)).toBe(true);
		// The cascade is persisted by removeGitAccount itself (not merely
		// hidden by load-time normalization of a dangling row on the next read).
		const rawAfterRemove = JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8"));
		expect(Object.keys(rawAfterRemove.repoBindings)).toEqual(["remote:github.com/acme/other"]);
		expect(listRepoBindings(dir).map(b => b.key)).toEqual(["remote:github.com/acme/other"]);
		expect(repoBindingAccount("remote:github.com/acme/repo", dir)).toBeNull();
		expect(activeTokenForHost("github.com", dir)?.login).toBe("bot");
		// Disconnect-all drops the remaining bindings too.
		expect(removeAllGitAccounts(dir).removed).toBe(1);
		expect(listRepoBindings(dir)).toEqual([]);
		expect(JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).repoBindings).toEqual({});
	});

	it("migrates old files without repoBindings, cleans dangling bindings and remaps renamed ids", () => {
		const dir = tempDir();
		fs.writeFileSync(
			path.join(dir, "git-accounts.json"),
			JSON.stringify({
				version: 1,
				activeByHost: { "github.com": "github.com/pat" },
				accounts: [
					{
						id: "github.com/pat",
						host: "github.com",
						kind: "github",
						apiBase: "https://api.github.com",
						token: "ghp_legacy_bind_1111",
						login: "hubot",
						userId: 42,
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
				repoBindings: {
					"remote:github.com/acme/repo": {
						host: "github.com",
						accountId: "github.com/pat",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
					"remote:github.com/acme/dangling": {
						host: "github.com",
						accountId: "github.com/gone",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
					"bad-key": { host: "github.com", accountId: "github.com/pat", createdAt: "2026-01-01T00:00:00.000Z" },
				},
			}),
		);
		// Load normalizes the `/pat` id to the canonical login and remaps the
		// binding; the dangling/malformed entries are dropped and persisted.
		const bindings = listRepoBindings(dir);
		expect(bindings).toEqual([
			expect.objectContaining({
				key: "remote:github.com/acme/repo",
				accountId: "github.com/hubot",
				accountLogin: "hubot",
				accountActive: true,
			}),
		]);
		const stored = JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8"));
		expect(stored.repoBindings["remote:github.com/acme/repo"].accountId).toBe("github.com/hubot");
		expect(Object.keys(stored.repoBindings)).toEqual(["remote:github.com/acme/repo"]);

		// Old documents without a repoBindings field stay readable.
		const oldDir = tempDir();
		fs.writeFileSync(
			path.join(oldDir, "git-accounts.json"),
			JSON.stringify({
				version: 1,
				activeByHost: { "github.com": "github.com/pat" },
				accounts: [
					{
						id: "github.com/pat",
						host: "github.com",
						kind: "github",
						apiBase: "https://api.github.com",
						token: "ghp_old_doc_3333",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			}),
		);
		expect(listRepoBindings(oldDir)).toEqual([]);
		expect(listGitAccounts(oldDir)).toHaveLength(1);
	});

	it("remaps bindings when a placeholder account is renamed or superseded by a canonical login", () => {
		const dir = tempDir();
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_placeholder_1111" }, dir);
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: "github.com/pat" }, dir);
		updateGitAccountIdentity("github.com", { login: "hubot", email: "hubot@example.com", userId: 42 }, dir);
		expect(listRepoBindings(dir)[0]).toMatchObject({ accountId: "github.com/hubot", accountLogin: "hubot" });

		// A zombie `host/pat` row dropped by a canonical upsert moves its
		// binding to the surviving canonical account instead of dangling.
		const zombieDir = tempDir();
		fs.writeFileSync(
			path.join(zombieDir, "git-accounts.json"),
			JSON.stringify({
				version: 1,
				activeByHost: { "github.com": "github.com/pat" },
				accounts: [
					{
						id: "github.com/pat",
						host: "github.com",
						kind: "github",
						apiBase: "https://api.github.com",
						token: "ghp_zombie_1111",
						login: "hubot",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
				repoBindings: {
					"remote:github.com/acme/repo": {
						host: "github.com",
						accountId: "github.com/pat",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
				},
			}),
		);
		// normalizeStore already remaps pat→hubot on read; upserting the
		// canonical account keeps the same binding.
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_canonical_2222", login: "hubot" }, zombieDir);
		expect(listRepoBindings(zombieDir)).toEqual([
			expect.objectContaining({ key: "remote:github.com/acme/repo", accountId: "github.com/hubot" }),
		]);
		expect(repoBindingAccount("remote:github.com/acme/repo", zombieDir)?.token).toBe("ghp_canonical_2222");
	});
});

describe("repo binding resolution priority and credential chain (W543)", () => {
	const TOKEN_BOT = "ghp_active_bot_token_111111";
	const TOKEN_HUMAN = "ghp_bound_human_token_222222";

	function seedAccounts(): { botId: string; humanId: string } {
		const bot = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: TOKEN_BOT,
			login: "bot",
			userId: 42,
		});
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: TOKEN_HUMAN,
			login: "human",
			userId: 77,
		});
		setActiveGitAccount(bot.id);
		return { botId: bot.id, humanId: human.id };
	}

	it("uses the repo binding over the host active account and falls back when unbound", async () => {
		const { humanId } = seedAccounts();
		const repo = tempRepo("https://github.com/acme/repo.git");
		const key = "remote:github.com/acme/repo";
		// Unbound: host active wins (existing W528 behavior).
		expect((await resolveAgentGithubAuth(repo))?.token).toBe(TOKEN_BOT);
		expect(resolveRepoAccount(repo)?.via).toBe("active");
		// Bound: the binding wins.
		setRepoBinding({ key, host: "github.com", accountId: humanId });
		const bound = await resolveAgentGithubAuth(repo);
		expect(bound?.token).toBe(TOKEN_HUMAN);
		expect(bound?.accountId).toBe("github.com/human");
		expect(resolveRepoAccount(repo)?.via).toBe("binding");
		expect(resolveBoundGithubAccount(repo)?.account.id).toBe("github.com/human");
		const delta = githubAuthEnvDelta(bound, {});
		expect(delta.GH_TOKEN).toBe(TOKEN_HUMAN);
		expect(JSON.stringify(delta)).not.toContain(TOKEN_BOT);
		// Another repo on the same host is untouched and still uses active.
		const other = tempRepo("https://github.com/acme/other.git");
		expect((await resolveAgentGithubAuth(other))?.token).toBe(TOKEN_BOT);
		expect(resolveBoundGithubAccount(other)).toBeNull();
	});

	it("matches HTTPS and SSH origins of the same repository to one binding", async () => {
		const { humanId } = seedAccounts();
		const httpsRepo = tempRepo("https://github.com/Acme/Repo.git");
		const sshRepo = tempRepo("git@github.com:acme/repo.git");
		const service = new GitHubService(host);
		const res = (await service.repoBindingSet({
			repo: "https://github.com/Acme/Repo.git",
			accountId: humanId,
		})) as { ok?: boolean; binding?: { key: string } };
		expect(res.ok).toBe(true);
		expect(res.binding?.key).toBe("remote:github.com/acme/repo");
		expect((await resolveAgentGithubAuth(httpsRepo))?.token).toBe(TOKEN_HUMAN);
		expect((await resolveAgentGithubAuth(sshRepo))?.token).toBe(TOKEN_HUMAN);
	});

	it("supports a local-path fallback for repos without an origin and prefers the remote key", async () => {
		const { botId, humanId } = seedAccounts();
		const noOrigin = tempRepo();
		const pathKey = canonicalRepoPathKey(noOrigin);
		setRepoBinding({ key: pathKey, host: "github.com", accountId: humanId });
		expect((await resolveAgentGithubAuth(noOrigin))?.token).toBe(TOKEN_HUMAN);
		// Works from a subdirectory of the same repo.
		const nested = path.join(noOrigin, "src", "nested");
		fs.mkdirSync(nested, { recursive: true });
		expect((await resolveAgentGithubAuth(nested))?.token).toBe(TOKEN_HUMAN);

		// With an origin, a remote binding outranks a path binding.
		const withOrigin = tempRepo("https://github.com/acme/repo.git");
		setRepoBinding({ key: canonicalRepoPathKey(withOrigin), host: "github.com", accountId: botId });
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: humanId }, undefined);
		expect((await resolveAgentGithubAuth(withOrigin))?.token).toBe(TOKEN_HUMAN);
		// Removing the remote binding falls back to the path binding.
		clearRepoBinding("remote:github.com/acme/repo");
		expect((await resolveAgentGithubAuth(withOrigin))?.token).toBe(TOKEN_BOT);
	});

	it("fails closed when the bound account is invalid instead of borrowing the active account", async () => {
		const { botId, humanId } = seedAccounts();
		const repo = tempRepo("https://github.com/acme/repo.git");
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: humanId });
		// Mark the bound account invalid (markGitAccountInvalid targets the
		// active account, so activate human briefly), then restore bot active.
		setActiveGitAccount(humanId);
		markGitAccountInvalid("github.com", "Stored GitHub token was rejected (401) — reconnect GitHub.");
		setActiveGitAccount(botId);
		expect(resolveRepoAccount(repo)).toMatchObject({ via: "binding", host: "github.com" });
		expect(await resolveAgentGithubAuth(repo)).toBeNull();
		// An unbound repo still uses the healthy active account.
		const other = tempRepo("https://github.com/acme/other.git");
		expect((await resolveAgentGithubAuth(other))?.token).toBe(TOKEN_BOT);
	});

	it("git.push and GitService.push/fetch/pull child env use the bound account", async () => {
		const { humanId } = seedAccounts();
		const repo = tempRepo("https://github.com/acme/repo.git");
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: humanId });
		const calls: Array<{ cmd: unknown; env: Record<string, string> | undefined }> = [];
		const spy = vi.spyOn(Bun, "spawn").mockImplementation(((
			cmd: unknown,
			options?: { env?: Record<string, string> },
		) => {
			const normalized = Array.isArray(cmd)
				? cmd
				: ((cmd as { cmd?: string[]; env?: Record<string, string> }).cmd ?? []);
			const normalizedEnv = options?.env ?? (cmd as { env?: Record<string, string> }).env;
			calls.push({ cmd: normalized, env: normalizedEnv });
			return fakeProcess();
		}) as never);
		try {
			await gitPush(repo);
			const service = new GitService({ cwd: () => repo });
			await service.push({ cwd: repo });
			await service.fetch({ cwd: repo });
			await service.pull({ cwd: repo });
		} finally {
			spy.mockRestore();
		}
		const gitCalls = calls.filter(call => Array.isArray(call.cmd));
		expect(gitCalls.length).toBeGreaterThanOrEqual(4);
		for (const call of gitCalls) {
			expect(call.env?.GH_TOKEN).toBe(TOKEN_HUMAN);
			expect(call.env?.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
			expect(call.env?.GIT_CONFIG_VALUE_0).toBe(
				`Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN_HUMAN}`, "utf8").toString("base64")}`,
			);
			expect(JSON.stringify(call.env)).not.toContain(TOKEN_BOT);
		}
	});

	it("GitHub cache auth key follows the repo binding, not the host active account", () => {
		const { humanId } = seedAccounts();
		const repo = tempRepo("https://github.com/acme/repo.git");
		const other = tempRepo("https://github.com/acme/other.git");
		const activeKey = resolveGithubCacheAuthKey(undefined, repo);
		expect(activeKey).toBeDefined();
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: humanId });
		const boundKey = resolveGithubCacheAuthKey(undefined, repo);
		expect(boundKey).toBeDefined();
		expect(boundKey).not.toBe(activeKey);
		expect(boundKey).toBe(resolveGithubCacheAuthKey("github.com", repo));
		// Unbound repo and legacy host-only lookup still key on the active account.
		expect(resolveGithubCacheAuthKey(undefined, other)).toBe(activeKey);
		expect(resolveGithubCacheAuthKey("github.com")).toBe(activeKey);
		// Rebinding to another account changes the key again.
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: "github.com/bot" });
		expect(resolveGithubCacheAuthKey(undefined, repo)).toBe(activeKey);
	});
});

describe("GitHubService repo binding RPCs (W543)", () => {
	it("sets, lists and clears bindings by URL, cwd, path and key", async () => {
		const bot = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_rpc_bot_1111", login: "bot" });
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_rpc_human_2222",
			login: "human",
		});
		const ghe = upsertGitAccount({
			host: "ghe.example.com",
			kind: "github",
			token: "ghp_rpc_ghe_3333",
			login: "corp",
		});
		const service = new GitHubService(host);

		expect(await service.repoBindingSet({})).toEqual({ error: "accountId required" });
		expect(await service.repoBindingSet({ accountId: human.id })).toEqual({ error: "repo or cwd required" });
		expect(
			await service.repoBindingSet({ accountId: "github.com/missing", repo: "https://github.com/acme/repo.git" }),
		).toEqual({
			error: "unknown account",
		});
		const mismatch = (await service.repoBindingSet({
			accountId: ghe.id,
			repo: "https://github.com/acme/repo.git",
		})) as { error?: string };
		expect(mismatch.error).toContain("does not match repository host");
		expect(await service.repoBindingSet({ accountId: human.id, repo: "https://github.com/only-owner" })).toEqual({
			error: "invalid repository URL",
		});
		expect(await service.repoBindingSet({ accountId: human.id, repo: path.join(tempDir(), "missing") })).toEqual({
			error: "repository path not found",
		});

		// URL binding (canonicalized).
		const byUrl = (await service.repoBindingSet({
			accountId: human.id,
			repo: "git@github.com:Acme/Repo.git",
		})) as { ok?: boolean; binding?: { key: string; host: string }; bindings?: Array<{ key: string }> };
		expect(byUrl.ok).toBe(true);
		expect(byUrl.binding).toMatchObject({ key: "remote:github.com/acme/repo", host: "github.com" });
		expect(byUrl.bindings?.map(b => b.key)).toEqual(["remote:github.com/acme/repo"]);

		// cwd binding resolves the origin and canonicalizes.
		const originRepo = tempRepo("https://github.com/acme/cwd-repo.git");
		const byCwd = (await service.repoBindingSet({
			accountId: bot.id,
			cwd: originRepo,
		})) as { ok?: boolean; binding?: { key: string } };
		expect(byCwd.ok).toBe(true);
		expect(byCwd.binding?.key).toBe("remote:github.com/acme/cwd-repo");

		// Local path without an origin → path key fallback.
		const plainRepo = tempRepo();
		const byPath = (await service.repoBindingSet({
			accountId: human.id,
			repo: plainRepo,
		})) as { ok?: boolean; binding?: { key: string; kind: string } };
		expect(byPath.ok).toBe(true);
		expect(byPath.binding).toMatchObject({ key: canonicalRepoPathKey(plainRepo), kind: "path" });

		// GHE account can bind a GHE repo.
		const gheBind = (await service.repoBindingSet({
			accountId: ghe.id,
			repo: "https://ghe.example.com/org/proj.git",
		})) as { ok?: boolean; binding?: { key: string } };
		expect(gheBind.binding?.key).toBe("remote:ghe.example.com/org/proj");

		const listed = (await service.repoBindingList({})) as { bindings: Array<{ key: string }> };
		expect(listed.bindings.map(b => b.key).sort()).toEqual(
			[
				"remote:github.com/acme/cwd-repo",
				"remote:github.com/acme/repo",
				"remote:ghe.example.com/org/proj",
				canonicalRepoPathKey(plainRepo),
			].sort(),
		);

		// Clear by key, by cwd (remote), and by local path (path key).
		const clearKey = (await service.repoBindingClear({
			key: "remote:github.com/acme/repo",
		})) as { ok?: boolean; cleared?: boolean; bindings?: Array<{ key: string }> };
		expect(clearKey.cleared).toBe(true);
		expect(clearKey.bindings?.some(b => b.key === "remote:github.com/acme/repo")).toBe(false);

		const clearCwd = (await service.repoBindingClear({ cwd: originRepo })) as {
			cleared?: boolean;
			bindings?: Array<{ key: string }>;
		};
		expect(clearCwd.cleared).toBe(true);
		expect(clearCwd.bindings?.some(b => b.key === "remote:github.com/acme/cwd-repo")).toBe(false);

		const clearPath = (await service.repoBindingClear({ repo: plainRepo })) as { cleared?: boolean };
		expect(clearPath.cleared).toBe(true);
		expect(await service.repoBindingClear({})).toEqual({ error: "key, repo or cwd required" });
		expect(await service.repoBindingSet({ accountId: human.id, repo: "remote:not-a-key" })).toEqual({
			error: "invalid repository key",
		});
	});

	it("accountRemove cascades bindings pointing at the removed account", async () => {
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_cascade2_bot_1111", login: "bot" });
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_cascade2_human_2222",
			login: "human",
		});
		setActiveGitAccount(human.id);
		const service = new GitHubService(host);
		const bound = (await service.repoBindingSet({
			accountId: human.id,
			repo: "https://github.com/acme/repo.git",
		})) as { ok?: boolean };
		expect(bound.ok).toBe(true);
		const removed = (await service.accountRemove({ id: human.id })) as {
			ok?: boolean;
			promoted?: { login?: string };
		};
		expect(removed.ok).toBe(true);
		expect(removed.promoted?.login).toBe("bot");
		expect(((await service.repoBindingList({})) as { bindings: unknown[] }).bindings).toEqual([]);
	});
});

describe("repo-bound commit identity (W543)", () => {
	function commitRepo(origin = "https://github.com/acme/repo.git"): string {
		const repo = tempRepo(origin);
		fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
		git(repo, ["add", "a.txt"]);
		return repo;
	}

	function lastCommitIdentity(repo: string): string {
		const res = git(repo, ["log", "-1", "--format=%an|%ae|%cn|%ce"]);
		expect(res.exitCode).toBe(0);
		return res.stdout.trim();
	}

	it("defaults author and committer to the bound account noreply without writing .git/config", async () => {
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_commit_human_2222",
			login: "human",
			userId: 77,
		});
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id });
		const repo = commitRepo();
		const service = new GitService({ cwd: () => repo });
		const res = (await service.commit({ cwd: repo, message: "bound identity" })) as { ok?: boolean; error?: string };
		expect(res.ok).toBe(true);
		const expectedEmail = "77+human@users.noreply.github.com";
		expect(lastCommitIdentity(repo)).toBe(`human|${expectedEmail}|human|${expectedEmail}`);
		const config = fs.readFileSync(path.join(repo, ".git", "config"), "utf8");
		expect(config).not.toContain("users.noreply.github.com");
		expect(config).not.toContain("human");
		// git.identity reports the bound identity without changing the git
		// config read (which stays local/global source based).
		const info = (await service.identity({ cwd: repo })) as {
			name: string | null;
			email: string | null;
			source: string;
			bound?: { accountId: string; login?: string; name: string; email: string; host: string };
		};
		expect(info.bound).toEqual({
			accountId: "github.com/human",
			host: "github.com",
			login: "human",
			name: "human",
			email: expectedEmail,
		});
		expect(info.source === "local" || info.source === "global").toBe(true);
	});

	it("lets an explicit per-commit identity override the binding", async () => {
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_commit_human_2222",
			login: "human",
			userId: 77,
		});
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id });
		const repo = commitRepo();
		const service = new GitService({ cwd: () => repo });
		const res = (await service.commit({
			cwd: repo,
			message: "explicit identity",
			identity: { name: "Explicit Name", email: "explicit@example.com" },
		})) as { ok?: boolean };
		expect(res.ok).toBe(true);
		expect(lastCommitIdentity(repo)).toBe("Explicit Name|explicit@example.com|Explicit Name|explicit@example.com");
	});

	it("lets the repository-local git config override the binding", async () => {
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_commit_human_2222",
			login: "human",
			userId: 77,
		});
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id });
		const repo = commitRepo();
		git(repo, ["config", "--local", "user.name", "Local User"]);
		git(repo, ["config", "--local", "user.email", "local@example.com"]);
		const service = new GitService({ cwd: () => repo });
		const res = (await service.commit({ cwd: repo, message: "local identity" })) as { ok?: boolean };
		expect(res.ok).toBe(true);
		expect(lastCommitIdentity(repo)).toBe("Local User|local@example.com|Local User|local@example.com");
	});

	it("keeps the existing identity path when the repo is unbound", async () => {
		const repo = commitRepo("https://github.com/acme/other.git");
		git(repo, ["config", "--local", "user.name", "Plain User"]);
		git(repo, ["config", "--local", "user.email", "plain@example.com"]);
		const service = new GitService({ cwd: () => repo });
		const res = (await service.commit({ cwd: repo, message: "plain identity" })) as { ok?: boolean };
		expect(res.ok).toBe(true);
		expect(lastCommitIdentity(repo)).toBe("Plain User|plain@example.com|Plain User|plain@example.com");
		const info = (await service.identity({ cwd: repo })) as { bound?: unknown };
		expect(info.bound).toBeUndefined();
	});
});

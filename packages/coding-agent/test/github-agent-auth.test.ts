import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { activeTokenForHost, setActiveGitAccount, upsertGitAccount } from "../src/daemon/git-accounts";
import { GitService } from "../src/daemon/services/git-service";
import { resetForTests, resolveGithubCacheAuthKey } from "../src/tools/github-cache";
import { push as gitPush } from "../src/utils/git";
import {
	clearGithubOriginCacheForTests,
	githubAuthEnvDelta,
	githubAuthRedactionValues,
	redactGithubAuthText,
	resolveAgentGithubAuth,
	resolveWorkspaceGithubHost,
} from "../src/utils/github-agent-auth";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let agentDir: string;
const dirs: string[] = [];

function fakeGitProcess(exitCode = 0) {
	// Build the streams from the current global ReadableStream: a DOM test file
	// earlier in the same bun process can replace it, and `Response.body` would
	// then belong to a different realm than the `instanceof` in utils/git.ts.
	const empty = () => new ReadableStream<Uint8Array>({ start: controller => controller.close() });
	return {
		pid: 1,
		stdout: empty(),
		stderr: empty(),
		exited: Promise.resolve(exitCode),
	} as never;
}

function tempRepo(origin?: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-gh-agent-repo-"));
	dirs.push(dir);
	spawnSync("git", ["init", "-q"], { cwd: dir });
	if (origin) spawnSync("git", ["remote", "add", "origin", origin], { cwd: dir });
	return dir;
}

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("musepi-w528-gh-agent-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
	clearGithubOriginCacheForTests();
	resetForTests();
});

describe("agent GitHub auth injection (W528)", () => {
	it("resolves the active account for the origin host and switches with setActive", async () => {
		const repo = tempRepo("https://github.com/acme/repo.git");
		const bot = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_bot_active_1234567890",
			login: "bot",
			userId: 42,
		});
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_human_other_999999",
			login: "human",
		});
		setActiveGitAccount(bot.id);
		const auth = await resolveAgentGithubAuth(repo);
		expect(auth?.host).toBe("github.com");
		expect(auth?.token).toBe("ghp_bot_active_1234567890");
		const delta = githubAuthEnvDelta(auth, {});
		expect(delta.GH_TOKEN).toBe("ghp_bot_active_1234567890");
		expect(delta.GH_ENTERPRISE_TOKEN).toBeUndefined();
		expect(delta.GIT_CONFIG_COUNT).toBe("1");
		expect(delta.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
		expect(delta.GIT_CONFIG_VALUE_0).toBe(
			`Authorization: Basic ${Buffer.from("x-access-token:ghp_bot_active_1234567890", "utf8").toString("base64")}`,
		);
		// No token from the other account is mixed in.
		expect(JSON.stringify(delta)).not.toContain("ghp_human_other_999999");

		// Switching the active account changes what agent sessions receive.
		setActiveGitAccount(human.id);
		const switched = await resolveAgentGithubAuth(repo);
		expect(switched?.token).toBe("ghp_human_other_999999");
		expect(githubAuthEnvDelta(switched, {}).GH_TOKEN).toBe("ghp_human_other_999999");
		expect(activeTokenForHost("github.com")?.login).toBe("human");
	});

	it("preserves existing GIT_CONFIG_* entries by appending the auth header", async () => {
		const repo = tempRepo("https://github.com/acme/repo.git");
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_bot_active_1234567890", login: "bot" });
		const auth = await resolveAgentGithubAuth(repo);
		const delta = githubAuthEnvDelta(auth, { GIT_CONFIG_COUNT: "2" });
		expect(delta.GIT_CONFIG_COUNT).toBe("3");
		expect(delta.GIT_CONFIG_KEY_2).toBe("http.https://github.com/.extraheader");
		expect(delta.GIT_CONFIG_KEY_0).toBeUndefined();
	});

	it("uses GH_ENTERPRISE_TOKEN + GH_HOST for a self-hosted origin", async () => {
		const repo = tempRepo("https://ghe.example.com/org/repo.git");
		upsertGitAccount({ host: "ghe.example.com", kind: "github", token: "ghp_enterprise_123456", login: "corp" });
		const auth = await resolveAgentGithubAuth(repo);
		expect(auth?.host).toBe("ghe.example.com");
		const delta = githubAuthEnvDelta(auth, {});
		expect(delta.GH_ENTERPRISE_TOKEN).toBe("ghp_enterprise_123456");
		expect(delta.GH_HOST).toBe("ghe.example.com");
		expect(delta.GH_TOKEN).toBeUndefined();
		expect(delta.GIT_CONFIG_KEY_0).toBe("http.https://ghe.example.com/.extraheader");
	});

	it("injects nothing without a repo origin or without an active account for that host", async () => {
		const noOrigin = tempRepo();
		const noAccount = tempRepo("https://example.org/org/repo.git");
		const nonRepo = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-gh-agent-plain-"));
		dirs.push(nonRepo);
		expect(await resolveWorkspaceGithubHost(noOrigin)).toBeNull();
		expect(await resolveWorkspaceGithubHost(nonRepo)).toBeNull();
		expect(await resolveAgentGithubAuth(noOrigin)).toBeNull();
		expect(await resolveAgentGithubAuth(nonRepo)).toBeNull();
		expect(await resolveAgentGithubAuth(noAccount)).toBeNull();
		expect(githubAuthEnvDelta(null, { GH_TOKEN: "existing" })).toEqual({});
	});

	it("redacts every token-derived form", async () => {
		const repo = tempRepo("https://github.com/acme/repo.git");
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_secret_value_987654", login: "bot" });
		const auth = await resolveAgentGithubAuth(repo);
		const forms = githubAuthRedactionValues(auth);
		const basic = Buffer.from("x-access-token:ghp_secret_value_987654", "utf8").toString("base64");
		expect(forms).toContain("ghp_secret_value_987654");
		expect(forms).toContain(basic);
		const text = `token=ghp_secret_value_987654 basic=${basic} header=Authorization: Basic ${basic}`;
		const redacted = redactGithubAuthText(text, auth);
		expect(redacted).not.toContain("ghp_secret_value_987654");
		expect(redacted).not.toContain(basic);
		expect(redacted).toContain("[secret:GITHUB_TOKEN]");
		expect(redactGithubAuthText("plain", null)).toBe("plain");
	});

	it("cache auth key changes when the active account switches", () => {
		const bot = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_bot_cache_1111", login: "bot" });
		const human = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_human_cache_2222",
			login: "human",
		});
		setActiveGitAccount(bot.id);
		const first = resolveGithubCacheAuthKey("github.com");
		expect(first).toBeDefined();
		setActiveGitAccount(human.id);
		const second = resolveGithubCacheAuthKey("github.com");
		expect(second).toBeDefined();
		expect(second).not.toBe(first);
	});

	it("git.push and GitService.push/fetch child env carry the active account", async () => {
		const repo = tempRepo("https://github.com/acme/repo.git");
		const token = "ghp_push_active_token_123456";
		const bot = upsertGitAccount({ host: "github.com", kind: "github", token, login: "bot" });
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_push_other_token_999", login: "human" });
		setActiveGitAccount(bot.id);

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
			return fakeGitProcess();
		}) as never);
		try {
			await gitPush(repo);
			const service = new GitService({ cwd: () => repo });
			await service.push({ cwd: repo });
			await service.fetch({ cwd: repo });
		} finally {
			spy.mockRestore();
		}
		const gitCalls = calls.filter(call => Array.isArray(call.cmd));
		expect(gitCalls.length).toBeGreaterThanOrEqual(3);
		for (const call of gitCalls) {
			expect(call.env?.GH_TOKEN).toBe(token);
			expect(call.env?.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
			expect(call.env?.GIT_CONFIG_VALUE_0).toBe(
				`Authorization: Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`,
			);
		}
	});
});

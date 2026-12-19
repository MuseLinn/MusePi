import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	activeTokenForHost,
	listGitAccounts,
	removeAllGitAccounts,
	upsertGitAccount,
	validateGitHubToken,
} from "../../src/daemon/git-accounts";
import { GitService } from "../../src/daemon/services/git-service";
import { GitHubService } from "../../src/daemon/services/github-service";
import { resetForTests } from "../../src/tools/github-cache";
import { push } from "../../src/utils/git";
import { clearGithubOriginCacheForTests } from "../../src/utils/github-agent-auth";
import {
	formatGistScopeFailure,
	isGistScopeFailure,
	mapGithubScopeErrorText,
	missingGithubScopes,
	normalizeGithubScopeList,
	parseGhAuthStatusScopes,
	parseGithubScopesHeader,
	resolveGithubDeviceFlowScopes,
} from "../../src/utils/github-scopes";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";

let agentDir: string;
const host = { cwd: () => process.cwd() } as never;
const dirs: string[] = [];

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("musepi-w570-github-scope-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
	clearGithubOriginCacheForTests();
	resetForTests();
	removeAllGitAccounts();
});

function streamOf(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			if (text) controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

function fakeProcess(stdout: string, stderr: string, exitCode: number): never {
	return {
		pid: 1,
		stdout: streamOf(stdout),
		stderr: streamOf(stderr),
		exited: Promise.resolve(exitCode),
	} as never;
}

describe("GitHub OAuth scope policy (W570)", () => {
	it("requests only repo + read:org by default and optional scopes on demand", () => {
		expect(resolveGithubDeviceFlowScopes({})).toEqual({
			scopes: ["repo", "read:org"],
			scope: "repo read:org",
		});
		expect(resolveGithubDeviceFlowScopes(undefined)).toEqual({
			scopes: ["repo", "read:org"],
			scope: "repo read:org",
		});
		expect(resolveGithubDeviceFlowScopes({ extraScopes: ["workflow", "gist"] })).toEqual({
			scopes: ["repo", "read:org", "gist", "workflow"],
			scope: "repo read:org gist workflow",
		});
		expect(resolveGithubDeviceFlowScopes({ extraScopes: ["GIST"] })).toEqual({
			scopes: ["repo", "read:org", "gist"],
			scope: "repo read:org gist",
		});
	});

	it("rejects malformed or wider extra scopes instead of silently dropping them", () => {
		for (const extraScopes of ["gist", ["admin:org"], ["repo"], [""], [42]]) {
			const result = resolveGithubDeviceFlowScopes({ extraScopes });
			expect("error" in result).toBe(true);
			if ("error" in result) expect(result.error.length).toBeGreaterThan(0);
		}
		const unsupported = resolveGithubDeviceFlowScopes({ extraScopes: ["admin:org"] });
		if ("error" in unsupported) expect(unsupported.error).toContain("admin:org");
	});

	it("parses scope metadata from headers, token responses and gh auth status", () => {
		expect(parseGithubScopesHeader("repo, read:org")).toEqual(["repo", "read:org"]);
		expect(parseGithubScopesHeader("")).toBeUndefined();
		expect(parseGithubScopesHeader(null)).toBeUndefined();
		expect(normalizeGithubScopeList(["repo", "read:org", "repo"])).toEqual(["repo", "read:org"]);
		expect(
			parseGhAuthStatusScopes(
				"github.com\n  ✓ Logged in to github.com account bot (keyring)\n  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'\n",
			),
		).toEqual(["gist", "read:org", "repo", "workflow"]);
		expect(parseGhAuthStatusScopes("Token scopes: none")).toEqual([]);
		expect(parseGhAuthStatusScopes("no scope line")).toBeUndefined();
	});

	it("treats absent scope metadata as unknown and honors read:org implications", () => {
		expect(missingGithubScopes(undefined, ["repo", "read:org"])).toBeUndefined();
		expect(missingGithubScopes(["repo"], ["repo", "read:org", "gist"])).toEqual(["read:org", "gist"]);
		expect(missingGithubScopes(["repo", "write:org"], ["read:org"])).toEqual([]);
		expect(missingGithubScopes(["repo", "admin:org"], ["read:org"])).toEqual([]);
	});

	it("maps GraphQL/read:org, workflow push and gist scope failures to actionable reauth instructions", () => {
		const graphql = mapGithubScopeErrorText(
			"GraphQL: Your token has not been granted the required scopes to execute this query.\n" +
				"The 'login' field requires one of the following scopes: ['read:org'], but your token has only been granted the: ['repo'] scopes.",
		);
		expect(graphql).toContain("read:org");
		expect(graphql).toContain("Settings → Git");
		expect(graphql).toContain("gh auth refresh -s read:org");

		const workflow = mapGithubScopeErrorText(
			"remote: refusing to allow an OAuth App to create or update workflow '.github/workflows/ci.yml' without 'workflow' scope",
		);
		expect(workflow).toContain(".github/workflows/ci.yml");
		expect(workflow).toContain('"workflow" scope');
		expect(workflow).toContain("Settings → Git");
		expect(workflow).toContain("gh auth refresh -s workflow");

		const gist = formatGistScopeFailure({ granted: ["repo", "read:org"] });
		expect(gist).toContain('"gist" scope');
		expect(gist).toContain("Settings → Git");
		expect(gist).toContain("gh auth refresh -s gist");
		expect(isGistScopeFailure("HTTP 404: Not Found (https://api.github.com/gists)")).toBe(true);
		expect(isGistScopeFailure("network timeout")).toBe(false);
	});

	it("maps generic 403 / REST permission errors and leaves unrelated errors unchanged", () => {
		const forbidden = mapGithubScopeErrorText("HTTP 403: Forbidden (https://api.github.com/repos/acme/repo)", {
			granted: ["repo"],
		});
		expect(forbidden).toContain("read:org");
		expect(forbidden).toContain("token scopes: repo");
		expect(forbidden).toContain("Settings → Git");

		const rest = mapGithubScopeErrorText("Resource not accessible by integration", { granted: ["repo"] });
		expect(rest).toContain("Settings → Git");
		expect(rest).toContain("read:org");

		const unknown403 = mapGithubScopeErrorText("HTTP 403: Forbidden (https://api.github.com/gists)");
		expect(unknown403).toContain("HTTP 403");
		expect(unknown403).toContain("Settings → Git");

		expect(mapGithubScopeErrorText("no pull requests found")).toBe("no pull requests found");
	});
});

describe("GitHubService device-flow scopes and legacy token compatibility", () => {
	it("sends the narrowed default scope and optional extra scopes in authStart", async () => {
		const requests: Array<{ url: string; init?: RequestInit }> = [];
		const service = new GitHubService(host, {
			fetch: (async (url: string, init?: RequestInit) => {
				requests.push({ url, init });
				return Response.json({
					device_code: "dc",
					user_code: "uc",
					verification_uri: "https://github.com/login/device",
					expires_in: 900,
					interval: 5,
				});
			}) as never,
		});
		const started = (await service.authStart({})) as { scopes?: string[]; userCode?: string };
		expect(started.userCode).toBe("uc");
		expect(started.scopes).toEqual(["repo", "read:org"]);
		let body = new URLSearchParams(String(requests[0]?.init?.body));
		expect(body.get("scope")).toBe("repo read:org");
		expect(body.get("scope")).not.toContain("gist");
		expect(body.get("scope")).not.toContain("workflow");

		await service.authStart({ extraScopes: ["gist", "workflow"] });
		body = new URLSearchParams(String(requests[1]?.init?.body));
		expect(body.get("scope")).toBe("repo read:org gist workflow");

		const invalid = (await service.authStart({ extraScopes: ["admin:org"] })) as { error?: string };
		expect(invalid.error).toContain("admin:org");
		expect(requests).toHaveLength(2);
	});

	it("records granted scopes from the token response on authPoll", async () => {
		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				Response.json({
					access_token: "ghp_scope_token_1234",
					scope: "repo, read:org",
				})) as never,
			lookupIdentity: async () => ({ login: "scope-bot", userId: 7, email: "scope@example.com" }),
		});
		expect(await service.authPoll({ deviceCode: "d" })).toEqual({ connected: true, login: "scope-bot" });
		expect(listGitAccounts()[0]?.scopes).toEqual(["repo", "read:org"]);
		expect(activeTokenForHost("github.com")?.scopes).toEqual(["repo", "read:org"]);
	});

	it("falls back to the X-OAuth-Scopes header when the token response omits scope", async () => {
		const urls: string[] = [];
		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async (url: string) => {
				urls.push(url);
				if (url.endsWith("/access_token")) {
					return Response.json({ access_token: "ghp_header_token_1234" });
				}
				return new Response(JSON.stringify({ id: 8, login: "hdr-bot" }), {
					status: 200,
					headers: { "x-oauth-scopes": "repo, read:org, gist" },
				});
			}) as never,
			lookupIdentity: async () => ({ login: "hdr-bot", userId: 8 }),
		});
		expect(await service.authPoll({ deviceCode: "d" })).toEqual({ connected: true, login: "hdr-bot" });
		expect(urls.some(url => url.endsWith("/user"))).toBe(true);
		expect(listGitAccounts()[0]?.scopes).toEqual(["repo", "read:org", "gist"]);
	});

	it("keeps legacy accounts without scope metadata authenticated and backfills observed scopes", async () => {
		upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_legacy_token_1234",
			login: "legacy",
			userId: 9,
		});
		expect(listGitAccounts()[0]?.scopes).toBeUndefined();

		const noHeader = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ id: 9, login: "legacy", email: "legacy@example.com" }), {
					status: 200,
				})) as never,
		});
		const first = (await noHeader.authStatus({})) as {
			authenticated?: boolean;
			scopes?: string[];
			userId?: number;
		};
		expect(first.authenticated).toBe(true);
		expect(first.userId).toBe(9);
		expect(first.scopes).toBeUndefined();

		const withHeader = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ id: 9, login: "legacy", email: "legacy@example.com" }), {
					status: 200,
					headers: { "x-oauth-scopes": "repo, read:org" },
				})) as never,
		});
		const second = (await withHeader.authStatus({})) as { authenticated?: boolean; scopes?: string[] };
		expect(second.authenticated).toBe(true);
		expect(second.scopes).toEqual(["repo", "read:org"]);
		expect(listGitAccounts()[0]?.scopes).toEqual(["repo", "read:org"]);
	});

	it("validateGitHubToken exposes X-OAuth-Scopes when present and omits it otherwise", async () => {
		const withScopes = await validateGitHubToken(
			"github.com",
			"tok",
			(async () =>
				new Response(JSON.stringify({ id: 1, login: "x" }), {
					status: 200,
					headers: { "x-oauth-scopes": "repo, read:org" },
				})) as never,
		);
		expect(withScopes).toMatchObject({ login: "x", scopes: ["repo", "read:org"] });
		const without = await validateGitHubToken(
			"github.com",
			"tok",
			(async () => new Response(JSON.stringify({ id: 1, login: "x" }), { status: 200 })) as never,
		);
		expect(without).not.toHaveProperty("scopes");
	});
});

describe("Git push scope errors", () => {
	it("turns a workflow-file push refusal into a workflow-scope reconnect message", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w570-push-workflow-"));
		dirs.push(dir);
		spawnSync("git", ["init", "-q"], { cwd: dir });
		spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], { cwd: dir });
		upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_push_scope_token_123456",
			login: "pusher",
			scopes: ["repo", "read:org"],
		});
		const spy = vi
			.spyOn(Bun, "spawn")
			.mockImplementation((() =>
				fakeProcess(
					"",
					"remote: refusing to allow an OAuth App to create or update workflow '.github/workflows/ci.yml' without 'workflow' scope\n",
					1,
				)) as never);
		try {
			const service = new GitService({ cwd: () => dir });
			const result = (await service.push({ cwd: dir })) as { ok?: boolean; error?: string };
			expect(result.ok).toBe(false);
			expect(result.error).toContain(".github/workflows/ci.yml");
			expect(result.error).toContain('"workflow" scope');
			expect(result.error).toContain("Settings → Git");
		} finally {
			spy.mockRestore();
		}
	});

	it("maps workflow-scope push errors on the agent git push path too", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w570-push-agent-"));
		dirs.push(dir);
		spawnSync("git", ["init", "-q"], { cwd: dir });
		spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], { cwd: dir });
		upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_push_agent_token_123456",
			login: "pusher",
		});
		const spy = vi
			.spyOn(Bun, "spawn")
			.mockImplementation((() =>
				fakeProcess(
					"",
					"remote: refusing to allow an OAuth App to create or update workflow '.github/workflows/ci.yml' without 'workflow' scope\n",
					1,
				)) as never);
		try {
			await expect(push(dir)).rejects.toThrow(/workflow/);
			await expect(push(dir)).rejects.toThrow(/Settings → Git/);
		} finally {
			spy.mockRestore();
		}
	});
});

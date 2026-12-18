import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
	activeTokenForHost,
	listGitAccounts,
	removeAllGitAccounts,
	setActiveGitAccount,
	upsertGitAccount,
} from "../../src/daemon/git-accounts";
import { GitHubService } from "../../src/daemon/services/github-service";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";

let agentDir: string;

const host = { cwd: () => process.cwd() } as never;

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("musepi-w528-github-service-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
});

afterEach(() => {
	// Tests share the isolated agent dir; clear its store between cases.
	removeAllGitAccounts();
});

describe("GitHubService W528 account selection and save paths", () => {
	it("accountSetActive switches the host's active credential and reports accounts", async () => {
		const bot = upsertGitAccount({
			host: "github.com",
			kind: "github",
			token: "ghp_bot_1111",
			login: "bot",
			userId: 42,
		});
		const human = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_human_2222", login: "human" });
		expect(activeTokenForHost("github.com")?.login).toBe("human");
		const service = new GitHubService(host);
		const result = (await service.accountSetActive({ id: bot.id })) as {
			ok?: boolean;
			accounts?: Array<{ id: string; active: boolean }>;
		};
		expect(result.ok).toBe(true);
		expect(result.accounts?.find(a => a.id === bot.id)?.active).toBe(true);
		expect(result.accounts?.find(a => a.id === human.id)?.active).toBe(false);
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_bot_1111");
		expect(await service.accountSetActive({ id: "github.com/missing" })).toEqual({ error: "unknown account" });
		expect(await service.accountSetActive({})).toEqual({ error: "id required" });

		// The next daemon gh call uses the switched account (active pointer is live).
		setActiveGitAccount(human.id);
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_human_2222");
	});

	it("authPoll resolves the identity first and upserts one canonical account (no /pat zombie)", async () => {
		const fetchCalls: string[] = [];
		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async (url: string) => {
				fetchCalls.push(url);
				return new Response(JSON.stringify({ access_token: "ghp_device_token_1234" }), { status: 200 });
			}) as never,
			lookupIdentity: async () => ({ login: "hubot", email: "hubot@example.com", userId: 42 }),
		});
		const first = (await service.authPoll({ deviceCode: "device-1" })) as { connected?: boolean; login?: string };
		expect(first).toEqual({ connected: true, login: "hubot" });
		expect(listGitAccounts()).toEqual([
			expect.objectContaining({
				id: "github.com/hubot",
				login: "hubot",
				userId: 42,
				active: true,
			}),
		]);
		expect(listGitAccounts().some(a => a.id.endsWith("/pat"))).toBe(false);
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_device_token_1234");

		// A second device login for another login adds a second canonical account,
		// never a second `/pat` row.
		const service2 = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ access_token: "ghp_device_token_5678" }), { status: 200 })) as never,
			lookupIdentity: async () => ({ login: "second", userId: 43 }),
		});
		const second = await service2.authPoll({ deviceCode: "device-2" });
		expect(second).toMatchObject({ connected: true, login: "second" });
		expect(
			listGitAccounts()
				.filter(a => a.host === "github.com")
				.map(a => a.id)
				.sort(),
		).toEqual(["github.com/hubot", "github.com/second"]);
		expect(fetchCalls.some(url => url.includes("/login/oauth/access_token"))).toBe(true);
	});

	it("authStatus downgrades a 401 stored token and short-circuits until reconnect", async () => {
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_revoked_1234", login: "bot", userId: 42 });
		let fetchCount = 0;
		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () => {
				fetchCount++;
				return new Response("{}", { status: 401 });
			}) as never,
		});
		const first = (await service.authStatus({})) as {
			authenticated?: boolean;
			invalid?: boolean;
			detail?: string;
		};
		expect(first.authenticated).toBe(false);
		expect(first.invalid).toBe(true);
		expect(first.detail).toMatch(/rejected/i);
		expect(listGitAccounts()[0]?.invalidReason).toMatch(/rejected/i);
		const second = (await service.authStatus({})) as { authenticated?: boolean; invalid?: boolean };
		expect(second.authenticated).toBe(false);
		expect(second.invalid).toBe(true);
		expect(fetchCount).toBe(1);

		// Reconnecting a fresh token clears the invalid state and updates identity.
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_fresh_5678", login: "bot" });
		const healthy = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ id: 42, login: "bot", email: "bot@example.com" }), { status: 200 })) as never,
		});
		const ok = (await healthy.authStatus({})) as { authenticated?: boolean; userId?: number; detail?: string };
		expect(ok.authenticated).toBe(true);
		expect(ok.userId).toBe(42);
		expect(listGitAccounts()[0]?.invalidReason).toBeUndefined();
	});

	it("accountRemove of the active account promotes and reports the remaining same-host account", async () => {
		const bot = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_bot_1111", login: "bot" });
		await Bun.sleep(5);
		const human = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_human_2222", login: "human" });
		setActiveGitAccount(bot.id);
		const service = new GitHubService(host);
		const removed = (await service.accountRemove({ id: bot.id })) as {
			ok?: boolean;
			promoted?: { id: string; host: string; login?: string };
		};
		expect(removed.ok).toBe(true);
		expect(removed.promoted).toEqual({ id: human.id, host: "github.com", login: "human" });
		expect(activeTokenForHost("github.com")?.login).toBe("human");
	});

	it("authLogout disconnects every daemon account across hosts", async () => {
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_gh_1111", login: "bot" });
		upsertGitAccount({ host: "ghe.example.com", kind: "github", token: "ghp_ghe_2222", login: "corp" });
		const service = new GitHubService(host, { ghPath: () => null });
		const result = (await service.authLogout({})) as { ok?: boolean; removed?: number; hosts?: string[] };
		expect(result.ok).toBe(true);
		expect(result.removed).toBe(2);
		expect(result.hosts?.sort()).toEqual(["ghe.example.com", "github.com"]);
		expect(listGitAccounts()).toEqual([]);
		expect(activeTokenForHost("github.com")).toBeNull();
		expect(activeTokenForHost("ghe.example.com")).toBeNull();
	});

	it("patConnect stores the validated user id for noreply commit identity generation", async () => {
		const service = new GitHubService(host, {
			fetch: (async () =>
				new Response(JSON.stringify({ id: 77, login: "octocat", email: "octo@example.com" }), {
					status: 200,
				})) as never,
		});
		const result = (await service.patConnect({ token: "ghp_pat_token_1234" })) as {
			connected?: boolean;
			id?: string;
			login?: string;
		};
		expect(result).toMatchObject({ connected: true, id: "github.com/octocat", login: "octocat" });
		expect(listGitAccounts()[0]?.userId).toBe(77);
	});
});

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	getGitTokenStorageIssue,
	listGitAccounts,
	removeAllGitAccounts,
	upsertGitAccount,
} from "../../src/daemon/git-accounts";
import { type GitTokenVault, GitTokenVaultError, setGitTokenVaultForTests } from "../../src/daemon/git-token-vault";
import { GitHubService } from "../../src/daemon/services/github-service";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";
import { createMemoryGitTokenVault } from "../helpers/memory-git-token-vault";

let agentDir: string;
const host = { cwd: () => process.cwd() } as never;

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("musepi-github-token-service-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
});

afterEach(() => {
	setGitTokenVaultForTests(createMemoryGitTokenVault());
	try {
		removeAllGitAccounts();
	} catch {
		// a test may have left a failing vault in place
	}
	setGitTokenVaultForTests(null);
});

function lockedVault(): GitTokenVault {
	const fail = () => new GitTokenVaultError("unavailable", "windows-dpapi", "keychain locked");
	return {
		backend: "windows-dpapi",
		get() {
			throw fail();
		},
		set() {
			throw fail();
		},
		delete() {
			throw fail();
		},
	};
}

describe("GitHubService secure token storage diagnostics", () => {
	it("fails auth closed and returns visible storage warnings instead of plaintext or gh fallback", async () => {
		const token = "ghp_locked_account_1111";
		const working = createMemoryGitTokenVault();
		setGitTokenVaultForTests(working);
		upsertGitAccount({ host: "github.com", kind: "github", token, login: "octo" });
		setGitTokenVaultForTests(lockedVault());

		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () => new Response("{}", { status: 200 })) as never,
		});
		const status = (await service.authStatus({})) as {
			authenticated?: boolean;
			storageError?: boolean;
			detail?: string;
		};
		expect(status.authenticated).toBe(false);
		expect(status.storageError).toBe(true);
		expect(status.detail).toContain("secure storage");
		expect(status.detail).not.toContain(token);

		const list = (await service.accountList({})) as {
			accounts: Array<{ tokenTail: string; token?: unknown }>;
			warning?: string;
			storage?: { backend?: string; issue?: { code?: string; message?: string } };
		};
		expect(list.accounts).toHaveLength(1);
		expect(list.accounts[0]?.tokenTail).toBe("…1111");
		expect(list.accounts[0]).not.toHaveProperty("token");
		expect(list.warning).toContain("secure storage");
		expect(list.warning).not.toContain(token);
		expect(list.storage?.backend).toBe("windows-dpapi");
		expect(list.storage?.issue?.code).toBe("unavailable");
		expect(JSON.stringify(list)).not.toContain(token);
		expect(getGitTokenStorageIssue()?.code).toBe("unavailable");
	});

	it("returns errors from PAT/device-flow writes without falling back to plaintext JSON", async () => {
		setGitTokenVaultForTests(lockedVault());
		const token = "ghp_pat_blocked_2222";
		const service = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ id: 42, login: "octo", email: "octo@example.com" }), {
					status: 200,
				})) as never,
		});
		const pat = (await service.patConnect({ host: "github.com", token })) as { error?: string; connected?: boolean };
		expect(pat.connected).toBeUndefined();
		expect(pat.error).toContain("secure storage");
		expect(pat.error).not.toContain(token);
		const metadataPath = path.join(agentDir, "git-accounts.json");
		expect(fs.existsSync(metadataPath) ? fs.readFileSync(metadataPath, "utf8") : "").not.toContain(token);

		const pollService = new GitHubService(host, {
			ghPath: () => null,
			fetch: (async () =>
				new Response(JSON.stringify({ access_token: "ghp_device_blocked_3333" }), { status: 200 })) as never,
			lookupIdentity: async () => ({ login: "hubot", email: "hubot@example.com", userId: 43 }),
		});
		const poll = (await pollService.authPoll({ deviceCode: "device-1" })) as { error?: string };
		expect(poll.error).toContain("secure storage");
		expect(poll.error).not.toContain("ghp_device_blocked_3333");
		expect(listGitAccounts()).toEqual([]);
		expect(fs.existsSync(metadataPath) ? fs.readFileSync(metadataPath, "utf8") : "").not.toContain(
			"ghp_device_blocked_3333",
		);
	});

	it("surfaces remove/logout errors when secure storage deletion fails and leaves metadata retryable", async () => {
		const working = createMemoryGitTokenVault();
		setGitTokenVaultForTests(working);
		const first = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_delete_4444", login: "bot" });
		upsertGitAccount({ host: "ghe.example.com", kind: "github", token: "ghp_delete_5555", login: "corp" });
		expect(working.entries.size).toBe(2);
		const failingDelete: GitTokenVault = {
			backend: "windows-dpapi",
			get: (dir, ref) => working.get(dir, ref),
			set: (dir, ref, token) => working.set(dir, ref, token),
			delete() {
				throw new GitTokenVaultError("delete_failed", "windows-dpapi", "entry is locked");
			},
		};
		setGitTokenVaultForTests(failingDelete);
		const service = new GitHubService(host, { ghPath: () => null });
		const removed = (await service.accountRemove({ id: first.id })) as { ok?: boolean; error?: string };
		expect(removed.ok).toBe(false);
		expect(removed.error).toContain("secure storage");
		expect(listGitAccounts()).toHaveLength(2);
		expect(working.entries.size).toBe(2);

		const logout = (await service.authLogout({})) as { ok?: boolean; error?: string };
		expect(logout.ok).toBe(false);
		expect(logout.error).toContain("secure storage");
		expect(listGitAccounts()).toHaveLength(2);

		setGitTokenVaultForTests(working);
		const cleared = (await service.authLogout({})) as { ok?: boolean; removed?: number; hosts?: string[] };
		expect(cleared.ok).toBe(true);
		expect(cleared.removed).toBe(2);
		expect(working.entries.size).toBe(0);
		expect(listGitAccounts()).toEqual([]);
		expect(fs.readFileSync(path.join(agentDir, "git-accounts.json"), "utf8")).not.toContain("ghp_delete_");
	});
});

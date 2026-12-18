/**
 * git-accounts store contracts: legacy github-token.json migration, per-host
 * active selection, re-login replacement, identity merge without token
 * clobber, removal clearing the active pointer, and the masking guarantee
 * (list output never carries a raw token).
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	activeTokenForHost,
	gitApiBaseForHost,
	listGitAccounts,
	normalizeGitHost,
	removeAllGitAccounts,
	removeGitAccount,
	setActiveGitAccount,
	updateGitAccountIdentity,
	upsertGitAccount,
	validateGitHubToken,
} from "../src/daemon/git-accounts";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let agentDir: string;

beforeAll(async () => {
	agentDir = await isolateAgentDirForTest("git-accounts-");
});

afterAll(async () => {
	await restoreAgentDirForTest(agentDir);
}, 30000);

describe("normalizeGitHost", () => {
	it("strips scheme, path, port-keep host and lowercases", () => {
		expect(normalizeGitHost("https://GitHub.com/octo/repo")).toBe("github.com");
		expect(normalizeGitHost("github.com/")).toBe("github.com");
	});
});

describe("git-accounts store", () => {
	it("migrates the legacy github-token.json into the active github.com account", () => {
		fs.writeFileSync(
			path.join(agentDir, "github-token.json"),
			JSON.stringify({ token: "ghp_legacy1234", login: "octo", updatedAt: "2026-01-01T00:00:00.000Z" }),
		);
		const accounts = listGitAccounts();
		expect(accounts).toHaveLength(1);
		expect(accounts[0].host).toBe("github.com");
		expect(accounts[0].login).toBe("octo");
		expect(accounts[0].active).toBe(true);
		expect(accounts[0].tokenTail).toBe("…1234");
		// The raw token is retrievable only through the active-credential path…
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_legacy1234");
		// …and the legacy file is gone — one source of truth.
		expect(fs.existsSync(path.join(agentDir, "github-token.json"))).toBe(false);
	});

	it("never leaks a raw token through the list output", () => {
		const raw = JSON.stringify(listGitAccounts());
		expect(raw).not.toContain("ghp_legacy1234");
	});

	it("upserting a second login for the host adds an account and makes it active", () => {
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_second5678", login: "hubot" });
		const accounts = listGitAccounts();
		expect(accounts).toHaveLength(2);
		const active = accounts.find(a => a.active);
		expect(active?.login).toBe("hubot");
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_second5678");
	});

	it("re-login under the same login replaces the token without growing the list", () => {
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_rotated9999", login: "hubot" });
		const accounts = listGitAccounts().filter(a => a.login === "hubot");
		expect(accounts).toHaveLength(1);
		expect(activeTokenForHost("github.com")?.token).toBe("ghp_rotated9999");
	});

	it("identity refresh merges login/email without clobbering the token", () => {
		updateGitAccountIdentity("github.com", { login: "hubot", email: "hubot@example.com" });
		const active = activeTokenForHost("github.com");
		expect(active?.token).toBe("ghp_rotated9999");
		expect(active?.email).toBe("hubot@example.com");
	});

	it("removeGitAccount promotes the host's newest remaining account; empty host clears the pointer", () => {
		const hubot = listGitAccounts().find(a => a.login === "hubot");
		expect(hubot).toBeDefined();
		expect(removeGitAccount(hubot!.id)).toBe(true);
		// The other github.com account survives AND becomes active — removing
		// the active account must not silently fall through to the gh keyring.
		expect(activeTokenForHost("github.com")?.login).toBe("octo");
		expect(listGitAccounts().find(a => a.host === "github.com")?.active).toBe(true);
		expect(listGitAccounts().some(a => a.login === "hubot")).toBe(false);
		expect(listGitAccounts().some(a => a.login === "octo")).toBe(true);
	});
	it("removing the last account clears the host pointer explicitly", () => {
		const octo = listGitAccounts().find(a => a.login === "octo")!;
		expect(removeGitAccount(octo.id)).toBe(true);
		expect(activeTokenForHost("github.com")).toBeNull();
	});

	it("survives a daemon restart (persisted document reload)", () => {
		// Re-activate octo (the removal test cleared the host pointer), then
		// re-read from disk — the document, not process memory, is authoritative.
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_legacy1234", login: "octo" });
		const before = listGitAccounts();
		expect(before.some(a => a.login === "octo" && a.active)).toBe(true);
	});
});

describe("git-accounts multi-account selection and migration (W528)", () => {
	function tempDir(): string {
		return fs.mkdtempSync(path.join(os.tmpdir(), "musepi-git-accounts-w528-"));
	}

	it("setActiveGitAccount switches the host pointer and rejects unknown ids", () => {
		const dir = tempDir();
		try {
			const first = upsertGitAccount(
				{ host: "github.com", kind: "github", token: "ghp_first1111", login: "bot" },
				dir,
			);
			const second = upsertGitAccount(
				{ host: "github.com", kind: "github", token: "ghp_second2222", login: "human" },
				dir,
			);
			expect(activeTokenForHost("github.com", dir)?.login).toBe("human");
			expect(setActiveGitAccount(first.id, dir)?.id).toBe(first.id);
			expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_first1111");
			expect(listGitAccounts(dir).find(a => a.id === first.id)?.active).toBe(true);
			expect(listGitAccounts(dir).find(a => a.id === second.id)?.active).toBe(false);
			expect(setActiveGitAccount("github.com/missing", dir)).toBeNull();
			expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_first1111");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("updateGitAccountIdentity migrates a github.com/pat placeholder id in place", () => {
		const dir = tempDir();
		try {
			upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_placeholder" }, dir);
			expect(listGitAccounts(dir)[0]?.id).toBe("github.com/pat");
			updateGitAccountIdentity("github.com", { login: "hubot", email: "hubot@example.com", userId: 42 }, dir);
			const accounts = listGitAccounts(dir);
			expect(accounts).toHaveLength(1);
			expect(accounts[0]).toMatchObject({
				id: "github.com/hubot",
				login: "hubot",
				userId: 42,
				active: true,
			});
			expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_placeholder");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("load cleans same-login zombie github.com/pat rows and repairs the active pointer", () => {
		const dir = tempDir();
		try {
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
							token: "ghp_zombie",
							login: "hubot",
							updatedAt: "2026-01-01T00:00:00.000Z",
						},
						{
							id: "github.com/hubot",
							host: "github.com",
							kind: "github",
							apiBase: "https://api.github.com",
							token: "ghp_valid",
							login: "hubot",
							userId: 42,
							updatedAt: "2026-01-02T00:00:00.000Z",
						},
					],
				}),
			);
			const accounts = listGitAccounts(dir);
			expect(accounts).toHaveLength(1);
			expect(accounts[0]).toMatchObject({ id: "github.com/hubot", login: "hubot", userId: 42, active: true });
			expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_valid");
			// Normalization is persisted: no zombie survives on disk.
			const stored = JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8"));
			expect(stored.accounts.map((a: { id: string }) => a.id)).toEqual(["github.com/hubot"]);
			expect(stored.activeByHost["github.com"]).toBe("github.com/hubot");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("removeAllGitAccounts clears every host for explicit disconnect-all", () => {
		const dir = tempDir();
		try {
			upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_gh", login: "bot" }, dir);
			upsertGitAccount({ host: "ghe.example.com", kind: "github", token: "ghp_ghe", login: "bot" }, dir);
			const cleared = removeAllGitAccounts(dir);
			expect(cleared.removed).toBe(2);
			expect(cleared.hosts.sort()).toEqual(["ghe.example.com", "github.com"]);
			expect(listGitAccounts(dir)).toEqual([]);
			expect(activeTokenForHost("github.com", dir)).toBeNull();
			expect(activeTokenForHost("ghe.example.com", dir)).toBeNull();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("validateGitHubToken", () => {
	it("resolves the api base: api.github.com vs enterprise /api/v3", () => {
		expect(gitApiBaseForHost("github.com")).toBe("https://api.github.com");
		expect(gitApiBaseForHost("ghe.corp.example")).toBe("https://ghe.corp.example/api/v3");
	});

	it("returns the identity on 200 and sends the bearer credential", async () => {
		const calls: Array<[string, string]> = [];
		const fake = (async (url: unknown, init?: RequestInit) => {
			const headers = (init?.headers ?? {}) as Record<string, string>;
			calls.push([String(url), String(headers.Authorization)]);
			return new Response(JSON.stringify({ id: 42, login: "octo", email: "octo@example.com" }), { status: 200 });
		}) as (url: string, init?: RequestInit) => Promise<Response>;
		const res = await validateGitHubToken("github.com", "ghp_secret", fake);
		expect(res).toEqual({ login: "octo", email: "octo@example.com", userId: 42 });
		expect(calls).toEqual([["https://api.github.com/user", "Bearer ghp_secret"]]);
	});

	it("maps 401 to a token-rejected error instead of storing anything", async () => {
		const fake = (async () => new Response("{}", { status: 401 })) as (
			url: string,
			init?: RequestInit,
		) => Promise<Response>;
		const res = await validateGitHubToken("github.com", "bad", fake);
		expect("error" in res && res.error).toContain("401");
	});

	it("reports unreachable hosts as an error without throwing", async () => {
		const fake = (async () => {
			throw new Error("boom");
		}) as (url: string, init?: RequestInit) => Promise<Response>;
		const res = await validateGitHubToken("ghe.corp", "tok", fake);
		expect("error" in res).toBe(true);
	});
});

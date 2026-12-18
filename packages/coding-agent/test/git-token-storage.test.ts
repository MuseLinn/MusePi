import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	activeTokenForHost,
	getGitTokenStorageIssue,
	listGitAccounts,
	removeAllGitAccounts,
	removeGitAccount,
	repoBindingAccount,
	setActiveGitAccount,
	setRepoBinding,
	updateGitAccountIdentity,
	upsertGitAccount,
} from "../src/daemon/git-accounts";
import { type GitTokenVault, GitTokenVaultError, setGitTokenVaultForTests } from "../src/daemon/git-token-vault";
import {
	clearGithubOriginCacheForTests,
	resolveAgentGithubAuth,
	resolveBoundGithubAccount,
	resolveRepoAccount,
} from "../src/utils/github-agent-auth";
import { createMemoryGitTokenVault } from "./helpers/memory-git-token-vault";

const dirs: string[] = [];

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-git-token-store-"));
	dirs.push(dir);
	return dir;
}

function readJson(dir: string): Record<string, unknown> {
	return JSON.parse(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")) as Record<string, unknown>;
}

function allFileTexts(dir: string): string[] {
	const texts: string[] = [];
	const walk = (current: string): void => {
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) texts.push(fs.readFileSync(full, "utf8"));
		}
	};
	walk(dir);
	return texts;
}

function failingVault(code: "unavailable" | "corrupted" | "delete_failed" = "unavailable"): GitTokenVault {
	const error = () =>
		new GitTokenVaultError(code, "windows-dpapi", code === "corrupted" ? "decrypt failed" : "keychain locked");
	return {
		backend: "windows-dpapi",
		get() {
			throw error();
		},
		set() {
			throw error();
		},
		delete() {
			throw error();
		},
	};
}

afterEach(() => {
	setGitTokenVaultForTests(null);
	clearGithubOriginCacheForTests();
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("git token OS secure storage", () => {
	it("writes no token to git-accounts.json or any file and hydrates only credential accessors", () => {
		const dir = tempDir();
		const vault = createMemoryGitTokenVault();
		setGitTokenVaultForTests(vault);
		const token = "ghp_secure_only_secret_1234";
		const account = upsertGitAccount(
			{ host: "github.com", kind: "github", token, login: "octo", userId: 42, email: "octo@example.com" },
			dir,
		);
		expect(account.token).toBe(token);
		expect(account.credentialRef).toBe("github.com/octo");
		const raw = fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8");
		expect(raw).not.toContain(token);
		expect(raw).not.toContain(Buffer.from(token).toString("base64"));
		const stored = readJson(dir) as { accounts: Array<Record<string, unknown>> };
		expect(stored.accounts[0]).not.toHaveProperty("token");
		expect(stored.accounts[0]?.tokenTail).toBe("…1234");
		expect(stored.accounts[0]?.credentialRef).toBe("github.com/octo");
		expect(allFileTexts(dir).join("\n")).not.toContain(token);
		expect(vault.entries.size).toBe(1);
		expect([...vault.entries.values()]).toEqual([token]);

		// List views are metadata-only; raw tokens only leave through the
		// credential accessors that inject GH_TOKEN.
		const listed = listGitAccounts(dir);
		expect(listed).toEqual([
			expect.objectContaining({ id: "github.com/octo", login: "octo", active: true, tokenTail: "…1234" }),
		]);
		expect(JSON.stringify(listed)).not.toContain(token);
		expect(activeTokenForHost("github.com", dir)?.token).toBe(token);
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: account.id }, dir);
		expect(repoBindingAccount("remote:github.com/acme/repo", dir)?.token).toBe(token);
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).not.toContain(token);
	});

	it("migrates legacy inline tokens atomically and idempotently while keeping repoBindings", () => {
		const dir = tempDir();
		const vault = createMemoryGitTokenVault();
		setGitTokenVaultForTests(vault);
		const oldToken = "ghp_inline_legacy_1111";
		const oldDocument = {
			version: 1,
			activeByHost: { "github.com": "github.com/hubot" },
			accounts: [
				{
					id: "github.com/hubot",
					host: "github.com",
					kind: "github",
					apiBase: "https://api.github.com",
					token: oldToken,
					login: "hubot",
					email: "hubot@example.com",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			repoBindings: {
				"remote:github.com/acme/repo": {
					host: "github.com",
					accountId: "github.com/hubot",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
			},
		};
		fs.writeFileSync(path.join(dir, "git-accounts.json"), JSON.stringify(oldDocument));
		const accounts = listGitAccounts(dir);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({ id: "github.com/hubot", login: "hubot", active: true, tokenTail: "…1111" });
		expect(vault.sets).toHaveLength(1);
		expect([...vault.entries.values()]).toEqual([oldToken]);
		expect(vault.deletes).toEqual([]);
		const migratedRaw = fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8");
		expect(migratedRaw).not.toContain(oldToken);
		const migrated = JSON.parse(migratedRaw) as {
			accounts: Array<Record<string, unknown>>;
			repoBindings: Record<string, { accountId: string; host: string; createdAt: string }>;
		};
		expect(migrated.accounts[0]).not.toHaveProperty("token");
		expect(migrated.accounts[0]).toMatchObject({
			id: "github.com/hubot",
			credentialRef: "github.com/hubot",
			tokenTail: "…1111",
		});
		expect(migrated.repoBindings["remote:github.com/acme/repo"]).toEqual({
			host: "github.com",
			accountId: "github.com/hubot",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		expect(activeTokenForHost("github.com", dir)?.token).toBe(oldToken);
		// Idempotent: a second read neither re-stores nor rewrites the document.
		expect(vault.sets).toHaveLength(1);
		expect(listGitAccounts(dir)).toHaveLength(1);
		expect(vault.sets).toHaveLength(1);
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).toBe(migratedRaw);
	});

	it("migrates legacy github-token.json into secure storage, writes metadata without token and removes the old file", () => {
		const dir = tempDir();
		const vault = createMemoryGitTokenVault();
		setGitTokenVaultForTests(vault);
		const token = "ghp_legacy_single_2222";
		fs.writeFileSync(
			path.join(dir, "github-token.json"),
			JSON.stringify({ token, login: "octo", email: "octo@example.com", updatedAt: "2026-01-01T00:00:00.000Z" }),
		);
		const accounts = listGitAccounts(dir);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			id: "github.com/octo",
			login: "octo",
			active: true,
			tokenTail: "…2222",
		});
		expect(fs.existsSync(path.join(dir, "github-token.json"))).toBe(false);
		expect(vault.sets).toHaveLength(1);
		expect([...vault.entries.values()]).toEqual([token]);
		expect(allFileTexts(dir).join("\n")).not.toContain(token);
		expect(readJson(dir).accounts).toBeDefined();
		expect(activeTokenForHost("github.com", dir)?.token).toBe(token);
	});

	it("keeps placeholder rename stable and deletes the vault entry on remove / remove-all with binding cascade", () => {
		const dir = tempDir();
		const vault = createMemoryGitTokenVault();
		setGitTokenVaultForTests(vault);
		const token = "ghp_placeholder_3333";
		const created = upsertGitAccount({ host: "github.com", kind: "github", token }, dir);
		expect(created.id).toBe("github.com/pat");
		const ref = created.credentialRef!;
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: "github.com/pat" }, dir);
		updateGitAccountIdentity("github.com", { login: "hubot", email: "hubot@example.com", userId: 7 }, dir);
		expect(activeTokenForHost("github.com", dir)).toMatchObject({ token, id: "github.com/hubot" });
		expect(repoBindingAccount("remote:github.com/acme/repo", dir)?.token).toBe(token);
		expect(vault.entries.size).toBe(1);
		expect([...vault.entries.keys()]).toEqual([`${path.resolve(dir)}\0${ref}`]);

		const human = upsertGitAccount(
			{ host: "github.com", kind: "github", token: "ghp_human_4444", login: "human" },
			dir,
		);
		setRepoBinding({ key: "remote:github.com/acme/other", host: "github.com", accountId: human.id }, dir);
		expect(vault.entries.size).toBe(2);
		expect(removeGitAccount("github.com/hubot", dir)).toBe(true);
		expect(vault.entries.size).toBe(1);
		expect([...vault.entries.values()]).toEqual(["ghp_human_4444"]);
		expect(activeTokenForHost("github.com", dir)?.login).toBe("human");
		expect(readJson(dir)).toMatchObject({
			activeByHost: { "github.com": "github.com/human" },
			repoBindings: { "remote:github.com/acme/other": expect.any(Object) },
		});
		expect(JSON.stringify(readJson(dir))).not.toContain("remote:github.com/acme/repo");

		const cleared = removeAllGitAccounts(dir);
		expect(cleared).toMatchObject({ removed: 1, hosts: ["github.com"] });
		expect(vault.entries.size).toBe(0);
		expect(activeTokenForHost("github.com", dir)).toBeNull();
		expect(readJson(dir)).toMatchObject({ accounts: [], activeByHost: {}, repoBindings: {} });
	});

	it("fails closed when secure storage is unavailable during migration and does not write plaintext", () => {
		const dir = tempDir();
		setGitTokenVaultForTests(failingVault("unavailable"));
		const token = "ghp_inline_blocked_5555";
		const original = JSON.stringify({
			version: 1,
			activeByHost: { "github.com": "github.com/octo" },
			accounts: [
				{
					id: "github.com/octo",
					host: "github.com",
					kind: "github",
					apiBase: "https://api.github.com",
					token,
					login: "octo",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			repoBindings: {},
		});
		fs.writeFileSync(path.join(dir, "git-accounts.json"), original);
		const listed = listGitAccounts(dir);
		expect(listed).toHaveLength(1);
		expect(listed[0]?.tokenTail).toBe("…5555");
		expect(readJson(dir)).toEqual(JSON.parse(original));
		const issue = getGitTokenStorageIssue(dir);
		expect(issue?.code).toBe("unavailable");
		expect(issue?.message).toContain("Windows DPAPI");
		expect(issue?.message).not.toContain(token);
		expect(activeTokenForHost("github.com", dir)).toBeNull();
		let thrown: unknown;
		try {
			upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_new_6666", login: "new" }, dir);
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(GitTokenVaultError);
		expect((thrown as Error).message).toContain("secure storage");
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).toBe(original);
		// Metadata-only writes must also refuse while migration is blocked, so
		// the unmigrated plaintext token is never overwritten/lost.
		let metadataThrown: unknown;
		try {
			setActiveGitAccount("github.com/octo", dir);
		} catch (err) {
			metadataThrown = err;
		}
		expect(metadataThrown).toBeInstanceOf(GitTokenVaultError);
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).toBe(original);

		// Once the OS store is available again, the same read retries and
		// migrates atomically without leaving any plaintext token behind.
		const recovered = createMemoryGitTokenVault();
		setGitTokenVaultForTests(recovered);
		expect(activeTokenForHost("github.com", dir)?.token).toBe(token);
		const migratedRaw = fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8");
		expect(migratedRaw).not.toContain(token);
		expect(getGitTokenStorageIssue(dir)).toBeNull();
	});

	it("fails closed for legacy github-token.json until secure storage is available, then migrates once", () => {
		const dir = tempDir();
		const token = "ghp_legacy_blocked_7777";
		fs.writeFileSync(path.join(dir, "github-token.json"), JSON.stringify({ token, login: "octo" }));
		setGitTokenVaultForTests(failingVault("unavailable"));
		const first = listGitAccounts(dir);
		expect(first).toHaveLength(1);
		expect(first[0]?.tokenTail).toBe("…7777");
		expect(fs.existsSync(path.join(dir, "git-accounts.json"))).toBe(false);
		expect(fs.existsSync(path.join(dir, "github-token.json"))).toBe(true);
		expect(activeTokenForHost("github.com", dir)).toBeNull();
		expect(getGitTokenStorageIssue(dir)?.code).toBe("unavailable");

		const recovered = createMemoryGitTokenVault();
		setGitTokenVaultForTests(recovered);
		expect(activeTokenForHost("github.com", dir)?.token).toBe(token);
		expect(fs.existsSync(path.join(dir, "git-accounts.json"))).toBe(true);
		expect(fs.existsSync(path.join(dir, "github-token.json"))).toBe(false);
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).not.toContain(token);
		expect(recovered.sets).toHaveLength(1);
		expect(getGitTokenStorageIssue(dir)).toBeNull();
	});

	it("surfaces a corrupted secure entry, keeps masked listing, and clears after reconnect", async () => {
		const dir = tempDir();
		const base = createMemoryGitTokenVault();
		setGitTokenVaultForTests(base);
		const token = "ghp_corrupt_old_8888";
		upsertGitAccount({ host: "github.com", kind: "github", token, login: "octo" }, dir);
		let corrupt = true;
		const flaky: GitTokenVault = {
			backend: "windows-dpapi",
			get(agentDir, ref) {
				if (corrupt) throw new GitTokenVaultError("corrupted", "windows-dpapi", "DPAPI decrypt failed");
				return base.get(agentDir, ref);
			},
			set: (agentDir, ref, value) => {
				corrupt = false;
				base.set(agentDir, ref, value);
			},
			delete: (agentDir, ref) => base.delete(agentDir, ref),
		};
		setGitTokenVaultForTests(flaky);
		expect(listGitAccounts(dir)).toEqual([expect.objectContaining({ tokenTail: "…8888" })]);
		expect(activeTokenForHost("github.com", dir)).toBeNull();
		expect(getGitTokenStorageIssue(dir)).toMatchObject({ code: "corrupted", backend: "windows-dpapi" });
		expect(getGitTokenStorageIssue(dir)?.message).not.toContain(token);
		expect(getGitTokenStorageIssue(dir)?.message).not.toContain("ghp_");

		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_fresh_9999", login: "octo" }, dir);
		expect(getGitTokenStorageIssue(dir)).toBeNull();
		expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_fresh_9999");
	});

	it("treats a corrupt metadata document as empty, reports it and recovers on the next write", () => {
		const dir = tempDir();
		setGitTokenVaultForTests(createMemoryGitTokenVault());
		fs.writeFileSync(path.join(dir, "git-accounts.json"), "{not json");
		expect(listGitAccounts(dir)).toEqual([]);
		expect(getGitTokenStorageIssue(dir)?.code).toBe("store_corrupt");
		upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_recovered_1010", login: "octo" }, dir);
		expect(getGitTokenStorageIssue(dir)).toBeNull();
		expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_recovered_1010");
		expect(fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8")).not.toContain("ghp_recovered_1010");
	});

	it("normalizes a legacy plaintext zombie/duplicate pair into one account and one vault entry", () => {
		const dir = tempDir();
		const vault = createMemoryGitTokenVault();
		setGitTokenVaultForTests(vault);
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
						token: "ghp_zombie_1111",
						login: "hubot",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
					{
						id: "github.com/hubot",
						host: "github.com",
						kind: "github",
						apiBase: "https://api.github.com",
						token: "ghp_valid_2222",
						login: "hubot",
						userId: 42,
						updatedAt: "2026-01-02T00:00:00.000Z",
					},
				],
			}),
		);
		expect(listGitAccounts(dir)).toEqual([
			expect.objectContaining({ id: "github.com/hubot", userId: 42, active: true, tokenTail: "…2222" }),
		]);
		expect(vault.entries.size).toBe(1);
		expect([...vault.entries.values()]).toEqual(["ghp_valid_2222"]);
		expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_valid_2222");
		const raw = fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8");
		expect(raw).not.toContain("ghp_zombie_1111");
		expect(raw).not.toContain("ghp_valid_2222");
		expect(removeGitAccount("github.com/hubot", dir)).toBe(true);
		expect(vault.entries.size).toBe(0);
	});

	it("preserves metadata write tolerance for bindings and active pointer while still using no token field", () => {
		const dir = tempDir();
		setGitTokenVaultForTests(createMemoryGitTokenVault());
		const first = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_a_1111", login: "a" }, dir);
		const second = upsertGitAccount({ host: "github.com", kind: "github", token: "ghp_b_2222", login: "b" }, dir);
		expect(setActiveGitAccount(first.id, dir)?.id).toBe(first.id);
		expect(activeTokenForHost("github.com", dir)?.token).toBe("ghp_a_1111");
		expect(listGitAccounts(dir).find(a => a.id === second.id)?.active).toBe(false);
		const raw = fs.readFileSync(path.join(dir, "git-accounts.json"), "utf8");
		expect(raw).not.toContain("ghp_a_1111");
		expect(raw).not.toContain("ghp_b_2222");
	});

	it("fails closed for a bound repo whose vault entry is unreadable instead of borrowing the active token", async () => {
		const dir = tempDir();
		const repo = tempDir();
		spawnSync("git", ["init", "-q"], { cwd: repo });
		spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], { cwd: repo });
		const base = createMemoryGitTokenVault();
		setGitTokenVaultForTests(base);
		const botToken = "ghp_active_bot_1212";
		const humanToken = "ghp_bound_human_3434";
		const bot = upsertGitAccount({ host: "github.com", kind: "github", token: botToken, login: "bot" }, dir);
		const human = upsertGitAccount({ host: "github.com", kind: "github", token: humanToken, login: "human" }, dir);
		setRepoBinding({ key: "remote:github.com/acme/repo", host: "github.com", accountId: human.id }, dir);
		setActiveGitAccount(bot.id, dir);
		const boundRef = human.credentialRef!;
		const partial: GitTokenVault = {
			backend: "windows-dpapi",
			get(agentDir, ref) {
				if (ref === boundRef) {
					throw new GitTokenVaultError("unavailable", "windows-dpapi", "bound entry locked");
				}
				return base.get(agentDir, ref);
			},
			set: (agentDir, ref, token) => base.set(agentDir, ref, token),
			delete: (agentDir, ref) => base.delete(agentDir, ref),
		};
		setGitTokenVaultForTests(partial);
		const bound = resolveBoundGithubAccount(repo, dir);
		expect(bound?.account.id).toBe(human.id);
		expect(bound?.account.token).toBe("");
		expect(resolveRepoAccount(repo, dir)?.via).toBe("binding");
		expect(await resolveAgentGithubAuth(repo, dir)).toBeNull();
		expect(getGitTokenStorageIssue(dir)?.code).toBe("unavailable");
		expect(getGitTokenStorageIssue(dir)?.message).not.toContain(botToken);
		expect(getGitTokenStorageIssue(dir)?.message).not.toContain(humanToken);
		// The active account is still readable, proving resolution did not fall back.
		expect(activeTokenForHost("github.com", dir)?.token).toBe(botToken);
	});
});

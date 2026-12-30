import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AuthCredential, StoredAuthCredential } from "@musepi/pi-ai";
import { isFullBackupExcluded } from "../../src/daemon/full-backup";
import { type GitTokenVault, GitTokenVaultError } from "../../src/daemon/git-token-vault";
import {
	createRemoteSyncBackend,
	GitHubSyncBackend,
	GoogleDriveAppDataBackend,
	isSyncEnvelope,
	parseGitHubSyncTarget,
	type ScryptCost,
	sealSyncPayload,
	SYNC_PASSPHRASE_REF,
	SYNC_REMOTE_TOKEN_REF,
	SyncChangedSinceUndoError,
	SyncConflictError,
	type SyncDataPort,
	SyncEngine,
	type SyncFetch,
	SyncPlanChangedError,
	SyncPublicRepoError,
	SyncSecretStore,
	unsealSyncPayload,
	WebDavSyncBackend,
} from "../../src/daemon/sync";

/** Fast scrypt parameters strictly for unit tests (production uses N=131072). */
const TEST_SCRYPT: ScryptCost = { N: 1024, r: 8, p: 1, maxmem: 16 * 1024 * 1024 };
const PASS_A = "correct horse battery staple";
const PASS_B = "wrong passphrase completely!";

class MemoryVault implements GitTokenVault {
	readonly backend = "memory";
	readonly map = new Map<string, string>();
	unavailable = false;

	get(_agentDir: string, ref: string): string | null {
		if (this.unavailable) throw new GitTokenVaultError("unavailable", this.backend, "headless");
		return this.map.get(ref) ?? null;
	}
	set(_agentDir: string, ref: string, token: string): void {
		if (this.unavailable) throw new GitTokenVaultError("unavailable", this.backend, "headless");
		this.map.set(ref, token);
	}
	delete(_agentDir: string, ref: string): boolean {
		if (this.unavailable) throw new GitTokenVaultError("unavailable", this.backend, "headless");
		return this.map.delete(ref);
	}
}

class MemoryDataPort implements SyncDataPort {
	models: Record<string, unknown> = {};
	creds = new Map<string, AuthCredential[]>();
	settings: Record<string, unknown> = {};
	appliedEvents: string[][] = [];

	readModelsConfig(): Record<string, unknown> {
		return structuredClone(this.models);
	}
	async writeModelsConfig(providers: Record<string, unknown>): Promise<void> {
		this.models = structuredClone(providers);
	}
	listStoredCredentials(): StoredAuthCredential[] {
		const rows: StoredAuthCredential[] = [];
		let id = 1;
		for (const [provider, list] of this.creds) {
			for (const credential of list) {
				rows.push({ id: id++, provider, credential: structuredClone(credential), disabledCause: null });
			}
		}
		return rows;
	}
	async replaceProviderCredentials(provider: string, credentials: AuthCredential[]): Promise<void> {
		if (credentials.length === 0) this.creds.delete(provider);
		else this.creds.set(provider, structuredClone(credentials));
	}
	readSettings(): Record<string, unknown> {
		return structuredClone(this.settings);
	}
	async writeSettings(next: Record<string, unknown>): Promise<void> {
		this.settings = structuredClone(next);
	}
	async onApplied(changedParts: string[]): Promise<void> {
		this.appliedEvents.push(changedParts);
	}
}

function sha1(bytes: Uint8Array): string {
	return crypto.createHash("sha1").update(bytes).digest("hex");
}

function createFakeGitHubServer(opts: { isPrivate?: boolean; emptyRepo?: boolean; omitInlineContent?: boolean } = {}) {
	let emptyRepo = opts.emptyRepo ?? false;
	const isPrivate = opts.isPrivate ?? true;
	const files = new Map<string, { sha: string; bytes: Uint8Array }>();
	let forceNextConflict = false;
	let writeCount = 0;

	const fetchImpl: SyncFetch = async (input, init) => {
		const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
		if (url.origin !== "https://api.github.com") {
			throw new Error(`Unexpected GitHub host: ${url.origin}`);
		}
		const method = (init?.method ?? "GET").toUpperCase();
		if (url.pathname === "/repos/alice/musepi-sync") {
			return new Response(JSON.stringify({ private: isPrivate, default_branch: "main" }), { status: 200 });
		}
		if (url.pathname === "/repos/alice/musepi-sync/git/ref/heads/main") {
			if (emptyRepo) {
				return new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
			}
			return new Response(JSON.stringify({ ref: "refs/heads/main", object: { sha: "commit-head" } }), {
				status: 200,
			});
		}
		if (url.pathname.startsWith("/repos/alice/musepi-sync/git/blobs/")) {
			const wantSha = url.pathname.split("/").pop()!;
			for (const entry of files.values()) {
				if (entry.sha === wantSha) {
					return new Response(
						JSON.stringify({
							sha: entry.sha,
							encoding: "base64",
							content: Buffer.from(entry.bytes).toString("base64"),
						}),
						{ status: 200 },
					);
				}
			}
			return new Response("Not Found", { status: 404 });
		}
		if (url.pathname.startsWith("/repos/alice/musepi-sync/contents/")) {
			const relPath = decodeURIComponent(url.pathname.slice("/repos/alice/musepi-sync/contents/".length));
			if (method === "GET") {
				if (emptyRepo)
					return new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
				const entry = files.get(relPath);
				if (!entry) return new Response("Not Found", { status: 404 });
				if (opts.omitInlineContent) {
					return new Response(JSON.stringify({ type: "file", sha: entry.sha, size: entry.bytes.byteLength }), {
						status: 200,
					});
				}
				return new Response(
					JSON.stringify({
						type: "file",
						sha: entry.sha,
						encoding: "base64",
						content: Buffer.from(entry.bytes).toString("base64"),
					}),
					{ status: 200 },
				);
			}
			if (method === "PUT") {
				writeCount++;
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					content: string;
					sha?: string;
					branch?: string;
				};
				if (forceNextConflict) {
					forceNextConflict = false;
					return new Response(JSON.stringify({ message: "sha does not match expected" }), { status: 409 });
				}
				const current = files.get(relPath);
				if (current && body.sha !== current.sha) {
					return new Response(JSON.stringify({ message: "Invalid request. sha does not match" }), { status: 422 });
				}
				if (!current && body.sha) {
					return new Response(JSON.stringify({ message: "sha supplied for new file" }), { status: 409 });
				}
				const bytes = new Uint8Array(Buffer.from(body.content, "base64"));
				const newSha = sha1(bytes);
				files.set(relPath, { sha: newSha, bytes });
				emptyRepo = false;
				return new Response(JSON.stringify({ content: { sha: newSha } }), { status: current ? 200 : 201 });
			}
			if (method === "DELETE") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { sha?: string };
				const current = files.get(relPath);
				if (!current) return new Response("Not Found", { status: 404 });
				if (body.sha !== current.sha) return new Response("Conflict", { status: 409 });
				files.delete(relPath);
				return new Response("{}", { status: 200 });
			}
		}
		return new Response(`Unhandled ${method} ${url.pathname}`, { status: 500 });
	};

	return {
		fetchImpl,
		files,
		getWriteCount: () => writeCount,
		triggerNextConflict: () => {
			forceNextConflict = true;
		},
	};
}

let tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

beforeEach(() => {
	tmpDirs = [];
});

afterEach(() => {
	for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe("MUSESYNC-1 encryption container", () => {
	it("round-trips gzipped JSON payloads and rejects wrong passphrase or tampered header", async () => {
		const sealed = await sealSyncPayload({ hello: "world", apiKey: "sk-FAKE-SECRET-123456" }, PASS_A, TEST_SCRYPT);
		expect(isSyncEnvelope(sealed)).toBe(true);
		expect(Buffer.from(sealed).toString("utf8")).not.toContain("sk-FAKE-SECRET");

		const opened = await unsealSyncPayload<{ hello: string; apiKey: string }>(sealed, PASS_A, TEST_SCRYPT);
		expect(opened).toEqual({ hello: "world", apiKey: "sk-FAKE-SECRET-123456" });

		await expect(unsealSyncPayload(sealed, PASS_B, TEST_SCRYPT)).rejects.toThrow(
			/passphrase is incorrect|corrupted/i,
		);

		const tampered = new Uint8Array(sealed);
		tampered[15]! ^= 0x01; // flip a salt byte in AAD header
		await expect(unsealSyncPayload(tampered, PASS_A, TEST_SCRYPT)).rejects.toThrow(
			/passphrase is incorrect|corrupted/i,
		);
	});
});

describe("RemoteSyncBackend adapters", () => {
	it("parses GitHub targets and refuses path traversal", () => {
		expect(parseGitHubSyncTarget("github://alice/musepi-sync/profiles/home")).toEqual({
			owner: "alice",
			repo: "musepi-sync",
			prefix: "profiles/home",
			filePath: "profiles/home/musepi-sync.musesync",
			displayTarget: "github://alice/musepi-sync/profiles/home",
		});
		expect(() => parseGitHubSyncTarget("github://alice/musepi-sync/../evil")).toThrow(/prefix/i);
		expect(() => parseGitHubSyncTarget("only-owner")).toThrow(/owner and repository/i);
	});

	it("refuses public GitHub repositories", async () => {
		const gh = createFakeGitHubServer({ isPrivate: false });
		const backend = new GitHubSyncBackend({
			target: "github://alice/musepi-sync",
			token: "ghp_FAKE_TOKEN_123456",
			fetchImpl: gh.fetchImpl,
		});
		await expect(backend.probe()).rejects.toBeInstanceOf(SyncPublicRepoError);
	});

	it("initializes an empty private repo, detects SHA conflicts, and supports blob fallback reads", async () => {
		const gh = createFakeGitHubServer({ isPrivate: true, emptyRepo: true, omitInlineContent: true });
		const backend = new GitHubSyncBackend({
			target: "github://alice/musepi-sync",
			token: "ghp_FAKE_TOKEN_123456",
			fetchImpl: gh.fetchImpl,
		});
		const p0 = await backend.probe();
		expect(p0.exists).toBe(false);
		expect(p0.detail).toBe("empty_repo");

		const first = await backend.write(new TextEncoder().encode("v1-cipher"), null);
		await expect(backend.write(new TextEncoder().encode("v2-cipher"), "stale-sha")).rejects.toBeInstanceOf(
			SyncConflictError,
		);

		const readBack = await backend.read();
		expect(readBack?.version).toBe(first.version);
		expect(new TextDecoder().decode(readBack!.bytes)).toBe("v1-cipher");

		const second = await backend.write(new TextEncoder().encode("v2-cipher"), first.version);
		expect(second.version).not.toBe(first.version);
	});

	it("supports WebDAV ETag optimistic locks and exposes Google Drive reserved seam", async () => {
		let stored: { etag: string; bytes: Uint8Array } | null = null;
		const davFetch: SyncFetch = async (_input, init) => {
			const method = (init?.method ?? "GET").toUpperCase();
			const headers = new Headers(init?.headers as ConstructorParameters<typeof Headers>[0]);
			if (method === "PUT") {
				if (headers.get("If-None-Match") === "*" && stored) return new Response("", { status: 412 });
				if (headers.get("If-Match") && stored && headers.get("If-Match") !== stored.etag) {
					return new Response("", { status: 412 });
				}
				const bytes = new Uint8Array(init?.body as Uint8Array);
				const etag = `"${sha1(bytes).slice(0, 8)}"`;
				stored = { etag, bytes };
				return new Response("", { status: 201, headers: { ETag: etag } });
			}
			if (method === "GET") {
				if (!stored) return new Response("", { status: 404 });
				return new Response(stored.bytes, { status: 200, headers: { ETag: stored.etag } });
			}
			return new Response("", { status: 404 });
		};
		const dav = createRemoteSyncBackend({
			backend: "webdav",
			target: "https://dav.example/musepi",
			username: "u",
			token: "p",
			fetchImpl: davFetch,
		});
		expect(dav).toBeInstanceOf(WebDavSyncBackend);
		const w1 = await dav.write(new TextEncoder().encode("one"), null);
		await expect(dav.write(new TextEncoder().encode("two"), '"bad"')).rejects.toBeInstanceOf(SyncConflictError);
		expect((await dav.read())?.version).toBe(w1.version);

		const gdrive = createRemoteSyncBackend({ backend: "gdrive", target: "" });
		expect(gdrive).toBeInstanceOf(GoogleDriveAppDataBackend);
		await expect(gdrive.probe()).rejects.toThrow(/drive\.appdata|reserved/i);
	});
});

describe("SyncEngine end-to-end multi-device workflows", () => {
	it("excludes .sync artifacts from full backups and falls back to encrypted file when OS vault is unavailable", async () => {
		expect(isFullBackupExcluded(".sync/secrets.enc")).toBe(true);
		expect(isFullBackupExcluded(".sync/config.json")).toBe(true);
		expect(isFullBackupExcluded("sync-secrets.enc")).toBe(true);

		const dir = makeTmp("musepi-sync-sec-");
		const vault = new MemoryVault();
		vault.unavailable = true;
		const store = new SyncSecretStore(dir, vault);
		store.set(SYNC_REMOTE_TOKEN_REF, "ghp_SUPER_SECRET_TOKEN");
		store.set(SYNC_PASSPHRASE_REF, PASS_A);
		expect(store.activeBackend).toBe("aes256gcm-file");
		const rawOnDisk = fs.readFileSync(path.join(dir, ".sync", "secrets.enc"), "utf8");
		expect(rawOnDisk).not.toContain("ghp_SUPER_SECRET_TOKEN");
		expect(rawOnDisk).not.toContain(PASS_A);
		expect(store.get(SYNC_REMOTE_TOKEN_REF)).toBe("ghp_SUPER_SECRET_TOKEN");
		expect(store.get(SYNC_PASSPHRASE_REF)).toBe(PASS_A);
	});

	it("pushes from desktop, previews & syncs onto HarmonyOS/Android, preserves KeepOwn & localOnlyProviders, and supports Undo", async () => {
		const gh = createFakeGitHubServer({ isPrivate: true, emptyRepo: true });
		const desktopDir = makeTmp("musepi-sync-desktop-");
		const mobileDir = makeTmp("musepi-sync-mobile-");
		const desktopData = new MemoryDataPort();
		const mobileData = new MemoryDataPort();
		const desktopVault = new MemoryVault();
		const mobileVault = new MemoryVault();

		desktopData.models = {
			openrouter: {
				label: "OpenRouter",
				baseUrl: "https://openrouter.ai/api/v1",
				api: "openai-completions",
				apiKey: "sk-or-FAKE-DESKTOP-KEY",
				models: [{ id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" }],
			},
			local_ollama: {
				label: "Local Ollama",
				baseUrl: "http://127.0.0.1:11434/v1",
				api: "openai-completions",
				apiKey: "ollama",
				models: [{ id: "qwen3:8b", name: "Qwen 3 8B" }],
			},
		};
		desktopData.creds.set("deepseek", [{ type: "api_key", key: "sk-ds-FAKE-KEY", note: "Main" }]);
		desktopData.creds.set("minimax-code", [
			{ type: "oauth", access: "rot-acc", refresh: "rot-ref", expires: Date.now() + 60_000 } as AuthCredential,
		]);
		desktopData.settings = {
			modelRoles: { default: "openrouter/anthropic/claude-sonnet-4" },
			localRuntimePort: 3113,
			fontScale: 16,
		};

		mobileData.models = {
			mobile_local: {
				label: "Phone UML Local",
				baseUrl: "http://127.0.0.1:8080/v1",
				api: "openai-completions",
				apiKey: "local",
				models: [{ id: "tiny", name: "Tiny" }],
			},
		};
		mobileData.settings = {
			localRuntimePort: 4555,
			fontScale: 14,
			modelRoles: { default: "mobile_local/tiny" },
		};

		const desktopEngine = new SyncEngine({
			agentDir: desktopDir,
			appVersion: "0.8.7",
			dataPort: desktopData,
			secretStore: new SyncSecretStore(desktopDir, desktopVault),
			fetchImpl: gh.fetchImpl,
			scryptCost: TEST_SCRYPT,
			now: () => new Date("2026-12-27T03:00:00Z"),
		});
		const mobileEngine = new SyncEngine({
			agentDir: mobileDir,
			appVersion: "0.8.7",
			dataPort: mobileData,
			secretStore: new SyncSecretStore(mobileDir, mobileVault),
			fetchImpl: gh.fetchImpl,
			scryptCost: TEST_SCRYPT,
			now: () => new Date("2026-12-27T03:05:00Z"),
		});

		// Reject passphrase === token
		expect(() =>
			desktopEngine.saveConfig({
				backend: "github",
				target: "github://alice/musepi-sync",
				token: "ghp_SAME_VALUE_123456",
				passphrase: "ghp_SAME_VALUE_123456",
			}),
		).toThrow(/different/i);

		desktopEngine.saveConfig({
			backend: "github",
			target: "github://alice/musepi-sync",
			token: "ghp_DESKTOP_PAT_123456",
			passphrase: PASS_A,
			localOnlyProviders: ["local_ollama"],
			includeOAuth: false,
		});
		expect(desktopEngine.status().configured).toBe(true);
		expect(JSON.stringify(desktopEngine.status())).not.toContain("ghp_DESKTOP_PAT_123456");
		expect(JSON.stringify(desktopEngine.status())).not.toContain(PASS_A);

		// Retry transparently when remote returns one optimistic-lock conflict.
		gh.triggerNextConflict();
		const pushRes = await desktopEngine.apply();
		expect(pushRes.pushed).toBe(true);
		expect(gh.getWriteCount()).toBe(2);

		// Verify remote bundle is encrypted and never holds plaintext keys or local_ollama.
		const storedObj = [...gh.files.values()][0]!;
		const remoteText = Buffer.from(storedObj.bytes).toString("utf8");
		expect(remoteText).not.toContain("sk-or-FAKE-DESKTOP-KEY");
		expect(remoteText).not.toContain("sk-ds-FAKE-KEY");
		const opened = await unsealSyncPayload<{
			parts: { providers: { data: Record<string, unknown> }; oauth?: { data: unknown[] } };
		}>(storedObj.bytes, PASS_A, TEST_SCRYPT);
		expect(opened.parts.providers.data.local_ollama).toBeUndefined();
		expect(opened.parts.oauth).toBeUndefined(); // OAuth part omitted when includeOAuth=false

		// Mobile joins with same GitHub repo + passphrase.
		mobileEngine.saveConfig({
			backend: "github",
			target: "github://alice/musepi-sync",
			token: "ghp_MOBILE_PAT_654321",
			passphrase: PASS_A,
			localOnlyProviders: ["mobile_local"],
		});

		const preview = await mobileEngine.preview();
		expect(preview.willApplyLocal).toBe(true);
		expect(preview.parts.providers.action).toBe("in");
		expect(preview.parts.apiKeys.action).toBe("in");
		expect(preview.parts.oauth.action).toBe("off");
		expect(preview.parts.settings.action).toBe("in");

		// Plan token mismatch aborts cleanly.
		await expect(mobileEngine.apply({ expectedToken: "deadbeef" })).rejects.toBeInstanceOf(SyncPlanChangedError);

		const pullRes = await mobileEngine.apply({ expectedToken: preview.token });
		expect(pullRes.appliedParts).toEqual(["providers", "apiKeys", "settings"]);
		expect((mobileData.models.openrouter as { apiKey?: string }).apiKey).toBe("sk-or-FAKE-DESKTOP-KEY");
		expect(mobileData.models.mobile_local).toBeTruthy(); // local-only preserved!
		expect(mobileData.creds.get("deepseek")?.[0]).toMatchObject({ type: "api_key", key: "sk-ds-FAKE-KEY" });
		// KeepOwn preserved while modelRoles synced!
		expect(mobileData.settings.localRuntimePort).toBe(4555);
		expect(mobileData.settings.fontScale).toBe(14);
		expect(mobileData.settings.modelRoles).toEqual({ default: "openrouter/anthropic/claude-sonnet-4" });

		// Undo refuses if user edited settings afterwards unless force=true.
		mobileData.settings.modelRoles = { default: "openrouter/other" };
		await expect(mobileEngine.undo()).rejects.toBeInstanceOf(SyncChangedSinceUndoError);
		const undone = await mobileEngine.undo({ force: true });
		expect(undone.restoredParts).toEqual(["providers", "apiKeys", "settings"]);
		expect(mobileData.settings.modelRoles).toEqual({ default: "mobile_local/tiny" });
		expect(mobileData.settings.localRuntimePort).toBe(4555);

		// After undo, next preview sees no pending push back to remote.
		const afterUndo = await mobileEngine.preview();
		expect(afterUndo.willWriteRemote).toBe(false);
	});

	it("excludes rotating OAuth even when includeOAuth is enabled, and merges non-rotating OAuth by newer timestamp", async () => {
		const gh = createFakeGitHubServer({ isPrivate: true, emptyRepo: true });
		const dirA = makeTmp("musepi-sync-oa-");
		const dirB = makeTmp("musepi-sync-ob-");
		const dataA = new MemoryDataPort();
		const dataB = new MemoryDataPort();
		dataA.creds.set("minimax-code", [
			{ type: "oauth", access: "rot", refresh: "rot", expires: 1000, authorizedAt: 5000 } as AuthCredential,
		]);
		dataA.creds.set("openai-codex", [
			{
				type: "oauth",
				email: "alice@example.com",
				access: "new-acc",
				refresh: "new-ref",
				expires: 9000,
				authorizedAt: 9000,
			} as AuthCredential,
		]);
		dataB.creds.set("openai-codex", [
			{
				type: "oauth",
				email: "alice@example.com",
				access: "old-acc",
				refresh: "old-ref",
				expires: 2000,
				authorizedAt: 2000,
			} as AuthCredential,
		]);

		const engineA = new SyncEngine({
			agentDir: dirA,
			appVersion: "0.8.7",
			dataPort: dataA,
			secretStore: new SyncSecretStore(dirA, new MemoryVault()),
			fetchImpl: gh.fetchImpl,
			scryptCost: TEST_SCRYPT,
		});
		const engineB = new SyncEngine({
			agentDir: dirB,
			appVersion: "0.8.7",
			dataPort: dataB,
			secretStore: new SyncSecretStore(dirB, new MemoryVault()),
			fetchImpl: gh.fetchImpl,
			scryptCost: TEST_SCRYPT,
		});

		engineA.saveConfig({
			backend: "github",
			target: "github://alice/musepi-sync",
			token: "ghp_A_123456",
			passphrase: PASS_A,
			includeOAuth: true,
		});
		engineB.saveConfig({
			backend: "github",
			target: "github://alice/musepi-sync",
			token: "ghp_B_123456",
			passphrase: PASS_A,
			includeOAuth: true,
		});

		await engineA.apply();
		const storedObj = [...gh.files.values()][0]!;
		const opened = await unsealSyncPayload<{ parts: { oauth: { data: Array<{ provider: string }> } } }>(
			storedObj.bytes,
			PASS_A,
			TEST_SCRYPT,
		);
		expect(opened.parts.oauth.data.map(row => row.provider)).toEqual(["openai-codex"]);

		const previewB = await engineB.preview();
		expect(previewB.warnings.some(w => /refresh tokens/i.test(w))).toBe(true);
		await engineB.apply({ expectedToken: previewB.token });
		expect((dataB.creds.get("openai-codex")?.[0] as { access?: string } | undefined)?.access).toBe("new-acc");
		expect(dataB.creds.get("minimax-code")).toBeUndefined();
	});
});

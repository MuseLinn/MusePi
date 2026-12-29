import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalAgentsSettingsPort } from "../../src/local-agents/service";
import { LocalAgentsService } from "../../src/local-agents/service";

/**
 * Profile registry service (W338): settings-backed CRUD, the bound-bot
 * delete guard (delete unregisters only — the user's configDir contents
 * survive), and per-profile detect isolation (credential files + probe
 * env resolve inside each profile dir).
 */

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memorySettings(seed: Record<string, unknown> = {}): LocalAgentsSettingsPort {
	const store = new Map<string, unknown>(Object.entries(seed));
	return {
		get: async key => store.get(key),
		set: async (key, value) => {
			store.set(key, value);
		},
	};
}

describe("profile CRUD + bound-bot guard", () => {
	it("mints the default dir, round-trips the registry, and refuses deletion while bound", async () => {
		const bots = [{ id: "b1", name: "Hagen", engine: "local:claude@work" }];
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			boundBots: () => bots,
			detectDeps: { platform: "linux" },
		});
		const { entry } = await service.profileUpsert({
			entry: { engineId: "claude", name: "Work" },
		});
		expect(entry).toEqual({
			id: "work",
			engineId: "claude",
			name: "Work",
			configDir: join("/cfg-root", "local-agent-profiles", "claude-work"),
		});
		expect(await service.profileList()).toEqual([entry]);

		await expect(service.profileRemove({ engineId: "claude", profileId: "work" })).rejects.toThrow(
			'bound to bot "Hagen" (b1)',
		);

		// Unbound: unregister succeeds and only unregisters — a sentinel in
		// the (here default) configDir would survive; prove with a real dir.
		bots.length = 0;
		const realDir = tempDir("musepi-profile-");
		writeFileSync(join(realDir, "sentinel.txt"), "keep me");
		await service.profileUpsert({ entry: { engineId: "codex", name: "Main", configDir: realDir } });
		await service.profileRemove({ engineId: "codex", profileId: "main" });
		expect(existsSync(join(realDir, "sentinel.txt"))).toBe(true);
		expect((await service.profileList()).map(p => p.id)).toEqual(["work"]);
	});

	it("disambiguates distinct non-ASCII account names into unique ASCII profile ids", async () => {
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			detectDeps: { platform: "linux" },
		});
		const first = await service.profileUpsert({ entry: { engineId: "claude", name: "工作账号" } });
		const second = await service.profileUpsert({ entry: { engineId: "claude", name: "个人账号" } });
		expect(first.entry.id).not.toBe(second.entry.id);
		expect(first.entry.id).toMatch(/^account-[0-9a-f]{6}$/);
		expect(second.entry.id).toMatch(/^account-[0-9a-f]{6}$/);
		expect((await service.profileList()).map(p => p.name)).toEqual(["工作账号", "个人账号"]);
	});
});

describe("per-profile detect isolation", () => {
	it("two claude profiles resolve credentials and probe env inside their own dirs", async () => {
		const dirA = tempDir("musepi-prof-a-");
		const dirB = tempDir("musepi-prof-b-");
		const credA = join(dirA, ".credentials.json");
		const existing = new Set([join("/bin", "claude"), credA]);
		const probeEnvs: Array<Record<string, string> | undefined> = [];
		const service = new LocalAgentsService({
			settings: memorySettings({
				"localAgents.profiles": [
					{ id: "a", engineId: "claude", name: "Alpha", configDir: dirA },
					{ id: "b", engineId: "claude", name: "Beta", configDir: dirB },
				],
			}),
			configRoot: "/cfg-root",
			detectDeps: {
				homeDir: "/home/u",
				platform: "linux",
				pathEnv: "/bin",
				fileExists: candidate => existing.has(candidate),
				runVersion: async (_argv, opts) => {
					probeEnvs.push(opts?.env);
					return { stdout: "claude 1.0.0", stderr: "", ok: true };
				},
			},
		});
		const rows = await service.list();
		const rowA = rows.find(row => row.id === "claude@a");
		const rowB = rows.find(row => row.id === "claude@b");
		expect(rowA?.profileName).toBe("Alpha");
		expect(rowA?.signedIn).toBe(true);
		expect(rowB?.signedIn).not.toBe(true);
		// Copyable sign-in targets the profile account, not the global one.
		expect(rowA?.signIn).toContain(`CLAUDE_CONFIG_DIR="${dirA}"`);
		expect(rowB?.signIn).toContain(`CLAUDE_CONFIG_DIR="${dirB}"`);
		// The version/login probes for profile rows carried the profile env.
		expect(probeEnvs.some(env => env?.CLAUDE_CONFIG_DIR === dirA)).toBe(true);
		expect(probeEnvs.some(env => env?.CLAUDE_CONFIG_DIR === dirB)).toBe(true);
	});
});

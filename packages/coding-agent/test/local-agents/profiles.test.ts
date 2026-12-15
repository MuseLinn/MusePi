import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
	isValidProfileId,
	type LocalAgentProfile,
	parseProfileEngineRef,
	profileCredentialFiles,
	profileEnvFor,
	profileSpawnArgs,
	sanitizeLocalAgentProfiles,
	slugifyProfileId,
	supportsProfiles,
	validateProfileInput,
} from "../../src/local-agents/profiles";

/**
 * Named-account profile registry (W338, dsbot `ProfileForm`/`engines`
 * caliber): route parsing, the supportsProfiles gate, validation
 * refusals, per-kind isolation env, profile credential files.
 */

describe("profile route parsing", () => {
	it("splits engine@profile refs and leaves bare engines alone", () => {
		expect(parseProfileEngineRef("claude")).toEqual({ engineId: "claude" });
		expect(parseProfileEngineRef("claude@work")).toEqual({ engineId: "claude", profileId: "work" });
		expect(isValidProfileId("work-1_a")).toBe(true);
		expect(isValidProfileId("Work")).toBe(false);
		expect(isValidProfileId("")).toBe(false);
		expect(isValidProfileId("a".repeat(33))).toBe(false);
		expect(slugifyProfileId("My Work Account")).toBe("my-work-account");
		expect(slugifyProfileId("!!!")).toBe("account");
	});
});

describe("supportsProfiles gate (dsbot caliber)", () => {
	it("admits the isolation-seam engines and refuses the rest", () => {
		for (const id of ["claude", "codex", "grok", "devin", "antigravity"]) {
			expect(supportsProfiles(id, "win32")).toBe(true);
		}
		expect(supportsProfiles("cursor", "win32")).toBe(true);
		expect(supportsProfiles("cursor", "linux")).toBe(true);
		expect(supportsProfiles("cursor", "darwin")).toBe(false);
		for (const id of ["opencode", "kimi", "copilot", "kiro", "codebuddy"]) {
			expect(supportsProfiles(id, "win32")).toBe(false);
		}
	});
});

describe("profileEnvFor per kind", () => {
	it("claude/codex/grok use their single isolation env key", () => {
		expect(profileEnvFor("claude", "/p/work")).toEqual({ CLAUDE_CONFIG_DIR: "/p/work" });
		expect(profileEnvFor("codex", "/p/work")).toEqual({ CODEX_HOME: "/p/work" });
		expect(profileEnvFor("grok", "/p/work")).toEqual({ GROK_HOME: "/p/work" });
	});
	it("devin bundles APPDATA/XDG roots by platform", () => {
		expect(profileEnvFor("devin", "/p/work", "win32")).toEqual({
			APPDATA: join("/p/work", "roaming"),
			LOCALAPPDATA: join("/p/work", "local"),
		});
		expect(profileEnvFor("devin", "/p/work", "linux")).toEqual({
			XDG_DATA_HOME: join("/p/work", "data"),
			XDG_CONFIG_HOME: join("/p/work", "config"),
			XDG_CACHE_HOME: join("/p/work", "cache"),
		});
	});
	it("cursor forces the file credential store on win32/linux", () => {
		expect(profileEnvFor("cursor", "/p/work", "win32")).toEqual({
			APPDATA: join("/p/work", "roaming"),
			CURSOR_CONFIG_DIR: "/p/work",
			CURSOR_DATA_DIR: "/p/work",
			AGENT_CLI_CREDENTIAL_STORE: "file",
		});
		expect(profileEnvFor("cursor", "/p/work", "linux").XDG_CONFIG_HOME).toBe(join("/p/work", "config"));
	});
	it("antigravity only forces file-token storage (args carry the dir)", () => {
		expect(profileEnvFor("antigravity", "/p/work")).toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" });
		expect(profileEnvFor("opencode", "/p/work")).toEqual({});
	});
});

describe("profile spawn args + credential files", () => {
	it("antigravity spawns with --gemini-dir; others keep registry args", () => {
		expect(profileSpawnArgs("antigravity", "/p/work", ["acp"])).toEqual([
			"acp",
			"--gemini-dir",
			"/p/work",
			"--app-data-dir",
			"antigravity-acp",
		]);
		expect(profileSpawnArgs("claude", "/p/work", ["--x"])).toEqual(["--x"]);
	});
	it("credential files resolve inside the profile dir per kind", () => {
		expect(profileCredentialFiles("claude", "/p/work")).toEqual([join("/p/work", ".credentials.json")]);
		expect(profileCredentialFiles("codex", "/p/work")).toEqual([join("/p/work", "auth.json")]);
		expect(profileCredentialFiles("devin", "/p/work", "win32")).toEqual([
			join("/p/work", "roaming", "devin", "credentials.toml"),
		]);
		expect(profileCredentialFiles("antigravity", "/p/work")[0]).toContain("antigravity-acp");
	});
});

describe("validateProfileInput", () => {
	const deps = {
		configRoot: "/cfg",
		homeDir: "/home/u",
		platform: "linux" as NodeJS.Platform,
		dirStatus: () => "ok" as const,
	};

	it("mints the default dir and a slug id from the name", () => {
		const entry = validateProfileInput({ engineId: "claude", name: "Work Account" }, [], deps);
		expect(entry).toEqual({
			id: "work-account",
			engineId: "claude",
			name: "Work Account",
			configDir: join("/cfg", "local-agent-profiles", "claude-work-account"),
		});
	});

	it("refuses unsupported engines, empty names, and bad dirs by field", () => {
		expect(() => validateProfileInput({ engineId: "opencode", name: "X" }, [], deps)).toThrow(
			"does not support isolated account profiles",
		);
		expect(() => validateProfileInput({ engineId: "claude", name: " " }, [], deps)).toThrow("name is required");
		expect(() =>
			validateProfileInput({ engineId: "claude", name: "W", configDir: "/nope" }, [], {
				...deps,
				dirStatus: () => "missing",
			}),
		).toThrow("configDir does not exist");
		expect(() =>
			validateProfileInput({ engineId: "claude", name: "W", configDir: "relative/path" }, [], deps),
		).toThrow("must be an absolute path");
	});

	it("refuses the global default dir and duplicate engine+id / dir", () => {
		const existing: LocalAgentProfile[] = [{ id: "work", engineId: "claude", name: "Work", configDir: "/p/work" }];
		expect(() => validateProfileInput({ engineId: "claude", name: "Work" }, existing, deps)).toThrow(
			'profile "work" already exists',
		);
		expect(() =>
			validateProfileInput({ engineId: "claude", name: "Home", configDir: "/home/u/.claude" }, [], deps),
		).toThrow("default global directory");
		expect(() =>
			validateProfileInput({ engineId: "codex", name: "Other", configDir: "/p/work" }, existing, deps),
		).toThrow("already used by profile");
	});
});

describe("sanitizeLocalAgentProfiles", () => {
	it("keeps valid entries and drops invalid ones without throwing", () => {
		expect(
			sanitizeLocalAgentProfiles([
				{ id: "work", engineId: "claude", name: "Work", configDir: "/p/work", extra: 1 },
				{ id: "Bad Id", engineId: "claude", name: "X", configDir: "/p/x" },
				{ id: "rel", engineId: "codex", name: "R", configDir: "relative" },
				null,
				"junk",
			]),
		).toEqual([{ id: "work", engineId: "claude", name: "Work", configDir: "/p/work" }]);
		expect(sanitizeLocalAgentProfiles(undefined)).toEqual([]);
	});
});

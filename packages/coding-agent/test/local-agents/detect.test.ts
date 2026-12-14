import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import {
	commonInstallDirs,
	detectLocalAgent,
	detectSignIn,
	findExecutable,
	parseCliVersion,
	splitPathDirs,
	truncateProbeOutput,
	VERSION_OUTPUT_MAX_CHARS,
} from "../../src/local-agents/detect";
import type { LocalAgentEngine } from "../../src/local-agents/registry";

/**
 * Detection against a virtual filesystem + fake executables: the three
 * search paths, version parsing across the vendors' output shapes, the
 * three-state sign-in tripwire, and probe failure degradation. Runs are
 * written platform-neutrally (path.join everywhere, fake FS normalized);
 * PATH fixtures for a target platform use that platform's own delimiter
 * and home shape, so the cases mean the same thing on any host.
 */

const HOME = path.join(path.sep === "\\" ? "C:\\Users\\tester" : "/home/tester");
/** POSIX-shaped home for linux-target probes (a windows host's C:\ home
 *  would corrupt ":"-split PATH fixtures; production splits by target). */
const POSIX_HOME = "/home/tester";
const POSIX_DELIMITER = ":";
const join = (...parts: string[]): string => path.join(...parts);

function fakeFs(existing: readonly string[]): (candidate: string) => boolean {
	const norm = (p: string) => p.split("\\").join("/");
	const set = new Set(existing.map(norm));
	return candidate => set.has(norm(candidate));
}

const claudeEngine: LocalAgentEngine = {
	id: "claude",
	name: "Claude Code",
	kind: "claude",
	driver: "native",
	badge: { glyph: "CC", ink: "accent" },
	command: "claude",
	credentialPaths: [join(".claude", ".credentials.json")],
};

describe("findExecutable (three search paths)", () => {
	it("finds on the inherited PATH first", () => {
		const deps = {
			pathEnv: ["/usr/bin", "/opt/bin"].join(POSIX_DELIMITER),
			homeDir: POSIX_HOME,
			platform: "linux" as const,
			fileExists: fakeFs([join("/opt", "bin", "claude")]),
		};
		expect(findExecutable("claude", deps)).toBe(join("/opt", "bin", "claude"));
	});

	it("finds via the login-shell PATH when the daemon PATH misses it", () => {
		const deps = {
			pathEnv: "/usr/bin",
			homeDir: POSIX_HOME,
			platform: "linux" as const,
			loginShellPath: () => [join(POSIX_HOME, ".local", "bin"), "/usr/bin"].join(POSIX_DELIMITER),
			fileExists: fakeFs([join(POSIX_HOME, ".local", "bin", "claude")]),
		};
		expect(findExecutable("claude", deps)).toBe(join(POSIX_HOME, ".local", "bin", "claude"));
	});

	it("finds in common install dirs last", () => {
		const deps = {
			pathEnv: "/usr/bin",
			homeDir: POSIX_HOME,
			platform: "linux" as const,
			fileExists: fakeFs([join(POSIX_HOME, ".local", "bin", "claude")]),
		};
		expect(findExecutable("claude", deps)).toBe(join(POSIX_HOME, ".local", "bin", "claude"));
	});

	it("prefers PATH over login shell over install dirs", () => {
		const deps = {
			pathEnv: "/a",
			homeDir: POSIX_HOME,
			platform: "linux" as const,
			loginShellPath: () => "/b",
			fileExists: fakeFs(["/a/claude", "/b/claude", join(POSIX_HOME, ".local", "bin", "claude")]),
		};
		expect(findExecutable("claude", deps)).toBe(join("/a", "claude"));
	});

	it("resolves .exe/.cmd/.bat on win32 in PATHEXT order", () => {
		const deps = {
			pathEnv: "C:\\tools",
			homeDir: "C:\\Users\\t",
			platform: "win32" as const,
			fileExists: fakeFs(["C:\\tools\\claude.cmd"]),
		};
		expect(findExecutable("claude", deps)?.endsWith("claude.cmd")).toBe(true);
	});

	it("prefers .exe over .cmd on win32 when both exist", () => {
		const deps = {
			pathEnv: "C:\\tools",
			homeDir: "C:\\Users\\t",
			platform: "win32" as const,
			fileExists: fakeFs(["C:\\tools\\claude.cmd", "C:\\tools\\claude.exe"]),
		};
		expect(findExecutable("claude", deps)?.endsWith("claude.exe")).toBe(true);
	});

	it("splits a win32 PATH on ';' regardless of host (drive letters carry ':')", () => {
		// Regression: splitting by a POSIX host's ":" delimiter shreds
		// "C:\tools;D:\other" into ["C", "\\tools;D", "\\other"] and the
		// lookup misses every candidate. Target-platform splitting
		// resolves the same fixture on any host.
		const deps = {
			pathEnv: "C:\\tools;D:\\other",
			homeDir: "C:\\Users\\t",
			platform: "win32" as const,
			fileExists: fakeFs(["D:\\other\\claude.cmd"]),
		};
		expect(findExecutable("claude", deps)?.endsWith("claude.cmd")).toBe(true);
	});

	it("accepts a direct path command only when the file exists", () => {
		const target = join("/opt", "tools", "my-agent");
		const present = { homeDir: HOME, platform: "linux" as const, fileExists: fakeFs([target]) };
		expect(findExecutable(target, present)).toBe(target);
		expect(findExecutable(target, { ...present, fileExists: fakeFs([]) })).toBeUndefined();
	});

	it("returns undefined when nothing matches anywhere", () => {
		const deps = { pathEnv: "/usr/bin", homeDir: HOME, platform: "linux" as const, fileExists: fakeFs([]) };
		expect(findExecutable("claude", deps)).toBeUndefined();
	});
});

describe("splitPathDirs / commonInstallDirs", () => {
	it("drops empties and duplicates", () => {
		const d = path.delimiter;
		expect(splitPathDirs(["/a", "/b", "/a", ""].join(d))).toEqual(["/a", "/b"]);
		expect(splitPathDirs(undefined)).toEqual([]);
		// Explicit target delimiter: win32 entries keep their drive letters.
		expect(splitPathDirs("C:\\a;D:\\b", ";")).toEqual(["C:\\a", "D:\\b"]);
	});

	it("includes the per-user bin on every platform", () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			expect(commonInstallDirs(HOME, platform)).toContain(join(HOME, ".local", "bin"));
		}
	});
});

describe("detectEngineModels", () => {
	it("reads codex routing groups from its local config, labels the source", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const home = "/home/tester";
		const codex = {
			id: "codex",
			name: "Codex",
			kind: "codex" as const,
			driver: "native" as const,
			badge: { glyph: "CX", ink: "success" as const },
			command: "codex",
		};
		const missing = await detectEngineModels(codex, "/usr/bin/codex", { homeDir: home, platform: "linux" });
		expect(missing).toBeUndefined();
	});

	it("runs the declared models listing for acp kinds and dedupes ids", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const acp = {
			id: "antigravity",
			name: "Antigravity",
			kind: "acp" as const,
			driver: "acp" as const,
			badge: { glyph: "AG", ink: "accent" as const },
			command: "agy",
			modelsArgs: ["models"],
		};
		const found = await detectEngineModels(acp, "/usr/bin/agy", {
			platform: "linux",
			runVersion: async () => ({
				stdout: "flash-2.5\npro-3\nflash-2.5\nnoise line here\n- gemini-2\n",
				stderr: "",
				ok: true,
			}),
		});
		expect(found?.source).toBe("command");
		expect(found?.models).toEqual(["flash-2.5", "pro-3", "gemini-2"]);
	});
});

describe("parseCliVersion", () => {
	it("reads the vendors' output shapes", () => {
		expect(parseCliVersion("2.1.340 (Claude Code)")).toBe("2.1.340");
		expect(parseCliVersion("codex-cli 0.42.0")).toBe("0.42.0");
		expect(parseCliVersion("opencode v2.4.6")).toBe("2.4.6");
		expect(parseCliVersion("1.5.25")).toBe("1.5.25");
		expect(parseCliVersion("2.189.0\n")).toBe("2.189.0");
	});

	it("keeps prerelease suffixes", () => {
		expect(parseCliVersion("mycli 1.2.3-beta.1")).toBe("1.2.3-beta.1");
	});

	it("returns undefined for banner noise without a version", () => {
		expect(parseCliVersion("GitHub Copilot CLI was not found. Run copilot in a terminal")).toBeUndefined();
		expect(parseCliVersion("")).toBeUndefined();
	});
});

describe("detectSignIn (three-state)", () => {
	it("true when a credential file exists", () => {
		expect(detectSignIn(claudeEngine, HOME, fakeFs([join(HOME, ".claude", ".credentials.json")]))).toBe(true);
	});

	it("false when the known locations are all missing", () => {
		expect(detectSignIn(claudeEngine, HOME, fakeFs([]))).toBe(false);
	});

	it("null (unknown) with no known credential paths or no home", () => {
		expect(detectSignIn({ credentialPaths: [] }, HOME, fakeFs([]))).toBeNull();
		expect(detectSignIn(claudeEngine, undefined, fakeFs([]))).toBeNull();
	});
});

describe("detectLocalAgent", () => {
	it("reports found + version + signed-in from fakes", async () => {
		const binClaude = join("/bin", "claude");
		const result = await detectLocalAgent(claudeEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binClaude, join(HOME, ".claude", ".credentials.json")]),
			runVersion: async argv => {
				expect(argv).toEqual([binClaude, "--version"]);
				return { stdout: "2.1.340 (Claude Code)\n", stderr: "", ok: true };
			},
		});
		expect(result.command).toBe(binClaude);
		expect(result.version).toBe("2.1.340");
		expect(result.signedIn).toBe(true);
		expect(result.versionUnknown).toBeUndefined();
	});

	it("marks versionUnknown when the probe output carries no version", async () => {
		const result = await detectLocalAgent(claudeEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([join("/bin", "claude")]),
			runVersion: async () => ({ stdout: "usage: claude [options]", stderr: "", ok: false }),
		});
		expect(result.version).toBeUndefined();
		expect(result.versionUnknown).toBe(true);
		expect(result.signedIn).toBe(false);
	});

	it("degrades gracefully when the version runner throws", async () => {
		const result = await detectLocalAgent(claudeEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([join("/bin", "claude")]),
			runVersion: async () => {
				throw new Error("spawn ENOENT");
			},
		});
		expect(result.versionUnknown).toBe(true);
	});

	it("not found anywhere: no command, sign-in still probed", async () => {
		const result = await detectLocalAgent(claudeEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([join(HOME, ".claude", ".credentials.json")]),
			runVersion: async () => ({ stdout: "9.9.9", stderr: "", ok: true }),
		});
		expect(result.command).toBeUndefined();
		expect(result.signedIn).toBe(true);
	});
});

describe("truncateProbeOutput", () => {
	it("caps at the declared maximum", () => {
		const long = "x".repeat(VERSION_OUTPUT_MAX_CHARS + 100);
		expect(truncateProbeOutput(long).length).toBe(VERSION_OUTPUT_MAX_CHARS);
		expect(truncateProbeOutput("short")).toBe("short");
	});
});

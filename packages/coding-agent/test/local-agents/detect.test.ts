import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import {
	classifyLoginProbe,
	cmdkeyHasTarget,
	commonInstallDirs,
	detectLocalAgent,
	detectLoginState,
	detectSignIn,
	extractAccountIdentity,
	findExecutable,
	formatAccountLabel,
	parseCliVersion,
	parseModelListing,
	readFileAccountIdentity,
	signInCommandFor,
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

/** Same engine with the `auth status` command probe declared (the shipped
 *  claude entry's shape). */
const claudeLoginEngine: LocalAgentEngine = {
	...claudeEngine,
	loginArgs: ["auth", "status"],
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

	it("prefers the npm/bun .cmd shim over a sibling .exe on win32", () => {
		const deps = {
			pathEnv: "C:\\tools",
			homeDir: "C:\\Users\\t",
			platform: "win32" as const,
			fileExists: fakeFs(["C:\\tools\\opencode.cmd", "C:\\tools\\opencode.exe"]),
		};
		// The shim is what PowerShell/cmd users invoke; a stale sibling
		// opencode.exe must not shadow the newer npm CLI (real machine:
		// opencode.exe 1.19.5 had a broken `models`, opencode.cmd 2.4.6 works).
		expect(findExecutable("opencode", deps)?.endsWith("opencode.cmd")).toBe(true);
	});

	it("falls back to a native .exe when no shim exists", () => {
		const deps = {
			pathEnv: "C:\\tools",
			homeDir: "C:\\Users\\t",
			platform: "win32" as const,
			fileExists: fakeFs(["C:\\tools\\claude.exe"]),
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
				// Real `agy models` shape (W436): `<id>\t<display name>`. Header
				// lines carry no id-shaped token; a leading dash list marker is
				// not an id (DS parseModelListing caliber).
				stdout:
					"Fetching available models...\nflash-2.5\npro-3\nflash-2.5\nnoise line here\n- gemini-2\nagent/glm-5.3-flash\tGLM-5.3-Flash · routing group\n\x1b[36mgroup/deepseek-v4.1-flash-1214\x1b[0m\t1214 DeepSeek V4.1 Flash · routing group\n",
				stderr: "",
				ok: true,
			}),
		});
		expect(found?.source).toBe("command");
		expect(found?.models).toEqual([
			{ id: "flash-2.5", label: "flash-2.5" },
			{ id: "pro-3", label: "pro-3" },
			{ id: "agent/glm-5.3-flash", label: "GLM-5.3-Flash · routing group" },
			{ id: "group/deepseek-v4.1-flash-1214", label: "1214 DeepSeek V4.1 Flash · routing group" },
		]);
	});

	it("keeps the full long listing: model probes get the larger output cap (W522)", async () => {
		const { detectEngineModels, MODEL_PROBE_OUTPUT_MAX_CHARS } = await import("../../src/local-agents/detect");
		const acp = {
			id: "opencode",
			name: "OpenCode",
			kind: "acp" as const,
			driver: "acp" as const,
			badge: { glyph: "OC", ink: "accent" as const },
			command: "opencode",
			args: ["acp"],
			modelsArgs: ["models"],
		};
		let seenCap: number | undefined;
		const lines = Array.from({ length: 336 }, (_, index) => `magpie/group/model-${index}-flash`);
		const found = await detectEngineModels(acp, "/usr/bin/opencode", {
			platform: "linux",
			runVersion: async (_argv, opts) => {
				seenCap = opts?.maxOutputChars;
				return { stdout: `${lines.join("\n")}\n`, stderr: "", ok: true };
			},
		});
		expect(seenCap).toBe(MODEL_PROBE_OUTPUT_MAX_CHARS);
		expect(seenCap!).toBeGreaterThan(8_192);
		expect(found?.source).toBe("command");
		expect(found?.models).toHaveLength(336);
		expect(found?.models.at(-1)?.id).toBe("magpie/group/model-335-flash");
	});

	it("falls back to the ACP session catalog when the models command fails or is empty (W522)", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const acp = {
			id: "opencode",
			name: "OpenCode",
			kind: "acp" as const,
			driver: "acp" as const,
			badge: { glyph: "OC", ink: "accent" as const },
			command: "opencode",
			args: ["acp"],
			modelsArgs: ["models"],
		};
		let probedSpec: Record<string, unknown> | undefined;
		const found = await detectEngineModels(acp, "/usr/bin/opencode", {
			platform: "linux",
			runVersion: async () => ({ stdout: "", stderr: "database is not empty", ok: false }),
			acpCatalogProbe: async spec => {
				probedSpec = spec as unknown as Record<string, unknown>;
				return {
					models: [
						{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash" },
						{ id: "opencode/free", label: "free" },
					],
					efforts: ["low", "high"],
				};
			},
		});
		expect(found?.source).toBe("session");
		expect(found?.models).toEqual([
			{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash" },
			{ id: "opencode/free", label: "free" },
		]);
		expect(probedSpec?.args).toEqual(["acp"]);
	});

	it("bounds a hanging model probe and lets the ACP fallback answer instead of stalling (W522)", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const acp = {
			id: "opencode",
			name: "OpenCode",
			kind: "acp" as const,
			driver: "acp" as const,
			badge: { glyph: "OC", ink: "accent" as const },
			command: "opencode",
			modelsArgs: ["models"],
		};
		const started = Date.now();
		const found = await detectEngineModels(acp, "/usr/bin/opencode", {
			platform: "linux",
			modelProbeTimeoutMs: 40,
			runVersion: () => new Promise(() => {}),
			acpCatalogProbe: async () => ({ models: [{ id: "m-1", label: "M1" }], efforts: [] }),
		});
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(found).toEqual({ models: [{ id: "m-1", label: "M1" }], source: "session" });
	});

	it("returns undefined for an unenumerable engine without calling the ACP fallback", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const acp = {
			id: "opencode",
			name: "OpenCode",
			kind: "acp" as const,
			driver: "acp" as const,
			badge: { glyph: "OC", ink: "accent" as const },
			command: "opencode",
			modelsArgs: ["models"],
		};
		let probed = false;
		const found = await detectEngineModels(acp, "/usr/bin/opencode", {
			platform: "linux",
			runVersion: async () => ({ stdout: "Error: failed", stderr: "", ok: false }),
			acpCatalogProbe: async () => {
				probed = true;
				return null;
			},
		});
		expect(probed).toBe(true);
		expect(found).toBeUndefined();
	});

	it("merges the codex model_catalog_json routing groups with labels (W339)", async () => {
		const { detectEngineModels } = await import("../../src/local-agents/detect");
		const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
		const { tmpdir } = await import("node:os");
		const { join } = await import("node:path");
		const home = mkdtempSync(join(tmpdir(), "musepi-codex-home-"));
		try {
			const codexHome = join(home, ".codex");
			mkdirSync(codexHome, { recursive: true });
			writeFileSync(
				join(codexHome, "config.toml"),
				[
					'model = "agiplan/gemini-4-hydrogen"',
					'model_catalog_json = "magpie-models.json"',
					"[model_providers.magpie]",
					"[model_providers.custom]",
				].join("\n"),
			);
			writeFileSync(
				join(codexHome, "magpie-models.json"),
				JSON.stringify({
					models: [
						{ slug: "group/deepseek-v4.1-flash", display_name: "干活DeepSeek V4.1 Flash · routing group" },
						{ slug: "auto/glm-5.4", display_name: "GLM-5.4 · routing group" },
						{ slug: "custom", display_name: "Custom Display" },
						{ display_name: "no slug entry" },
					],
				}),
			);
			const codex = {
				id: "codex",
				name: "Codex",
				kind: "codex" as const,
				driver: "native" as const,
				badge: { glyph: "CX", ink: "success" as const },
				command: "codex",
			};
			const found = await detectEngineModels(codex, "/usr/bin/codex", { homeDir: home, platform: "linux" });
			expect(found?.source).toBe("config");
			expect(found?.models).toContainEqual({ id: "magpie", label: "magpie" });
			expect(found?.models).toContainEqual({ id: "agiplan/gemini-4-hydrogen", label: "agiplan/gemini-4-hydrogen" });
			expect(found?.models).toContainEqual({
				id: "group/deepseek-v4.1-flash",
				label: "干活DeepSeek V4.1 Flash · routing group",
			});
			// Catalog label wins over the provider-key placeholder for the same id.
			expect(found?.models).toContainEqual({ id: "custom", label: "Custom Display" });
			// magpie + custom providers, top-level model, two catalog slugs
			// (custom deduped into the catalog entry) = 5.
			expect(found?.models).toHaveLength(5);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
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

	it("null (unknown) when the known locations are all missing — only a status command says signed-out", () => {
		// DS probeSignIn caliber (W436): a missing credential file proves
		// nothing (the token may live in the OS keyring or a CLI database);
		// `probeFile` returns null on a miss and only classifySignIn can say false.
		expect(detectSignIn(claudeEngine, HOME, fakeFs([]))).toBeNull();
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
		// File-only entry with the file missing: unknown, not a guessed signed-out.
		expect(result.signedIn).toBeNull();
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

describe("classifyLoginProbe (three-state verdicts)", () => {
	it("reads claude's JSON shape (verified on this machine)", () => {
		expect(classifyLoginProbe('{"loggedIn": true, "authMethod": "oauth_token"}', "")).toBe(true);
		expect(classifyLoginProbe('{"loggedIn": false}', "")).toBe(false);
	});

	it("reads the snake_case and after-banner JSON keys", () => {
		expect(classifyLoginProbe('{"logged_in": false}', "")).toBe(false);
		expect(classifyLoginProbe('banner text\n{"signedIn": true}', "")).toBe(true);
	});

	it("reads signed-out phrasings before any signed-in substring", () => {
		expect(classifyLoginProbe("Not logged in. Please log in again.", "")).toBe(false);
		expect(classifyLoginProbe("", "not authenticated")).toBe(false);
		expect(classifyLoginProbe("No active account found", "")).toBe(false);
	});

	it("reads signed-in phrasings", () => {
		expect(classifyLoginProbe("You are logged in as someone@example.com", "")).toBe(true);
		expect(classifyLoginProbe("Authenticated", "")).toBe(true);
	});

	it("noise verdicts stay unknown (never guessed)", () => {
		expect(classifyLoginProbe("usage: claude [options]", "")).toBeNull();
		expect(classifyLoginProbe("", "")).toBeNull();
		expect(classifyLoginProbe('{"email": "someone@example.com"}', "")).toBeNull();
		expect(classifyLoginProbe("not json {", "")).toBeNull();
	});
});

describe("detectLoginState (file probe + login command merge)", () => {
	const binClaude = join("/bin", "claude");

	it("credential file hit short-circuits: the command is never spawned", async () => {
		let loginCalls = 0;
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([join(HOME, ".claude", ".credentials.json")]),
			runLoginProbe: async () => {
				loginCalls += 1;
				return { stdout: '{"loggedIn": false}', stderr: "", ok: false };
			},
		});
		expect(state).toBe(true);
		expect(loginCalls).toBe(0);
	});

	it("file miss + command logged-in reads signed-in (the credential-manager case)", async () => {
		const calls: string[][] = [];
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runLoginProbe: async argv => {
				calls.push([...argv]);
				return { stdout: '{"loggedIn": true}', stderr: "", ok: true };
			},
		});
		expect(state).toBe(true);
		expect(calls).toEqual([[binClaude, "auth", "status"]]);
	});

	it("file miss + explicit logged-out reads signed-out", async () => {
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runLoginProbe: async () => ({ stdout: "Not logged in", stderr: "", ok: false }),
		});
		expect(state).toBe(false);
	});

	it("file miss + inconclusive command reads unknown, not a guessed signed-out", async () => {
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runLoginProbe: async () => ({ stdout: "some banner noise", stderr: "", ok: true }),
		});
		expect(state).toBeNull();
	});

	it("probe timeout falls back to unknown without throwing", async () => {
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			loginProbeTimeoutMs: 10,
			runLoginProbe: () => new Promise(() => {}),
		});
		expect(state).toBeNull();
	});

	it("probe throw falls back to unknown without throwing", async () => {
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runLoginProbe: async () => {
				throw new Error("spawn ENOENT");
			},
		});
		expect(state).toBeNull();
	});

	it("no loginArgs keeps the file-only caliber (known locations missing → unknown)", async () => {
		const state = await detectLoginState(claudeEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runLoginProbe: async () => {
				throw new Error("must not be called");
			},
		});
		expect(state).toBeNull();
	});

	it("runs through runVersion when no dedicated login runner is injected", async () => {
		const calls: string[][] = [];
		const state = await detectLoginState(claudeLoginEngine, binClaude, {
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([]),
			runVersion: async argv => {
				calls.push([...argv]);
				return { stdout: '{"logged_in": true}', stderr: "", ok: true };
			},
		});
		expect(state).toBe(true);
		expect(calls).toEqual([[binClaude, "auth", "status"]]);
	});
});

describe("detectLocalAgent (login probe end to end)", () => {
	const binClaude = join("/bin", "claude");

	it("login command overrides a missing credential file", async () => {
		const result = await detectLocalAgent(claudeLoginEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binClaude]),
			runVersion: async argv =>
				argv[1] === "auth"
					? { stdout: '{"loggedIn": true}', stderr: "", ok: true }
					: { stdout: "2.1.340 (Claude Code)\n", stderr: "", ok: true },
		});
		expect(result.version).toBe("2.1.340");
		expect(result.signedIn).toBe(true);
		expect(result.loginState).toBe(true);
	});

	it("a hung login probe degrades the row to unknown, never fails detection", async () => {
		const result = await detectLocalAgent(claudeLoginEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binClaude]),
			loginProbeTimeoutMs: 10,
			runVersion: async argv => {
				if (argv[1] === "auth") return new Promise(() => {});
				return { stdout: "2.1.340\n", stderr: "", ok: true };
			},
		});
		expect(result.detected).toBe(true);
		expect(result.version).toBe("2.1.340");
		expect(result.signedIn).toBeNull();
		expect(result.loginState).toBeNull();
	});
});

describe("signInCommandFor (copyable sign-in command generation)", () => {
	it("splices the resolved path in front of the sign-in arguments", () => {
		expect(signInCommandFor({ command: "codex", signIn: "codex login" }, "/usr/bin/codex", "linux")).toBe(
			"/usr/bin/codex login",
		);
		expect(signInCommandFor({ command: "claude", signIn: "claude" }, "/usr/bin/claude", "linux")).toBe(
			"/usr/bin/claude",
		);
	});

	it("quotes a spaced path, with the PowerShell call operator on win32", () => {
		expect(
			signInCommandFor({ command: "codex", signIn: "codex login" }, "C:\\Program Files\\Codex\\codex.exe", "win32"),
		).toBe('& "C:\\Program Files\\Codex\\codex.exe" login');
		expect(signInCommandFor({ command: "codex", signIn: "codex login" }, "/opt/my tools/codex", "linux")).toBe(
			'"/opt/my tools/codex" login',
		);
	});

	it("keeps only the path when the sign-in head is another command name (vibe)", () => {
		expect(signInCommandFor({ command: "vibe-acp", signIn: "vibe" }, "/usr/bin/vibe-acp", "linux")).toBe(
			"/usr/bin/vibe-acp",
		);
	});

	it("falls back to the bare string without an executable, and to undefined without signIn", () => {
		expect(signInCommandFor({ command: "codex", signIn: "codex login" }, undefined, "linux")).toBe("codex login");
		expect(signInCommandFor({ command: "codex" }, "/usr/bin/codex", "linux")).toBeUndefined();
	});

	it("detectLocalAgent carries the generated command on detected rows only", async () => {
		const binClaude = join("/bin", "claude");
		const withSignIn = await detectLocalAgent(
			{ ...claudeEngine, signIn: "claude" },
			{
				pathEnv: "/bin",
				homeDir: HOME,
				platform: "linux",
				fileExists: fakeFs([binClaude]),
				runVersion: async () => ({ stdout: "2.1.340\n", stderr: "", ok: true }),
			},
		);
		expect(withSignIn.signIn).toBe(binClaude);

		const without = await detectLocalAgent(claudeEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binClaude]),
			runVersion: async () => ({ stdout: "2.1.340\n", stderr: "", ok: true }),
		});
		expect(without.signIn).toBeUndefined();
	});
});

describe("account identity subtitle", () => {
	it("extracts claude status JSON identity when the CLI vouches for it", () => {
		const identity = extractAccountIdentity(
			"claude",
			JSON.stringify({ loggedIn: true, email: "someone@example.com", subscriptionType: "max" }),
		);
		expect(identity).toEqual({ accountLabel: "someone@example.com", plan: "Max" });
		expect(formatAccountLabel(identity)).toBe("someone@example.com · Max");
	});

	it("reads devin Email/Plan lines and generic logged-in-as shapes", () => {
		expect(extractAccountIdentity("devin", "Email: dev@example.com\nPlan: team\n")).toEqual({
			accountLabel: "dev@example.com",
			plan: "Team",
		});
		expect(extractAccountIdentity("codex", "Logged in using ChatGPT as someone@example.com").accountLabel).toBe(
			"someone@example.com",
		);
	});

	it("never invents an identity from noise or secret-shaped values", () => {
		expect(extractAccountIdentity("claude", '{"loggedIn": true}')).toEqual({ accountLabel: null, plan: null });
		expect(extractAccountIdentity("codex", "totally unrelated output")).toEqual({
			accountLabel: null,
			plan: null,
		});
		expect(extractAccountIdentity("claude", '{"email": "sk-live-secret-value"}').accountLabel).toBeNull();
	});

	it("reads the codex account from auth.json's id_token claims", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const pathModule = await import("node:path");
		const home = fs.mkdtempSync(pathModule.join(os.tmpdir(), "codex-identity-"));
		const payload = Buffer.from(
			JSON.stringify({
				email: "2316171020@qq.com",
				"https://api.openai.com/auth": { chatgpt_plan_type: "free" },
			}),
		).toString("base64url");
		fs.mkdirSync(pathModule.join(home, ".codex"), { recursive: true });
		fs.writeFileSync(
			pathModule.join(home, ".codex", "auth.json"),
			JSON.stringify({ tokens: { id_token: `header.${payload}.sig` } }),
		);
		const identity = readFileAccountIdentity({ id: "codex" }, home);
		expect(formatAccountLabel(identity)).toBe("2316171020@qq.com · Free");
		fs.rmSync(home, { recursive: true, force: true });
	});

	it("detectLocalAgent carries accountLabel only when signed in with a vouched identity", async () => {
		const binClaude = join("/bin", "claude");
		const engine: LocalAgentEngine = { ...claudeEngine, loginArgs: ["auth", "status"] };
		const result = await detectLocalAgent(engine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binClaude]),
			runVersion: async argv =>
				argv[1] === "auth"
					? {
							stdout: JSON.stringify({ loggedIn: true, email: "someone@example.com", subscriptionType: "max" }),
							stderr: "",
							ok: true,
						}
					: { stdout: "2.1.340 (Claude Code)\n", stderr: "", ok: true },
		});
		expect(result.signedIn).toBe(true);
		expect(result.accountLabel).toBe("someone@example.com · Max");
	});
});

describe("copilot shim sign-in unknown", () => {
	const copilotEngine: LocalAgentEngine = {
		id: "copilot",
		name: "Muse",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GH", ink: "muted" },
		command: "copilot",
		credentialPaths: [join(".copilot", "config.json")],
	};

	it("a version-less copilot shim reads unknown, not signed-out", async () => {
		const binCopilot = join("/bin", "copilot");
		const result = await detectLocalAgent(copilotEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binCopilot]),
			runVersion: async () => ({
				stdout: "GitHub Copilot CLI was not found. Run copilot in a terminal to install it",
				stderr: "",
				ok: false,
			}),
		});
		expect(result.versionUnknown).toBe(true);
		expect(result.signedIn).toBeNull();
		expect(result.loginState).toBeNull();
	});

	it("a credential file still proves a shim-carried copilot signed in", async () => {
		const binCopilot = join("/bin", "copilot");
		const result = await detectLocalAgent(copilotEngine, {
			pathEnv: "/bin",
			homeDir: HOME,
			platform: "linux",
			fileExists: fakeFs([binCopilot, join(HOME, ".copilot", "config.json")]),
			runVersion: async () => ({ stdout: "GitHub Copilot CLI was not found.", stderr: "", ok: false }),
		});
		expect(result.signedIn).toBe(true);
	});
});

describe("OpenCode 2.x / Antigravity sign-in probes (DS discover.js parity, W436)", () => {
	const opencodeEngine: LocalAgentEngine = {
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "OC", ink: "accent" },
		command: "opencode",
		openCodeAuth: true,
	};
	const antigravityEngine: LocalAgentEngine = {
		id: "antigravity",
		name: "Antigravity",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "AG", ink: "accent" },
		command: "agy",
		antigravityAuth: true,
	};

	it("cmdkeyHasTarget reads typed and localized credential entries, not arbitrary mentions", () => {
		const english = [
			"Currently stored credentials:",
			"",
			"    Target: LegacyGeneric:target=gemini:antigravity",
			"    Type: Generic",
			"    User: antigravity",
			"    Target: LegacyGeneric:target=gemini:something-else",
		].join("\r\n");
		expect(cmdkeyHasTarget(english, "gemini:antigravity")).toBe(true);
		expect(cmdkeyHasTarget(english, "gemini:missing")).toBe(false);
		const localized = "    目标: LegacyGeneric:target=gemini:antigravity\r\n    Type: Generic\r\n";
		expect(cmdkeyHasTarget(localized, "gemini:antigravity")).toBe(true);
	});

	it("opencode: the 2.x credential table answers even when auth.json is absent", async () => {
		const reads: string[] = [];
		const state = await detectLoginState(opencodeEngine, "opencode", {
			homeDir: "/home/tester",
			platform: "linux",
			env: { OPENCODE_DB: "/data/opencode.db" },
			fileExists: fakeFs([]),
			readOpenCodeCredentials: file => {
				reads.push(file);
				return 2;
			},
		});
		expect(state).toBe(true);
		expect(reads).toEqual(["/data/opencode.db"]);
	});

	it("opencode: a 2.x credential table with zero rows stays unknown — the v1 auth.json leftover must not undo a 2.x logout", async () => {
		const state = await detectLoginState(opencodeEngine, "opencode", {
			homeDir: "/home/tester",
			platform: "linux",
			env: { OPENCODE_DB: "/data/opencode.db" },
			fileExists: fakeFs(["/home/tester/.local/share/opencode/auth.json"]),
			readOpenCodeCredentials: () => 0,
			readFileText: () => JSON.stringify({ openai: { type: "api", key: "sk-stale" } }),
		});
		expect(state).toBeNull();
	});

	it("opencode: 1.x databases and absent databases fall back to auth.json, where only a real credential entry counts", async () => {
		const authFile = "/home/tester/.local/share/opencode/auth.json";
		const deps = (readOpenCodeCredentials: () => 0 | "no-table" | undefined, text: string | undefined) => ({
			homeDir: "/home/tester",
			platform: "linux" as const,
			env: { OPENCODE_DB: "/data/opencode.db" },
			readOpenCodeCredentials,
			readFileText: (file: string) => (file.split("\\").join("/") === authFile ? text : undefined),
		});
		expect(
			await detectLoginState(
				opencodeEngine,
				"opencode",
				deps(() => "no-table", JSON.stringify({ x: { access: "tok" } })),
			),
		).toBe(true);
		expect(
			await detectLoginState(
				opencodeEngine,
				"opencode",
				deps(() => "no-table", JSON.stringify({ x: { type: "oauth" } })),
			),
		).toBeNull();
		expect(
			await detectLoginState(
				opencodeEngine,
				"opencode",
				deps(() => "no-table", undefined),
			),
		).toBeNull();
		// An unreadable database might be the 2.x one: the v1 file cannot answer for it.
		expect(
			await detectLoginState(
				opencodeEngine,
				"opencode",
				deps(() => undefined, JSON.stringify({ x: { access: "tok" } })),
			),
		).toBeNull();
	});

	it("antigravity: Windows Credential Manager target wins; token files are the fallback; bare files prove nothing", async () => {
		const calls: string[][] = [];
		const winDeps = {
			homeDir: "C:\\Users\\tester",
			platform: "win32" as const,
			env: { SystemRoot: "C:\\Windows" },
			fileExists: fakeFs([]),
		};
		const state = await detectLoginState(antigravityEngine, "agy", {
			...winDeps,
			runSystemProbe: async argv => {
				calls.push([...argv]);
				return {
					stdout:
						"Currently stored credentials:\r\n\r\n    Target: LegacyGeneric:target=gemini:antigravity\r\n    Type: Generic\r\n",
					stderr: "",
					ok: true,
				};
			},
		});
		expect(state).toBe(true);
		expect(calls[0]?.[1]).toBe("/list");
		expect(calls[0]?.[0]?.toLowerCase().endsWith("cmdkey.exe")).toBe(true);

		const fromFile = await detectLoginState(antigravityEngine, "agy", {
			...winDeps,
			runSystemProbe: async () => ({ stdout: "Currently stored credentials:\r\n", stderr: "", ok: true }),
			readFileText: file =>
				file.endsWith("antigravity-oauth-token") ? JSON.stringify({ refresh_token: "rt" }) : undefined,
		});
		expect(fromFile).toBe(true);

		const tokenShapedOnly = await detectLoginState(antigravityEngine, "agy", {
			...winDeps,
			runSystemProbe: async () => ({ stdout: "Currently stored credentials:\r\n", stderr: "", ok: true }),
			readFileText: file =>
				file.endsWith("antigravity-acp\\acp_token.json") || file.endsWith("antigravity-acp/acp_token.json")
					? JSON.stringify({ type: "oauth", token: "", refresh_token: "" })
					: undefined,
		});
		expect(tokenShapedOnly).toBeNull();
	});

	it("antigravity: macOS Keychain lookup and the no-store unknown path", async () => {
		const seen: string[][] = [];
		const mac = await detectLoginState(antigravityEngine, "agy", {
			homeDir: "/Users/tester",
			platform: "darwin",
			runSystemProbe: async argv => {
				seen.push([...argv]);
				return { stdout: "", stderr: "", ok: true };
			},
			readFileText: () => undefined,
		});
		expect(mac).toBe(true);
		expect(seen[0]?.slice(0, 3)).toEqual(["/usr/bin/security", "find-generic-password", "-s"]);
		const none = await detectLoginState(antigravityEngine, "agy", {
			homeDir: "C:\\Users\\tester",
			platform: "win32",
			env: { SystemRoot: "C:\\Windows" },
			runSystemProbe: async () => ({ stdout: "Currently stored credentials:\r\n", stderr: "", ok: true }),
			readFileText: () => undefined,
		});
		expect(none).toBeNull();
	});
});

describe("parseModelListing (DS acp.js parity)", () => {
	it("reads id + display name from tabs, strips ANSI and drops header/noise", () => {
		const listing = [
			"Fetching available models...",
			"agent/glm-5.3-flash\tGLM-5.3-Flash · routing group",
			"group/deepseek-v4.1-flash-1214\t1214 DeepSeek V4.1 Flash",
			"plain-model-1",
			"\x1b[36mcyan/model-2\x1b[0m\tCyan Model 2",
			"word only",
		].join("\n");
		expect(parseModelListing(listing)).toEqual([
			{ id: "agent/glm-5.3-flash", label: "GLM-5.3-Flash · routing group" },
			{ id: "group/deepseek-v4.1-flash-1214", label: "1214 DeepSeek V4.1 Flash" },
			{ id: "plain-model-1", label: "plain-model-1" },
			{ id: "cyan/model-2", label: "Cyan Model 2" },
		]);
	});

	it("reads OpenCode's namespaced single-token listing including slash-only tails", () => {
		const listing = [
			"\x1b[2mFetching models…\x1b[0m",
			"opencode/claude-haiku-4-5",
			"magpie/auto/auto",
			"\x1b[36mmagpie/agiplan/gemini-4-hydrogen\x1b[0m",
			"group/deepseek-v4.1-flash-1214:max\t1214 DeepSeek V4.1 Flash · routing group (Max)",
			"opencode/claude-haiku-4-5",
			"Error: something went wrong",
		].join("\r\n");
		expect(parseModelListing(listing)).toEqual([
			{ id: "opencode/claude-haiku-4-5", label: "opencode/claude-haiku-4-5" },
			{ id: "magpie/auto/auto", label: "magpie/auto/auto" },
			{ id: "magpie/agiplan/gemini-4-hydrogen", label: "magpie/agiplan/gemini-4-hydrogen" },
			{ id: "group/deepseek-v4.1-flash-1214:max", label: "1214 DeepSeek V4.1 Flash · routing group (Max)" },
		]);
		// Empty / whitespace output is "nothing enumerable" — the picker keeps
		// its labelled CLI-default row instead of inventing entries.
		expect(parseModelListing("\r\n  \n\x1b[0m\n")).toEqual([]);
	});
});

describe("truncateProbeOutput", () => {
	it("caps at the declared maximum", () => {
		const long = "x".repeat(VERSION_OUTPUT_MAX_CHARS + 100);
		expect(truncateProbeOutput(long).length).toBe(VERSION_OUTPUT_MAX_CHARS);
		expect(truncateProbeOutput("short")).toBe("short");
	});
});

import { describe, expect, test } from "bun:test";
import { acquireLocalAgentUpdateGate, busyLocalAgentReason } from "../../src/local-agents/provider";
import { builtinLocalAgent } from "../../src/local-agents/registry";
import {
	classifyCliInstall,
	CLI_UPDATE_CHECK_EVERY_MS,
	CLI_UPDATE_OPEN_FLOOR_MS,
	fetchGithubLatest,
	fetchNpmLatest,
	type InstallFacts,
	LocalAgentUpdateManager,
	managedLocalAgentsBinDirs,
	managedLocalAgentsPrefix,
	plainUpdaterLine,
	readBoundedJson,
	resolveReleasePackage,
	UNANSWERABLE_UPDATER_PROMPT_RE,
} from "../../src/local-agents/updates";

function makeFacts(overrides: Partial<InstallFacts> = {}): InstallFacts {
	return {
		platform: "darwin",
		managedPrefix: "/tmp/musepi/local-agents/packages",
		exists: () => false,
		writable: () => true,
		...overrides,
	};
}

describe("classifyCliInstall & release helpers", () => {
	test("classifies MusePi-managed installs before global paths", () => {
		const claude = builtinLocalAgent("claude")!;
		const plan = classifyCliInstall(
			claude,
			"/tmp/musepi/local-agents/packages/node_modules/.bin/claude",
			"/tmp/musepi/local-agents/packages/node_modules/@anthropic-ai/claude-code/cli.js",
			"2.1.100",
			makeFacts(),
		);
		expect(plan.kind).toBe("managed");
		if (plan.kind === "managed") {
			expect(plan.pkg).toBe("@anthropic-ai/claude-code");
			expect(plan.args).toContain("--prefix");
		}
	});

	test("degrades WinGet, Homebrew formula, Volta/pnpm/bun/yarn, and read-only npm prefix to manual", () => {
		const codex = builtinLocalAgent("codex")!;
		const winFacts = makeFacts({ platform: "win32", managedPrefix: "C:\\musepi\\local-agents\\packages" });
		const winget = classifyCliInstall(
			codex,
			"C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\OpenAI.Codex_abc\\codex.exe",
			"C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\OpenAI.Codex_abc\\codex.exe",
			"0.140.0",
			winFacts,
		);
		expect(winget.kind).toBe("manual");
		expect(winget.command).toBe("winget upgrade --id OpenAI.Codex -e");

		const opencode = builtinLocalAgent("opencode")!;
		const formula = classifyCliInstall(
			opencode,
			"/opt/homebrew/bin/opencode",
			"/opt/homebrew/Cellar/opencode/2.1.0/bin/opencode",
			"2.1.0",
			makeFacts(),
		);
		expect(formula.kind).toBe("manual");
		expect(formula.command).toBe("brew upgrade opencode");

		const claude = builtinLocalAgent("claude")!;
		const cask = classifyCliInstall(
			claude,
			"/opt/homebrew/bin/claude",
			"/opt/homebrew/Caskroom/claude-code/2.1.0/claude",
			"2.1.0",
			makeFacts({ exists: p => p === "/opt/homebrew/bin/brew" }),
		);
		expect(cask.kind).toBe("brew-cask");
		if (cask.kind === "brew-cask") {
			expect(cask.env.HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK).toBe("1");
		}

		for (const shimPath of [
			"/home/u/.volta/tools/image/packages/@openai/codex/bin/codex",
			"/home/u/.local/share/pnpm/global/5/node_modules/@openai/codex/bin/codex",
			"/home/u/.bun/install/global/node_modules/@openai/codex/bin/codex",
			"/home/u/.config/yarn/global/node_modules/@openai/codex/bin/codex",
		]) {
			const plan = classifyCliInstall(codex, shimPath, shimPath, "0.140.0", makeFacts({ platform: "linux" }));
			expect(plan.kind).toBe("manual");
		}

		const roNpm = classifyCliInstall(
			builtinLocalAgent("gemini")!,
			"/usr/local/bin/gemini",
			"/usr/local/lib/node_modules/@google/gemini-cli/dist/index.js",
			"0.10.0",
			makeFacts({ writable: () => false }),
		);
		expect(roNpm.kind).toBe("manual");
		expect(roNpm.command).toBe("npm install -g @google/gemini-cli@latest");
	});

	test("enforces selfUpdateMinVersion and resolves OpenCode 1.x vs 2.x package", () => {
		const codex = builtinLocalAgent("codex")!;
		const oldCodex = classifyCliInstall(
			codex,
			"/usr/local/bin/codex",
			"/usr/local/bin/codex",
			"0.120.0",
			makeFacts(),
		);
		expect(oldCodex.kind).toBe("manual");
		const newCodex = classifyCliInstall(
			codex,
			"/usr/local/bin/codex",
			"/usr/local/bin/codex",
			"0.126.0",
			makeFacts(),
		);
		expect(newCodex.kind).toBe("self");

		expect(
			resolveReleasePackage(
				{ kind: "npm", package: "@opencode/cli", formerPackages: ["opencode-ai"] },
				"1.19.0",
				"/x/opencode",
			),
		).toBe("opencode-ai");
		expect(
			resolveReleasePackage(
				{ kind: "npm", package: "@opencode/cli", formerPackages: ["opencode-ai"] },
				"2.4.6",
				"/x/opencode",
			),
		).toBe("@opencode/cli");
	});

	test("shared managed prefix helpers return platform-aware bin dirs", () => {
		const prefix = managedLocalAgentsPrefix("/custom/agent");
		expect(prefix).toContain("local-agents");
		const winDirs = managedLocalAgentsBinDirs("/custom/agent", "win32");
		expect(winDirs[0]).toContain("node_modules");
		expect(winDirs[0]).toContain(".bin");
	});

	test("bounded JSON reader drops oversized bodies and parses valid npm/github responses", async () => {
		const huge = new Response("x".repeat(2048), { headers: { "content-length": "2048" } });
		expect(await readBoundedJson(huge, 1024)).toBeUndefined();

		const npmLatest = await fetchNpmLatest(
			"@openai/codex",
			async () => new Response(JSON.stringify({ version: "0.150.1" }), { status: 200 }),
		);
		expect(npmLatest).toBe("0.150.1");

		const ghLatest = await fetchGithubLatest(
			"openai/codex",
			"rust-v",
			async () => new Response(JSON.stringify({ tag_name: "rust-v0.151.0" }), { status: 200 }),
		);
		expect(ghLatest).toBe("0.151.0");
	});
});

describe("LocalAgentUpdateManager", () => {
	test("caches lookups for 6h and honors 15m fresh floor", async () => {
		let now = 1_000_000;
		let fetches = 0;
		const manager = new LocalAgentUpdateManager({
			now: () => now,
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "claude", name: "Claude Code", foundPath: "/usr/local/bin/claude", version: "2.1.10" },
			],
			fetchLatest: async () => {
				fetches += 1;
				return "2.1.20";
			},
		});

		const first = await manager.list();
		expect(first.length).toBe(1);
		expect(first[0]?.latest).toBe("2.1.20");
		expect(fetches).toBe(1);

		now += CLI_UPDATE_OPEN_FLOOR_MS - 1_000;
		await manager.list({ fresh: true });
		expect(fetches).toBe(1);

		now += 2_000;
		await manager.list({ fresh: true });
		expect(fetches).toBe(2);

		now += CLI_UPDATE_CHECK_EVERY_MS - 1_000;
		await manager.list({ fresh: false });
		expect(fetches).toBe(2);

		now += 2_000;
		await manager.list({ fresh: false });
		expect(fetches).toBe(3);
	});

	test("waits for active turns, gates engine, retires shared pool, updates, re-probes, and releases gate", async () => {
		let busy: string | null = "1 active turn";
		const events: string[] = [];
		let invalidated = 0;
		let gateReleased = 0;

		const manager = new LocalAgentUpdateManager({
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "claude", name: "Claude Code", foundPath: "/usr/local/bin/claude", version: "2.1.10" },
			],
			fetchLatest: async () => "2.1.25",
			busyReason: () => busy,
			acquireGate: async engineId => {
				events.push(`gate:${engineId}`);
				return () => {
					gateReleased += 1;
					events.push(`release:${engineId}`);
				};
			},
			retireShared: engineId => {
				events.push(`retire:${engineId}`);
			},
			run: async (program, args) => {
				events.push(`run:${program}:${args.join(" ")}`);
				return { ok: true, output: "updated" };
			},
			reprobeVersion: async () => "2.1.25",
			onUpdated: () => {
				invalidated += 1;
			},
			sleep: async () => {
				if (busy) busy = null;
			},
		});

		await manager.list();
		const started = await manager.start("claude");
		expect(started !== null && started !== "manual").toBe(true);
		await manager.settled();

		expect(events).toEqual(["gate:claude", "retire:claude", "run:/usr/local/bin/claude:update", "release:claude"]);
		expect(gateReleased).toBe(1);
		expect(invalidated).toBe(1);

		const after = await manager.list();
		expect(after[0]?.state).toBe("updated");
		expect(after[0]?.version).toBe("2.1.25");
	});

	test("latches unreached release when reprobe stays at old version and releases gate on throw", async () => {
		let now = 5_000_000;
		let released = 0;
		const manager = new LocalAgentUpdateManager({
			now: () => now,
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "codex", name: "Codex", foundPath: "/usr/local/bin/codex", version: "0.140.0" },
			],
			fetchLatest: async () => "0.150.0",
			busyReason: () => null,
			acquireGate: async () => () => {
				released += 1;
			},
			retireShared: () => {},
			sleep: async () => {},
			run: async () => ({ ok: true, output: "done" }),
			reprobeVersion: async () => "0.140.0",
		});

		await manager.list();
		await manager.start("codex");
		await manager.settled();
		expect(released).toBe(1);

		const during = await manager.list();
		expect(during[0]?.state).toBe("failed");

		// After retention window expires, the unreached version is not re-offered.
		now += 11 * 60_000;
		const after = await manager.list();
		expect(after.length).toBe(0);
	});

	test("provider update gate is re-entrant-safe and reports idle when no turn active", async () => {
		expect(busyLocalAgentReason("claude")).toBeNull();
		const release = await acquireLocalAgentUpdateGate("claude");
		release();
		release();
		expect(busyLocalAgentReason("claude")).toBeNull();
	});

	test("plainUpdaterLine strips ANSI escapes and resolves carriage-return / cursor-back redraws", () => {
		expect(plainUpdaterLine("\x1b[32mDownloading\x1b[0m\r\x1b[32mExtracting 100%\x1b[0m")).toBe("Extracting 100%");
		expect(plainUpdaterLine("spinner-\x1b[999Ddone\n")).toBe("done");
		expect(plainUpdaterLine("   \r   ")).toBe("");
		expect(plainUpdaterLine("x".repeat(400)).length).toBe(240);
		expect(UNANSWERABLE_UPDATER_PROMPT_RE.test("? Install anyways? (y/N)")).toBe(true);
		expect(UNANSWERABLE_UPDATER_PROMPT_RE.test("Proceed? (y/n)")).toBe(true);
		expect(UNANSWERABLE_UPDATER_PROMPT_RE.test("Downloaded 12 MB")).toBe(false);
	});

	test("reports live phase, startedAt, lastLine, and rolling outputTail while running and on failure", async () => {
		let releaseRun!: () => void;
		const runHold = new Promise<void>(resolve => {
			releaseRun = resolve;
		});
		const manager = new LocalAgentUpdateManager({
			now: () => 1_234_567,
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "claude", name: "Claude Code", foundPath: "/usr/local/bin/claude", version: "2.1.10" },
			],
			fetchLatest: async () => "2.1.25",
			busyReason: () => null,
			acquireGate: async () => () => {},
			retireShared: () => {},
			sleep: async () => {},
			run: async (_program, _args, _timeout, _env, onLine) => {
				onLine?.("Fetching manifest...");
				onLine?.("\x1b[33mDownloading tarball\x1b[0m");
				onLine?.("Downloading tarball");
				await runHold;
				return { ok: false, output: "Fetching manifest...\nDownloading tarball\nchecksum mismatch" };
			},
		});

		await manager.list();
		await manager.start("claude");
		for (let i = 0; i < 20; i++) await Promise.resolve();
		const running = (await manager.list())[0];
		expect(running?.state).toBe("updating");
		expect(running?.phase).toBe("running");
		expect(running?.startedAt).toBe(1_234_567);
		expect(running?.lastLine).toBe("Downloading tarball");
		expect(running?.outputTail).toEqual(["Fetching manifest...", "Downloading tarball"]);

		releaseRun();
		await manager.settled();
		const failed = (await manager.list())[0];
		expect(failed?.state).toBe("failed");
		expect(failed?.phase).toBeUndefined();
		expect(failed?.reason).toContain("checksum mismatch");
		expect(failed?.outputTail).toEqual(["Fetching manifest...", "Downloading tarball"]);
	});

	test("aborts a spawned updater that prints an unanswerable interactive prompt", async () => {
		const startedAt = Date.now();
		const manager = new LocalAgentUpdateManager({
			facts: makeFacts(),
			engines: [
				{
					...builtinLocalAgent("claude")!,
					selfUpdateArgs: ["-e", "console.log('Install anyways?'); setInterval(() => {}, 1000)"],
				},
			],
			listTargets: async () => [
				{ engineId: "claude", name: "Claude Code", foundPath: process.execPath, version: "2.1.10" },
			],
			fetchLatest: async () => "2.1.25",
			busyReason: () => null,
			acquireGate: async () => () => {},
			retireShared: () => {},
			sleep: async () => {},
		});

		await manager.list();
		await manager.start("claude");
		await manager.settled();
		const failed = (await manager.list())[0];
		expect(failed?.state).toBe("failed");
		expect(failed?.reason).toContain("interactive confirmation");
		expect(Date.now() - startedAt).toBeLessThan(10_000);
	});

	test("re-probes when vendor updater reports update already in progress and resolves to updated if upgraded", async () => {
		const currentVersion = "1.6.5";
		let updatedCount = 0;
		const manager = new LocalAgentUpdateManager({
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "antigravity", name: "Antigravity", foundPath: "/usr/local/bin/agy", version: currentVersion },
			],
			fetchLatest: async () => "1.6.6",
			busyReason: () => null,
			acquireGate: async () => () => {},
			retireShared: () => {},
			sleep: async () => {},
			run: async () => ({
				ok: false,
				output: "Checking for updates... (current version 1.6.5)\nError: update already in progress",
			}),
			reprobeVersion: async () => "1.6.6",
			onUpdated: () => {
				updatedCount += 1;
			},
		});

		await manager.list();
		await manager.start("antigravity");
		await manager.settled();
		const rows = await manager.list();
		expect(rows[0]?.state).toBe("updated");
		expect(rows[0]?.version).toBe("1.6.6");
		expect(updatedCount).toBe(1);
	});

	test("clears stale failed job on re-check once background updater finishes installing latest version", async () => {
		let currentVersion = "1.6.5";
		const manager = new LocalAgentUpdateManager({
			facts: makeFacts(),
			listTargets: async () => [
				{ engineId: "antigravity", name: "Antigravity", foundPath: "/usr/local/bin/agy", version: currentVersion },
			],
			fetchLatest: async () => "1.6.6",
			busyReason: () => null,
			acquireGate: async () => () => {},
			retireShared: () => {},
			sleep: async () => {},
			run: async () => ({
				ok: false,
				output: "Checking for updates... (current version 1.6.5)\nError: update already in progress",
			}),
			reprobeVersion: async () => "1.6.5",
		});

		await manager.list();
		await manager.start("antigravity");
		await manager.settled();
		const during = await manager.list();
		expect(during[0]?.state).toBe("failed");
		expect(during[0]?.reason).toContain("already in progress");

		currentVersion = "1.6.6";
		const after = await manager.list();
		expect(after).toEqual([]);
	});
});

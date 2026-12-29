import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import type { DetectDeps } from "../../src/local-agents/detect";
import {
	guidedLoginFlow,
	LocalLoginRunner,
	type LoginChildHandle,
	type LoginSpawnFn,
	parseUserCode,
	sanitizeLoginUrl,
	scanLoginUrls,
} from "../../src/local-agents/login";

/**
 * Guided login runner against a fake spawn: no real CLI is ever executed.
 * Covers the URL sanitizer table (official hosts, phishing, credential
 * params, loopback), challenge parsing, per-engine mutex, code submit,
 * cancel/timeout kills, output flooding, and logout argv.
 */
const join = (...parts: string[]): string => path.join(...parts);
const HOME = join(path.sep === "\\" ? "C:\\Users\\tester" : "/home/tester");

function fakeFs(existing: readonly string[]): (candidate: string) => boolean {
	const norm = (p: string) => p.split("\\").join("/");
	const set = new Set(existing.map(norm));
	return candidate => set.has(norm(candidate));
}

interface FakeSpawn {
	argv: readonly string[];
	env: Record<string, string>;
	stdin: string[];
	killed: boolean;
	emit(line: string): void;
	finish(code: number | null): void;
}

function fakeSpawnFactory() {
	const spawns: FakeSpawn[] = [];
	const spawnLogin: LoginSpawnFn = (argv, opts) => {
		let resolveExit!: (code: number | null) => void;
		const exited = new Promise<number | null>(resolve => {
			resolveExit = resolve;
		});
		const rec: FakeSpawn = {
			argv,
			env: opts.env,
			stdin: [],
			killed: false,
			emit: line => opts.onLine(line),
			finish: code => resolveExit(code),
		};
		spawns.push(rec);
		const handle: LoginChildHandle = {
			kill: () => {
				rec.killed = true;
				resolveExit(143);
			},
			writeStdin: text => {
				rec.stdin.push(text);
			},
			exited,
		};
		return handle;
	};
	return { spawnLogin, spawns };
}

function runnerWith(
	executables: string[],
	over: { platform?: NodeJS.Platform; timeoutMs?: number; runVersion?: DetectDeps["runVersion"] } = {},
) {
	const fake = fakeSpawnFactory();
	const deps: DetectDeps = {
		pathEnv: "/bin",
		homeDir: HOME,
		platform: over.platform ?? "linux",
		fileExists: fakeFs(executables),
		...(over.runVersion ? { runVersion: over.runVersion } : {}),
	};
	const runner = new LocalLoginRunner({
		detectDeps: deps,
		spawnLogin: fake.spawnLogin,
		loginTimeoutMs: over.timeoutMs,
	});
	return { runner, spawns: fake.spawns };
}

const bin = (name: string) => join("/bin", name);
const tick = async () => {
	for (let i = 0; i < 25; i++) await Promise.resolve();
};

describe("sanitizeLoginUrl", () => {
	const hosts = ["claude.ai", "console.anthropic.com"];
	it("allows official hosts and their subdomains over https", () => {
		expect(sanitizeLoginUrl("https://claude.ai/oauth/authorize?client_id=x&state=y", hosts)).toBe(
			"https://claude.ai/oauth/authorize?client_id=x&state=y",
		);
		expect(sanitizeLoginUrl("https://auth.claude.ai/login", hosts)).toBe("https://auth.claude.ai/login");
	});

	it("rejects phishing hosts and lookalikes", () => {
		expect(sanitizeLoginUrl("https://claude.ai.evil.example/login", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://evilclaude.ai/login", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://example.com/login", hosts)).toBeUndefined();
	});

	it("rejects credential params in query or fragment, decoded or not", () => {
		expect(sanitizeLoginUrl("https://claude.ai/cb?code=abc123", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://claude.ai/cb?%63ode=abc123", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://claude.ai/cb#access_token=xyz", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://claude.ai/cb?token=xyz", hosts)).toBeUndefined();
	});

	it("allows plain http only on loopback, never https loopback or link-local", () => {
		expect(sanitizeLoginUrl("http://127.0.0.1:8765/auth", hosts)).toBe("http://127.0.0.1:8765/auth");
		expect(sanitizeLoginUrl("http://localhost:8765/auth", hosts)).toBe("http://localhost:8765/auth");
		expect(sanitizeLoginUrl("https://127.0.0.1:8765/auth", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("http://169.254.169.254/latest/meta-data", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("https://169.254.169.254/", hosts)).toBeUndefined();
	});

	it("rejects userinfo and non-http(s) schemes", () => {
		expect(sanitizeLoginUrl("https://user@claude.ai/login", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("javascript:alert(1)", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl("not a url", hosts)).toBeUndefined();
		expect(sanitizeLoginUrl(undefined, hosts)).toBeUndefined();
	});
});

describe("challenge parsing", () => {
	it("scanLoginUrls extracts only sanitized URLs from noisy lines", () => {
		const found = scanLoginUrls("open https://claude.ai/login?x=1. then https://evil.example/phish", ["claude.ai"]);
		expect(found).toEqual([{ url: "https://claude.ai/login?x=1", loopback: false }]);
	});

	it("parseUserCode reads the device-code shapes", () => {
		expect(parseUserCode("Enter the code: ABCD-1234")).toBe("ABCD-1234");
		expect(parseUserCode("To continue, enter code: WXYZ-9")).toBe("WXYZ-9");
		expect(parseUserCode("Your code: QWER-42")).toBe("QWER-42");
		expect(parseUserCode("Please visit https://github.com/login/device and enter code GHAB-1234")).toBe("GHAB-1234");
		expect(parseUserCode("Code: mmxy-9876")).toBe("MMXY-9876");
		expect(parseUserCode("no code here at all")).toBeUndefined();
	});
});

describe("LocalLoginRunner", () => {
	it("begin spawns the official argv verbatim and surfaces the challenge", async () => {
		const { runner, spawns } = runnerWith([bin("claude")], {
			runVersion: async () => ({ stdout: '{"loggedIn": true}', stderr: "", ok: true }),
		});
		const started = await runner.beginLogin("claude");
		expect(started.state).toBe("starting");
		expect(spawns).toHaveLength(1);
		expect([...spawns[0].argv].slice(1)).toEqual(["auth", "login"]);
		spawns[0].emit("Open this link: https://claude.ai/oauth/authorize?state=abc");
		const waiting = runner.status("claude");
		expect(waiting.state).toBe("waiting");
		expect(waiting.url).toBe("https://claude.ai/oauth/authorize?state=abc");
		expect(waiting.acceptsCode).toBe(true);
		spawns[0].finish(0);
		await tick();
		const done = runner.status("claude");
		expect(done.state).toBe("complete");
		expect(done.verified).toBe(true);
		expect(done.endedAt).toBeGreaterThan(0);
	});

	it("a still-signed-out verdict after exit 0 fails the run honestly", async () => {
		const { runner, spawns } = runnerWith([bin("claude")], {
			runVersion: async () => ({ stdout: '{"loggedIn": false}', stderr: "", ok: false }),
		});
		await runner.beginLogin("claude");
		spawns[0].finish(0);
		await tick();
		const snap = runner.status("claude");
		expect(snap.state).toBe("failed");
		expect(snap.error).toContain("reported success but no sign-in was found");
	});

	it("per-engine mutex: a second begin joins the live run instead of respawning", async () => {
		const { runner, spawns } = runnerWith([bin("codex")]);
		const [a, b] = await Promise.all([runner.beginLogin("codex"), runner.beginLogin("codex")]);
		expect(spawns).toHaveLength(1);
		expect(a.engineId).toBe(b.engineId);
		await runner.cancelLogin("codex");
	});

	it("submit writes the code to stdin only on acceptsCode flows", async () => {
		const claudeSide = runnerWith([bin("claude")]);
		await claudeSide.runner.beginLogin("claude");
		claudeSide.spawns[0].emit("Enter the code:");
		expect(claudeSide.runner.status("claude").waitingInput).toBe(true);
		await claudeSide.runner.submitLogin("claude", undefined, "ABCD-1234");
		expect(claudeSide.spawns[0].stdin).toEqual(["ABCD-1234\n"]);
		const submitting = claudeSide.runner.status("claude");
		expect(submitting.state).toBe("submitting");
		expect(submitting.waitingInput).toBe(false);
		// A second submit while submitting is refused, dsbot-verbatim.
		await expect(claudeSide.runner.submitLogin("claude", undefined, "WXYZ-9999")).rejects.toThrow(
			"already being submitted",
		);
		await claudeSide.runner.cancelLogin("claude");

		const codexSide = runnerWith([bin("codex")]);
		await codexSide.runner.beginLogin("codex");
		await expect(codexSide.runner.submitLogin("codex", undefined, "ABCD-1234")).rejects.toThrow("bot/unsupported");
		await expect(codexSide.runner.submitLogin("codex", undefined, "ABCD-1234")).rejects.toThrow(
			"does not accept a pasted code",
		);
		await codexSide.runner.cancelLogin("codex");
	});

	it("submit validates the code shape before touching the run", async () => {
		const { runner, spawns } = runnerWith([bin("claude")]);
		await runner.beginLogin("claude");
		await expect(runner.submitLogin("claude", undefined, "  ")).rejects.toThrow("valid authorization code");
		await expect(runner.submitLogin("claude", undefined, "x".repeat(2049))).rejects.toThrow(
			"valid authorization code",
		);
		await expect(runner.submitLogin("claude", undefined, "bad\u0001code")).rejects.toThrow(
			"valid authorization code",
		);
		expect(spawns[0].stdin).toEqual([]);
		await runner.cancelLogin("claude");
	});

	it("cancel kills the child and latches the terminal state for polling", async () => {
		const { runner, spawns } = runnerWith([bin("codex")]);
		await runner.beginLogin("codex");
		const cancelled = await runner.cancelLogin("codex");
		expect(spawns[0].killed).toBe(true);
		expect(cancelled.state).toBe("cancelled");
		expect(runner.status("codex").state).toBe("cancelled");
	});

	it("timeout with a challenge expires; without one it fails as no-challenge", async () => {
		const withChallenge = runnerWith([bin("codex")], { timeoutMs: 40 });
		await withChallenge.runner.beginLogin("codex");
		withChallenge.spawns[0].emit("Open https://auth.openai.com/codex/device");
		await Bun.sleep(90);
		expect(withChallenge.spawns[0].killed).toBe(true);
		const expired = withChallenge.runner.status("codex");
		expect(expired.state).toBe("expired");
		expect(expired.error).toContain("challenge expired");

		const noChallenge = runnerWith([bin("codex")], { timeoutMs: 40 });
		await noChallenge.runner.beginLogin("codex");
		await Bun.sleep(90);
		const failed = noChallenge.runner.status("codex");
		expect(failed.state).toBe("failed");
		expect(failed.error).toContain("produced no login challenge in time");
	});

	it("cancel that cannot prove the child stopped fails instead of finishing", async () => {
		const fake = fakeSpawnFactory();
		// A child whose kill never lands: override kill to a no-op.
		const stubbornSpawn: LoginSpawnFn = (argv, opts) => {
			const handle = fake.spawnLogin(argv, opts);
			return { ...handle, kill: () => {} };
		};
		const runner = new LocalLoginRunner({
			detectDeps: { pathEnv: "/bin", homeDir: HOME, platform: "linux", fileExists: fakeFs([bin("codex")]) },
			spawnLogin: stubbornSpawn,
			settleTimeoutMs: 60,
		});
		await runner.beginLogin("codex");
		await expect(runner.cancelLogin("codex")).rejects.toThrow("did not stop in time");
		expect(runner.status("codex").state).not.toBe("cancelled");
		fake.spawns[0].finish(0);
		await tick();
	});

	it("challenge fields assemble independently of print order", async () => {
		const { runner, spawns } = runnerWith([bin("codex")]);
		await runner.beginLogin("codex");
		spawns[0].emit("Enter the code: ABCD-1234");
		// No URL yet: the challenge is not exposed at all (dsbot).
		const early = runner.status("codex");
		expect(early.url).toBeUndefined();
		expect(early.userCode).toBeUndefined();
		spawns[0].emit("Open https://auth.openai.com/codex/device");
		spawns[0].emit("This code expires in 5 minutes");
		const snap = runner.status("codex");
		expect(snap.userCode).toBe("ABCD-1234");
		expect(snap.expiresAt).toBeGreaterThan(Date.now() + 280_000);
		await runner.cancelLogin("codex");
	});

	it("output flooding fails the run instead of buffering unboundedly", async () => {
		const { runner, spawns } = runnerWith([bin("claude")]);
		await runner.beginLogin("claude");
		for (let i = 0; i < 40; i++) spawns[0].emit("x".repeat(2048));
		expect(runner.status("claude").state).toBe("failed");
		expect(runner.status("claude").error).toContain("safety limit");
	});

	it("a killed stream needs the synthetic abort before the next prompt (interrupted latch inputs)", async () => {
		const { runner, spawns } = runnerWith([bin("codex")]);
		await runner.beginLogin("codex");
		spawns[0].emit("Open https://auth.openai.com/codex/device");
		spawns[0].emit("Enter the code: ABCD-1234");
		await runner.cancelLogin("codex");
		const snap = runner.status("codex");
		expect(snap.state).toBe("cancelled");
		// The challenge the user saw stays on the lingering snapshot for
		// the polling UI; the run does not resurrect on later status reads.
		expect(snap.userCode).toBe("ABCD-1234");
	});

	it("logout runs the official argv; antigravity has no guided logout", async () => {
		const { runner, spawns } = runnerWith([bin("claude"), bin("agy")]);
		await expect(runner.logout("antigravity")).rejects.toThrow("no guided logout");
		const pending = runner.logout("claude");
		await tick();
		expect(spawns).toHaveLength(1);
		expect([...spawns[0].argv].slice(1)).toEqual(["auth", "logout"]);
		spawns[0].finish(0);
		await expect(pending).resolves.toEqual({ ok: true, engineId: "claude" });
	});

	it("refusals: unsupported flow, win32 PTY, missing binary, unknown engine", async () => {
		const kilo = runnerWith([bin("kilo")]);
		await expect(kilo.runner.beginLogin("kilo")).rejects.toThrow("no guided login flow");
		await expect(kilo.runner.beginLogin("kilo")).rejects.toThrow("kilo auth");

		const devinWin = runnerWith([bin("devin")], { platform: "win32" });
		expect(guidedLoginFlow("devin", "win32")).toBeUndefined();
		await expect(devinWin.runner.beginLogin("devin")).rejects.toThrow("POSIX terminal");

		const missing = runnerWith([]);
		await expect(missing.runner.beginLogin("codex")).rejects.toThrow("not installed");
		expect(() => missing.runner.status("nope")).toThrow("unknown local agent");
	});

	it("login env never carries credential-shaped variables", async () => {
		const previous = process.env.MUSEPI_TEST_TOKEN;
		process.env.MUSEPI_TEST_TOKEN = "must-not-leak";
		try {
			const { runner, spawns } = runnerWith([bin("cursor-agent")]);
			await runner.beginLogin("cursor");
			expect(spawns[0].env.MUSEPI_TEST_TOKEN).toBeUndefined();
			expect(spawns[0].env.NO_OPEN_BROWSER).toBe("1");
			await runner.cancelLogin("cursor");
		} finally {
			if (previous === undefined) delete process.env.MUSEPI_TEST_TOKEN;
			else process.env.MUSEPI_TEST_TOKEN = previous;
		}
	});

	it("a profiled login spawns with the profile env and keys the run by profile (W338)", async () => {
		const { runner, spawns } = runnerWith([bin("claude"), bin("agy")]);
		const profile = { id: "work", engineId: "claude", name: "Work", configDir: "/p/work" };
		const snapshot = await runner.beginLogin("claude", profile);
		expect(snapshot.engineId).toBe("claude");
		expect(snapshot.profileId).toBe("work");
		expect(spawns[0].argv).toEqual([bin("claude"), "auth", "login"]);
		expect(spawns[0].env.CLAUDE_CONFIG_DIR).toBe("/p/work");
		// Status polls the profiled run only when addressed with the profile.
		expect(runner.status("claude").state).toBe("idle");
		expect(runner.status("claude", profile).state).not.toBe("idle");
		await runner.cancelLogin("claude", profile);

		// Antigravity profile isolation rides spawn args (--gemini-dir).
		const agyProfile = { id: "side", engineId: "antigravity", name: "Side", configDir: "/p/side" };
		await runner.beginLogin("antigravity", agyProfile);
		expect(spawns[1].argv).toContain("--gemini-dir");
		expect(spawns[1].argv).toContain("/p/side");
		expect(spawns[1].env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
		await runner.cancelLogin("antigravity", agyProfile);
	});

	it("supports device-code OAuth flows for copilot, kimi, minimax, and kiro", async () => {
		const { runner, spawns } = runnerWith([bin("copilot"), bin("kimi"), bin("mcode"), bin("kiro-cli")]);
		await runner.beginLogin("copilot");
		expect([...spawns[0].argv].slice(1)).toEqual(["login", "--device-code"]);
		spawns[0].emit("Please visit https://github.com/login/device and enter code GHAB-1234");
		expect(runner.status("copilot").url).toBe("https://github.com/login/device");
		expect(runner.status("copilot").userCode).toBe("GHAB-1234");
		await runner.cancelLogin("copilot");

		await runner.beginLogin("kimi");
		expect([...spawns[1].argv].slice(1)).toEqual(["login"]);
		spawns[1].emit("Open https://www.kimi.com/oauth/device");
		expect(runner.status("kimi").url).toBe("https://www.kimi.com/oauth/device");
		await runner.cancelLogin("kimi");

		await runner.beginLogin("minimax");
		expect([...spawns[2].argv].slice(1)).toEqual(["login"]);
		spawns[2].emit("Open https://platform.minimax.io/device");
		spawns[2].emit("Code: mmxy-9876");
		expect(runner.status("minimax").userCode).toBe("MMXY-9876");
		await runner.cancelLogin("minimax");

		await runner.beginLogin("kiro");
		expect([...spawns[3].argv].slice(1)).toEqual(["login", "--use-device-flow"]);
		spawns[3].emit("Open https://kiro.dev/login");
		expect(runner.status("kiro").url).toBe("https://kiro.dev/login");
		await runner.cancelLogin("kiro");
	});
});

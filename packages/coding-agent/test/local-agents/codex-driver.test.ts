import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { CodexDriver } from "../../src/local-agents/codex-driver";
import { detectLocalAgent } from "../../src/local-agents/detect";
import { builtinLocalAgent } from "../../src/local-agents/registry";

const FIXTURE = join(import.meta.dir, "fixtures", "mock-codex-app-server.mjs");

let driver: CodexDriver | undefined;
const updates: Array<Record<string, unknown>> = [];

function makeDriver(
	envExtra: Record<string, string> = {},
	permissionBridge?: import("../../src/session/client-bridge").ClientBridge,
	model?: string,
) {
	return new CodexDriver(
		{
			id: "codex",
			command: process.execPath,
			args: [FIXTURE],
			env: envExtra,
			...(model ? { model } : {}),
		},
		{
			onUpdate: update => {
				updates.push(update as Record<string, unknown>);
			},
			permissionBridge,
		},
	);
}

afterEach(async () => {
	await driver?.dispose().catch(() => {});
	driver = undefined;
	updates.length = 0;
});

describe("CodexDriver (mock app-server)", () => {
	it("handshakes, creates a thread, streams text, and completes a turn", async () => {
		driver = makeDriver();
		const { sessionId } = await driver.start();
		expect(sessionId).toBe("thread-mock-1");
		const result = await driver.prompt("hello");
		expect(result.stopReason).toBe("stop");
		const kinds = updates.map(u => (u.update as { sessionUpdate?: string })?.sessionUpdate);
		expect(kinds).toContain("agent_thought_chunk");
		expect(kinds).toContain("agent_message_chunk");
		const texts = updates.map(u => (u.update as { content?: { text?: string } })?.content?.text).filter(Boolean);
		expect(texts).toContain("mock answer");
	});

	it("a crash mid-turn rejects with code exited, never a silent stop", async () => {
		driver = makeDriver({ MOCK_CODEX_MODE: "crash-on-turn" });
		await driver.start();
		await expect(driver.prompt("boom")).rejects.toMatchObject({ code: "exited" });
	}, 30_000);

	it("a hanging turn can be interrupted to a cancelled stop", async () => {
		driver = makeDriver({ MOCK_CODEX_MODE: "hang" });
		await driver.start();
		const pending = driver.prompt("wait forever");
		await Bun.sleep(80);
		await driver.cancel();
		const result = await pending;
		expect(result.stopReason).toBe("cancelled");
	});

	it("unsigned approvals are declined explicitly when no bridge is wired", async () => {
		driver = makeDriver({ MOCK_APPROVAL: "1" });
		await driver.start();
		const result = await driver.prompt("run it");
		expect(result.stopReason).toBe("stop");
		// The mock continues after a decline; the driver never auto-approved.
		expect(updates.map(u => (u.update as { content?: { text?: string } })?.content?.text)).toContain("mock answer");
	});

	it("dispose is idempotent and kills the child", async () => {
		driver = makeDriver();
		await driver.start();
		await driver.dispose();
		expect(driver.exited).toBe(true);
		await driver.dispose();
	});

	it("passes the selected model to thread/start; absent model passes none (W339)", async () => {
		driver = makeDriver({ MOCK_CODEX_ECHO_MODEL: "1" }, undefined, "group/deepseek-v4.1-flash");
		await driver.start();
		await driver.prompt("hi");
		const texts = updates.map(u => (u.update as { content?: { text?: string } })?.content?.text).filter(Boolean);
		expect(texts).toContain("model:group/deepseek-v4.1-flash");
		await driver.dispose();
		updates.length = 0;

		driver = makeDriver({ MOCK_CODEX_ECHO_MODEL: "1" });
		await driver.start();
		await driver.prompt("hi");
		const texts2 = updates.map(u => (u.update as { content?: { text?: string } })?.content?.text).filter(Boolean);
		expect(texts2).toContain("model:<none>");
	});
});

describe("codex detection degradation (no binary on this machine)", () => {
	it("the builtin entry names the app-server layout honestly", () => {
		const codex = builtinLocalAgent("codex");
		expect(codex?.kind).toBe("codex");
		expect(codex?.command).toBe("codex");
		expect(codex?.installHints).toContain("AppData/Local/OpenAI/Codex/bin");
	});

	it("reports not detected (no command) while still probing sign-in existence", async () => {
		const codex = builtinLocalAgent("codex")!;
		const result = await detectLocalAgent(codex, {
			pathEnv: "",
			homeDir: join(import.meta.dir, "fixtures", "no-codex-home"),
			platform: process.platform === "win32" ? "win32" : "linux",
			fileExists: () => false,
			runVersion: async () => ({ stdout: "", stderr: "", ok: false }),
		});
		expect(result.command).toBeUndefined();
		// No credential file in the fake FS proves nothing (DS caliber: only a
		// status command may say signed-out) → unknown, not a guessed false.
		expect(result.signedIn).toBeNull();
	});
});

describe("codex binding gate", () => {
	it("binds when detected (claude driver landed in phase three)", async () => {
		const { bindableEngines, validateEngineBinding } = await import("../../src/local-agents/binding");
		const engines = bindableEngines({
			builtinExecutable: command => command === "codex" || command === "claude" || command === "opencode",
		});
		expect(validateEngineBinding("local:codex", engines)).toEqual({ engineId: "codex", kind: "codex" });
		expect(validateEngineBinding("local:claude", engines)).toEqual({ engineId: "claude", kind: "claude" });
		expect(() => validateEngineBinding("local:kimi", engines)).toThrow(/not detected/);
	});
});

describe("CodexDriver usage reporting (W533)", () => {
	it("maps thread/tokenUsage/updated last usage and modelContextWindow", async () => {
		driver = makeDriver({ MOCK_CODEX_USAGE: "1" });
		await driver.start();
		const result = await driver.prompt("hello");
		expect(result.usage).toEqual({
			input: 600,
			cacheRead: 400,
			cacheWrite: 0,
			output: 120,
			reasoningTokens: 60,
			totalTokens: 1120,
			contextWindow: 128000,
		});
	});

	it("derives the turn usage from the thread total delta when only total is sent", async () => {
		driver = makeDriver({ MOCK_CODEX_USAGE: "total" });
		await driver.start();
		const first = await driver.prompt("one");
		expect(first.usage).toEqual({
			input: 600,
			cacheRead: 400,
			cacheWrite: 0,
			output: 120,
			reasoningTokens: 60,
			totalTokens: 1120,
			contextWindow: 128000,
		});
		const second = await driver.prompt("two");
		expect(second.usage).toEqual({
			input: 500,
			cacheRead: 500,
			cacheWrite: 0,
			output: 100,
			reasoningTokens: 20,
			totalTokens: 1100,
			contextWindow: 128000,
		});
	});

	it("reads turn usage carried by turn/completed when no usage notification arrives", async () => {
		driver = makeDriver({ MOCK_CODEX_USAGE: "turn" });
		await driver.start();
		const result = await driver.prompt("hello");
		expect(result.usage).toEqual({
			input: 500,
			cacheRead: 300,
			cacheWrite: 0,
			output: 90,
			reasoningTokens: 20,
			totalTokens: 890,
		});
	});

	it("omits usage when the app-server reports none", async () => {
		driver = makeDriver();
		await driver.start();
		const result = await driver.prompt("hello");
		expect(result.usage).toBeUndefined();
	});
});

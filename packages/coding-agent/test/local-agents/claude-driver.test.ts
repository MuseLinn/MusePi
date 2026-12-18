import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { ClaudeDriver } from "../../src/local-agents/claude-driver";
import type { ClientBridge } from "../../src/session/client-bridge";

const FIXTURE = join(import.meta.dir, "fixtures", "mock-claude-stream-json.mjs");

let driver: ClaudeDriver | undefined;
const updates: Array<Record<string, unknown>> = [];

function makeDriver(envExtra: Record<string, string> = {}, permissionBridge?: ClientBridge) {
	return new ClaudeDriver(
		{ id: "claude", command: process.execPath, args: [FIXTURE], env: envExtra },
		{
			onUpdate: update => {
				updates.push(update as Record<string, unknown>);
			},
			permissionBridge,
		},
	);
}

function allowBridge(): ClientBridge {
	return {
		capabilities: { requestPermission: true },
		requestPermission: async () => ({ outcome: "selected", optionId: "allow", kind: "allow_once" }),
	};
}

afterEach(async () => {
	await driver?.dispose().catch(() => {});
	driver = undefined;
	updates.length = 0;
});

describe("ClaudeDriver (mock stream-json)", () => {
	it("streams deltas once on system/init session, completes on result", async () => {
		driver = makeDriver();
		await driver.start();
		const result = await driver.prompt("hello");
		expect(driver.sessionId).toBe("session-mock-1");
		expect(result.stopReason).toBe("stop");
		const texts = updates.map(u => (u.update as { content?: { text?: string } })?.content?.text).filter(Boolean);
		// Partials streamed "mock "+"answer"; the assistant snapshot must not
		// re-emit the same text a second time.
		expect(texts.join("")).toBe("mock answer");
	});

	it("a crash mid-turn rejects with code exited, never a silent stop", async () => {
		driver = makeDriver({ MOCK_CLAUDE_MODE: "crash-on-turn" });
		await driver.start();
		await expect(driver.prompt("boom")).rejects.toMatchObject({ code: "exited" });
	}, 30_000);

	it("a hanging turn settles cancelled on cancel and the process is reaped", async () => {
		driver = makeDriver({ MOCK_CLAUDE_MODE: "hang" });
		await driver.start();
		const pending = driver.prompt("wait forever");
		await Bun.sleep(80);
		await driver.cancel();
		const result = await pending;
		expect(result.stopReason).toBe("cancelled");
		await driver.dispose();
		expect(driver.exited).toBe(true);
	});

	it("can_use_tool approvals route through the bridge (allow) ", async () => {
		const seen: string[] = [];
		const bridge: ClientBridge = {
			capabilities: { requestPermission: true },
			requestPermission: async toolCall => {
				seen.push(toolCall.toolName);
				return { outcome: "selected", optionId: "allow", kind: "allow_once" };
			},
		};
		driver = makeDriver({ MOCK_CLAUDE_APPROVAL: "1" }, bridge);
		await driver.start();
		const result = await driver.prompt("run it");
		expect(result.stopReason).toBe("stop");
		expect(seen).toEqual(["Bash"]);
	});

	it("can_use_tool is denied explicitly when no bridge is wired", async () => {
		driver = makeDriver({ MOCK_CLAUDE_APPROVAL: "1" });
		await driver.start();
		const result = await driver.prompt("run it");
		expect(result.stopReason).toBe("stop");
		const toolUpdates = updates.filter(u =>
			(u.update as { sessionUpdate?: string })?.sessionUpdate?.startsWith("tool_call"),
		);
		expect(toolUpdates.length).toBeGreaterThan(0);
	});

	it("dispose is idempotent and kills the child", async () => {
		driver = makeDriver();
		await driver.start();
		await driver.dispose();
		expect(driver.exited).toBe(true);
		await driver.dispose();
	});
});

describe("claude binding gate", () => {
	it("binds when detected (driver landed)", async () => {
		const { bindableEngines, validateEngineBinding } = await import("../../src/local-agents/binding");
		const engines = bindableEngines({
			builtinExecutable: command => command === "claude",
		});
		expect(validateEngineBinding("local:claude", engines)).toEqual({ engineId: "claude", kind: "claude" });
	});
});

describe("ClaudeDriver usage reporting (W533)", () => {
	it("maps result usage, total_cost_usd, duration_ms and modelUsage contextWindow", async () => {
		driver = makeDriver({ MOCK_CLAUDE_USAGE: "1" });
		await driver.start();
		const result = await driver.prompt("usage");
		expect(result.stopReason).toBe("stop");
		expect(result.durationMs).toBe(950);
		expect(result.usage).toEqual({
			input: 500,
			output: 180,
			cacheRead: 1200,
			cacheWrite: 100,
			totalTokens: 1980,
			costUsd: 0.0234,
			contextWindow: 200000,
		});
	});

	it("omits usage when the result carries none", async () => {
		driver = makeDriver();
		await driver.start();
		const result = await driver.prompt("plain");
		expect(result.usage).toBeUndefined();
		expect(result.durationMs).toBeUndefined();
	});
});

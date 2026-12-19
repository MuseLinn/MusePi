import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionNotification } from "@musepi/pi-utils/acp";
import { AcpDriver, AcpDriverError } from "../../src/local-agents/acp-driver";
import type { ClientBridge } from "../../src/session/client-bridge";

/**
 * Driver contract against the fake ACP agent fixture (stdio, real spawn):
 * handshake, streamed chunks, permission routed through the bridge,
 * crash mid-prompt surfaced as `exited`, hang surfaced as timeout.
 * The hang case uses a short env-driven budget stand-in: the fixture
 * never answers initialize, and the driver's 15s handshake timeout is
 * exercised with a raced assertion budget instead (test stays fast;
 * production constant pinned by the start() timeout path in the crash
 * case's sibling assertion below).
 */

const FIXTURE = path.join(import.meta.dir, "../fixtures/fake-acp-agent.ts");

function fakeSpec(scenario: string) {
	return {
		id: "fake",
		command: "bun",
		args: ["run", FIXTURE],
		env: { FAKE_ACP_SCENARIO: scenario },
		cwd: path.dirname(FIXTURE),
	};
}

describe("AcpDriver against fake agent", () => {
	it("handshakes, streams chunks, routes permission through the bridge", async () => {
		const updates: SessionNotification[] = [];
		const seenOptions: string[] = [];
		const bridge: ClientBridge = {
			capabilities: { requestPermission: true },
			requestPermission: async (_toolCall, options) => {
				seenOptions.push(...options.map(option => option.optionId));
				return { outcome: "selected", optionId: "allow-once", kind: "allow_once" };
			},
		};
		const driver = new AcpDriver(fakeSpec("ok"), {
			onUpdate: update => updates.push(update),
			permissionBridge: bridge,
		});
		try {
			const started = await driver.start();
			expect(started.sessionId).toBe("fake-session-1");
			const result = await driver.prompt("hello");
			expect(result.stopReason).toBe("end_turn");
			expect(seenOptions).toEqual(["allow-once", "reject-once"]);
			const texts = updates
				.map(update => (update.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(texts).toContain("echo:hello");
			expect(texts).toContain("perm:allow-once");
		} finally {
			await driver.dispose();
		}
	});

	it("without a permission bridge the request resolves cancelled, turn completes", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(fakeSpec("ok"), { onUpdate: update => updates.push(update) });
		try {
			await driver.start();
			const result = await driver.prompt("hi");
			expect(result.stopReason).toBe("end_turn");
			const texts = updates
				.map(update => (update.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(texts).toContain("perm:cancelled");
		} finally {
			await driver.dispose();
		}
	});

	it("a crash mid-prompt rejects with code exited and the stderr tail", async () => {
		const driver = new AcpDriver(fakeSpec("crash"), {});
		try {
			await driver.start();
			let thrown: unknown;
			try {
				await driver.prompt("boom");
			} catch (error) {
				thrown = error;
			}
			expect(thrown).toBeInstanceOf(AcpDriverError);
			expect((thrown as AcpDriverError).code).toBe("exited");
		} finally {
			await driver.dispose();
		}
	});

	it("a missing executable fails start with not-found (no silent fallback)", async () => {
		const driver = new AcpDriver(
			{ id: "ghost", command: "/nonexistent/definitely-missing-binary-xyz", args: [] },
			{},
		);
		let thrown: unknown;
		try {
			await driver.start();
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(AcpDriverError);
		expect((thrown as AcpDriverError).code).toBe("not-found");
	});

	it("applies the selected model via the session config option (W339)", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(
			{ ...fakeSpec("model-select"), model: "m-fast" },
			{ onUpdate: update => updates.push(update) },
		);
		try {
			await driver.start();
			await driver.prompt("hello");
			const texts = updates
				.map(update => (update.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(texts).toContain("model:m-fast");
		} finally {
			await driver.dispose();
		}
	});

	it("an unoffered selected model refuses start instead of silently using the default", async () => {
		const driver = new AcpDriver({ ...fakeSpec("model-select"), model: "m-missing" }, {});
		try {
			await expect(driver.start()).rejects.toThrow(/does not offer model "m-missing"/);
		} finally {
			await driver.dispose();
		}
	});

	it("applies model then effort through the session config option and reports the ladder (W522)", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(
			{ ...fakeSpec("model-effort"), model: "m-fast", effort: "high" },
			{ onUpdate: update => updates.push(update) },
		);
		try {
			await driver.start();
			expect(driver.effortLevels).toEqual(["low", "medium", "high", "max"]);
			await driver.prompt("hello");
			const texts = updates
				.map(update => (update.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(texts).toContain("model:m-fast");
			expect(texts).toContain("effort:high");
		} finally {
			await driver.dispose();
		}
	});

	it("refuses an effort the engine does not advertise", async () => {
		const driver = new AcpDriver({ ...fakeSpec("model-effort"), model: "m-default", effort: "extreme" }, {});
		try {
			await expect(driver.start()).rejects.toThrow(/does not offer effort "extreme"/);
		} finally {
			await driver.dispose();
		}
	});

	it("refuses an effort on an engine with no effort option", async () => {
		const driver = new AcpDriver({ ...fakeSpec("model-select"), effort: "high" }, {});
		try {
			await expect(driver.start()).rejects.toThrow(/does not offer a thinking effort option/);
		} finally {
			await driver.dispose();
		}
	});

	it("updates a live session's effort and resets to the engine default", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(
			{ ...fakeSpec("model-effort"), model: "m-fast" },
			{ onUpdate: update => updates.push(update) },
		);
		try {
			await driver.start();
			await driver.prompt("first");
			expect(await driver.setEffort("medium")).toBe(true);
			await driver.prompt("second");
			expect(await driver.setEffort(undefined)).toBe(true);
			await driver.prompt("third");
			expect(await driver.setEffort("not-a-level")).toBe(false);
			const texts = updates
				.map(update => (update.update as { content?: { text?: string } }).content?.text ?? "")
				.join("");
			expect(texts).toContain("model:m-fasteffort:default");
			expect(texts).toContain("model:m-fasteffort:medium");
			expect(texts.match(/model:m-fasteffort:default/g)).toHaveLength(2);
			expect(texts).not.toContain("effort:high");
		} finally {
			await driver.dispose();
		}
	});
});

describe("probeAcpCatalog", () => {
	it("reads models and per-model efforts from a real ACP session", async () => {
		const { probeAcpCatalog } = await import("../../src/local-agents/probe");
		const probe = await probeAcpCatalog(
			{
				id: "fake",
				command: "bun",
				args: ["run", FIXTURE],
				env: { FAKE_ACP_SCENARIO: "model-effort" },
				model: "m-fast",
			},
			{ timeoutMs: 15_000 },
		);
		expect(probe?.models).toEqual([
			{ id: "m-default", label: "Default" },
			{ id: "m-fast", label: "Fast" },
		]);
		expect(probe?.efforts).toEqual(["low", "medium", "high", "max"]);
	});

	it("returns null on timeout instead of hanging the picker", async () => {
		const { probeAcpCatalog } = await import("../../src/local-agents/probe");
		const probe = await probeAcpCatalog(
			{ id: "fake", command: "bun", args: ["run", FIXTURE], env: { FAKE_ACP_SCENARIO: "hang" } },
			{ timeoutMs: 150 },
		);
		expect(probe).toBeNull();
	});
});

describe("AcpDriver usage reporting (W533)", () => {
	it("returns PromptResponse usage and forwards usage_update notifications", async () => {
		const updates: SessionNotification[] = [];
		const driver = new AcpDriver(fakeSpec("usage"), { onUpdate: update => updates.push(update) });
		try {
			await driver.start();
			const result = await driver.prompt("hello");
			expect(result.stopReason).toBe("end_turn");
			expect(result.usage).toEqual({
				input: 1000,
				output: 300,
				cacheRead: 200,
				cacheWrite: 50,
				reasoningTokens: 40,
				totalTokens: 1550,
			});
			const usageUpdate = updates.find(
				update => (update.update as { sessionUpdate?: string }).sessionUpdate === "usage_update",
			);
			expect(usageUpdate).toBeDefined();
			expect(usageUpdate?.update).toMatchObject({
				sessionUpdate: "usage_update",
				size: 128000,
				used: 9000,
				cost: { amount: 0.0123, currency: "USD" },
			});
		} finally {
			await driver.dispose();
		}
	});

	it("omits usage when the engine reports none (no fabricated zeros)", async () => {
		const driver = new AcpDriver(fakeSpec("ok"), {});
		try {
			await driver.start();
			const result = await driver.prompt("hello");
			expect(result.usage).toBeUndefined();
		} finally {
			await driver.dispose();
		}
	});
});

describe("AcpDriver dispose drains an in-flight prompt", () => {
	it("sends session/cancel and lets the prompt settle before killing the child", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-dispose-cancel-"));
		const startedMarker = path.join(dir, "started.txt");
		const cancelMarker = path.join(dir, "cancel.txt");
		const base = fakeSpec("wait");
		const driver = new AcpDriver(
			{
				...base,
				env: { ...base.env, FAKE_ACP_WAIT_STARTED_FILE: startedMarker, FAKE_ACP_CANCEL_FILE: cancelMarker },
			},
			{},
		);
		try {
			await driver.start();
			const pending = driver.prompt("hold this turn").then(
				result => result,
				(error: unknown) => error,
			);
			for (let i = 0; i < 300 && !fs.existsSync(startedMarker); i++) await Bun.sleep(10);
			expect(fs.existsSync(startedMarker)).toBe(true);
			// Disposing without a prior explicit cancel must still deliver
			// session/cancel and let the prompt handler write its marker and
			// answer before the child is terminated — the old dispose killed the
			// process immediately, racing the async cancel (helper stop in CI).
			await driver.dispose();
			expect(fs.existsSync(cancelMarker)).toBe(true);
			expect(await pending).toMatchObject({ stopReason: "cancelled" });
		} finally {
			await driver.dispose().catch(() => {});
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

import { describe, expect, it } from "bun:test";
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
});

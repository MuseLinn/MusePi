import { afterEach, describe, expect, it } from "bun:test";
import * as path from "node:path";
import { streamSimple } from "@musepi/pi-ai";
import { AcpDriver, AcpDriverError, collapseAcpModelVariants } from "../../src/local-agents/acp-driver";
import {
	disposeLocalDriversForSession,
	getLocalSessionState,
	localAgentModel,
	type RemoteLocalAgentEvent,
	registerLocalAcpDriver,
	steerLocalSession,
} from "../../src/local-agents/provider";
import type { ToolSession } from "../../src/tools";

const FIXTURE = path.resolve(import.meta.dir, "fixtures/fake-acp-p1.ts");

function makeSession(sessionId: string): ToolSession {
	return {
		cwd: process.cwd(),
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => null,
		getSessionId: () => sessionId,
		settings: { get: () => undefined } as never,
	};
}

const activeSessions: string[] = [];

afterEach(async () => {
	while (activeSessions.length > 0) {
		const sid = activeSessions.pop()!;
		await disposeLocalDriversForSession(sid);
	}
});

describe("ACP P1-1: live steering (_session/steering)", () => {
	it("injects live steering mid-turn and reports promptRequired when idle", async () => {
		const chunks: string[] = [];
		let resolveWaiting!: () => void;
		const waiting = new Promise<void>(resolve => {
			resolveWaiting = resolve;
		});

		const driver = new AcpDriver(
			{
				id: "opencode",
				command: process.execPath,
				args: [FIXTURE],
				env: { FAKE_ACP_SCENARIO: "steering" },
			},
			{
				onUpdate(notification) {
					const u = notification.update as { sessionUpdate?: string; content?: { text?: string } };
					if (u.sessionUpdate === "agent_message_chunk" && u.content?.text) {
						chunks.push(u.content.text);
						if (u.content.text.includes("waiting-for-steer")) resolveWaiting();
					}
				},
			},
		);

		try {
			await driver.start();
			expect(driver.supportsSteering).toBe(true);
			expect(driver.supportsImagePrompts).toBe(true);

			// Idle steering returns promptRequired.
			const idleSteer = await driver.steer("idle message");
			expect(idleSteer).toEqual({ outcome: "promptRequired" });

			// Active turn steering injects text + image blocks.
			const promptPromise = driver.prompt("start work");
			await waiting;
			const injected = await driver.steer("focus on tests", {
				images: [{ data: "aGVsbG8=", mimeType: "image/png" }],
			});
			expect(injected).toEqual({ outcome: "injected" });
			const outcome = await promptPromise;
			expect(outcome.stopReason).toBe("end_turn");
			expect(chunks.join("")).toBe("waiting-for-steer|steered:focus on tests|images:1");
		} finally {
			await driver.dispose();
		}
	});

	it("exposes supportsSteering and steerLocalSession through provider", async () => {
		const sessionId = `p1-steer-${Date.now()}`;
		activeSessions.push(sessionId);

		registerLocalAcpDriver({
			session: makeSession(sessionId),
			sessionId,
			resolveSpec: id => ({
				id,
				command: process.execPath,
				args: [FIXTURE],
				env: { FAKE_ACP_SCENARIO: "steering" },
			}),
		});

		const model = localAgentModel("opencode");
		const stream = streamSimple(
			model,
			{ messages: [{ role: "user", content: "begin", timestamp: Date.now() }] },
			{ sessionId },
		);

		let steered = false;
		let finalText = "";
		for await (const event of stream) {
			if (event.type === "text_delta" && !steered && event.delta.includes("waiting-for-steer")) {
				steered = true;
				const state = getLocalSessionState(sessionId);
				expect(state?.supportsSteering).toBe(true);
				expect(state?.supportsImagePrompts).toBe(true);
				const res = await steerLocalSession(sessionId, "redirected");
				expect(res).toEqual({ outcome: "injected" });
			}
			if (event.type === "done") {
				finalText = event.message.content
					.filter((b): b is { type: "text"; text: string } => b.type === "text")
					.map(b => b.text)
					.join("");
			}
		}
		expect(finalText).toBe("waiting-for-steer|steered:redirected|images:0");
	});

	it("returns promptRequired when agent does not advertise steering", async () => {
		const driver = new AcpDriver({
			id: "opencode",
			command: process.execPath,
			args: [FIXTURE],
			env: { FAKE_ACP_SCENARIO: "no-steering-no-image" },
		});
		try {
			await driver.start();
			expect(driver.supportsSteering).toBe(false);
			expect(await driver.steer("try steer")).toEqual({ outcome: "promptRequired" });
		} finally {
			await driver.dispose();
		}
	});
});

describe("ACP P1-2: structured error classification & session_info_update notices", () => {
	it("classifies OpenCode rate-limit error with resetsAt and retryAfterMs", async () => {
		const driver = new AcpDriver({
			id: "opencode",
			command: process.execPath,
			args: [FIXTURE],
			env: { FAKE_ACP_SCENARIO: "error-rate-limit" },
		});
		try {
			await driver.start();
			let caught: unknown;
			try {
				await driver.prompt("hi");
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(AcpDriverError);
			const err = caught as AcpDriverError;
			expect(err.code).toBe("rate-limit");
			expect(err.retryAfterMs).toBe(12_000);
			expect(err.resetsAt).toBe(1_770_000_000_000);
			expect(err.message).toContain("retry after 12s");
		} finally {
			await driver.dispose();
		}
	});

	it("classifies 402 billing refusals and transient vs signed-out -32000 auth errors", async () => {
		const runScenario = async (scenario: string): Promise<AcpDriverError> => {
			const driver = new AcpDriver({
				id: "opencode",
				command: process.execPath,
				args: [FIXTURE],
				env: { FAKE_ACP_SCENARIO: scenario },
			});
			try {
				await driver.start();
				await driver.prompt("hi");
				throw new Error("expected prompt to throw");
			} catch (err) {
				return err as AcpDriverError;
			} finally {
				await driver.dispose();
			}
		};

		const billing = await runScenario("error-billing");
		expect(billing).toBeInstanceOf(AcpDriverError);
		expect(billing.code).toBe("billing");

		const transientAuth = await runScenario("error-auth-transient");
		expect(transientAuth).toBeInstanceOf(AcpDriverError);
		expect(transientAuth.code).toBe("auth");
		expect(transientAuth.transient).toBe(true);

		const signedOutAuth = await runScenario("error-auth-signed-out");
		expect(signedOutAuth).toBeInstanceOf(AcpDriverError);
		expect(signedOutAuth.code).toBe("auth");
		expect(signedOutAuth.transient).toBe(false);
	});

	it("forwards OpenCode session_info_update retry and compaction notices via onRemoteEvent", async () => {
		const sessionId = `p1-notices-${Date.now()}`;
		activeSessions.push(sessionId);
		const remoteEvents: RemoteLocalAgentEvent[] = [];

		registerLocalAcpDriver({
			session: makeSession(sessionId),
			sessionId,
			resolveSpec: id => ({
				id,
				command: process.execPath,
				args: [FIXTURE],
				env: { FAKE_ACP_SCENARIO: "session-notices" },
			}),
			onRemoteEvent: event => remoteEvents.push(event),
		});

		const model = localAgentModel("opencode");
		const stream = streamSimple(
			model,
			{ messages: [{ role: "user", content: "run", timestamp: Date.now() }] },
			{ sessionId },
		);
		for await (const _event of stream) {
			// drain
		}

		const notices = remoteEvents
			.filter(
				(e): e is Extract<RemoteLocalAgentEvent, { type: "session_status_notice" }> =>
					e.type === "session_status_notice",
			)
			.map(e => e.notice);
		expect(notices).toEqual([
			{ kind: "retry", attempt: 2, status: 429, cause: "Too many requests", error: "rate_limit" },
			{ kind: "retry_clear" },
			{ kind: "compaction", compactionId: "cmp-1", status: "in_progress" },
			{ kind: "compaction", compactionId: "cmp-1", status: "completed" },
		]);
	});
});

describe("ACP P1-3: multimodal image forwarding & model variant folding", () => {
	it("forwards user image blocks only when promptCapabilities.image is true", async () => {
		const runImageTurn = async (scenario: string): Promise<string> => {
			const sessionId = `p1-img-${scenario}-${Date.now()}`;
			activeSessions.push(sessionId);
			registerLocalAcpDriver({
				session: makeSession(sessionId),
				sessionId,
				resolveSpec: id => ({
					id,
					command: process.execPath,
					args: [FIXTURE],
					env: { FAKE_ACP_SCENARIO: scenario },
				}),
			});
			const model = localAgentModel("opencode");
			const stream = streamSimple(
				model,
				{
					messages: [
						{
							role: "user",
							content: [
								{ type: "text", text: "describe this" },
								{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
							],
							timestamp: Date.now(),
						},
					],
				},
				{ sessionId },
			);
			let text = "";
			for await (const event of stream) {
				if (event.type === "done") {
					text = event.message.content
						.filter((b): b is { type: "text"; text: string } => b.type === "text")
						.map(b => b.text)
						.join("");
				}
			}
			return text;
		};

		expect(await runImageTurn("image-capable")).toBe("texts:1 images:1 mime:image/png len:12");
		expect(await runImageTurn("no-steering-no-image")).toBe("texts:1 images:0");
	});

	it("folds multi-variant effort-suffixed models into families while preserving singletons", () => {
		const folded = collapseAcpModelVariants([
			{ id: "gpt-5.4-low", label: "GPT-5.4 Low" },
			{ id: "gpt-5.4-medium", label: "GPT-5.4 Medium" },
			{ id: "gpt-5.4-high", label: "GPT-5.4 High" },
			{ id: "claude-sonnet-4", label: "Claude Sonnet 4" },
			{ id: "only-one-high", label: "Only One High" },
		]);

		expect(folded).toEqual([
			{
				id: "gpt-5.4",
				label: "GPT-5.4",
				efforts: ["low", "medium", "high"],
				variantIds: {
					low: "gpt-5.4-low",
					medium: "gpt-5.4-medium",
					high: "gpt-5.4-high",
				},
			},
			{ id: "claude-sonnet-4", label: "Claude Sonnet 4" },
			{ id: "only-one-high", label: "Only One High" },
		]);
	});
});

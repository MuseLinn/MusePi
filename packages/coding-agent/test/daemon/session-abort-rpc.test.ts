import { describe, expect, test } from "bun:test";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { isUserInterruptAbort, USER_INTERRUPT_LABEL } from "../../src/session/messages";

/**
 * `session.abort` interrupt label. Regression: the daemon threaded the literal
 * "user interrupt" while AgentSession.abort() matches USER_INTERRUPT_LABEL
 * ("Interrupted by user") by strict equality — so a GUI stop never set the
 * UserInterrupt flag and the turn ended as a generic abort. Observable
 * consequences: the transcript showed the raw reason instead of the interrupt
 * card, and advisor auto-resume was NOT suppressed, so the advisor could
 * restart a turn the user had deliberately stopped.
 */
describe("session.abort RPC", () => {
	/** Run the RPC against a stub session and report the reason it aborted with. */
	async function abortReason(): Promise<string | undefined> {
		let seen: string | undefined;
		const host = {
			cwd: () => "/tmp",
			get: () => ({
				sessionId: "s1",
				// The daemon stops goal continuation before aborting; a live
				// session always carries the controller, so the stub must too.
				goalController: { stopForHostAbort: () => {} },
				agentSession: {
					abort: async (options?: { reason?: string }) => {
						seen = options?.reason;
					},
				},
			}),
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "test" } as unknown as DaemonConnection;
		await server.handle("session.abort", { sessionId: "s1" }, conn);
		return seen;
	}

	test("clearQueue:true dequeues BEFORE aborting and returns the restored messages", async () => {
		// TUI Esc order (clearQueue, then abort): without the clear, abort's
		// post-abort drain auto-resumes a queued steer — the GUI stop reads as
		// ignored and a following 撤回 branchAt fails SESSION_BUSY.
		const order: string[] = [];
		const restored = { steering: [{ text: "queued steer" }], followUp: [] };
		const host = {
			cwd: () => "/tmp",
			get: () => ({
				sessionId: "s1",
				goalController: { stopForHostAbort: () => {} },
				agentSession: {
					clearQueue: (opts?: { forInterrupt?: boolean }) => {
						order.push(`clearQueue:${opts?.forInterrupt === true}`);
						return restored;
					},
					abort: async () => {
						order.push("abort");
					},
				},
			}),
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "test" } as unknown as DaemonConnection;
		const res = (await server.handle("session.abort", { sessionId: "s1", clearQueue: true }, conn)) as {
			ok?: boolean;
			restored?: unknown;
		};
		expect(order).toEqual(["clearQueue:true", "abort"]);
		expect(res.ok).toBe(true);
		expect(res.restored).toEqual(restored);
	});

	test("without clearQueue the legacy drain behaviour is unchanged (no dequeue)", async () => {
		let cleared = false;
		const host = {
			cwd: () => "/tmp",
			get: () => ({
				sessionId: "s1",
				goalController: { stopForHostAbort: () => {} },
				agentSession: {
					clearQueue: () => {
						cleared = true;
						return { steering: [], followUp: [] };
					},
					abort: async () => {},
				},
			}),
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "test" } as unknown as DaemonConnection;
		const res = (await server.handle("session.abort", { sessionId: "s1" }, conn)) as { ok?: boolean };
		expect(cleared).toBe(false);
		expect(res.ok).toBe(true);
	});

	test("aborts with a reason the transcript recognises as a user interrupt", async () => {
		const reason = await abortReason();
		// The label is what the abort surfaces on the assistant message, and
		// isUserInterruptAbort is what the transcript renders the interrupt card
		// from — the daemon's reason must satisfy it, not merely resemble it.
		expect(isUserInterruptAbort({ errorMessage: reason })).toBe(true);
		expect(reason).toBe(USER_INTERRUPT_LABEL);
	});
});

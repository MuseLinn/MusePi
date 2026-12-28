/**
 * HostClient contract: connects to the daemon JSON-RPC WS (token), calls
 * session.list → session.subscribe, applies the initial snapshot + entry/
 * event stream, and exposes the PeerSnapshot shape the renderer consumes.
 *
 * Uses a fake WebSocket global so the WS round-trip is deterministic: the
 * fake's send() answers each JSON-RPC request synchronously through the
 * client's onmessage handler (microtask-driven, no real network/timers).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { dismissActionToast, getToasts } from "./action-toast";
import type { PeerSnapshot } from "./client";
import { HostClient } from "./host-client";

interface MessageEventLike {
	data: unknown;
}

type DaemonHandler = (method: string, params: Record<string, unknown>) => unknown;

/** Records each RPC method the host client sends (for asserting answers). */
type CallLog = Array<{ method: string; params: Record<string, unknown> }>;

const INITIAL_SNAPSHOT = {
	stream: "c1",
	initial: {
		header: { id: "s1", title: "test session" },
		entries: [
			{
				type: "message",
				id: "m1",
				message: {
					id: "m1",
					role: "user",
					content: [{ type: "text", text: "hello" }],
					timestamp: 1000,
				},
			},
		],
		state: { isStreaming: false },
		agents: [],
	},
};

class FakeWebSocket {
	static instances: FakeWebSocket[] = [];
	url: string;
	daemon: DaemonHandler | null = null;
	onopen: (() => void) | null = null;
	onmessage: ((ev: MessageEventLike) => void) | null = null;
	onclose: ((ev: { reason?: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
	}
	/** Answer the JSON-RPC request synchronously back into the client. */
	send(data: string): void {
		const req = JSON.parse(data) as { id: number; method: string; params?: Record<string, unknown> };
		const result = this.daemon?.(req.method, req.params ?? {}) ?? { ok: true };
		this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) });
	}
	close(): void {
		this.onclose?.({ reason: "closed" });
	}
}

/** Connect the client, then open + wire the daemon handler. */
function connectToDaemon(_url: string, handler: DaemonHandler): { ws: FakeWebSocket; calls: CallLog } {
	const instance = FakeWebSocket.instances.at(-1)!;
	const calls: CallLog = [];
	instance.daemon = (method, params) => {
		calls.push({ method, params });
		return handler(method, params);
	};
	instance.onopen?.();
	return { ws: instance, calls };
}

/** Default daemon: session.list + session.subscribe. */
function defaultHandler(): DaemonHandler {
	return method => {
		switch (method) {
			case "session.list":
				return [{ id: "s1", title: "test session" }];
			case "session.subscribe":
				return INITIAL_SNAPSHOT;
			default:
				return { ok: true };
		}
	};
}

const previousWebSocket = globalThis.WebSocket;
afterEach(() => {
	FakeWebSocket.instances = [];
	globalThis.WebSocket = previousWebSocket;
	for (const toast of getToasts()) dismissActionToast(toast.id);
});

/** Resolve when the snapshot satisfies the predicate (checks now + on each
 *  notification — a real async signal via the client's notify). */
function onceSnapshot(client: HostClient, predicate: (snap: PeerSnapshot) => boolean): Promise<void> {
	return new Promise<void>(resolve => {
		if (predicate(client.getSnapshot())) {
			resolve();
			return;
		}
		const unsub = client.subscribe(() => {
			if (predicate(client.getSnapshot())) {
				unsub();
				resolve();
			}
		});
	});
}

/** Resolve when the shared toast store contains a message with this substring. */
async function waitForStoreToast(message: string): Promise<void> {
	for (let i = 0; i < 50; i++) {
		if (getToasts().some(toast => toast.message.includes(message))) return;
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	throw new Error(`toast not published: ${message}`);
}

/** Drain the microtask queue (the answer RPCs are fire-and-forget `void`). */
async function flushMicrotasks(): Promise<void> {
	await new Promise<void>(resolve => queueMicrotask(resolve));
}

describe("HostClient", () => {
	it("subscribes to the daemon session and applies the initial snapshot", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		const snap = client.getSnapshot();
		expect(snap.phase).toBe("live");
		expect(snap.entries.length).toBe(1);
		expect(snap.entries[0]?.type).toBe("message");
		expect(snap.focusedSessionId).toBe("s1");
		expect(snap.readOnly).toBe(false);
		expect(client.plaintext).toBe(false);
		client.close();
	});

	it("appends entry events and streams assistant message events", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		// Assistant message streaming event.
		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: {
					type: "message_start",
					message: { role: "assistant", content: [], timestamp: 2000 },
				},
			}),
		});
		await onceSnapshot(client, s => s.stream?.timestamp === 2000);
		expect(client.getSnapshot().streamDone).toBe(false);

		// New entry folds in (entry event).
		ws.onmessage?.({
			data: JSON.stringify({
				kind: "entry",
				seq: 2,
				payload: {
					type: "message",
					id: "m2",
					message: { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2000 },
				},
			}),
		});
		await onceSnapshot(client, s => s.entries.length === 2);
		expect(client.getSnapshot().entries[1]?.type).toBe("message");
		client.close();
	});

	it("tracks working state via agent_start/agent_end", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");
		expect(client.getSnapshot().working).toBe(false);

		ws.onmessage?.({ data: JSON.stringify({ kind: "event", seq: 1, payload: { type: "agent_start" } }) });
		await onceSnapshot(client, s => s.working === true);

		ws.onmessage?.({ data: JSON.stringify({ kind: "event", seq: 2, payload: { type: "agent_end" } }) });
		await onceSnapshot(client, s => s.working === false);
		client.close();
	});

	it("surfaces ask requests as uiRequest and answers via session.askAnswer", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws, calls } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "ask-request",
				seq: 1,
				payload: { requestId: "ask1", title: "Continue?", options: ["Yes", "No"], multi: false, mode: "select" },
			}),
		});
		await onceSnapshot(client, s => s.uiRequest?.kind === "select");
		const ui = client.getSnapshot().uiRequest;
		expect(ui).not.toBeNull();
		if (ui) {
			client.sendUiResponse(ui.reqId, "Yes");
			await flushMicrotasks();
			const ask = calls.find(c => c.method === "session.askAnswer");
			expect(ask).toBeTruthy();
			expect(ask?.params.requestId).toBe("ask1");
			expect(ask?.params.answer).toBe("Yes");
		}
		client.close();
	});

	it("surfaces approval requests and answers via tool.approve", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws, calls } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "approval-request",
				seq: 1,
				payload: { requestId: "app1", tool: "bash", args: null, prompt: "Allow bash command?" },
			}),
		});
		await onceSnapshot(client, s => s.approvalRequest !== null);
		expect(client.getSnapshot().approvalRequest?.tool).toBe("bash");
		expect(client.getSnapshot().approvalRequest?.requestId).toBe("app1");

		client.respondApproval("app1", true);
		await flushMicrotasks();
		const approve = calls.find(c => c.method === "tool.approve");
		expect(approve?.params.requestId).toBe("app1");

		const denied = calls.find(c => c.method === "tool.deny");
		expect(denied).toBeUndefined();
		client.close();
	});

	it("surfaces recap as a notice", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		ws.onmessage?.({
			data: JSON.stringify({ kind: "recap", seq: 1, payload: { text: "You've been idle — recap", at: 1000 } }),
		});
		await waitForStoreToast("You've been idle — recap");
		expect(getToasts().at(-1)).toMatchObject({ kind: "info" });
		client.close();
	});

	it("hides a bot session's compaction toast while the workbench keeps it", async () => {
		// The lane decides whether the mark is shown; both sessions run the
		// same compaction events, so only the header differs.
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const bot = new HostClient("ws://127.0.0.1:1234/");
		bot.connect();
		const botDaemon = connectToDaemon("ws://127.0.0.1:1234/", method => {
			switch (method) {
				case "session.list":
					return [{ id: "s1" }];
				case "session.subscribe":
					return {
						initial: {
							...INITIAL_SNAPSHOT.initial,
							header: { id: "s1", kind: "bot", owner: { kind: "bot", id: "marvin" } },
						},
					};
				default:
					return { ok: true };
			}
		});
		await onceSnapshot(bot, s => s.phase === "live");
		botDaemon.ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: { type: "auto_compaction_start", reason: "threshold", action: "compact" },
			}),
		});
		await flushMicrotasks();
		// Still "compacting" for the loading judgement, but no visible mark.
		expect(bot.getSnapshot().compacting).toBe(true);
		expect(getToasts()).toHaveLength(0);
		bot.close();

		const bench = new HostClient("ws://127.0.0.1:1234/");
		bench.connect();
		const benchDaemon = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(bench, s => s.phase === "live");
		benchDaemon.ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: { type: "auto_compaction_start", reason: "threshold", action: "compact" },
			}),
		});
		await waitForStoreToast("compacting context");
		bench.close();
	});

	it("keeps retry notices on one source key and clears them on success", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 100, errorMessage: "429" },
			}),
		});
		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 2,
				payload: { type: "auto_retry_start", attempt: 2, maxAttempts: 3, delayMs: 100, errorMessage: "429" },
			}),
		});
		expect(getToasts()).toHaveLength(1);
		expect(getToasts()[0]?.message).toContain("2/3");

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 3,
				payload: { type: "auto_retry_end", success: true, attempt: 2 },
			}),
		});
		expect(getToasts()).toHaveLength(0);
		client.close();
	});

	it("subscribes to daemon global events and forwards stt.download* payloads", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws, calls } = connectToDaemon("ws://127.0.0.1:1234/", defaultHandler());
		await onceSnapshot(client, s => s.phase === "live");

		const seen: Array<Record<string, unknown>> = [];
		const off = client.onDaemonEvent(payload => seen.push(payload));
		await flushMicrotasks();
		// One subscribe per client — a second listener must not re-request.
		client.onDaemonEvent(() => {});
		await flushMicrotasks();
		expect(calls.filter(c => c.method === "events.subscribe").length).toBe(1);

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: { type: "stt.downloadProgress", modelKey: "base", percent: 42, loaded: 420, total: 1000 },
			}),
		});
		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 2,
				payload: { type: "stt.downloadError", modelKey: "base", message: "disk full" },
			}),
		});
		expect(seen.length).toBe(2);
		expect(seen[0]?.type).toBe("stt.downloadProgress");
		expect(seen[0]?.percent).toBe(42);
		expect(seen[1]?.message).toBe("disk full");

		off();
		ws.onmessage?.({
			data: JSON.stringify({ kind: "event", seq: 3, payload: { type: "stt.downloadDone", modelKey: "base" } }),
		});
		expect(seen.length).toBe(2);
		client.close();
	});

	it("routes !cmd through session.bashCommand and folds bashExecution message_end live", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();
		const { ws } = connectToDaemon("ws://127.0.0.1:1234/", (method, params) => {
			calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
			if (method === "session.bashCommand") {
				return { command: "uname -a", exitCode: 0, output: "Linux openEuler 6.6.0 aarch64" };
			}
			return defaultHandler()(method, params);
		});
		await onceSnapshot(client, s => s.phase === "live");

		await client.sendPrompt("!uname -a");
		expect(calls.some(c => c.method === "session.bashCommand" && c.params.command === "!uname -a")).toBe(true);
		expect(calls.some(c => c.method === "session.send")).toBe(false);

		ws.onmessage?.({
			data: JSON.stringify({
				kind: "event",
				seq: 1,
				payload: {
					type: "message_end",
					message: {
						role: "bashExecution",
						command: "uname -a",
						output: "Linux openEuler 6.6.0 aarch64",
						exitCode: 0,
						cancelled: false,
						truncated: false,
						timestamp: 1700000000000,
						excludeFromContext: false,
					},
				},
			}),
		});
		await flushMicrotasks();
		const entries = client.getSnapshot().entries;
		expect(entries.some(e => e.type === "message" && e.message.role === "bashExecution")).toBe(true);
		client.close();
	});

	it("rejects rpc cleanly when socket is still connecting instead of throwing", async () => {
		class ConnectingWebSocket extends FakeWebSocket {
			readyState = 0;
		}
		globalThis.WebSocket = ConnectingWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:1234/");
		client.connect();

		await expect(client.rpc("sessionStatus.list")).rejects.toThrow("RPC socket not open: sessionStatus.list");
		client.close();
	});

	it("refreshWorkspace replaces cached rows with the latest session.list snapshot", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		let rows = [{ id: "old-s1", title: "old daemon" }];
		const client = new HostClient("ws://127.0.0.1:18778/");
		client.connect();
		connectToDaemon("ws://127.0.0.1:18778/", method => {
			if (method === "session.list") return rows;
			if (method === "session.subscribe") return INITIAL_SNAPSHOT;
			return { ok: true };
		});
		await onceSnapshot(client, s => s.phase === "live");
		expect(client.getSnapshot().workspace?.map(s => s.id)).toEqual(["old-s1"]);

		rows = [
			{ id: "new-s1", title: "new daemon unread" },
			{ id: "new-s2", title: "new daemon read" },
		];
		await client.refreshWorkspace();
		expect(client.getSnapshot().workspace?.map(s => s.id)).toEqual(["new-s1", "new-s2"]);
		client.close();
	});
});

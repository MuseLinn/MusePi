import { afterEach, describe, expect, it, vi } from "bun:test";
import { COLLAB_PROTO, CollabSocket, formatCollabLink } from "@musepi/collab-proto";
import type {
	AgentSnapshot,
	AssistantMessage,
	HostFrame,
	PeerFrame,
	SessionEntry,
	SessionHeader,
	SessionState,
	SubagentProgressPayload,
	WireMessage,
} from "@musepi/pi-wire";
import { dismissActionToast, getToasts } from "../src/lib/action-toast";
import { PeerClient } from "../src/lib/client";

afterEach(() => {
	for (const toast of getToasts()) dismissActionToast(toast.id);
});

const LINK = formatCollabLink("wss://relay.example.com", "roomroomroom1234", new Uint8Array(32), new Uint8Array(16));

const HEADER: SessionHeader = { type: "session", id: "s1", timestamp: "2026-06-12T00:00:00Z", cwd: "/work" };

const STATE: SessionState = {
	isStreaming: false,
	queuedMessageCount: 0,
	cwd: "/work",
	participants: [{ name: "host", role: "host" }],
};

const AGENTS: AgentSnapshot[] = [
	{
		id: "main",
		displayName: "Main",
		kind: "main",
		status: "running",
		hasSessionFile: true,
		createdAt: 1,
		lastActivity: 2,
	},
];

function assistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		model: "test/model",
		usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } },
		stopReason: "stop",
		timestamp: 1,
	};
}

function messageEntry(id: string, message: WireMessage): SessionEntry {
	return { type: "message", id, parentId: null, timestamp: "2026-06-12T00:00:01Z", message };
}

function welcomeFrame(entryCount = 0, readOnly?: boolean): HostFrame {
	return { t: "welcome", proto: COLLAB_PROTO, header: HEADER, state: STATE, agents: AGENTS, entryCount, readOnly };
}

function snapshotChunk(entries: SessionEntry[], final = true): HostFrame {
	return { t: "snapshot-chunk", entries, final };
}

function liveClient(entries: SessionEntry[] = []): PeerClient {
	const client = new PeerClient(LINK, "tester");
	client.applyFrameForTest(welcomeFrame(entries.length));
	if (entries.length > 0) client.applyFrameForTest(snapshotChunk(entries));
	return client;
}

describe("PeerClient frame apply", () => {
	it("throws on an invalid link", () => {
		expect(() => new PeerClient("not a link", "tester")).toThrow();
	});

	it("welcome populates the snapshot and goes live", () => {
		const userEntry = messageEntry("e1", { role: "user", content: "hi", timestamp: 1 });
		const client = liveClient([userEntry]);
		const snap = client.getSnapshot();
		expect(snap.phase).toBe("live");
		expect(snap.header).toEqual(HEADER);
		expect(snap.entries).toEqual([userEntry]);
		expect(snap.state).toEqual(STATE);
		expect(snap.agents).toEqual(AGENTS);
		expect(snap.working).toBe(false);
		expect(snap.stream).toBeNull();
		expect(snap.activeTools.size).toBe(0);
	});

	it("welcome readOnly flag lands in the snapshot", () => {
		const client = new PeerClient(LINK, "tester");
		expect(client.getSnapshot().readOnly).toBe(false);
		client.applyFrameForTest(welcomeFrame(0, true));
		expect(client.getSnapshot().readOnly).toBe(true);
	});

	it("times out stalled snapshot chunks and resets the clock on progress", () => {
		vi.useFakeTimers();
		try {
			const firstEntry = messageEntry("e1", { role: "user", content: "hi", timestamp: 1 });
			const client = new PeerClient(LINK, "tester");
			client.applyFrameForTest(welcomeFrame(2));
			expect(client.getSnapshot().phase).toBe("connecting");

			vi.advanceTimersByTime(29_999);
			expect(client.getSnapshot().phase).toBe("connecting");
			client.applyFrameForTest(snapshotChunk([firstEntry], false));
			expect(client.getSnapshot().entries).toEqual([firstEntry]);
			expect(client.getSnapshot().phase).toBe("connecting");

			vi.advanceTimersByTime(29_999);
			expect(client.getSnapshot().phase).toBe("connecting");
			vi.advanceTimersByTime(1);
			const snap = client.getSnapshot();
			expect(snap.phase).toBe("ended");
			expect(snap.endedReason).toBe("Timed out waiting for the host's session snapshot");

			const completeClient = new PeerClient(LINK, "tester");
			completeClient.applyFrameForTest(welcomeFrame(1));
			completeClient.applyFrameForTest(snapshotChunk([firstEntry]));
			vi.advanceTimersByTime(30_000);
			expect(completeClient.getSnapshot().phase).toBe("live");
		} finally {
			vi.useRealTimers();
		}
	});

	it("message_update sets the stream ghost (synthesizing a missed start)", () => {
		const client = liveClient();
		const partial = assistantMessage("hel");
		client.applyFrameForTest({ t: "event", event: { type: "message_update", message: partial } });
		const snap = client.getSnapshot();
		expect(snap.stream).toEqual(partial);
		expect(snap.streamDone).toBe(false);
	});

	it("message_end keeps the ghost until the matching entry lands", () => {
		const client = liveClient();
		const message = assistantMessage("hello");
		client.applyFrameForTest({ t: "event", event: { type: "message_update", message } });
		client.applyFrameForTest({ t: "event", event: { type: "message_end", message } });
		let snap = client.getSnapshot();
		expect(snap.streamDone).toBe(true);
		expect(snap.stream).toEqual(message);

		client.applyFrameForTest({ t: "entry", entry: messageEntry("e2", message) });
		snap = client.getSnapshot();
		expect(snap.stream).toBeNull();
		expect(snap.streamDone).toBe(false);
		expect(snap.entries).toHaveLength(1);
	});

	it("tool start/update/end maintains activeTools", () => {
		const client = liveClient();
		client.applyFrameForTest({
			t: "event",
			event: {
				type: "tool_execution_start",
				toolCallId: "tc1",
				toolName: "bash",
				args: { command: "ls" },
				intent: "Listing",
			},
		});
		let tool = client.getSnapshot().activeTools.get("tc1");
		expect(tool?.toolName).toBe("bash");
		expect(tool?.intent).toBe("Listing");

		client.applyFrameForTest({
			t: "event",
			event: {
				type: "tool_execution_update",
				toolCallId: "tc1",
				toolName: "bash",
				args: { command: "ls" },
				partialResult: "src",
			},
		});
		tool = client.getSnapshot().activeTools.get("tc1");
		expect(tool?.partialResult).toBe("src");

		client.applyFrameForTest({
			t: "event",
			event: { type: "tool_execution_end", toolCallId: "tc1", toolName: "bash", result: "src\ntest" },
		});
		expect(client.getSnapshot().activeTools.size).toBe(0);
	});

	it("agent_start/agent_end and state reconcile the working flag", () => {
		const client = liveClient();
		client.applyFrameForTest({ t: "event", event: { type: "agent_start" } });
		expect(client.getSnapshot().working).toBe(true);
		client.applyFrameForTest({ t: "state", state: { ...STATE, isStreaming: false } });
		expect(client.getSnapshot().working).toBe(false);
	});
	it("agent_end freezes the round total under the turn-start key, wire-clock span", () => {
		// Contract (shared recorder): the frozen value keys on the turn START
		// (last user message ts) — the SAME key space daemon snapshots seed —
		// and spans the round's wire-clock events (2000 − 1000 = 1000, never
		// Date.now(): wall-clock math would be nondeterministic here). The old
		// assistant-ts key space made daemon-seeded values invisible to the
		// transcript's per-row lookup.
		const client = liveClient([messageEntry("u1", { role: "user", content: "do it", timestamp: 1_000 })]);
		const finalMsg = assistantMessage("done");
		finalMsg.timestamp = 2_000;
		client.applyFrameForTest({ t: "event", event: { type: "message_start", message: finalMsg } });
		client.applyFrameForTest({ t: "event", event: { type: "message_end", message: finalMsg } });
		// agent_end may arrive while the ghost still holds the final message
		// (its entry frame lands later) — the end anchor must fold the ghost
		// in, not stop at the user message.
		client.applyFrameForTest({ t: "event", event: { type: "agent_end" } });
		const snap = client.getSnapshot();
		expect(snap.roundDurations.size).toBe(1);
		const [ts, ms] = [...snap.roundDurations][0];
		expect(ts).toBe(1_000);
		expect(ms).toBe(1_000);
	});
	it("agent_end freezes the same record once the ghost folded into an entry", () => {
		const client = liveClient([messageEntry("u1", { role: "user", content: "do it", timestamp: 1_000 })]);
		const finalMsg = assistantMessage("done");
		finalMsg.timestamp = 2_000;
		client.applyFrameForTest({ t: "event", event: { type: "message_start", message: finalMsg } });
		client.applyFrameForTest({ t: "event", event: { type: "message_end", message: finalMsg } });
		client.applyFrameForTest({ t: "entry", entry: messageEntry("e2", finalMsg) });
		expect(client.getSnapshot().stream).toBeNull();
		client.applyFrameForTest({ t: "event", event: { type: "agent_end" } });
		expect([...client.getSnapshot().roundDurations]).toEqual([[1_000, 1_000]]);
	});
	it("round totals accumulate per completed round (每轮单独计时)", () => {
		const client = liveClient([messageEntry("u1", { role: "user", content: "first", timestamp: 1_000 })]);
		const first = assistantMessage("answer 1");
		first.timestamp = 2_000;
		client.applyFrameForTest({ t: "event", event: { type: "message_start", message: first } });
		client.applyFrameForTest({ t: "event", event: { type: "message_end", message: first } });
		client.applyFrameForTest({ t: "entry", entry: messageEntry("a1", first) });
		client.applyFrameForTest({ t: "event", event: { type: "agent_end" } });
		// Round 2: a new user message anchors the next round.
		client.applyFrameForTest({
			t: "entry",
			entry: messageEntry("u2", { role: "user", content: "again", timestamp: 3_000 }),
		});
		const second = assistantMessage("answer 2");
		second.timestamp = 4_000;
		client.applyFrameForTest({ t: "event", event: { type: "message_start", message: second } });
		client.applyFrameForTest({ t: "event", event: { type: "message_end", message: second } });
		client.applyFrameForTest({ t: "entry", entry: messageEntry("a2", second) });
		client.applyFrameForTest({ t: "event", event: { type: "agent_end" } });
		// Both rounds freeze under their own turn-start keys, one per round.
		const durations = client.getSnapshot().roundDurations;
		expect([...durations.keys()].sort()).toEqual([1_000, 3_000]);
	});
	it("a state frame recovers a stuck-idle peer when agent_start was dropped", () => {
		// The host begins streaming mid-turn, but the matching `agent_start`
		// never arrived (e.g. dropped on a reconnect). Before the fix nothing
		// set `working` true except `agent_start`, so the peer stayed idle.
		const client = liveClient();
		expect(client.getSnapshot().working).toBe(false);
		client.applyFrameForTest({ t: "state", state: { ...STATE, isStreaming: true } });
		expect(client.getSnapshot().working).toBe(true);
	});

	it("an idle state frame clears a pinned tool card when tool_execution_end was dropped", () => {
		// Host reports idle, but the matching `tool_execution_end` was dropped,
		// leaving a stuck tool card. The authoritative idle signal must clear it.
		const client = liveClient();
		client.applyFrameForTest({
			t: "event",
			event: {
				type: "tool_execution_start",
				toolCallId: "tc1",
				toolName: "bash",
				args: { command: "ls" },
				intent: "Listing",
			},
		});
		expect(client.getSnapshot().activeTools.size).toBe(1);
		client.applyFrameForTest({ t: "state", state: { ...STATE, isStreaming: false } });
		expect(client.getSnapshot().activeTools.size).toBe(0);
	});

	it("bus progress frames update the progress map", () => {
		const client = liveClient();
		const payload: SubagentProgressPayload = {
			index: 0,
			agent: "task",
			task: "do things",
			progress: {
				index: 0,
				id: "Sub1",
				agent: "task",
				status: "running",
				task: "do things",
				recentTools: [],
				recentOutput: [],
				toolCount: 1,
				requests: 1,
				tokens: 100,
				cost: 0.01,
				durationMs: 1000,
			},
		};
		client.applyFrameForTest({ t: "bus", channel: "task:subagent:progress", data: payload });
		expect(client.getSnapshot().progress.get("Sub1")).toEqual(payload);
	});

	it("bye ends the session with a reason", () => {
		const client = liveClient();
		client.applyFrameForTest({ t: "bye", reason: "host left" });
		const snap = client.getSnapshot();
		expect(snap.phase).toBe("ended");
		expect(snap.endedReason).toBe("host left");
	});

	it("error frames raise an error toast", () => {
		const client = liveClient();
		client.applyFrameForTest({ t: "error", message: "boom" });
		const notices = getToasts();
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({ kind: "error", message: "boom" });
	});

	it("auto_retry_end failure surfaces an error toast", () => {
		const client = liveClient();
		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_retry_end", success: false, attempt: 3, finalError: "x" },
		});
		const notices = getToasts();
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({ kind: "error", message: "x" });
	});

	it("keeps retry notices on one source key and clears them on success", () => {
		const client = liveClient();
		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 100, errorMessage: "429" },
		});
		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_retry_start", attempt: 2, maxAttempts: 3, delayMs: 100, errorMessage: "429" },
		});
		expect(getToasts()).toHaveLength(1);
		expect(getToasts()[0]?.message).toContain("2/3");

		client.applyFrameForTest({ t: "event", event: { type: "auto_retry_end", success: true, attempt: 2 } });
		expect(getToasts()).toHaveLength(0);
	});

	it("keeps compaction notices on one source key and clears a skipped run", () => {
		const client = liveClient();
		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_compaction_start", reason: "threshold", action: "auto" },
		});
		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_compaction_start", reason: "threshold", action: "auto" },
		});
		expect(getToasts()).toHaveLength(1);

		client.applyFrameForTest({
			t: "event",
			event: { type: "auto_compaction_end", aborted: false, willRetry: false, skipped: true },
		});
		expect(getToasts()).toHaveLength(0);
	});

	it("a pre-welcome error (hello rejection, e.g. protocol mismatch) ends the session with the host's reason", () => {
		const client = new PeerClient(LINK, "tester");
		client.applyFrameForTest({
			t: "error",
			message: `protocol mismatch: host speaks v${COLLAB_PROTO}, peer sent v${COLLAB_PROTO - 1}`,
		});
		const snap = client.getSnapshot();
		expect(snap.phase).toBe("ended");
		expect(snap.endedReason).toContain("protocol mismatch");
		expect(snap.endedReason).toContain(`v${COLLAB_PROTO}`);
	});

	it("tracks host UI requests and sends responses", () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = liveClient();
			const request = {
				reqId: 7,
				kind: "select" as const,
				title: "Continue?",
				options: ["Yes", { label: "No", description: "Stop here" }],
				selectionMarker: "radio" as const,
			};
			client.applyFrameForTest({ t: "ui-request", request });
			expect(client.getSnapshot().uiRequest).toEqual(request);

			client.sendUiResponse(7, "Yes");
			expect(sent).toEqual([{ t: "ui-response", reqId: 7, value: "Yes" }]);
			expect(client.getSnapshot().uiRequest).toBeNull();
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("clears pending host UI requests when the host ends them", () => {
		const client = liveClient();
		client.applyFrameForTest({
			t: "ui-request",
			request: { reqId: 8, kind: "editor", title: "Other", prefill: "draft" },
		});
		expect(client.getSnapshot().uiRequest?.reqId).toBe(8);
		client.applyFrameForTest({ t: "ui-request-end", reqId: 8 });
		expect(client.getSnapshot().uiRequest).toBeNull();
	});

	it("queues overlapping host UI requests until the active one resolves", () => {
		const client = liveClient();
		const first = { reqId: 9, kind: "select" as const, title: "First?", options: ["A"] };
		const second = { reqId: 10, kind: "editor" as const, title: "Second?", prefill: "draft" };
		client.applyFrameForTest({ t: "ui-request", request: first });
		client.applyFrameForTest({ t: "ui-request", request: second });
		expect(client.getSnapshot().uiRequest).toEqual(first);

		client.applyFrameForTest({ t: "ui-request-end", reqId: 9 });
		expect(client.getSnapshot().uiRequest).toEqual(second);

		client.applyFrameForTest({ t: "ui-request-end", reqId: 10 });
		expect(client.getSnapshot().uiRequest).toBeNull();
	});

	it("routes tool approvals through the peer transport and advances the queue on host completion", () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = liveClient();
			const first = { requestId: "approval-1", tool: "bash", args: { command: "ls" }, prompt: "Allow bash" };
			const second = { requestId: "approval-2", tool: "write", args: null, prompt: "Allow write" };
			client.applyFrameForTest({ t: "approval-request", request: first });
			client.applyFrameForTest({ t: "approval-request", request: second });
			expect(client.approvalRequest).toEqual(first);
			expect(client.getSnapshot().approvalRequest).toEqual(first);

			client.respondApproval(first.requestId, true);
			expect(sent).toEqual([{ t: "approval-response", requestId: first.requestId, approved: true }]);
			// The host remains authoritative: a local click does not settle other devices.
			expect(client.approvalRequest).toEqual(first);

			client.applyFrameForTest({ t: "approval-request-end", requestId: first.requestId });
			expect(client.approvalRequest).toEqual(second);
			client.applyFrameForTest({ t: "approval-request-end", requestId: second.requestId });
			expect(client.approvalRequest).toBeNull();
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("clears stale approvals on welcome and ignores them on a read-only link", () => {
		const client = liveClient();
		const request = { requestId: "approval-stale", tool: "bash", args: null, prompt: "Allow bash" };
		client.applyFrameForTest({ t: "approval-request", request });
		expect(client.approvalRequest).toEqual(request);
		client.applyFrameForTest(welcomeFrame(0));
		expect(client.approvalRequest).toBeNull();

		const viewer = new PeerClient(LINK, "viewer");
		viewer.applyFrameForTest(welcomeFrame(0, true));
		viewer.applyFrameForTest({ t: "approval-request", request });
		expect(viewer.approvalRequest).toBeNull();
	});

	it("surfaces a dialog ask and answers it with ask-response", async () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = liveClient();
			client.applyFrameForTest({
				t: "ask-request",
				request: {
					requestId: "ask-1",
					title: "Layout",
					mode: "dialog",
					questions: [{ id: "layout", question: "Keep the composer?", options: [{ label: "Yes" }] }],
				},
			});
			expect(client.getSnapshot().pendingAsks?.map(ask => ask.requestId)).toEqual(["ask-1"]);
			await client.rpc("session.askAnswer", {
				requestId: "ask-1",
				answer: { kind: "submit", results: [] },
			});
			expect(sent).toEqual([{ t: "ask-response", requestId: "ask-1", answer: { kind: "submit", results: [] } }]);
			client.applyFrameForTest({ t: "ask-request-end", requestId: "ask-1" });
			expect(client.getSnapshot().pendingAsks).toEqual([]);
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("ignores asks on a read-only link and clears them on welcome", () => {
		const request = {
			requestId: "ask-ro",
			title: "Layout",
			mode: "dialog" as const,
			questions: [{ id: "layout", question: "Keep the composer?", options: [{ label: "Yes" }] }],
		};
		const viewer = new PeerClient(LINK, "viewer");
		viewer.applyFrameForTest(welcomeFrame(0, true));
		viewer.applyFrameForTest({ t: "ask-request", request });
		expect(viewer.getSnapshot().pendingAsks ?? []).toEqual([]);

		const client = liveClient();
		client.applyFrameForTest({ t: "ask-request", request });
		expect(client.getSnapshot().pendingAsks?.length).toBe(1);
		client.applyFrameForTest(welcomeFrame(0));
		expect(client.getSnapshot().pendingAsks ?? []).toEqual([]);
	});

	it("clears approvals when a session ends or the peer returns to the workspace directory", () => {
		const request = { requestId: "approval-expired", tool: "bash", args: null, prompt: "Allow bash" };
		const ended = liveClient();
		ended.applyFrameForTest({ t: "approval-request", request });
		ended.applyFrameForTest({ t: "bye", reason: "host left" });
		expect(ended.approvalRequest).toBeNull();

		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation(() => {});
		try {
			const directory = liveClient();
			directory.applyFrameForTest({ t: "workspace", sessions: [] });
			directory.applyFrameForTest({ t: "approval-request", request });
			expect(directory.approvalRequest).toEqual(request);
			directory.selectWorkspaceSession(null);
			expect(directory.approvalRequest).toBeNull();
		} finally {
			sendSpy.mockRestore();
		}
	});

	// A reconnect used to leave the peer on the draft: `hello` only makes the
	// host push the DIRECTORY, so the focused id survived locally while nothing
	// streamed, and the screen showed an empty transcript with the title "New
	// session". Measured on a device with airplane mode; the turn was still on
	// the host the whole time.
	it("re-asks for the focused session after a reconnect", () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			// A client that has connected once: `#everConnected` is set by the
			// open path, which is what distinguishes a reconnect from a first
			// connect. `liveClient()` applies a welcome without that step.
			const client = new PeerClient(LINK, "tester");
			client.applyOpenForTest();
			client.applyFrameForTest(welcomeFrame(0));
			client.applyFrameForTest({ t: "workspace", sessions: [] });
			client.selectWorkspaceSession("kept");
			sent.length = 0;

			// The socket opens again: hello goes out alone.
			client.applyOpenForTest();
			expect(sent.map(frame => frame.t)).toEqual(["hello"]);

			// A workspace-mode host answers hello with the DIRECTORY, never a
			// welcome — so the re-ask has to ride that frame. Sending it beside
			// `hello` would race the host's admission and be dropped; sending it
			// on a welcome would never run at all.
			client.applyFrameForTest({ t: "workspace", sessions: [] });
			expect(sent.map(frame => frame.t)).toEqual(["hello", "workspace-select"]);
			expect(sent[1]).toEqual({ t: "workspace-select", sessionId: "kept" });
			expect(client.focusedSessionId).toBe("kept");
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("does not re-ask on the very first connect", () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = new PeerClient(LINK, "tester");
			client.applyOpenForTest();
			client.applyFrameForTest(welcomeFrame(0));
			expect(sent.some(frame => frame.t === "workspace-select")).toBe(false);
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("creates and hydrates a draft session before sending its first prompt", async () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = liveClient();
			client.applyFrameForTest({ t: "workspace", sessions: [] });
			const pending = client.sendPrompt("first message");
			expect(sent).toEqual([{ t: "rpc-request", reqId: 1, method: "session.create", params: {} }]);

			client.applyFrameForTest({ t: "rpc-result", reqId: 1, ok: true, data: { sessionId: "new-session" } });
			await Bun.sleep(0);
			expect(sent[1]).toEqual({ t: "workspace-select", sessionId: "new-session" });
			expect(sent.some(frame => frame.t === "prompt")).toBe(false);

			// Session creation refreshes the directory before its welcome arrives.
			// That refresh must not clear the selection or reject the first prompt.
			client.applyFrameForTest({ t: "workspace", sessions: [] });
			expect(client.focusedSessionId).toBe("new-session");
			expect(client.getSnapshot().phase).toBe("waiting");
			client.applyFrameForTest(welcomeFrame(0));
			await pending;
			expect(sent[2]).toEqual({ t: "prompt", text: "first message", images: undefined });
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("does not send a draft prompt when session creation fails", async () => {
		const sent: PeerFrame[] = [];
		const sendSpy = vi.spyOn(CollabSocket.prototype, "send").mockImplementation((frame: PeerFrame) => {
			sent.push(frame);
		});
		try {
			const client = liveClient();
			client.applyFrameForTest({ t: "workspace", sessions: [] });
			const pending = client.sendPrompt("keep this draft");
			client.applyFrameForTest({ t: "rpc-result", reqId: 1, ok: false, error: "create denied" });

			await expect(pending).rejects.toThrow("create denied");
			expect(sent).toEqual([{ t: "rpc-request", reqId: 1, method: "session.create", params: {} }]);
		} finally {
			sendSpy.mockRestore();
		}
	});

	it("snapshot reference is stable between frames and replaced per frame", () => {
		const client = liveClient();
		const before = client.getSnapshot();
		expect(client.getSnapshot()).toBe(before);
		client.applyFrameForTest({ t: "agents", agents: AGENTS });
		const after = client.getSnapshot();
		expect(after).not.toBe(before);
		expect(after.agents).not.toBe(before.agents);
		expect(after.entries).toBe(before.entries);
	});

	it("fans terminal-event frames out to onTerminalEvent without rewriting the snapshot", () => {
		const client = liveClient();
		const seen: Array<{ kind: string; id: unknown }> = [];
		const off = client.onTerminalEvent(event => {
			seen.push({ kind: event.kind, id: event.payload.id });
		});
		const before = client.getSnapshot();
		client.applyFrameForTest({
			t: "terminal-event",
			kind: "terminal-output",
			seq: 3,
			payload: { id: "term-1", data: "hello" },
		});
		expect(seen).toEqual([{ kind: "terminal-output", id: "term-1" }]);
		expect(client.getSnapshot()).toBe(before);
		off();
		client.applyFrameForTest({
			t: "terminal-event",
			kind: "terminal-exit",
			seq: 4,
			payload: { id: "term-1", code: 0 },
		});
		expect(seen).toEqual([{ kind: "terminal-output", id: "term-1" }]);
	});
});

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SESSION_ACTION_EVENT } from "../../lib/capacitor";
import type { ConnectionPhase, PeerSnapshot, SessionClient } from "../../lib/client";
import { HeaderBar } from "./HeaderBar";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	document.body.innerHTML = "";
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

function makeFakeClient(initialPhase: ConnectionPhase, initialStates: Array<{ sessionId: string; unread: boolean }>) {
	let phase = initialPhase;
	const listeners = new Set<() => void>();
	let states = initialStates.map(s => ({ ...s, failed: false }));
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const makeSnapshot = (p: ConnectionPhase): PeerSnapshot => ({
		phase: p,
		endedReason: null,
		header: { type: "session", id: "s1", timestamp: "2026-12-27T00:00:00Z", cwd: "/work" },
		entries: [],
		state: { isStreaming: false, queuedMessageCount: 0, cwd: "/work", participants: [] },
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: null,
		focusedSessionId: null,
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
	});
	let snapshot = makeSnapshot(phase);
	const client = {
		plaintext: false,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot(): PeerSnapshot {
			return snapshot;
		},
		rpc: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "sessionStatus.list") {
				return { states: states.map(s => ({ ...s })) };
			}
			if (method === "sessionStatus.mark") {
				const sessionId = String(params.sessionId ?? "");
				const unread = params.unread === true;
				const existing = states.find(s => s.sessionId === sessionId);
				if (existing) existing.unread = unread;
				else states.push({ sessionId, unread, failed: false });
				return { sessionId, unread, failed: false };
			}
			if (method === "sessionStatus.markAll") {
				const ids = Array.isArray(params.sessionIds) ? params.sessionIds.map(String) : [];
				for (const s of states) {
					if (ids.includes(s.sessionId)) s.unread = false;
				}
				return { marked: ids.length };
			}
			return [];
		},
		emitPhase(next: ConnectionPhase) {
			phase = next;
			snapshot = makeSnapshot(next);
			for (const listener of [...listeners]) listener();
		},
		setStates(next: Array<{ sessionId: string; unread: boolean }>) {
			states = next.map(s => ({ ...s, failed: false }));
		},
		calls,
	};
	return client;
}

function makeSessions(ids: string[]): WorkspaceSessionInfo[] {
	return ids.map((id, i) => ({
		id,
		title: `Session ${id}`,
		cwd: "/work",
		messageCount: i + 1,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now(),
	}));
}

async function flush(): Promise<void> {
	await act(async () => {
		await Bun.sleep(15);
	});
}

describe("HeaderBar Harmony read-mark sync across daemon reconnects", () => {
	it("clears stale marks on client switch, waits for live handshake, and reconciles mark actions", async () => {
		const pushedPayloads: Array<{ sessions: Array<{ id: string; unread: boolean }> }> = [];
		(
			window as unknown as {
				harmonyNative?: {
					openSessionsSheet: (payload: string) => void;
					setSessions: (payload: string) => void;
				};
			}
		).harmonyNative = {
			openSessionsSheet: () => {},
			setSessions: payload => {
				pushedPayloads.push(JSON.parse(payload) as { sessions: Array<{ id: string; unread: boolean }> });
			},
		};

		const host = document.createElement("div");
		document.body.appendChild(host);
		mountedRoot = createRoot(host);

		const oldClient = makeFakeClient("live", [{ sessionId: "old-1", unread: true }]);
		const baseProps = {
			railOpen: false,
			onToggleRail: () => {},
			onLeave: () => {},
			activePanel: null,
			onSelectPanel: () => {},
			currentLink: "ws://127.0.0.1:18778",
			onSwitchTo: () => {},
			focusedSessionId: "old-1",
			onSelectSession: () => {},
			onNewSession: () => {},
		};

		await act(async () => {
			mountedRoot?.render(
				<HeaderBar
					{...baseProps}
					client={oldClient as unknown as SessionClient}
					sessions={makeSessions(["old-1"])}
				/>,
			);
		});
		await flush();
		expect(pushedPayloads.at(-1)?.sessions).toEqual([expect.objectContaining({ id: "old-1", unread: true })]);

		// Reconnect to a fresh daemon on the same port while its socket is still connecting.
		const newClient = makeFakeClient("connecting", [{ sessionId: "new-1", unread: true }]);
		await act(async () => {
			mountedRoot?.render(
				<HeaderBar
					{...baseProps}
					client={newClient as unknown as SessionClient}
					sessions={makeSessions(["new-1", "new-2"])}
					focusedSessionId="new-1"
				/>,
			);
		});
		await flush();

		// Must not call sessionStatus.list before handshake completes, and must clear old marks.
		expect(newClient.calls.filter(c => c.method === "sessionStatus.list")).toHaveLength(0);
		expect(pushedPayloads.at(-1)?.sessions.map(s => ({ id: s.id, unread: s.unread }))).toEqual([
			{ id: "new-1", unread: false },
			{ id: "new-2", unread: false },
		]);

		// Once the new daemon goes live, fetch sessionStatus.list immediately (no 5s wait).
		await act(async () => {
			newClient.emitPhase("live");
		});
		await flush();
		expect(newClient.calls.filter(c => c.method === "sessionStatus.list").length).toBeGreaterThanOrEqual(1);
		expect(pushedPayloads.at(-1)?.sessions.map(s => ({ id: s.id, unread: s.unread }))).toEqual([
			{ id: "new-1", unread: true },
			{ id: "new-2", unread: false },
		]);

		// markRead -> markUnread -> markAllRead all hit daemon RPC and reconcile via sessionStatus.list.
		const listsBefore = newClient.calls.filter(c => c.method === "sessionStatus.list").length;
		await act(async () => {
			window.dispatchEvent(new CustomEvent(SESSION_ACTION_EVENT, { detail: { type: "markRead", id: "new-1" } }));
		});
		await flush();
		expect(pushedPayloads.at(-1)?.sessions.map(s => ({ id: s.id, unread: s.unread }))).toEqual([
			{ id: "new-1", unread: false },
			{ id: "new-2", unread: false },
		]);
		expect(newClient.calls.filter(c => c.method === "sessionStatus.list").length).toBeGreaterThan(listsBefore);

		await act(async () => {
			window.dispatchEvent(new CustomEvent(SESSION_ACTION_EVENT, { detail: { type: "markUnread", id: "new-2" } }));
		});
		await flush();
		expect(pushedPayloads.at(-1)?.sessions.map(s => ({ id: s.id, unread: s.unread }))).toEqual([
			{ id: "new-1", unread: false },
			{ id: "new-2", unread: true },
		]);

		await act(async () => {
			window.dispatchEvent(new CustomEvent(SESSION_ACTION_EVENT, { detail: { type: "markAllRead", id: "" } }));
		});
		await flush();
		expect(pushedPayloads.at(-1)?.sessions.map(s => ({ id: s.id, unread: s.unread }))).toEqual([
			{ id: "new-1", unread: false },
			{ id: "new-2", unread: false },
		]);
	});
});

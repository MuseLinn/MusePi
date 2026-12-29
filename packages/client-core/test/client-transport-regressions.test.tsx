import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { formatCollabLink } from "@musepi/collab-proto";
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type BackProgress, dispatchBackProgress, resetBackLayers, useBackLayer } from "../src/lib/back-stack";
import { markNativeAuthVerified, requireSystemAuthIfEnabled, writeRequireAuthPref } from "../src/lib/biometric-auth";
import {
	DEEP_LINK_EVENT,
	dispatchHarmonyIntent,
	SESSION_ACTION_EVENT,
	SHORTCUT_EVENT,
	setNativeBackDepth,
	setupDeepLinkHandler,
} from "../src/lib/capacitor";
import { readFilePreview } from "../src/lib/file-preview";
import { HostClient } from "../src/lib/host-client";
import { HOSTS_CHANGED_EVENT, loadHosts, rememberHost } from "../src/lib/hosts";
import { applyNativePref, isPrefKey, NATIVE_PREF_KEYS } from "../src/lib/native-prefs";
import { speakNativeText } from "../src/lib/native-speech";
import { sendTestNotification } from "../src/lib/notify";
import { type Connection, useConnection } from "../src/lib/use-connection";
import { usePredictiveBack } from "../src/lib/use-predictive-back";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const originalWebSocket = globalThis.WebSocket;
let mountedRoot: Root | null = null;

class FakeWebSocket {
	static instances: FakeWebSocket[] = [];
	url: string;
	readyState = 1;
	daemon: ((method: string, params: Record<string, unknown>) => unknown) | null = null;
	onopen: (() => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { reason?: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	closed = false;

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
	}

	send(data: string): void {
		const req = JSON.parse(data) as { id: number; method: string; params?: Record<string, unknown> };
		const result = this.daemon?.(req.method, req.params ?? {}) ?? { ok: true };
		this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) });
	}

	close(): void {
		this.closed = true;
		this.readyState = 3;
		this.onclose?.({ reason: "closed" });
	}
}

async function flushMicrotasks(): Promise<void> {
	await new Promise<void>(r => queueMicrotask(r));
	await new Promise<void>(r => queueMicrotask(r));
}

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	resetBackLayers();
	FakeWebSocket.instances = [];
	globalThis.WebSocket = originalWebSocket;
	localStorage.clear();
	document.body.innerHTML = "";
	delete window.harmonyNative;
	delete window.Capacitor;
	delete window.__musepiBridgePort;
	delete window.__musepiRenameHost;
	delete window.__musepiForgetHost;
	delete window.__musepiMarkNativeAuthVerified;
	delete window.__musepiNativeAuthVerified;
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

describe("HostClient regression guards", () => {
	it("returns a stable getSnapshot() reference between mutations and replaces it on mutation", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new HostClient("ws://127.0.0.1:4100/ws?existing=1", "tok+1");
		client.connect();
		const ws = FakeWebSocket.instances.at(-1)!;
		// URL.searchParams avoids double `?` and preserves existing query parameters.
		expect(ws.url).toBe("ws://127.0.0.1:4100/ws?existing=1&token=tok%2B1");

		const snapA = client.getSnapshot();
		const snapB = client.getSnapshot();
		expect(snapA).toBe(snapB);

		ws.daemon = method => {
			if (method === "session.list")
				return [{ id: "s1", kind: "coding", ownerName: "Bench", engine: "pi", status: "complete" }];
			if (method === "session.subscribe") {
				return {
					initial: {
						header: { id: "s1", title: "Alpha" },
						entries: [],
						state: { isStreaming: false },
						agents: [],
						compacting: true,
						roundDurations: { "1000": 4500 },
						pendingApprovals: [
							{
								requestId: "ap-1",
								tool: "bash",
								prompt: "Run?",
								origin: "interactive",
								onceOnly: true,
								expiresAt: 999999,
								alwaysAllow: { dirs: ["/repo"], scope: "bot" },
							},
						],
						pendingAsks: [
							{
								requestId: "ask-d",
								title: "Multi Q",
								mode: "dialog",
								questions: [{ id: "q1", label: "First" }],
							},
						],
						pendingHandoffs: [{ requestId: "ho-1", kind: "browser", reason: "2FA", origin: "https://ex.com" }],
					},
				};
			}
			return { ok: true };
		};
		ws.onopen?.();
		await flushMicrotasks();

		const snapC = client.getSnapshot();
		expect(snapC).not.toBe(snapA);
		expect(snapC).toBe(client.getSnapshot());
		expect(snapC.compacting).toBe(true);
		expect(snapC.roundDurations.get(1000)).toBe(4500);
		expect(snapC.approvals?.[0]?.onceOnly).toBe(true);
		expect(snapC.approvals?.[0]?.alwaysAllow?.dirs).toEqual(["/repo"]);
		expect(snapC.pendingAsks?.[0]?.mode).toBe("dialog");
		expect(snapC.pendingHandoffs?.[0]?.kind).toBe("browser");
		expect((snapC.workspace?.[0] as unknown as Record<string, unknown>)?.engine).toBe("pi");
		client.close();
	});

	it("auto-creates a session in sendPrompt when focusedSessionId is null instead of dropping the draft", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const client = new HostClient("ws://127.0.0.1:4101/ws");
		client.connect();
		const ws = FakeWebSocket.instances.at(-1)!;
		ws.daemon = (method, params) => {
			calls.push({ method, params });
			if (method === "session.create") return { sessionId: "created-9" };
			if (method === "session.list") return [{ id: "created-9", title: "New" }];
			if (method === "session.subscribe") {
				return {
					initial: {
						header: { id: "created-9", title: "New" },
						entries: [],
						state: { isStreaming: false },
						agents: [],
					},
				};
			}
			return { ok: true };
		};

		await client.sendPrompt("hello draft");
		expect(calls.map(c => c.method)).toContain("session.create");
		expect(calls.map(c => c.method)).toContain("session.subscribe");
		expect(
			calls.some(
				c => c.method === "session.send" && c.params.sessionId === "created-9" && c.params.text === "hello draft",
			),
		).toBe(true);
		expect(client.getSnapshot().focusedSessionId).toBe("created-9");
		client.close();
	});

	it("guards cross-session stream events, routes group prompts through group.send, and honors respondApproval scopes", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const client = new HostClient("ws://127.0.0.1:4102/ws");
		client.connect();
		const ws = FakeWebSocket.instances.at(-1)!;
		ws.daemon = (method, params) => {
			calls.push({ method, params });
			if (method === "session.list") return [{ id: "g-sess", owner: { kind: "group", id: "grp-1" } }];
			if (method === "session.subscribe") {
				return {
					initial: {
						header: { id: "g-sess", owner: { kind: "group", id: "grp-1" } },
						entries: [],
						state: { isStreaming: false },
						agents: [],
					},
				};
			}
			return { ok: true };
		};
		ws.onopen?.();
		await flushMicrotasks();

		// Cross-session entry must be ignored.
		ws.onmessage?.({
			data: JSON.stringify({
				kind: "entry",
				seq: 1,
				sessionId: "other-session",
				payload: { type: "message", id: "bleed", message: { role: "user", content: [], timestamp: 1 } },
			}),
		});
		expect(client.getSnapshot().entries.length).toBe(0);

		// Group session prompt routes through group.send.
		await client.sendPrompt("@bot hi");
		expect(calls.some(c => c.method === "group.send" && c.params.id === "grp-1" && c.params.text === "@bot hi")).toBe(
			true,
		);

		// respondApproval scope mapping.
		client.respondApproval("r-1", true, { scope: "session", note: "safe here" });
		client.respondApproval("r-2", true, { scope: "always" });
		client.respondApproval("r-3", false, { note: "nope" });
		await flushMicrotasks();
		expect(
			calls.some(
				c => c.method === "tool.allowForSession" && c.params.requestId === "r-1" && c.params.note === "safe here",
			),
		).toBe(true);
		expect(calls.some(c => c.method === "tool.alwaysAllow" && c.params.requestId === "r-2")).toBe(true);
		expect(
			calls.some(c => c.method === "tool.deny" && c.params.requestId === "r-3" && c.params.note === "nope"),
		).toBe(true);

		// Reconnects on unexpected close via online event and candidate walk.
		const altClient = new HostClient("ws://127.0.0.1:4103/ws", undefined, { wsUrls: ["ws://127.0.0.1:4104/ws"] });
		altClient.connect();
		const firstWs = FakeWebSocket.instances.at(-1)!;
		firstWs.onclose?.({ reason: "network drop" });
		expect(altClient.getSnapshot().phase).toBe("reconnecting");
		window.dispatchEvent(new Event("online"));
		const secondWs = FakeWebSocket.instances.at(-1)!;
		expect(secondWs).not.toBe(firstWs);
		expect(secondWs.url).toBe("ws://127.0.0.1:4104/ws");
		altClient.close();
		client.close();
	});
});

describe("useConnection forceReconnect and returnHost", () => {
	it("rebuilds both HostClient and PeerClient on rejoin() instead of no-oping", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		let conn!: Connection;
		function Probe() {
			conn = useConnection({ nameKey: "test-peer-name" });
			return null;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		mountedRoot = createRoot(host);
		await act(async () => {
			mountedRoot?.render(createElement(Probe));
		});

		await act(async () => {
			conn.connect("ws://127.0.0.1:4200/ws?token=abc", "Phone");
		});
		const firstHostClient = conn.client;
		expect(firstHostClient instanceof HostClient).toBe(true);
		await act(async () => {
			conn.rejoin();
		});
		expect(conn.client).not.toBe(firstHostClient);
		expect(firstHostClient?.getSnapshot().phase).toBe("ended");

		const linkA = formatCollabLink(
			"wss://relay-a.example.com",
			"roomroomroomaaaa",
			new Uint8Array(32),
			new Uint8Array(16),
		);
		await act(async () => {
			conn.connect(linkA, "Phone");
		});
		const firstPeer = conn.client;
		await act(async () => {
			conn.rejoin();
		});
		expect(conn.client).not.toBe(firstPeer);
		expect(firstPeer?.getSnapshot().phase).toBe("ended");
	});
});

describe("native-prefs all 17 HarmonyOS PREF_KEYS", () => {
	it("matches apps/harmony/entry/src/main/ets/common/prefs.ets exactly", () => {
		const prefsSource = readFileSync(
			resolve(import.meta.dir, "../../../apps/harmony/entry/src/main/ets/common/prefs.ets"),
			"utf8",
		);
		const block = /export const PREF_KEYS: string\[\] = \[([\s\S]*?)\];/.exec(prefsSource)?.[1] ?? "";
		const etsKeys = [...block.matchAll(/'([^']+)'/g)].map(m => m[1]);
		expect(etsKeys.length).toBe(17);
		expect(NATIVE_PREF_KEYS.map(String)).toEqual(etsKeys);
		for (const key of etsKeys) {
			expect(isPrefKey(key!)).toBe(true);
		}
		expect(isPrefKey("unknownKey")).toBe(false);
		applyNativePref("voiceSpeed", "1.25");
		expect(localStorage.getItem("musepi-mobile-voiceSpeed")).toBe("1.25");
	});
});

describe("capacitor HarmonyOS & Android bridge contracts", () => {
	it("supports rename/fork/pin/unpin actions, __musepiForgetHost, deep links, and setNativeBackDepth", async () => {
		const saved = await rememberHost("ws://127.0.0.1:4300/ws?token=secret", "Phone", "Old Label");
		expect(saved).not.toBeNull();

		const backDepths: Array<{ source: string; depth: number }> = [];
		window.harmonyNative = {
			getSystemBars: () => "{}",
			getBadge: () => '{"count":0}',
			setBadgeCount: () => {},
			clearBadge: () => {},
			consumeDeepLink: () => "",
			setBackDepth: depth => backDepths.push({ source: "harmony", depth }),
		};
		window.Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				Insets: {
					getSystemBars: async () => ({ top: 0, bottom: 0 }),
					setBackDepth: async ({ depth }: { depth: number }) => {
						backDepths.push({ source: "android", depth });
					},
				} as unknown as NonNullable<NonNullable<Window["Capacitor"]>["Plugins"]>["Insets"],
			},
		};
		setNativeBackDepth(2);
		expect(backDepths).toEqual([
			{ source: "harmony", depth: 2 },
			{ source: "android", depth: 2 },
		]);

		await setupDeepLinkHandler();

		const actions: string[] = [];
		window.addEventListener(SESSION_ACTION_EVENT, ev => {
			actions.push((ev as CustomEvent<{ type: string }>).detail.type);
		});
		const emit = (window as unknown as { __musepiSessionAction: (t: string, id: string) => void })
			.__musepiSessionAction;
		for (const action of ["rename", "fork", "pin", "unpin"]) emit(action, "s1");
		expect(actions).toEqual(["rename", "fork", "pin", "unpin"]);

		const hostEvents: Array<{ action: string; id: string }> = [];
		window.addEventListener(HOSTS_CHANGED_EVENT, ev => {
			hostEvents.push((ev as CustomEvent<{ action: string; id: string }>).detail);
		});
		window.__musepiRenameHost?.(saved!.id, "Renamed");
		expect(loadHosts()[0]?.label).toBe("Renamed");
		await window.__musepiForgetHost?.(saved!.id);
		expect(loadHosts().length).toBe(0);
		expect(hostEvents.some(e => e.action === "forget" && e.id === saved!.id)).toBe(true);

		const deepLinks: Array<Record<string, unknown>> = [];
		const shortcuts: Array<Record<string, unknown>> = [];
		window.addEventListener(DEEP_LINK_EVENT, ev => deepLinks.push((ev as CustomEvent).detail));
		window.addEventListener(SHORTCUT_EVENT, ev => shortcuts.push((ev as CustomEvent).detail));

		dispatchHarmonyIntent("musepi://session/abc-123");
		dispatchHarmonyIntent("musepi://pair?code=123456&host=192.168.1.9");
		dispatchHarmonyIntent("musepi://connect?url=wss%3A%2F%2Fexample.com%2Fws");
		dispatchHarmonyIntent("musepi://chat");
		dispatchHarmonyIntent("musepi://sessions?focus=approval");
		dispatchHarmonyIntent("musepi://intent?action=ask&prompt=hi%20there");
		dispatchHarmonyIntent("musepi://intent?action=continue&sessionId=sess-7");

		expect(deepLinks).toEqual([
			{ link: "musepi://session/abc-123", sessionId: "abc-123" },
			{ link: "musepi://pair?code=123456&host=192.168.1.9" },
			{ link: "wss://example.com/ws" },
			{ link: "musepi://chat" },
		]);
		expect(shortcuts).toEqual([
			{ action: "sessions", focus: "approval" },
			{ action: "ask", prompt: "hi there" },
			{ action: "continue", sessionId: "sess-7" },
		]);
	});
});

describe("file-preview 0-byte text files", () => {
	it("previews 0-byte text files cleanly while rejecting empty binary payloads", async () => {
		const textRes = await readFilePreview(
			{ rpc: async () => ({ base64: "", size: 0, mime: "text/plain" }) as never },
			{ path: "empty.txt", name: "empty.txt" },
		);
		expect(textRes).toEqual({
			kind: "text",
			name: "empty.txt",
			mime: "text/plain",
			size: 0,
			text: "",
			truncated: false,
		});

		const binRes = await readFilePreview(
			{ rpc: async () => ({ base64: "", size: 0, mime: "image/png" }) as never },
			{ path: "empty.png", name: "empty.png" },
		);
		expect(binRes).toEqual({ kind: "error", message: "empty file" });
	});
});

describe("back-stack non-predictive top layer and predictive commit cleanup", () => {
	it("does not shadow lower layers when top useBackLayer omits onProgress, and clears state on commit", async () => {
		const lowerSeen: BackProgress[] = [];
		let predictiveHandler!: (event: BackProgress) => void;
		const el = document.createElement("div");
		document.body.appendChild(el);

		function Harness() {
			const ref = useRef<HTMLDivElement | null>(el);
			predictiveHandler = usePredictiveBack(ref);
			useBackLayer(
				60,
				true,
				() => true,
				ev => lowerSeen.push(ev),
			);
			useBackLayer(90, true, () => true);
			return null;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		mountedRoot = createRoot(host);
		await act(async () => {
			mountedRoot?.render(createElement(Harness));
		});

		expect(dispatchBackProgress({ phase: "progress", progress: 0.5, edge: "left" })).toBe(false);
		expect(lowerSeen).toEqual([]);

		predictiveHandler({ phase: "progress", progress: 0.6, edge: "left" });
		expect(el.dataset.predictiveBack).toBe("active");
		predictiveHandler({ phase: "commit", progress: 1, edge: "left" });
		expect(el.dataset.predictiveBack).toBeUndefined();
		expect(el.style.getPropertyValue("--pb-progress")).toBe("");
	});
});

describe("biometric-auth marker, HarmonyOS TTS completion, and HarmonyOS notify", () => {
	it("consumes markNativeAuthVerified once to skip duplicate biometric prompts", async () => {
		let authPrompts = 0;
		window.harmonyNative = {
			getSystemBars: () => "{}",
			getBadge: () => '{"count":0}',
			setBadgeCount: () => {},
			clearBadge: () => {},
			consumeDeepLink: () => "",
			authenticate: async () => {
				authPrompts += 1;
				return true;
			},
		};
		writeRequireAuthPref(true);
		markNativeAuthVerified();
		const first = await requireSystemAuthIfEnabled({ title: "Verify" });
		expect(first).toEqual({ authenticated: true, skipped: true });
		expect(authPrompts).toBe(0);
		const second = await requireSystemAuthIfEnabled({ title: "Verify" });
		expect(second).toEqual({ authenticated: true });
		expect(authPrompts).toBe(1);
	});

	it("waits for __harmonySpeechTtsDone instead of firing onEnd prematurely and routes test notify on HarmonyOS", async () => {
		const notes: Array<{ title: string; text: string }> = [];
		let ended = 0;
		window.harmonyNative = {
			getSystemBars: () => "{}",
			getBadge: () => '{"count":0}',
			setBadgeCount: () => {},
			clearBadge: () => {},
			consumeDeepLink: () => "",
			notify: (title: string, text: string) => notes.push({ title, text }),
			speakText: async () => true,
		} as unknown as NonNullable<Window["harmonyNative"]>;

		const result = await speakNativeText({ text: "hello", onEnd: () => ended++ });
		expect(result).toEqual({ started: true, backend: "harmony" });
		expect(ended).toBe(0);
		(window as unknown as { __harmonySpeechTtsDone?: () => void }).__harmonySpeechTtsDone?.();
		expect(ended).toBe(1);

		const notifyResult = await sendTestNotification();
		expect(notifyResult).toEqual({ ok: true });
		expect(notes.length).toBe(1);
	});
});

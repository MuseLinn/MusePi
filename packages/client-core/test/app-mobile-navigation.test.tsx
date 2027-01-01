import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { COLLAB_PROTO, CollabSocket, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionEntry, SessionHeader, SessionState, WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PeerClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { App } = await import("../src/app");
const { t } = await import("../src/i18n/index.js");

const LINK = formatCollabLink("wss://relay.example.com", "roomroomroom1234", new Uint8Array(32), new Uint8Array(16));
const SESSION: WorkspaceSessionInfo = {
	id: "existing-session",
	title: "Existing session",
	cwd: "/work",
	messageCount: 1,
	working: false,
	paused: false,
	live: true,
	updatedAt: 1,
};
const HEADER: SessionHeader = {
	type: "session",
	id: SESSION.id,
	timestamp: "2026-06-12T00:00:00Z",
	cwd: "/work",
};
const STATE: SessionState = { isStreaming: false, queuedMessageCount: 0, cwd: "/work", participants: [] };
let root: Root | null = null;
let client: PeerClient | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	client?.close();
	client = null;
	document.body.innerHTML = "";
	localStorage.clear();
	history.replaceState(null, "", "/");
	delete window.Capacitor;
	vi.restoreAllMocks();
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

async function renderWorkspace(mobile: boolean): Promise<void> {
	window.Capacitor = { isNativePlatform: () => mobile };
	// happy-dom defaults to a 1024x768 desktop viewport; phone navigation tests need a phone-sized viewport.
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: mobile ? 390 : 1024 });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: mobile ? 844 : 768 });
	window.location.hash = LINK;
	vi.spyOn(CollabSocket.prototype, "send").mockImplementation(() => {});
	vi.spyOn(PeerClient.prototype, "connect").mockImplementation(function (this: PeerClient) {
		client = this;
		this.applyFrameForTest({ t: "workspace", sessions: [SESSION] });
	});
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(<App />);
		await Bun.sleep(0);
	});
	if (!client) throw new Error(`connection did not start: ${document.body.textContent ?? ""}`);
}

/** Open the session sheet. On a phone surface the header title is replaced
 *  by MobileAgentIsland (no .sh-title-btn), so the sheet is opened through
 *  the same `musepi:open-sessions` event the native side rail dispatches —
 *  the one open path HeaderBar listens for. */
async function openSessionSheet(): Promise<void> {
	await act(async () => {
		window.dispatchEvent(new Event("musepi:open-sessions"));
		await Bun.sleep(0);
	});
	expect(document.querySelector(".ss-item") === null).toBe(false);
}

describe("mobile workspace navigation", () => {
	it("opens a draft, enters an existing session and returns without creating a session", async () => {
		await renderWorkspace(true);
		expect(document.querySelector(".sh-workspace")).toBeNull();
		expect(document.querySelector(".sh-welcome-hint")).not.toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();
		// On a collapsible mobile surface an empty collapsed draft shows the
		// voice trigger instead of the send button until content is entered.
		expect(document.querySelector<HTMLButtonElement>(".sh-composer-mic")).not.toBeNull();
		expect(document.querySelector<HTMLButtonElement>(".sh-composer-send")).toBeNull();

		await openSessionSheet();
		await act(async () => document.querySelector<HTMLButtonElement>(".ss-item")?.click());
		expect(client?.focusedSessionId).toBe(SESSION.id);
		expect(document.querySelector(".sh-workspace")).toBeNull();
		await act(async () => {
			client?.applyFrameForTest({
				t: "welcome",
				proto: COLLAB_PROTO,
				header: HEADER,
				state: STATE,
				agents: [] as AgentSnapshot[],
				entryCount: 1,
			});
			const entry: SessionEntry = {
				type: "message",
				id: "old-message",
				parentId: null,
				timestamp: "2026-06-12T00:00:01Z",
				message: { role: "user", content: "Old session message", timestamp: 1 },
			};
			client?.applyFrameForTest({ t: "snapshot-chunk", entries: [entry], final: true });
			await Bun.sleep(30);
		});
		expect(client?.getSnapshot().phase).toBe("live");
		expect(client?.getSnapshot().entries).toHaveLength(1);
		expect(document.body.textContent).toContain("Old session message");

		const create = vi.spyOn(client!, "rpc");
		await act(async () => {
			const back = document.querySelector<HTMLButtonElement>(".sh-header-left .sh-btn-icon");
			expect(back).not.toBeNull();
			back?.click();
			await Bun.sleep(30);
		});
		expect(client?.focusedSessionId).toBeNull();
		expect(document.querySelector(".sh-welcome-hint")).not.toBeNull();
		expect(document.body.textContent).not.toContain("Old session message");
		expect(create).not.toHaveBeenCalled();
	});

	it("opens settings from the bottom tab bar without duplicating it in the session sheet", async () => {
		await renderWorkspace(true);
		await openSessionSheet();
		expect(document.querySelectorAll(".ss-footer-action")).toHaveLength(1);
		await act(async () => document.querySelector<HTMLButtonElement>(".ss-close")?.click());
		const settingsTab = document.querySelector<HTMLButtonElement>('.sh-tabbar-item[data-tab-slot="settings"]');
		expect(settingsTab).not.toBeNull();
		await act(async () => settingsTab?.click());
		// MobileSettings is lazy-loaded; wait for the Suspense boundary to resolve.
		for (let i = 0; i < 20 && !document.querySelector(".sh-mobile-settings"); i++) {
			await act(async () => {
				await Bun.sleep(10);
			});
		}
		expect(document.querySelector(".sh-mobile-settings")).not.toBeNull();
		expect(document.querySelector(".sh-title-btn")).toBeNull();
		expect(document.querySelector(".sh-composer")).toBeNull();

		await act(async () => {
			const back = document.querySelector<HTMLButtonElement>(".sh-header-left .sh-btn-icon");
			expect(back).not.toBeNull();
			back?.click();
			await Promise.resolve();
		});
		expect(document.querySelector(".sh-mobile-settings")).toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();
	});

	it("keeps the desktop web workspace directory unchanged", async () => {
		await renderWorkspace(false);
		expect(document.querySelector(".sh-workspace")).not.toBeNull();
		expect(document.querySelector(".sh-composer-input")).toBeNull();
	});

	it("does not cover a compact transcript when a subagent appears", async () => {
		vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
			matches: query.includes("599px") || query.includes("839px"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}));
		await renderWorkspace(true);
		await openSessionSheet();
		await act(async () => document.querySelector<HTMLButtonElement>(".ss-item")?.click());
		await act(async () => {
			client?.applyFrameForTest({
				t: "welcome",
				proto: COLLAB_PROTO,
				header: HEADER,
				state: STATE,
				agents: [
					{
						id: "worker-1",
						displayName: "Worker",
						kind: "sub",
						status: "running",
						hasSessionFile: false,
						createdAt: 1,
						lastActivity: 1,
					} satisfies AgentSnapshot,
				],
				entryCount: 0,
			});
			await Bun.sleep(30);
		});
		expect(client?.getSnapshot().agents).toHaveLength(1);
		expect(document.querySelector(".sh-app")?.getAttribute("data-layout")).toBe("compact");
		expect(document.querySelector(".sh-rail")).toBeNull();
		expect(document.querySelector(".sh-content")?.getAttribute("data-rail")).toBe("false");
	});

	it("never leaves the transcript area blank on a phone surface", async () => {
		// The phone surface always supplies an `emptySlot`: the greeting for a
		// draft, the skeleton while a session hydrates. A blank transcript meant
		// the page had no surface at all — a desktop-shaped layout that renders
		// no empty state — which is what a wide touch browser got before the
		// `hover: none` breakpoint fix.
		await renderWorkspace(true);
		expect(document.querySelector(".sh-app")?.getAttribute("data-surface")).toBe("mobile");
		expect(document.querySelector(".sh-welcome-hint")).not.toBeNull();

		// Enter a session: while it hydrates the skeleton owns the empty area.
		await openSessionSheet();
		await act(async () => document.querySelector<HTMLButtonElement>(".ss-item")?.click());
		await act(async () => {
			client?.applyFrameForTest({
				t: "welcome",
				proto: COLLAB_PROTO,
				header: HEADER,
				state: STATE,
				agents: [] as AgentSnapshot[],
				entryCount: 0,
			});
			await Bun.sleep(30);
		});
		// One of the two empty states is always present — never nothing. A
		// session that has landed (phase live, no entries yet) shows the
		// greeting; one still hydrating shows the skeleton.
		const empty = document.querySelector(".sh-welcome-hint") ?? document.querySelector(".sh-skeleton");
		expect(empty).not.toBeNull();
		expect(document.querySelector(".tr-empty")).toBeNull();
	});
});

describe("inner foldable screen", () => {
	afterEach(() => {
		delete document.documentElement.dataset.harmonyFold;
	});

	it("keeps the chat visible and opens a panel as a centred modal", async () => {
		// The inner screen has room for both, so a panel must not replace the
		// conversation the way it does on a one-pane phone.
		document.documentElement.dataset.harmonyFold = "expanded";
		await renderWorkspace(true);
		expect(document.querySelector(".sh-composer")).not.toBeNull();

		// Open a panel from the header's panel menu (the LayoutDashboard button).
		await act(async () => {
			const panels = [...document.querySelectorAll<HTMLButtonElement>(".sh-header-nav .sh-btn-icon")].at(0);
			panels?.click();
			await Bun.sleep(20);
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".sh-panel-menu-item")?.click();
			await Bun.sleep(20);
		});

		// The modal is up, and the transcript/composer are still mounted beneath it.
		expect(document.querySelector(".sh-panel-modal")).not.toBeNull();
		expect(document.querySelector(".sh-panel-modal-backdrop")).not.toBeNull();
		expect(document.querySelector(".sh-content")).not.toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();

		// The backdrop closes the panel without leaving the chat.
		await act(async () => {
			document.querySelector<HTMLElement>(".sh-panel-modal-backdrop")?.click();
		});
		// AdaptiveModalSheet runs a 200ms closing timer inside an effect after
		// `open` flips to false; wait across a second act flush for unmount.
		await act(async () => {
			await Bun.sleep(260);
		});
		expect(document.querySelector(".sh-panel-modal")).toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();
	});

	it("still mounts utility panels in an adaptive modal sheet on the outer screen", async () => {
		// Transient utility panels stay inside AdaptiveModalSheet across phone
		// and foldable postures so the conversation remains mounted beneath.
		document.documentElement.dataset.harmonyFold = "folded";
		await renderWorkspace(true);
		await act(async () => {
			const panels = [...document.querySelectorAll<HTMLButtonElement>(".sh-header-nav .sh-btn-icon")].at(0);
			panels?.click();
			await Bun.sleep(20);
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".sh-panel-menu-item")?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector(".sh-panel-modal")).not.toBeNull();
		expect(document.querySelector(".sh-panel-modal-backdrop")).not.toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();
	});

	it("treats an unknown posture with the same adaptive modal sheet", async () => {
		document.documentElement.dataset.harmonyFold = "unknown";
		await renderWorkspace(true);
		await act(async () => {
			const panels = [...document.querySelectorAll<HTMLButtonElement>(".sh-header-nav .sh-btn-icon")].at(0);
			panels?.click();
			await Bun.sleep(20);
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".sh-panel-menu-item")?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector(".sh-panel-modal")).not.toBeNull();
		expect(document.querySelector(".sh-panel-modal-backdrop")).not.toBeNull();
		expect(document.querySelector(".sh-composer")).not.toBeNull();
	});
});

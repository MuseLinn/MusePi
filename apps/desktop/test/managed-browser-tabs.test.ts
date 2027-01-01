import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import {
	attachElement,
	browserTabsForSession,
	closeTab,
	createTab,
	getHostState,
	type HostWebview,
	navigate,
	persistTabs,
	renameTab,
	restoreTabs,
	setBrowserSession,
	setTabMuted,
	unwireHost,
	wireHost,
} from "@musepi/client-core/src/lib/managed-browser-host";

const originalElectronAPI = window.electronAPI;

beforeEach(() => {
	// Other suites in the same process may have restored persisted tabs.
	for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
	setBrowserSession(null);
});

afterEach(() => {
	unwireHost();
	for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
	setBrowserSession(null);
	localStorage.removeItem("musepi-gui-managed-browser-tabs");
	Object.defineProperty(window, "electronAPI", { configurable: true, writable: true, value: originalElectronAPI });
	vi.restoreAllMocks();
});

function open(id: string): void {
	void createTab("about:blank", { tabId: id }).catch(() => {});
}

describe("managed browser tab state", () => {
	test("closing immediately removes the tab and activates the remaining neighbour", () => {
		open("browser-a");
		open("browser-b");
		expect(getHostState().activeId).toBe("browser-b");
		closeTab("browser-b", { notifyMain: false });
		expect(getHostState().tabs.map(tab => tab.id)).toEqual(["browser-a"]);
		expect(getHostState().activeId).toBe("browser-a");
	});

	test("the last tab closes in state before ref detach reports guest-gone", async () => {
		const gone = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			writable: true,
			value: { managedBrowserGuestGone: gone, managedBrowserGuestReady: vi.fn().mockResolvedValue(undefined) },
		});
		open("browser-last");
		const element = {
			addEventListener() {},
			removeEventListener() {},
			getWebContentsId: () => 1,
			getURL: () => "about:blank",
			getTitle: () => "Blank",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
		} as unknown as HostWebview;
		attachElement("browser-last", element);
		closeTab("browser-last", { notifyMain: false });
		expect(getHostState().tabs).toEqual([]);
		expect(gone).not.toHaveBeenCalled();
		attachElement("browser-last", null);
		await Bun.sleep(0);
		expect(gone).toHaveBeenCalledWith("browser-last");
	});

	test("persists a user title and delegates mute to the guest", () => {
		open("browser-actions");
		const setAudioMuted = vi.fn();
		const element = {
			addEventListener() {},
			removeEventListener() {},
			getWebContentsId: () => 2,
			getURL: () => "about:blank",
			getTitle: () => "Blank",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
			setAudioMuted,
		} as unknown as HostWebview;
		attachElement("browser-actions", element);
		renameTab("browser-actions", "Research");
		setTabMuted("browser-actions", true);
		const tab = getHostState().tabs.find(candidate => candidate.id === "browser-actions")!;
		expect(tab.customTitle).toBe("Research");
		expect(tab.muted).toBe(true);
		expect(setAudioMuted).toHaveBeenCalledWith(true);
	});

	test("keeps browser tabs and active selection isolated per session", () => {
		setBrowserSession("session-a");
		open("a-tab");
		setBrowserSession("session-b");
		open("b-tab");
		expect(browserTabsForSession("session-a").map(tab => tab.id)).toEqual(["a-tab"]);
		expect(browserTabsForSession("session-b").map(tab => tab.id)).toEqual(["b-tab"]);
		expect(getHostState().activeId).toBe("b-tab");

		setBrowserSession("session-a");
		expect(getHostState().activeId).toBe("a-tab");
		expect(getHostState().tabs.map(tab => tab.id)).toEqual(["a-tab", "b-tab"]);
	});

	test("user tabs start unmuted and apply the state when the guest attaches", () => {
		open("browser-default-unmuted");
		expect(getHostState().tabs.find(tab => tab.id === "browser-default-unmuted")?.muted).toBe(false);

		const handlers = new Map<string, () => void>();
		const setAudioMuted = vi.fn();
		const element = {
			addEventListener: (name: string, callback: () => void) => void handlers.set(name, callback),
			removeEventListener() {},
			getWebContentsId: () => 3,
			getURL: () => "about:blank",
			getTitle: () => "Blank",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
			setAudioMuted,
		} as unknown as HostWebview;
		attachElement("browser-default-unmuted", element);
		handlers.get("dom-ready")?.();
		expect(setAudioMuted).toHaveBeenCalledWith(false);
	});

	test("agent tabs default to muted unless explicitly overridden", () => {
		void createTab("https://agent.example", { tabId: "agent-default-muted", agent: true }).catch(() => {});
		void createTab("https://agent.example", { tabId: "agent-explicit-unmuted", agent: true, muted: false }).catch(
			() => {},
		);
		expect(getHostState().tabs.find(tab => tab.id === "agent-default-muted")?.muted).toBe(true);
		expect(getHostState().tabs.find(tab => tab.id === "agent-explicit-unmuted")?.muted).toBe(false);
	});

	test("createTab honors an explicit muted option", () => {
		void createTab("https://a.example", { tabId: "explicit-muted", muted: true }).catch(() => {});
		void createTab("https://a.example", { tabId: "explicit-unmuted", muted: false }).catch(() => {});
		expect(getHostState().tabs.find(tab => tab.id === "explicit-muted")?.muted).toBe(true);
		expect(getHostState().tabs.find(tab => tab.id === "explicit-unmuted")?.muted).toBe(false);
	});

	test("setTabMuted updates tab state even before the guest element attaches", () => {
		open("browser-unattached-mute");
		setTabMuted("browser-unattached-mute", true);
		expect(getHostState().tabs.find(tab => tab.id === "browser-unattached-mute")?.muted).toBe(true);

		const handlers = new Map<string, () => void>();
		const setAudioMuted = vi.fn();
		const element = {
			addEventListener: (name: string, callback: () => void) => void handlers.set(name, callback),
			removeEventListener() {},
			getWebContentsId: () => 4,
			getURL: () => "about:blank",
			getTitle: () => "Blank",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
			setAudioMuted,
		} as unknown as HostWebview;
		attachElement("browser-unattached-mute", element);
		handlers.get("dom-ready")?.();
		expect(setAudioMuted).toHaveBeenCalledWith(true);
	});

	test("tracks audible state from webview media events and clears on cross-document navigation", () => {
		open("browser-media-events");
		const handlers = new Map<string, () => void>();
		const element = {
			addEventListener: (name: string, callback: () => void) => void handlers.set(name, callback),
			removeEventListener() {},
			getWebContentsId: () => 5,
			getURL: () => "http://127.0.0.1:4173/",
			getTitle: () => "Game",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
			setAudioMuted() {},
		} as unknown as HostWebview;
		attachElement("browser-media-events", element);
		expect(getHostState().tabs.find(tab => tab.id === "browser-media-events")?.audible).toBe(false);

		handlers.get("media-started-playing")?.();
		expect(getHostState().tabs.find(tab => tab.id === "browser-media-events")?.audible).toBe(true);

		handlers.get("media-paused")?.();
		expect(getHostState().tabs.find(tab => tab.id === "browser-media-events")?.audible).toBe(false);

		handlers.get("media-started-playing")?.();
		expect(getHostState().tabs.find(tab => tab.id === "browser-media-events")?.audible).toBe(true);
		handlers.get("did-navigate")?.();
		expect(getHostState().tabs.find(tab => tab.id === "browser-media-events")?.audible).toBe(false);
	});

	test("wireHost syncs audibleTabIds from initial state and live pushes", async () => {
		let statePush: ((state: Record<string, unknown>) => void) | null = null;
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			writable: true,
			value: {
				onManagedBrowserState: (cb: (state: Record<string, unknown>) => void) => {
					statePush = cb;
					return () => {};
				},
				onManagedBrowserConfirm: () => () => {},
				onManagedBrowserCreateTab: () => () => {},
				onManagedBrowserSelectTab: () => () => {},
				onManagedBrowserCloseTab: () => () => {},
				managedBrowserGetState: () =>
					Promise.resolve({
						port: 9230,
						activity: null,
						busyTabIds: [],
						userOwnedTabIds: ["browser-audible"],
						audibleTabIds: ["browser-audible"],
					}),
			},
		});
		open("browser-audible");
		open("browser-silent");
		wireHost();
		await Bun.sleep(0);
		expect(getHostState().tabs.find(tab => tab.id === "browser-audible")?.audible).toBe(true);
		expect(getHostState().tabs.find(tab => tab.id === "browser-silent")?.audible).toBe(false);
		expect(getHostState().userOwnedTabIds).toEqual(["browser-audible"]);

		statePush?.({
			port: 9230,
			activity: null,
			busyTabIds: [],
			userOwnedTabIds: [],
			audibleTabIds: ["browser-silent"],
		});
		expect(getHostState().tabs.find(tab => tab.id === "browser-audible")?.audible).toBe(false);
		expect(getHostState().tabs.find(tab => tab.id === "browser-silent")?.audible).toBe(true);
	});

	test("migrates legacy v2 persisted tabs to unmuted while preserving explicit v3 mute state", () => {
		localStorage.setItem(
			"musepi-gui-managed-browser-tabs",
			JSON.stringify({
				v: 2,
				tabs: [{ url: "http://127.0.0.1:4173/", sessionId: null, muted: true }],
			}),
		);
		restoreTabs();
		expect(getHostState().tabs).toHaveLength(1);
		expect(getHostState().tabs[0]?.muted).toBe(false);

		setTabMuted(getHostState().tabs[0]!.id, true);
		persistTabs();
		const saved = JSON.parse(localStorage.getItem("musepi-gui-managed-browser-tabs") ?? "{}");
		expect(saved.v).toBe(3);
		expect(saved.tabs[0]?.muted).toBe(true);

		for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
		restoreTabs();
		expect(getHostState().tabs).toHaveLength(1);
		expect(getHostState().tabs[0]?.muted).toBe(true);
	});

	test("navigate waits for guest-ready and reports active tab before calling main", async () => {
		const order: string[] = [];
		let releaseGuestReady!: () => void;
		const guestReadyPromise = new Promise<void>(resolve => {
			releaseGuestReady = resolve;
		});
		const managedBrowserGuestReady = vi.fn(async () => {
			order.push("guest-ready:start");
			await guestReadyPromise;
			order.push("guest-ready:done");
		});
		const managedBrowserActiveTab = vi.fn(async (tabId: string) => {
			order.push(`active:${tabId}`);
		});
		const managedBrowserNavigate = vi.fn(async (input: { url: string; tabId?: string }) => {
			order.push(`navigate:${input.tabId}:${input.url}`);
			return { ok: true, url: input.url };
		});
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			writable: true,
			value: {
				managedBrowserGuestReady,
				managedBrowserActiveTab,
				managedBrowserNavigate,
			},
		});

		setBrowserSession("bot-nav-session");
		void createTab("about:blank", { tabId: "bot-nav-tab" }).catch(() => {});
		const navPromise = navigate("http://127.0.0.1:4173/");

		const element = {
			addEventListener() {},
			removeEventListener() {},
			getWebContentsId: () => 42,
			getURL: () => "http://127.0.0.1:4173/",
			getTitle: () => "Game",
			canGoBack: () => false,
			canGoForward: () => false,
			isLoading: () => false,
			setAudioMuted() {},
		} as unknown as HostWebview;
		attachElement("bot-nav-tab", element);

		// Navigate must wait until guest-ready resolves in main.
		await Bun.sleep(0);
		expect(managedBrowserGuestReady).toHaveBeenCalledWith({ tabId: "bot-nav-tab", webContentsId: 42 });
		expect(managedBrowserNavigate).not.toHaveBeenCalled();

		releaseGuestReady();
		expect(await navPromise).toBe(true);
		expect(order).toEqual([
			"guest-ready:start",
			"guest-ready:done",
			"active:bot-nav-tab",
			"navigate:bot-nav-tab:http://127.0.0.1:4173/",
		]);
	});
});

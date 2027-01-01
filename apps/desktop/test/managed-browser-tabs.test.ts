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
	renameTab,
	setBrowserSession,
	setTabMuted,
} from "@musepi/client-core/src/lib/managed-browser-host";

const originalElectronAPI = window.electronAPI;

beforeEach(() => {
	// Other suites in the same process may have restored persisted tabs.
	for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
	setBrowserSession(null);
});

afterEach(() => {
	for (const tab of getHostState().tabs) closeTab(tab.id, { notifyMain: false });
	setBrowserSession(null);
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

	test("new tabs start muted and apply the state when the guest attaches", () => {
		open("browser-default-muted");
		expect(getHostState().tabs.find(tab => tab.id === "browser-default-muted")?.muted).toBe(true);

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
		attachElement("browser-default-muted", element);
		handlers.get("dom-ready")?.();
		expect(setAudioMuted).toHaveBeenCalledWith(true);
	});

	test("createTab honors an explicit unmuted option", () => {
		void createTab("https://a.example", { tabId: "explicit-unmuted", muted: false }).catch(() => {});
		expect(getHostState().tabs.find(tab => tab.id === "explicit-unmuted")?.muted).toBe(false);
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

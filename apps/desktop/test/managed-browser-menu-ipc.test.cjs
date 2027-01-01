const { afterAll, describe, expect, it } = require("bun:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const handlers = new Map();
const invokes = [];
const exposed = {};
const openedPaths = [];
const storageCalls = [];
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-managed-downloads-"));
let storageError = null;
let captureError = null;
let saveDialogResult = { canceled: true };
const electron = {
	app: { getPath: () => "system-downloads" },
	contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
	dialog: { showSaveDialog: async () => saveDialogResult },
	ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
	ipcRenderer: {
		invoke: async (channel, ...args) => {
			invokes.push({ channel, args });
			return { ok: true };
		},
		on() {},
		removeListener() {},
		send() {},
	},
	net: {},
	protocol: { registerSchemesAsPrivileged() {} },
	session: {
		fromPartition: () => ({
			clearCache: async () => storageCalls.push({ kind: "cache" }),
			clearStorageData: async options => {
				if (storageError) throw storageError;
				storageCalls.push({ kind: "storage", options });
			},
		}),
	},
	shell: { openPath: async target => { openedPaths.push(target); return ""; } },
	webContents: { fromId: () => null },
	webUtils: { getPathForFile: () => "" },
};

const previousSchemesRegistered = process.env.MUSEPI_MANAGED_BROWSER_SCHEMES_REGISTERED;
process.env.MUSEPI_MANAGED_BROWSER_SCHEMES_REGISTERED = "1";
const electronPath = require.resolve("electron");
const managedBrowserPath = require.resolve("../electron/managed-browser.cjs");
const preloadPath = require.resolve("../electron/preload.cjs");
const cachedModules = new Map(
	[electronPath, managedBrowserPath, preloadPath].map(modulePath => [modulePath, require.cache[modulePath]]),
);
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electron };
delete require.cache[managedBrowserPath];
delete require.cache[preloadPath];
const { ManagedBrowserController } = require(managedBrowserPath);
require(preloadPath);

afterAll(() => {
	for (const [modulePath, cached] of cachedModules) {
		if (cached) require.cache[modulePath] = cached;
		else delete require.cache[modulePath];
	}
	if (previousSchemesRegistered === undefined) delete process.env.MUSEPI_MANAGED_BROWSER_SCHEMES_REGISTERED;
	else process.env.MUSEPI_MANAGED_BROWSER_SCHEMES_REGISTERED = previousSchemesRegistered;
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

function handler(channel) {
	const registered = handlers.get(channel);
	expect(typeof registered).toBe("function");
	return registered;
}

describe("managed browser menu IPC", () => {
	it("routes clear-data through the shared partition cleanup", async () => {
		const controller = new ManagedBrowserController();
		controller.registerIpc();

		expect(await handler("managed-browser:clear-data")({}, { mode: "cookies" })).toEqual({ ok: true });
		expect(storageCalls).toEqual([
			{
				kind: "storage",
				options: { storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"] },
			},
		]);
	});

	it("returns native clear-data error details through IPC", async () => {
		const controller = new ManagedBrowserController();
		controller.registerIpc();
		storageError = new Error("storage denied");
		try {
			expect(await handler("managed-browser:clear-data")({}, { mode: "cookies" })).toEqual({
				ok: false,
				error: "storage denied",
			});
		} finally {
			storageError = null;
		}
	});

	it("prints the requested guest and maps the native callback result", async () => {
		const printCalls = [];
		const controller = new ManagedBrowserController();
		controller.tabs.set("print-page", {
			wc: {
				isDestroyed: () => false,
				print: (options, callback) => {
					printCalls.push(options);
					callback(true);
				},
			},
		});
		controller.registerIpc();

		expect(await handler("managed-browser:print")({}, { tabId: "print-page" })).toEqual({ ok: true });
		expect(printCalls).toEqual([{}]);
	});

	it("opens the configured download directory and reports shell failures", async () => {
		const controller = new ManagedBrowserController();
		controller.preferences.download.dir = "custom-downloads";
		controller.registerIpc();

		expect(await handler("managed-browser:show-downloads")({})).toEqual({ ok: true });
		expect(openedPaths).toEqual(["custom-downloads"]);
	});

	it("creates a missing configured download directory before opening it", async () => {
		const controller = new ManagedBrowserController();
		const target = path.join(tempRoot, "nested", "downloads");
		controller.preferences.download.dir = target;
		controller.registerIpc();

		expect(fs.existsSync(target)).toBe(false);
		expect(await handler("managed-browser:show-downloads")({})).toEqual({ ok: true });
		expect(fs.statSync(target).isDirectory()).toBe(true);
		expect(openedPaths.at(-1)).toBe(target);
	});

	function controllerWithScreenshot() {
		const controller = new ManagedBrowserController();
		controller.preferences.download.dir = path.join(tempRoot, "screenshots");
		controller.preferences.download.askWhereToSave = false;
		controller.tabs.set("shot-page", {
			title: "Example",
			wc: {
				isDestroyed: () => false,
				capturePage: async () => {
					if (captureError) throw captureError;
					return { toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
				},
			},
		});
		controller.registerIpc();
		return controller;
	}

	it("writes a real PNG through save-screenshot using the configured download policy", async () => {
		const controller = controllerWithScreenshot();
		const target = path.join(tempRoot, "screenshots", "Example.png");

		expect(await handler("managed-browser:save-screenshot")({}, { tabId: "shot-page" })).toEqual({
			ok: true,
			path: target,
		});
		expect([...fs.readFileSync(target)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
	});

	it("reports screenshot cancellation without changing the real PNG", async () => {
		const controller = controllerWithScreenshot();
		const target = path.join(tempRoot, "screenshots", "Example.png");
		expect((await handler("managed-browser:save-screenshot")({}, { tabId: "shot-page" })).ok).toBe(true);
		const before = fs.readFileSync(target);

		controller.preferences.download.askWhereToSave = true;
		saveDialogResult = { canceled: true };
		expect(await handler("managed-browser:save-screenshot")({}, { tabId: "shot-page" })).toEqual({
			ok: false,
			canceled: true,
		});
		expect(fs.readFileSync(target)).toEqual(before);
	});

	it("returns native screenshot capture failures", async () => {
		const controller = controllerWithScreenshot();
		captureError = new Error("capture denied");
		try {
			expect(await handler("managed-browser:save-screenshot")({}, { tabId: "shot-page" })).toEqual({
				ok: false,
				error: "capture denied",
			});
		} finally {
			captureError = null;
		}
	});

	it("projects real control, visibility and navigation state for the agent", () => {
		const controller = new ManagedBrowserController();
		const wc = {
			isDestroyed: () => false,
			isLoading: () => false,
			canGoBack: () => true,
			canGoForward: () => false,
		};
		controller.tabs.set("user-tab", { id: "user-tab", title: "User", url: "https://user.test/", wc });
		controller.tabs.set("agent-tab", {
			id: "agent-tab",
			title: "Agent",
			url: "https://agent.test/",
			openedByAgent: true,
			wc,
		});
		controller.activeTabId = "user-tab";
		controller.agentTabId = "agent-tab";
		controller.panelVisible = true;

		expect(controller.agentState()).toEqual({
			available: true,
			panelVisible: true,
			activeTabId: "agent-tab",
			visibleTabId: "user-tab",
			url: "https://agent.test/",
			title: "Agent",
			tabs: [
				{
					id: "user-tab",
					title: "User",
					url: "https://user.test/",
					controlled: false,
					visible: true,
					loading: false,
					canGoBack: true,
					canGoForward: false,
				},
				{
					id: "agent-tab",
					title: "Agent",
					url: "https://agent.test/",
					controlled: true,
					visible: false,
					loading: false,
					canGoBack: true,
					canGoForward: false,
				},
			],
		});
	});

	it("reveals the panel without creating, selecting or retargeting tabs", () => {
		const controller = new ManagedBrowserController();
		controller.tabs.set("user-tab", { id: "user-tab", title: "User", url: "https://user.test/" });
		controller.tabs.set("agent-tab", { id: "agent-tab", title: "Agent", url: "https://agent.test/" });
		controller.activeTabId = "user-tab";
		controller.agentTabId = "agent-tab";
		controller.panelVisible = false;
		const published = [];
		controller.sendToRenderer = (channel, payload) => published.push({ channel, payload });

		expect(controller.activatePanel?.()).toEqual({ ok: true, panelVisible: true });
		expect(controller.panelVisible).toBe(true);
		expect(controller.activeTabId).toBe("user-tab");
		expect(controller.agentTabId).toBe("agent-tab");
		expect(controller.tabs.size).toBe(2);
		expect(published).toHaveLength(1);
		expect(published[0]).toMatchObject({
			channel: "managed-browser:state",
			payload: { agentActivity: true },
		});
	});

	it("clears managed control on release without closing the tab", () => {
		const controller = new ManagedBrowserController();
		controller.tabs.set("agent-tab", { id: "agent-tab", title: "Agent", url: "https://agent.test/", openedByAgent: true });
		controller.agentTabId = "agent-tab";
		controller.activeTabId = "agent-tab";
		controller.panelVisible = true;

		expect(controller.releaseAgentTab()).toEqual({ ok: true });
		expect(controller.agentTabId).toBeNull();
		expect(controller.tabs.has("agent-tab")).toBe(true);
		expect(controller.agentState().tabs[0].controlled).toBe(false);
		expect(controller.agentState().activeTabId).toBeUndefined();
	});

	it("tracks guest audible state across audio-state-changed, media events, navigation and destroy", () => {
		const controller = new ManagedBrowserController();
		const emitted = [];
		controller.sendToRenderer = (channel, payload) => {
			if (channel === "managed-browser:state") emitted.push(payload);
		};
		const prevFromPartition = electron.session.fromPartition;
		const prevFromId = electron.webContents.fromId;
		electron.session.fromPartition = () => ({ getStoragePath: () => "/managed" });
		const listeners = new Map();
		let currentlyAudible = true;
		const wc = {
			session: { getStoragePath: () => "/managed" },
			isDestroyed: () => false,
			isLoading: () => true,
			isCurrentlyAudible: () => currentlyAudible,
			getURL: () => "http://127.0.0.1:4173/",
			getTitle: () => "Game",
			setWindowOpenHandler() {},
			on: (name, fn) => {
				const list = listeners.get(name) ?? [];
				list.push(fn);
				listeners.set(name, list);
			},
			once: (name, fn) => {
				const list = listeners.get(name) ?? [];
				list.push(fn);
				listeners.set(name, list);
			},
		};
		electron.webContents.fromId = id => (id === 77 ? wc : null);
		try {
			const fire = (name, ...args) => {
				for (const fn of listeners.get(name) ?? []) fn({}, ...args);
			};

			expect(controller.handleGuestReady({ tabId: "audio-tab", webContentsId: 77 })).toMatchObject({ ok: true });
			expect(controller.state().audibleTabIds).toEqual(["audio-tab"]);
			expect(emitted.at(-1)?.audibleTabIds).toEqual(["audio-tab"]);

			currentlyAudible = false;
			fire("audio-state-changed", false);
			expect(controller.state().audibleTabIds).toEqual([]);
			expect(emitted.at(-1)?.audibleTabIds).toEqual([]);

			fire("media-started-playing");
			expect(controller.state().audibleTabIds).toEqual(["audio-tab"]);
			fire("media-paused");
			expect(controller.state().audibleTabIds).toEqual([]);

			currentlyAudible = true;
			fire("audio-state-changed", true);
			expect(controller.state().audibleTabIds).toEqual(["audio-tab"]);
			fire("did-navigate", "http://127.0.0.1:4173/next");
			expect(controller.state().audibleTabIds).toEqual([]);

			fire("audio-state-changed", true);
			expect(controller.state().audibleTabIds).toEqual(["audio-tab"]);
			fire("destroyed");
			expect(controller.state().audibleTabIds).toEqual([]);
		} finally {
			electron.session.fromPartition = prevFromPartition;
			electron.webContents.fromId = prevFromId;
		}
	});
});

describe("managed browser menu preload", () => {
	it("forwards print and download requests to their dedicated channels", async () => {
		const api = exposed.electronAPI;
		await api.managedBrowserPrint({ tabId: "print-page" });
		await api.managedBrowserShowDownloads();
		await api.managedBrowserSaveScreenshot({ tabId: "shot-page" });

		expect(invokes).toEqual([
			{ channel: "managed-browser:print", args: [{ tabId: "print-page" }] },
			{ channel: "managed-browser:show-downloads", args: [] },
			{ channel: "managed-browser:save-screenshot", args: [{ tabId: "shot-page" }] },
		]);
	});

	it("navigates an explicit tabId without hijacking another active tab", async () => {
		const controller = new ManagedBrowserController();
		controller.registerIpc();
		const navigated = [];
		controller.tabs.set("tab-a", {
			navigate: async url => {
				navigated.push(["tab-a", url]);
				return { ok: true, url };
			},
		});
		controller.tabs.set("tab-b", {
			navigate: async url => {
				navigated.push(["tab-b", url]);
				return { ok: true, url };
			},
		});
		controller.activeTabId = "tab-b";
		controller.emitState = () => {};

		const navigateHandler = handlers.get("managed-browser:navigate");
		expect(await navigateHandler({}, { tabId: "tab-a", url: "http://127.0.0.1:4173/" })).toEqual({
			ok: true,
			url: "http://127.0.0.1:4173/",
		});
		expect(navigated).toEqual([["tab-a", "http://127.0.0.1:4173/"]]);
		expect(controller.activeTabId).toBe("tab-b");
	});
});

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const registeredHere = !GlobalRegistrator.isRegistered;
if (registeredHere) GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const {
	clientExtensionLoader,
	MAIN_ARTIFACTS_KEY,
	MAIN_BOARD_KEY,
	MAIN_CAPABILITY_KEY,
	MAIN_CONVERSATION_KEY,
	MAIN_NOTIFICATIONS_KEY,
	MAIN_PRBOARD_KEY,
	MAIN_SCHEDULED_KEY,
	MAIN_SLOT,
	resolveDesktopPluginPage,
	SETTINGS_SHELL_SLOT,
	SlotComponentHost,
} = await import("../src/lib/slot-host");

afterAll(() => {
	if (registeredHere) void GlobalRegistrator.unregister();
});

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	await act(async () => {
		clientExtensionLoader.reset();
	});
	document.body.innerHTML = "";
});

describe("desktop SlotComponentHost lazy plugin page activation", () => {
	it("maps main views and settings shell slots to canonical page ids", () => {
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_CONVERSATION_KEY)).toBe("conversation");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_BOARD_KEY)).toBe("board");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_CAPABILITY_KEY)).toBe("capability");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_SCHEDULED_KEY)).toBe("scheduled");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_PRBOARD_KEY)).toBe("prboard");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_ARTIFACTS_KEY)).toBe("artifacts");
		expect(resolveDesktopPluginPage(MAIN_SLOT, MAIN_NOTIFICATIONS_KEY)).toBe("notifications");
		expect(resolveDesktopPluginPage(SETTINGS_SHELL_SLOT)).toBe("settings");
		expect(resolveDesktopPluginPage("sidebar.footer")).toBeNull();
		expect(resolveDesktopPluginPage(MAIN_SLOT)).toBeNull();
	});

	it("lazily activates board, capability, and settings plugins only when their SlotComponentHost mounts", async () => {
		let boardApplies = 0;
		let capabilityApplies = 0;
		let settingsApplies = 0;
		let settingsDisposes = 0;

		await clientExtensionLoader.sync([
			{
				id: "lazy-board-ext",
				pages: [MAIN_BOARD_KEY],
				apply: () => {
					boardApplies += 1;
				},
			},
			{
				id: "lazy-capability-ext",
				pages: [MAIN_CAPABILITY_KEY],
				apply: () => {
					capabilityApplies += 1;
				},
			},
			{
				id: "lazy-settings-ext",
				pages: ["settings"],
				unloadOnLeave: true,
				apply: scope => {
					settingsApplies += 1;
					scope.effect(() => {
						settingsDisposes += 1;
					});
				},
			},
		]);

		// All three remain idle before their corresponding views mount.
		expect(boardApplies).toBe(0);
		expect(capabilityApplies).toBe(0);
		expect(settingsApplies).toBe(0);

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });

		// Mount board view → activates board plugin only.
		await act(async () => {
			root.render(createElement(SlotComponentHost, { rpc: null, slot: MAIN_SLOT, entryKey: MAIN_BOARD_KEY }));
		});
		expect(boardApplies).toBe(1);
		expect(capabilityApplies).toBe(0);
		expect(settingsApplies).toBe(0);
		expect(clientExtensionLoader.activePages()).toEqual(["board"]);

		// Switch to capability view → activates capability plugin.
		await act(async () => {
			root.render(createElement(SlotComponentHost, { rpc: null, slot: MAIN_SLOT, entryKey: MAIN_CAPABILITY_KEY }));
		});
		expect(capabilityApplies).toBe(1);
		expect(settingsApplies).toBe(0);
		expect(clientExtensionLoader.activePages()).toEqual(["capability"]);

		// Open settings shell → activates settings plugin; closing unloads it because unloadOnLeave is true.
		await act(async () => {
			root.render(createElement(SlotComponentHost, { rpc: null, slot: SETTINGS_SHELL_SLOT }));
		});
		expect(settingsApplies).toBe(1);
		expect(settingsDisposes).toBe(0);
		expect(clientExtensionLoader.activePages()).toEqual(["settings"]);

		await act(async () => {
			root.render(createElement(SlotComponentHost, { rpc: null, slot: MAIN_SLOT, entryKey: MAIN_CONVERSATION_KEY }));
		});
		expect(settingsDisposes).toBe(1);
		expect(clientExtensionLoader.activePages()).toEqual(["conversation"]);
		expect(clientExtensionLoader.getSnapshot().plugins.find(p => p.id === "lazy-settings-ext")?.status).toBe("idle");
	});
});

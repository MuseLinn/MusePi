import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MOBILE_TAB_ICONS, type MobileTab, MobileTabBar } from "../src/components/shell/MobileTabBar";
import { setLocale } from "../src/i18n/index.js";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

beforeEach(() => {
	setLocale("en-US");
	document.documentElement.classList.remove("gui-motion-off");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

async function mountTabBar(
	props: { active: MobileTab; chatAvailable: boolean; working?: boolean; onChange?: (t: MobileTab) => void },
	wrapperClass?: string,
): Promise<{ host: HTMLDivElement; root: Root }> {
	const host = document.createElement("div");
	if (wrapperClass) host.className = wrapperClass;
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(
			createElement(MobileTabBar, {
				active: props.active,
				chatAvailable: props.chatAvailable,
				working: props.working,
				onChange: props.onChange ?? (() => {}),
			}),
		);
	});
	return { host, root };
}

describe("MobileTabBar MorphIcon upgrade", () => {
	it("renders distinct idle ↔ active MorphIcon Lucide pairs for Connect, Chat, and Settings", async () => {
		expect(MOBILE_TAB_ICONS.connect.idleName).toBe("Plug");
		expect(MOBILE_TAB_ICONS.connect.activeName).toBe("PlugZap");
		expect(MOBILE_TAB_ICONS.chat.idleName).toBe("MessageCircle");
		expect(MOBILE_TAB_ICONS.chat.activeName).toBe("MessageCircleMore");
		expect(MOBILE_TAB_ICONS.settings.idleName).toBe("SlidersHorizontal");
		expect(MOBILE_TAB_ICONS.settings.activeName).toBe("Settings2");

		const { host, root } = await mountTabBar({ active: "connect", chatAvailable: true });

		const connectIcon = host.querySelector('[data-tab-slot="connect"] .sh-tabbar-icon');
		const chatIcon = host.querySelector('[data-tab-slot="chat"] .sh-tabbar-icon');
		const settingsIcon = host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon');

		expect(connectIcon?.getAttribute("data-morph-state")).toBe("active");
		expect(connectIcon?.getAttribute("data-morph-icon")).toBe("PlugZap");
		expect(connectIcon?.classList.contains("sh-tabbar-icon--active")).toBe(true);
		expect(connectIcon?.querySelector("svg")).not.toBeNull();

		expect(chatIcon?.getAttribute("data-morph-state")).toBe("idle");
		expect(chatIcon?.getAttribute("data-morph-icon")).toBe("MessageCircle");
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");
		expect(settingsIcon?.getAttribute("data-morph-icon")).toBe("SlidersHorizontal");

		// Switching active tab to settings morphs Settings → active and Connect → idle.
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "settings", chatAvailable: true, onChange: () => {} }));
		});

		expect(host.querySelector('[data-tab-slot="connect"] .sh-tabbar-icon')?.getAttribute("data-morph-state")).toBe(
			"idle",
		);
		expect(host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon')?.getAttribute("data-morph-state")).toBe(
			"active",
		);
		expect(host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon')?.getAttribute("data-morph-icon")).toBe(
			"Settings2",
		);
	});

	it("supports MorphIcon press feedback and wide side-rail mode cleanly", async () => {
		const clicked: MobileTab[] = [];
		const { host } = await mountTabBar(
			{ active: "connect", chatAvailable: false, working: false, onChange: tab => clicked.push(tab) },
			"sh-side-rail",
		);

		const settingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
		const settingsIcon = settingsBtn?.querySelector(".sh-tabbar-icon");
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");

		// PointerDown begins morphing the pressed tab immediately; PointerUp reverts it.
		await act(async () => {
			settingsBtn?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("active");
		expect(settingsIcon?.getAttribute("data-morph-icon")).toBe("Settings2");

		await act(async () => {
			settingsBtn?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
		});
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");

		// Disabled chat tab does not morph on pointerDown.
		const chatBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="chat"]');
		expect(chatBtn?.disabled).toBe(true);
		await act(async () => {
			chatBtn?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		expect(chatBtn?.querySelector(".sh-tabbar-icon")?.getAttribute("data-morph-state")).toBe("idle");

		// Clicking Settings calls onChange.
		await act(async () => {
			settingsBtn?.click();
		});
		expect(clicked).toEqual(["settings"]);
	});

	it("renders cleanly under .gui-motion-off instant swap and returns null on HarmonyOS native shell", async () => {
		document.documentElement.classList.add("gui-motion-off");
		const { host, root } = await mountTabBar({ active: "chat", chatAvailable: true, working: true });

		expect(host.querySelector('[data-tab-slot="chat"] .sh-tabbar-dot')).not.toBeNull();
		expect(host.querySelector('[data-tab-slot="chat"] .sh-tabbar-icon')?.getAttribute("data-morph-icon")).toBe(
			"MessageCircleMore",
		);

		// HarmonyOS renders its own native ArkUI Tabs bar, so MobileTabBar returns null.
		(window as unknown as { harmonyNative?: unknown }).harmonyNative = { getSystemBars: () => "{}" };
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "chat", chatAvailable: true, onChange: () => {} }));
		});
		expect(host.querySelector("nav.sh-tabbar")).toBeNull();
	});
});

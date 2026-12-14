import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { ModuleRow } from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ExtensionItem } from "../src/lib/slot-host";

function plugin(): ExtensionItem {
	return {
		id: "subagent-kimi-code",
		kind: "extension-module",
		name: "subagent-kimi-code",
		displayName: "Kimi Code",
		description: "Delegate work to Kimi Code",
		experimental: true,
		path: "",
		source: { provider: "musepi-extensions", providerName: "MusePi Plugins", level: "native" },
		state: "active",
	};
}

describe("shared plugin horizontal card", () => {
	it("opens from click, Enter, and Space and shows the experimental tag", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const opened: ExtensionItem[] = [];
		act(() =>
			root.render(
				createElement(ModuleRow, {
					e: plugin(),
					rpc: {} as never,
					busy: false,
					onOpen: item => opened.push(item),
					onToggle: () => {},
				}),
			),
		);
		const card = host.querySelector<HTMLElement>(".gui-plugin-card")!;
		expect(host.querySelector(".gui-ext-item-tag--experimental")?.textContent).toBe("Experimental");

		act(() => card.click());
		act(() => card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
		act(() => card.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
		expect(opened).toHaveLength(3);
		expect(opened.every(item => item.id === "subagent-kimi-code")).toBe(true);

		await act(async () => root.unmount());
		host.remove();
	});

	it("keeps nested switch click and keyboard events from opening details", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let opened = 0;
		let toggled = 0;
		act(() =>
			root.render(
				createElement(ModuleRow, {
					e: plugin(),
					rpc: {} as never,
					busy: false,
					onOpen: () => opened++,
					onToggle: () => toggled++,
				}),
			),
		);
		const toggle = host.querySelector<HTMLElement>(".gui-plugin-card [role='switch']")!;
		act(() => toggle.click());
		act(() => toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
		act(() => toggle.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));

		expect(toggled).toBe(1);
		expect(opened).toBe(0);
		await act(async () => root.unmount());
		host.remove();
	});

	it("never renders an extension-removal affordance in the plugin lane", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let opened = 0;
		act(() =>
			root.render(
				createElement(ModuleRow, {
					e: { ...plugin(), removable: true },
					rpc: {} as never,
					busy: false,
					onOpen: () => opened++,
					onToggle: () => {},
				}),
			),
		);
		// Track A plugin rows are managed as packages/built-ins; deleting a
		// legacy extension is the extension inventory's job, so this row has no
		// trash button even when the Host marked the underlying module removable.
		expect(host.querySelector(".gui-plugin-card-actions .gui-icon-btn") === null).toBe(true);
		await act(async () => root.unmount());
		host.remove();
	});

	it("prefers the manifest icon over the name-derived tile", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() =>
			root.render(
				createElement(ModuleRow, {
					e: { ...plugin(), name: "android-emulator", displayName: "Android Emulator", icon: "▣" },
					rpc: {} as never,
					busy: false,
					onOpen: () => {},
					onToggle: () => {},
				}),
			),
		);
		expect(host.querySelector(".gui-plugin-card-icon")?.textContent).toBe("▣");
		await act(async () => root.unmount());
		host.remove();
	});

	it("never renders the manifest banner on a list row (#W189)", async () => {
		// musepi.banner belongs to the detail dialog (PluginDetailDialog);
		// a card strip here stretched the whole list row it sat above.
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() =>
			root.render(
				createElement(ModuleRow, {
					e: { ...plugin(), banner: "file:///pkg/subagent-kimi-code/banner.png" },
					rpc: {} as never,
					busy: false,
					onOpen: () => {},
					onToggle: () => {},
				}),
			),
		);
		expect(host.querySelector(".gui-plugin-card-banner") === null).toBe(true);
		expect(host.querySelector(".gui-plugin-card") !== null).toBe(true);
		expect(host.textContent).toContain("Kimi Code");

		await act(async () => root.unmount());
		host.remove();
	});

	it("shows technical identity only in the inventory view", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const inventoryItem = {
			...plugin(),
			readonly: true,
			presetOnly: true,
			version: "1.2.3",
			config: [{ key: "backend", type: "string" as const, label: "Backend" }],
		};
		const render = (detail: boolean): void => {
			act(() =>
				root.render(
					createElement(ModuleRow, {
						e: inventoryItem,
						rpc: {} as never,
						busy: false,
						detail,
						onOpen: () => {},
						onToggle: () => {},
					}),
				),
			);
		};

		render(false);
		expect(host.textContent).not.toContain("subagent-kimi-code");
		expect(host.textContent).not.toContain("Read-only");
		expect(host.textContent).not.toContain("Preset-only");
		expect(host.textContent).not.toContain("Config ×1");

		render(true);
		expect(host.textContent).toContain("subagent-kimi-code");
		expect(host.textContent).toContain("Read-only");
		expect(host.textContent).toContain("Preset-only");
		expect(host.textContent).toContain("Config ×1");
		expect(host.textContent).toContain("v1.2.3");

		await act(async () => root.unmount());
		host.remove();
	});
});

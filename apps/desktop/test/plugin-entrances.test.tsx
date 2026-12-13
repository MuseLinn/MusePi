import "./happy-dom-shim";
import { describe, expect, it, vi } from "bun:test";
import { UnifiedPluginsView } from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import type { ExtensionItem } from "../src/lib/slot-host";

function builtin(overrides: Partial<ExtensionItem> & Pick<ExtensionItem, "id" | "name">): ExtensionItem {
	return {
		kind: "plugin-module",
		displayName: overrides.name,
		path: `/plugins/${overrides.name}/index.ts`,
		source: { provider: "musepi-extensions", providerName: "MusePi Plugins", level: "native" },
		state: "active",
		builtin: true,
		...overrides,
	};
}

const MODULES: ExtensionItem[] = [
	builtin({ id: "musepi-board", name: "board", displayName: "Board" }),
	builtin({
		id: "musepi-terminal",
		name: "terminal",
		displayName: "Terminal",
		readonly: true,
		config: [{ key: "backend", type: "string", label: "Backend" }],
	}),
	builtin({ id: "musepi-tool-cards", name: "tool-cards", displayName: "Tool cards", readonly: true }),
	builtin({ id: "musepi-preset-chat", name: "preset-chat", displayName: "Chat persona", presetOnly: true }),
];

const PRESETS = [
	{
		id: "work",
		label: "Work",
		isDefault: true,
		rows: [
			{ name: "board", entryId: "include:board", enabled: true, fiberPhase: "active" as const },
			{ name: "terminal", entryId: "include:terminal", enabled: true, fiberPhase: "active" as const },
		],
	},
];

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "extensions.list") {
				return {
					extensions: MODULES,
					tabs: [],
					providers: [],
					components: [],
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
					presets: PRESETS,
				};
			}
			if (method === "plugins.packages") return { packages: [] };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

async function mount(variant: "list" | "cards"): Promise<{ host: HTMLElement; unmount(): Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const rpc = makeRpc();
	await act(async () => {
		root.render(
			createElement(UnifiedPluginsView, {
				rpc,
				plugins: [],
				pluginsError: null,
				onTogglePackage: () => {},
				onOpenMarketplace: () => {},
				onError: () => {},
				variant,
			}),
		);
	});
	await act(async () => {
		await Promise.resolve();
	});
	return {
		host,
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

/**
 * 两个插件入口的渲染契约：能力中心只列可启停/可配置的官方插件，设置
 * 保留完整库存并在行内给出技术身份。两边同名入口不能再渲染同一份内容。
 */
describe("plugin entrances", () => {
	it("keeps the capability center to the manageable official set", async () => {
		const view = await mount("list");
		// 管理面三段分组：Board 无可配置项，落在「已安装」组；Terminal 带
		// 配置项，落在「内置插件配置」组；只读与预设专用单元不进管理面。
		expect(view.host.textContent).toContain("Built-in plugin settings · 1");
		expect(view.host.textContent).toContain("Board");
		expect(view.host.textContent).toContain("Terminal");
		expect(view.host.textContent).not.toContain("Tool cards");
		expect(view.host.textContent).not.toContain("Chat persona");
		await view.unmount();
	});

	it("keeps the read-only inventory in settings with technical identity", async () => {
		const view = await mount("cards");
		// The overview is four stat cards; the inventory groups below name the
		// two dsh planes rather than the management grouping.
		expect(view.host.textContent).toContain("Session plugins");
		expect(view.host.textContent).toContain("Global plugins");
		expect(view.host.textContent).toContain("Work");
		expect(view.host.textContent).toContain("Tool cards");
		expect(view.host.textContent).toContain("Chat persona");
		expect(view.host.textContent).toContain("Read-only");
		expect(view.host.textContent).toContain("Preset-only");
		expect(view.host.textContent).toContain("Config ×1");
		// 库存面不给启停开关：启用状态归能力中心的管理动作。
		expect(view.host.querySelectorAll(".gui-plugin-card [role='switch']").length).toBe(0);
		await view.unmount();
	});

	it("filters the management list from the overview cards", async () => {
		const view = await mount("cards");
		const sessionCard = Array.from(view.host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find(
			button => button.textContent?.startsWith("Session plugins"),
		);
		expect(sessionCard === undefined).toBe(false);

		await act(async () => {
			sessionCard!.click();
		});
		expect(view.host.textContent).toContain("Terminal");
		expect(view.host.textContent).not.toContain("Tool cards");

		// Clicking the active card clears the scope again.
		await act(async () => {
			sessionCard!.click();
		});
		expect(view.host.textContent).toContain("Tool cards");
		await view.unmount();
	});

	it("routes the creator entry through the plugin-creation event", async () => {
		const received = vi.fn();
		window.addEventListener("musepi-create-plugin", received);
		const view = await mount("cards");
		const addButton = Array.from(view.host.querySelectorAll<HTMLButtonElement>("button")).find(button =>
			button.textContent?.includes("Add plugin"),
		);
		expect(addButton === undefined).toBe(false);
		await act(async () => {
			addButton!.click();
		});
		const creatorItem = Array.from(document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")).find(item =>
			item.textContent?.includes("Let the Agent create a plugin"),
		);
		expect(creatorItem === undefined).toBe(false);
		await act(async () => {
			creatorItem!.click();
		});
		expect(received).toHaveBeenCalledTimes(1);
		window.removeEventListener("musepi-create-plugin", received);
		await view.unmount();
	});
});

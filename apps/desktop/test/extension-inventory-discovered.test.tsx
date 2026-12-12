/**
 * 扩展清单里「仅检测到」的条目：能看，不能拨。
 *
 * 另一个 harness 的插件在这里只作为迁移来源出现——宿主无法装载其中任何一个，
 * 所以行内与 provider 行都不该渲染启停开关。曾经的实现只判断 `readonly`，
 * 于是这些条目带着一个拨不动的开关出现，读起来像「可以在这里启用它们」。
 *
 * 同一份清单也承载「让 agent 分析适配」：它必须走设置壳注入的
 * `onApplyPrompt`（写草稿并关闭设置），而不是 add-to-chat 注册表——设置遮罩
 * 后面没有可写入的 composer，那条路会让点击毫无反应。
 */
import "./happy-dom-shim";
import { afterAll, describe, expect, it, vi } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { ExtensionsCenter } from "@musepi/client-ui-plugin-market/src/client/ExtensionsCenter";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import type { ExtensionItem } from "../src/lib/slot-host";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const DISCOVERED: ExtensionItem = {
	id: "extension-module:ds-bot",
	kind: "extension-module",
	name: "ds-bot",
	displayName: "ds-bot",
	description: "desktop profile · C:\\Users\\me\\.dsh\\profiles\\desktop\\node_modules\\ds-bot · bundle + client",
	path: "C:\\Users\\me\\.dsh\\profiles\\desktop\\node_modules\\ds-bot",
	source: { provider: "dsh-plugins", providerName: "DeepSeek Harness", level: "user" },
	state: "discovered",
};

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "extensions.list") {
				return {
					extensions: [DISCOVERED],
					tabs: [],
					providers: [{ id: "dsh-plugins", displayName: "DeepSeek Harness", enabled: true }],
					components: [],
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
					presets: [],
				};
			}
			if (method === "plugins.packages") return { packages: [] };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

async function mount(onApplyPrompt?: (text: string) => void): Promise<{ host: HTMLElement; unmount(): Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const rpc = makeRpc();
	await act(async () => {
		root.render(createElement(ExtensionsCenter, { rpc, onApplyPrompt }));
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

/** 切到「能力清单」——概览页没有 provider 树。 */
async function openInventory(host: HTMLElement): Promise<void> {
	const tab = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='tab']")).find(button =>
		button.textContent?.includes("能力清单"),
	);
	expect(tab !== undefined).toBe(true);
	await act(async () => {
		tab!.click();
	});
}

describe("discovered entries in the extension inventory", () => {
	it("renders the row without an enable switch", async () => {
		const view = await mount();
		await openInventory(view.host);
		const row = view.host.querySelector(".gui-ext-item");
		expect(row?.textContent).toContain("ds-bot");
		// 开关在这里拨不动任何东西。
		expect(row?.querySelector("[role='switch']") === null).toBe(true);
		await view.unmount();
	});

	it("hides the provider switch when every entry under it is only detected", async () => {
		const view = await mount();
		await openInventory(view.host);
		const providerRow = view.host.querySelector(".gui-ext-provider-h");
		expect(providerRow?.textContent).toContain("DeepSeek Harness");
		expect(providerRow?.querySelector("[role='switch']") === null).toBe(true);
		await view.unmount();
	});

	it("hands the analysis prompt to the settings shell, not to a hidden composer", async () => {
		const applied = vi.fn();
		const view = await mount(applied);
		await openInventory(view.host);

		await act(async () => {
			view.host.querySelector<HTMLElement>(".gui-ext-item")?.click();
		});
		const ask = Array.from(view.host.querySelectorAll<HTMLButtonElement>("button")).find(button =>
			button.textContent?.includes("让 agent 分析适配"),
		);
		expect(ask !== undefined).toBe(true);
		await act(async () => {
			ask!.click();
		});

		expect(applied).toHaveBeenCalledTimes(1);
		const prompt = applied.mock.calls[0]?.[0] as string;
		// 提示词带宿主已解析的事实，而不是让 agent 自己去翻目录。
		expect(prompt).toContain("ds-bot");
		expect(prompt).toContain("node_modules\\ds-bot");
		await view.unmount();
	});
});

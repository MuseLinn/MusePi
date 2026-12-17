import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SessionMemorySection } from "../src/plugins/settings-session-memory/page";
import OverviewSettingsPage from "../src/plugins/ui-settings-overview/page";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

const roots = new Set<Root>();

afterAll(() => setLocale(previousLocale));

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function settle(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(ui));
	await settle();
	return host;
}

function overviewRpc(memoryOff = true): never {
	return {
		request: async (method: string) => {
			if (method === "memory.status") {
				return memoryOff
					? { id: "musemem", status: { backend: "musemem", active: false, projectLessons: 0, globalLessons: 0 } }
					: { id: "musemem", status: { backend: "musemem", active: true, projectLessons: 2, globalLessons: 1 } };
			}
			if (method === "bot.list") return [{ id: "b1", name: "小研" }];
			if (method === "connectors.list") return { servers: [] };
			if (method === "models.listAvailable")
				return [{ id: "m", name: "M", provider: "mock", providerLabel: "Mock" }];
			if (method === "stats.dashboard") {
				return {
					overall: {
						totalInputTokens: 0,
						totalOutputTokens: 0,
						totalCacheReadTokens: 0,
						totalCacheWriteTokens: 0,
					},
					timeSeries: [],
				};
			}
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

describe("W465 overview cards navigate to their real settings pages", () => {
	it("makes the Bot card a button with the arrow affordance and opens section bots", async () => {
		const events: string[] = [];
		const onOpen = (event: Event): void => {
			events.push(String((event as CustomEvent).detail));
		};
		window.addEventListener("musepi-gui-open-settings-section", onOpen);
		try {
			const host = await mount(<OverviewSettingsPage rpc={overviewRpc()} />);
			const cards = [...host.querySelectorAll<HTMLButtonElement>("button.gui-overview-card")];
			const bots = cards.find(card => card.textContent?.includes(t("settings.overviewStatBots")));
			expect(bots !== undefined).toBe(true);
			expect(bots?.textContent).toContain("小研");
			expect(bots?.querySelector(".gui-overview-card-go") !== null).toBe(true);
			await act(async () => bots?.click());
			expect(events).toContain("bots");
		} finally {
			window.removeEventListener("musepi-gui-open-settings-section", onOpen);
		}
	});

	it("opens the memory card and the memory-off attention action on the memory group", async () => {
		const events: string[] = [];
		const onOpen = (event: Event): void => {
			events.push(String((event as CustomEvent).detail));
		};
		window.addEventListener("musepi-gui-open-settings-section", onOpen);
		try {
			const host = await mount(<OverviewSettingsPage rpc={overviewRpc(true)} />);
			const cards = [...host.querySelectorAll<HTMLButtonElement>("button.gui-overview-card")];
			const memory = cards.find(card => card.textContent?.includes(t("settings.overviewStatLessons")));
			expect(memory !== undefined).toBe(true);
			await act(async () => memory?.click());
			expect(events).toContain("session-memory:memory");

			const attention = [...host.querySelectorAll<HTMLButtonElement>(".gui-overview-attention button")].find(
				button => button.textContent?.trim() === t("settings.sessionMemory"),
			);
			expect(attention !== undefined).toBe(true);
			await act(async () => attention?.click());
			expect(events.filter(detail => detail === "session-memory:memory").length).toBe(2);
			// Quick links / other cards keep plain section ids.
			events.length = 0;
			const model = cards.find(card => card.textContent?.includes(t("settings.overviewStatModels")));
			await act(async () => model?.click());
			expect(events).toEqual(["model"]);
		} finally {
			window.removeEventListener("musepi-gui-open-settings-section", onOpen);
		}
	});
});

function slotRpc(): never {
	return {
		request: async (method: string) => {
			if (method === "extensions.list") {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					components: [],
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
				};
			}
			if (method === "settings.get") return {};
			if (method === "session.list") return [];
			if (method === "sessionStatus.list") return [];
			if (method === "stats.dashboard") return null;
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

describe("W465 session-memory deep-link group", () => {
	it("switches the segmented control to the requested group and follows a later request", async () => {
		const rpc = slotRpc();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);
		await act(async () =>
			root.render(
				<SessionMemorySection
					rpc={rpc}
					settingsSection={{ id: "session-memory", close: () => {}, group: "memory", groupNonce: 1 }}
				/>,
			),
		);
		await settle();
		const selectedIndex = (): number =>
			[...host.querySelectorAll<HTMLElement>('[role="radio"]')].findIndex(
				node => node.getAttribute("aria-checked") === "true",
			);
		// order: session (0), memory (1), prompts (2)
		expect(selectedIndex()).toBe(1);

		await act(async () =>
			root.render(
				<SessionMemorySection
					rpc={rpc}
					settingsSection={{ id: "session-memory", close: () => {}, group: "prompts", groupNonce: 2 }}
				/>,
			),
		);
		await settle();
		expect(selectedIndex()).toBe(2);
	});
});

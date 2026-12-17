import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * In-page settings titles (#W456): every tab paints its own large title at the
 * top of the tab's content, while the shared top bar no longer names the page.
 * The keep-alive wrappers keep hidden pages mounted, so the assertion scopes to
 * the visible wrapper.
 */

const roots = new Set<Root>();
const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

afterAll(() => setLocale(previousLocale));

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

function pageCode(text: string): string {
	return [
		`const React = window.MusePiReact;`,
		`export default function Page() { return React.createElement("div", { className: "probe-page" }, ${JSON.stringify(text)}); }`,
	].join("\n");
}

function rpcWithSettings(): never {
	return {
		request: async (method: string) => {
			if (method === "extensions.list") {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					components: [
						{
							slot: "settings.section",
							extensionId: "p-overview",
							id: "overview",
							label: "总览",
							code: pageCode("overview"),
						},
						{
							slot: "settings.section",
							extensionId: "p-general",
							id: "general",
							label: "通用",
							code: pageCode("general"),
						},
					],
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
				};
			}
			if (method === "providers.list") return { oauth: [], api: [] };
			if (method === "models.listCustom") return { providers: {} };
			if (method === "settings.schema") return {};
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

async function settle(): Promise<void> {
	await act(async () => {
		for (let i = 0; i < 5; i++) await Bun.sleep(20);
	});
}

async function mount(initialSection: string): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<SettingsView
				rpc={rpcWithSettings()}
				sessionId={null}
				settingsShell={{ providerEvent: null, onBack: () => {}, initialSection }}
			/>,
		),
	);
	await settle();
	return container;
}

function visibleTitle(container: HTMLElement): string {
	const wrappers = [...container.querySelectorAll<HTMLElement>(".gui-settings-content > div")];
	const active = wrappers.find(wrapper => !wrapper.hidden);
	return active?.querySelector(".gui-settings-page-title")?.textContent?.trim() ?? "";
}

describe("SettingsView in-page titles (#W456)", () => {
	it("renders the active section's title inside the content, not in the header slot", async () => {
		const container = await mount("general");
		expect(visibleTitle(container)).toBe("通用");
		// The top bar keeps no settings page title portal.
		expect(container.querySelector(".gui-settings-header-title") === null).toBe(true);
		expect(document.querySelector(".gui-settings-header-title") === null).toBe(true);
		expect(container.textContent).toContain("general");
		// Only the active page is mounted on first paint (keep-alive adds
		// visited tabs later); no stray page title sits outside the content.
		const hiddenTitles = [...container.querySelectorAll<HTMLElement>(".gui-settings-page-title")].filter(
			node => node.closest("[hidden]") !== null,
		);
		expect(hiddenTitles).toHaveLength(0);
	});

	it("switches the visible title to the newly selected tab and keeps the old page's title hidden", async () => {
		const container = await mount("general");
		const overviewRow = [...container.querySelectorAll<HTMLButtonElement>(".gui-settings-nav")].find(
			button => button.querySelector(".gui-settings-nav-label")?.textContent === "总览",
		)!;
		expect(overviewRow !== undefined).toBe(true);
		await act(async () => overviewRow.click());
		await settle();
		expect(visibleTitle(container)).toBe("总览");
		expect(overviewRow.getAttribute("data-thumb-active")).toBe("");
		expect(container.querySelector(".gui-settings-header-title") === null).toBe(true);
		const hiddenTitles = [...container.querySelectorAll<HTMLElement>(".gui-settings-page-title")].filter(
			node => node.closest("[hidden]") !== null,
		);
		expect(hiddenTitles.map(node => node.textContent?.trim())).toEqual(["通用"]);
	});
});

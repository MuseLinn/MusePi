import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { apply as applyUiTheme } from "@musepi/client-ui-theme";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * `settings.item.<page>.<row>` is a row the NAMED page declares and renders
 * itself (dsh `children` = declaration + authorization) — never a settings
 * page of its own, and never a second copy from the shell's tail. Pages ride
 * the single `settings.section` list with an owner-supplied id.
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

/** The component the ui-theme plugin registers, as the loader would hand it over. */
function uiThemeSeats(): { slot: string; label: string }[] {
	const seats: { slot: string; label: string }[] = [];
	applyUiTheme({
		setLabel: () => undefined,
		slots: { register: component => seats.push({ slot: component.slot, label: component.label }) },
	});
	return seats;
}

/** Minimal stand-in for the 外观 page module the settings-appearance package
 *  compiles to. Like the real page it is the declaring parent: it renders
 *  exactly the two child seats it declares, through the host's
 *  SlotComponentHost, and nothing else. */
const APPEARANCE_PAGE_CODE = [
	"export default function Page(props) {",
	'  const Host = window.MusePiHostModules["slot-host"].SlotComponentHost;',
	"  const R = window.MusePiReact;",
	"  return R.createElement(R.Fragment, null,",
	'    R.createElement("div", { className: "appearance-page-stub" }, "APPEARANCE_PAGE"),',
	'    R.createElement(Host, { rpc: props.rpc ?? null, slot: "settings.item.appearance.seasonal" }),',
	'    R.createElement(Host, { rpc: props.rpc ?? null, slot: "settings.item.appearance.rail" }));',
	"}",
].join("\n");

const SCROLL_TRACK_CARD = [
	"export default function Card() {",
	'  return window.MusePiReact.createElement("div", null, "SCROLL_TRACK_CARD");',
	"}",
].join("\n");

const SEASONAL_CARD = [
	"export default function Card() {",
	'  return window.MusePiReact.createElement("div", null, "SEASONAL_CARD");',
	"}",
].join("\n");

const UNDECLARED_CARD = [
	"export default function Card() {",
	'  return window.MusePiReact.createElement("div", null, "UNDECLARED_CARD");',
	"}",
].join("\n");

function occurrences(container: HTMLElement, marker: string): number {
	return (container.textContent ?? "").split(marker).length - 1;
}

function rpcWith(components: unknown[]): {
	request(method: string): Promise<unknown>;
	addEventListener(): () => void;
} {
	return {
		request: async (method: string) => {
			switch (method) {
				case "extensions.list":
					return {
						// 外观页的内容现在由 settings-appearance 插件提供：把该包注册的
						// 页面交给 loader,与真实装配同一条路径。
						extensions: [],
						tabs: [],
						providers: [],
						// 外观页的内容现在由 settings-appearance 插件提供；loader 要的是
						// 编译后的 ESM,这里给出与该包入口相同的注册形态。
						components: [
							{
								slot: "settings.section",
								id: "appearance",
								label: t("settings.appearance"),
								code: APPEARANCE_PAGE_CODE,
								availability: "always",
							},
							...components,
						],
						toolViews: [],
						widgets: [],
						statusBarSegments: [],
						slots: { exact: [], prefixes: [] },
					};
				case "providers.list":
					return { oauth: [], api: [] };
				case "models.listCustom":
					return { providers: {} };
				case "session.list":
					return [];
				default:
					return {};
			}
		},
		addEventListener: () => () => {},
	};
}

async function mountAppearance(components: unknown[]): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<SettingsView
				rpc={rpcWith(components) as never}
				sessionId={null}
				settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: "appearance" }}
			/>,
		),
	);
	// The stub page mounts its declared children through nested slot hosts,
	// each a further blob import; poll until they land, then settle so a
	// duplicate tail mount (the regression this pins) has time to appear.
	for (let i = 0; i < 40; i++) {
		await act(async () => Bun.sleep(50));
		if (occurrences(container, "SEASONAL_CARD") >= 1 && occurrences(container, "SCROLL_TRACK_CARD") >= 1) break;
	}
	await act(async () => Bun.sleep(200));
	return container;
}

/** Nav rows only — `.gui-settings-nav` is also the class of the settings-row hits. */
function navRowLabels(container: HTMLElement): string[] {
	return [...container.querySelectorAll(".gui-settings-nav:not(.gui-settings-nav--setting)")].map(
		row => row.textContent ?? "",
	);
}

describe("Bot settings section row", () => {
	it("is plugin-owned: the row rides on the bots contribution and hides without it", () => {
		// No contribution claiming `bots`: the row must not render, or the
		// pane would open a blank page (the PLUGIN_OWNED_SECTIONS rule).
		const without = navGroups([]).flatMap(group => group.items);
		expect(without.some(item => item.id === "bots")).toBe(false);
		// The bot-lane plugin's claim (settings.section id `bots`) brings the
		// built-in row with it — no `ext:` duplicate alongside.
		const withClaim = navGroups([{ id: "bots" }]).flatMap(group => group.items);
		const rows = withClaim.filter(item => item.id === "bots");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.label).toBe(t("settings.botManagement"));
		expect(withClaim.some(item => String(item.id).startsWith("ext:"))).toBe(false);
	});
});

describe("page-owned settings row seats", () => {
	it("the ui-theme row seat never becomes a nav page", () => {
		const extTabs = uiThemeSeats().filter(seat => seat.slot.startsWith("settings.item."));
		expect(extTabs.map(seat => seat.slot)).toEqual(["settings.item.appearance.rail"]);

		const items = navGroups(extTabs).flatMap(group => group.items);
		expect(items.some(item => String(item.id).startsWith("ext:"))).toBe(false);
		// A row seat never becomes a page of its own, and no row carries its label.
		// 外观 is plugin-owned now, so its single row needs the page contribution —
		// the row seat alone must still produce no page (and no `ext:` row).
		expect(items.filter(item => item.id === "appearance")).toHaveLength(0);
		expect(items.some(item => item.label === "滚动条皮肤")).toBe(false);
	});

	it("renders each declared seat exactly once, inside 外观, and no undeclared seat", async () => {
		const container = await mountAppearance([
			{
				slot: "settings.item.appearance.seasonal",
				extensionId: "/plugins/ui-seasonal-touches/settings.tsx",
				label: "季节氛围皮肤",
				code: SEASONAL_CARD,
				availability: "always",
			},
			{
				slot: "settings.item.appearance.rail",
				extensionId: "/plugins/ui-theme/settings.tsx",
				label: "滚动条皮肤",
				code: SCROLL_TRACK_CARD,
				availability: "always",
			},
			{
				slot: "settings.item.appearance.undeclared",
				extensionId: "/plugins/undeclared/settings.tsx",
				label: "未声明",
				code: UNDECLARED_CARD,
				availability: "always",
			},
		]);

		// The declaring page renders its two children — once each. The shell
		// used to tail-render the same prefix a second time, which put the
		// seasonal card on the page twice.
		expect(occurrences(container, "SEASONAL_CARD")).toBe(1);
		expect(occurrences(container, "SCROLL_TRACK_CARD")).toBe(1);
		// A seat no parent declares renders nowhere.
		expect(occurrences(container, "UNDECLARED_CARD")).toBe(0);
		// … and the nav lists 外观 once, with no second page borrowing a label.
		const labels = navRowLabels(container);
		expect(labels.filter(label => label === t("settings.appearance"))).toHaveLength(1);
		expect(labels).not.toContain("滚动条皮肤");
	});
});

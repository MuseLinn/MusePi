import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setPluginThemes, setWallpapersEnabled, useUiThemePreferences } from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import { BotLaneLanding } from "@musepi/client-ui-agents/src/client/BotLaneLanding";
import { GuiSelect } from "@musepi/client-ui-primitives/src/client/GuiSelect";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BotLaneFirstRun } from "../src/plugins/bot-lane/BotLaneFirstRun";

const PLUGIN_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#202430"/></svg>`,
).toString("base64")}`;

const roots = new Set<Root>();

async function mountReact(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

async function resetUiThemeState(): Promise<void> {
	let prefs!: ReturnType<typeof useUiThemePreferences>;
	function Resetter() {
		prefs = useUiThemePreferences();
		return null;
	}
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(<Resetter />);
	});
	await act(async () => {
		prefs.setUnifiedMode(false);
		prefs.setUnifiedTheme("default");
		prefs.setLightTheme("default");
		prefs.setDarkTheme("default");
	});
	await act(async () => {
		root.unmount();
	});
	host.remove();
}

function registerPluginHomeTheme(): void {
	setNativeColorMode("dark");
	setPluginThemes([
		{
			id: "user:bot-surface-test",
			rawId: "bot-surface-test",
			label: "Bot Surface Test",
			mode: "dark",
			source: "user",
			pluginId: "test",
			pluginName: "Test",
			seeds: { background: "#141418", foreground: "#ececf0", primary: "#7aa2f7" },
			swatches: { bg: "#141418", card: "#1e1e24", fg: "#ececf0", accent: "#7aa2f7" },
			wallpapers: {
				home: {
					dataUrl: PLUGIN_SVG_DATA_URL,
					rendering: "auto",
					opacity: 0.9,
					kind: "svg",
				},
			},
		},
	]);
}

function ThemeHarness({ darkTheme, children }: { darkTheme: string; children: ReactNode }): ReactNode {
	const { setDarkTheme } = useUiThemePreferences();
	useEffect(() => {
		setNativeColorMode("dark");
		setDarkTheme(darkTheme as Parameters<typeof setDarkTheme>[0]);
	}, [darkTheme, setDarkTheme]);
	return children;
}

beforeEach(async () => {
	await resetUiThemeState();
	setWallpapersEnabled(true);
	setNativeColorMode("dark");
});

afterEach(async () => {
	await resetUiThemeState();
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	setWallpapersEnabled(true);
	setPluginThemes([], []);
	setNativeColorMode(null);
	localStorage.clear();
});

describe("GuiSelect 2-option segmented parity", () => {
	it("strips gui-settings-select and renders unified .gui-seg pill track for 2 options", async () => {
		const host = await mountReact(
			<GuiSelect
				value="top"
				onChange={() => {}}
				className="gui-settings-select custom-seg"
				ariaLabel="导航条位置"
				options={[
					{ value: "top", label: "顶部" },
					{ value: "left", label: "左侧" },
				]}
			/>,
		);
		const seg = host.querySelector(".gui-seg");
		expect(seg instanceof HTMLElement).toBe(true);
		expect(seg?.classList.contains("gui-settings-select")).toBe(false);
		expect(seg?.classList.contains("custom-seg")).toBe(true);
		expect(host.querySelectorAll(".gui-seg-item").length).toBe(2);
		expect(host.querySelectorAll(".gui-select-trigger").length).toBe(0);
	});

	it("preserves gui-settings-select on dropdown triggers with 3+ options", async () => {
		const host = await mountReact(
			<GuiSelect
				value="a"
				onChange={() => {}}
				className="gui-settings-select"
				ariaLabel="模式"
				options={[
					{ value: "a", label: "A" },
					{ value: "b", label: "B" },
					{ value: "c", label: "C" },
				]}
			/>,
		);
		const trigger = host.querySelector(".gui-select-trigger");
		expect(trigger instanceof HTMLElement).toBe(true);
		expect(trigger?.classList.contains("gui-settings-select")).toBe(true);
		expect(host.querySelectorAll(".gui-seg").length).toBe(0);
	});
});

describe.each([
	["BotLaneLanding", () => <BotLaneLanding rpc={null} onOpenBot={() => {}} />],
	["BotLaneFirstRun", () => <BotLaneFirstRun rpc={null} onCreated={() => {}} />],
] as const)("%s home theme wallpaper parity", (_name, renderSurface) => {
	it("mounts ambient glow surface without wallpaper image on default theme", async () => {
		const host = await mountReact(renderSurface());
		const root = host.querySelector(".gui-bot-firstrun");
		expect(root instanceof HTMLElement).toBe(true);
		expect(root?.querySelectorAll('.gui-theme-wallpaper[data-wallpaper-surface="home"]').length).toBe(1);
		expect(root?.querySelectorAll(".gui-theme-home-glow").length).toBe(1);
		expect(root?.querySelectorAll(".gui-theme-wallpaper-img--home").length).toBe(0);
		expect(root?.hasAttribute("data-home-wallpaper")).toBe(false);
	});

	it("renders ASCII Pixel Muse home wallpaper on default-animated theme", async () => {
		const host = await mountReact(<ThemeHarness darkTheme="default-animated">{renderSurface()}</ThemeHarness>);
		const root = host.querySelector(".gui-bot-firstrun");
		expect(root instanceof HTMLElement).toBe(true);
		expect(root?.getAttribute("data-home-wallpaper")).toBe("1");
		expect(root?.querySelectorAll(".gui-theme-wallpaper-img--home").length).toBe(1);
		expect(root?.querySelectorAll(".gui-theme-home-glow").length).toBe(1);
	});

	it("renders plugin home wallpaper and hides it when setWallpapersEnabled(false)", async () => {
		registerPluginHomeTheme();
		const host = await mountReact(<ThemeHarness darkTheme="user:bot-surface-test">{renderSurface()}</ThemeHarness>);
		const root = host.querySelector(".gui-bot-firstrun");
		expect(root instanceof HTMLElement).toBe(true);
		expect(root?.getAttribute("data-home-wallpaper")).toBe("1");
		expect(root?.querySelectorAll(".gui-theme-wallpaper-img--home").length).toBe(1);

		await act(async () => {
			setWallpapersEnabled(false);
		});
		expect(root?.querySelectorAll(".gui-theme-wallpaper-img--home").length).toBe(0);
		expect(root?.hasAttribute("data-home-wallpaper")).toBe(false);
		expect(root?.querySelectorAll(".gui-theme-home-glow").length).toBe(1);
	});
});

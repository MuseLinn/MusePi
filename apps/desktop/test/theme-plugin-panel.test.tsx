import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	applyPairedPluginTheme,
	type ResolvedPluginTheme,
	resolveActiveThemeId,
	setPluginThemes,
	useUiThemePreferences,
} from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	arrayBufferToBase64,
	groupPluginThemes,
	isThemeGroupActive,
	themeGroupHasInteraction,
} from "../src/plugins/ui-settings-appearance/page";

const LIGHT_THEME: ResolvedPluginTheme = {
	id: "user:atelier-light",
	rawId: "atelier-light",
	label: "Atelier Pair",
	mode: "light",
	source: "user",
	pluginId: "atelier",
	pluginName: "Atelier",
	seeds: { background: "#faf8f4", foreground: "#1e1b18", primary: "#2b6cb0" },
	swatches: { bg: "#faf8f4", card: "#ffffff", fg: "#1e1b18", accent: "#2b6cb0" },
	wallpapers: {
		home: {
			dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			rendering: "auto",
			opacity: 0.9,
			kind: "svg",
			interaction: { parallax: 10, spotlight: true },
		},
	},
};

const DARK_THEME: ResolvedPluginTheme = {
	id: "user:atelier-dark",
	rawId: "atelier-dark",
	label: "Atelier Pair",
	mode: "dark",
	source: "user",
	pluginId: "atelier",
	pluginName: "Atelier",
	seeds: { background: "#111520", foreground: "#edf2f7", primary: "#63b3ed" },
	swatches: { bg: "#111520", card: "#1a2030", fg: "#edf2f7", accent: "#63b3ed" },
};

const SOLO_THEME: ResolvedPluginTheme = {
	id: "plugin:acme:mono-dusk",
	rawId: "mono-dusk",
	label: "Mono Dusk",
	mode: "dark",
	source: "plugin",
	pluginId: "acme",
	pluginName: "Acme Themes",
	seeds: { background: "#18181b", foreground: "#f4f4f5", primary: "#a1a1aa" },
	swatches: { bg: "#18181b", card: "#27272a", fg: "#f4f4f5", accent: "#a1a1aa" },
};

const roots = new Set<Root>();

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

afterEach(async () => {
	await resetUiThemeState();
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	setPluginThemes([], []);
	setNativeColorMode(null);
	localStorage.clear();
});

describe("Theme plugin panel helpers & pairing", () => {
	it("groups paired light/dark variants by (source, pluginId, label) and detects interaction", () => {
		const groups = groupPluginThemes([LIGHT_THEME, DARK_THEME, SOLO_THEME]);
		expect(groups.length).toBe(2);

		const pair = groups.find(g => g.label === "Atelier Pair");
		expect(pair !== undefined).toBe(true);
		expect(pair?.light?.id).toBe("user:atelier-light");
		expect(pair?.dark?.id).toBe("user:atelier-dark");
		expect(pair ? themeGroupHasInteraction(pair) : false).toBe(true);

		const solo = groups.find(g => g.label === "Mono Dusk");
		expect(solo !== undefined).toBe(true);
		expect(solo?.light).toBeUndefined();
		expect(solo?.dark?.id).toBe("plugin:acme:mono-dusk");
		expect(solo ? themeGroupHasInteraction(solo) : true).toBe(false);
	});

	it("evaluates active state for paired and single-mode rows", () => {
		const [pair, solo] = groupPluginThemes([LIGHT_THEME, DARK_THEME, SOLO_THEME]);
		expect(
			isThemeGroupActive(pair!, {
				unifiedMode: true,
				unifiedThemeId: "pair:atelier pair",
				lightThemeId: "default",
				darkThemeId: "default",
			}),
		).toBe(true);
		expect(
			isThemeGroupActive(pair!, {
				unifiedMode: false,
				unifiedThemeId: "default",
				lightThemeId: "user:atelier-light",
				darkThemeId: "user:atelier-dark",
			}),
		).toBe(true);
		expect(
			isThemeGroupActive(pair!, {
				unifiedMode: false,
				unifiedThemeId: "default",
				lightThemeId: "user:atelier-light",
				darkThemeId: "default",
			}),
		).toBe(false);
		expect(
			isThemeGroupActive(solo!, {
				unifiedMode: false,
				unifiedThemeId: "default",
				lightThemeId: "default",
				darkThemeId: "plugin:acme:mono-dusk",
			}),
		).toBe(true);
	});

	it("applyPairedPluginTheme writes pair id in unified mode and both scheme ids in separate mode", async () => {
		setNativeColorMode("dark");
		setPluginThemes([LIGHT_THEME, DARK_THEME]);

		let prefs!: ReturnType<typeof useUiThemePreferences>;
		function Harness() {
			prefs = useUiThemePreferences();
			return null;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);
		await act(async () => {
			root.render(<Harness />);
		});

		await act(async () => {
			prefs.setUnifiedMode(false);
		});
		await act(async () => {
			applyPairedPluginTheme(LIGHT_THEME.id, DARK_THEME.id, "atelier pair");
		});
		expect(prefs.lightThemeId).toBe(LIGHT_THEME.id);
		expect(prefs.darkThemeId).toBe(DARK_THEME.id);

		// Switching separate -> unified auto-syncs the active paired plugin theme to pair:<labelKey>.
		await act(async () => {
			prefs.setUnifiedMode(true);
		});
		expect(prefs.unifiedMode).toBe(true);
		expect(prefs.unifiedThemeId).toBe("pair:atelier pair");
		expect(resolveActiveThemeId("dark")).toBe("pair:atelier pair");

		// applyPairedPluginTheme inside unified mode updates unifiedThemeId directly.
		await act(async () => {
			applyPairedPluginTheme(LIGHT_THEME.id, DARK_THEME.id, "atelier pair");
		});
		expect(prefs.unifiedThemeId).toBe("pair:atelier pair");
	});

	it("setUnifiedMode(true) auto-syncs built-in unified presets and encodes zip ArrayBuffer as base64", async () => {
		setNativeColorMode("light");
		let prefs!: ReturnType<typeof useUiThemePreferences>;
		function Harness() {
			prefs = useUiThemePreferences();
			return null;
		}
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.add(root);
		await act(async () => {
			root.render(<Harness />);
		});

		await act(async () => {
			prefs.setUnifiedMode(false);
			prefs.setLightTheme("default-animated");
		});
		await act(async () => {
			prefs.setUnifiedMode(true);
		});
		expect(prefs.unifiedThemeId).toBe("default-animated");

		const raw = new Uint8Array(70_000);
		for (let i = 0; i < raw.length; i++) raw[i] = i % 256;
		const b64 = arrayBufferToBase64(raw.buffer);
		expect(Buffer.from(b64, "base64").equals(Buffer.from(raw))).toBe(true);
	});
});

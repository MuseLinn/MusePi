import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ResolvedPluginTheme } from "@musepi/client-core/src/lib/theme-plugin";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const PLUGIN_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#1c1318"/></svg>`,
).toString("base64")}`;

const SAKURA_DARK: ResolvedPluginTheme = {
	id: "plugin:sakura-dark",
	rawId: "sakura-dark",
	label: "Sakura",
	mode: "dark",
	source: "plugin",
	pluginId: "sakura-pack",
	pluginName: "Sakura Pack",
	seeds: {
		background: "#1c1318",
		foreground: "#f7e8ee",
		primary: "#f085a6",
		card: "#281b22",
		border: "#4a323e",
	},
	swatches: { bg: "#1c1318", card: "#281b22", fg: "#f7e8ee", accent: "#f085a6" },
	wallpapers: {
		home: {
			dataUrl: PLUGIN_SVG_DATA_URL,
			rendering: "auto",
			opacity: 0.85,
			kind: "svg",
		},
	},
};

const CACHE_KEY = "musepi.theme.boot-cache.v1";

// Seed localStorage BEFORE importing theme.ts so module-init runs against an
// unhydrated dynamic plugin theme with a valid boot cache (real cold-boot path).
const SEEDED_CACHE = JSON.stringify({
	scheme: "dark",
	uiTheme: "plugin",
	uiThemeId: "plugin:sakura-dark",
	accent: "theme",
	contrast: "strong",
	vars: {
		"--bg": "#1c1318",
		"--bg-raised": "#281b22",
		"--bg-inset": "#160f13",
		"--bg-overlay": "#2f2028",
		"--theme-sidebar-bg": "#181015",
		"--fg": "#f7e8ee",
		"--fg-muted": "#cbb5bf",
		"--accent": "#f085a6",
		"--accent-hover": "#f5a0ba",
		"--theme-home-glow": "rgba(240, 133, 166, 0.22)",
		"--border": "#4a323e",
	},
});

const {
	THEME_BOOT_CACHE_KEY,
	applySyncedThemePreference,
	reloadThemeStateFromStorageForTests,
	setNativeColorMode,
	setPluginThemes,
	setWallpapersEnabled,
	setWallpaperVeilMode,
} = await import("@musepi/client-core/src/lib/theme");

const { StartupSplash } = await import("@musepi/client-ui-layout/src/client/StartupSplash");
const { syncTrayThemeFromStorage } = await import("../src/tray-menu-main");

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

function clearRootInlineThemeVars(): void {
	const root = document.documentElement;
	const names: string[] = [];
	for (let i = 0; i < root.style.length; i++) {
		const name = root.style[i];
		if (name?.startsWith("--")) names.push(name);
	}
	for (const name of names) root.style.removeProperty(name);
	delete root.dataset.uiTheme;
	delete root.dataset.uiThemeId;
	delete root.dataset.contrast;
	delete root.dataset.accent;
}

afterEach(async () => {
	for (const root of roots) {
		await act(async () => {
			root.unmount();
		});
	}
	roots.clear();
	document.body.innerHTML = "";
	localStorage.clear();
	setNativeColorMode(null);
	clearRootInlineThemeVars();
	reloadThemeStateFromStorageForTests();
	localStorage.clear();
	clearRootInlineThemeVars();
});

describe("Wave 24B — Zero-flash boot theme cache", () => {
	it("preserves cached plugin theme tokens prior to setPluginThemes() hydration without reverting to default", () => {
		clearRootInlineThemeVars();
		localStorage.clear();
		localStorage.setItem("musepi.theme.preference.v1", "dark");
		localStorage.setItem("musepi.theme.ui-dark.v1", "plugin:sakura-dark");
		localStorage.setItem("musepi.theme.accent.v1", "theme");
		localStorage.setItem("musepi.theme.strong-contrast.v1", "1");
		localStorage.setItem(CACHE_KEY, SEEDED_CACHE);
		reloadThemeStateFromStorageForTests();

		expect(THEME_BOOT_CACHE_KEY).toBe(CACHE_KEY);
		expect(document.documentElement.dataset.uiTheme).toBe("plugin");
		expect(document.documentElement.dataset.uiThemeId).toBe("plugin:sakura-dark");
		expect(document.documentElement.style.getPropertyValue("--bg")).toBe("#1c1318");
		expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#f085a6");
		expect(document.documentElement.style.getPropertyValue("--theme-sidebar-bg")).toBe("#181015");
		expect(document.documentElement.style.getPropertyValue("--theme-home-glow")).toBe("rgba(240, 133, 166, 0.22)");
		expect(localStorage.getItem(CACHE_KEY)).toBe(SEEDED_CACHE);

		// Re-applying UI theme before hydration (e.g., veil toggle) must still preserve the cached plugin snapshot.
		setWallpaperVeilMode("subtle");
		expect(document.documentElement.dataset.uiTheme).toBe("plugin");
		expect(document.documentElement.dataset.uiThemeId).toBe("plugin:sakura-dark");
		expect(document.documentElement.style.getPropertyValue("--bg")).toBe("#1c1318");
		expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#f085a6");
		expect(localStorage.getItem(CACHE_KEY)).toBe(SEEDED_CACHE);
	});

	it("writes updated boot cache on hydrated plugin theme and clears cleanly when plugin vanishes", () => {
		setNativeColorMode("dark");
		localStorage.setItem("musepi.theme.preference.v1", "dark");
		reloadThemeStateFromStorageForTests();
		setPluginThemes([SAKURA_DARK]);
		applySyncedThemePreference({ darkThemeId: SAKURA_DARK.id, strongContrast: true });

		const savedRaw = localStorage.getItem(THEME_BOOT_CACHE_KEY);
		expect(typeof savedRaw).toBe("string");
		const saved = JSON.parse(savedRaw ?? "{}") as {
			scheme?: string;
			uiTheme?: string;
			uiThemeId?: string;
			accent?: string;
			contrast?: string;
			vars?: Record<string, string>;
		};
		expect(saved.scheme).toBe("dark");
		expect(saved.uiTheme).toBe("plugin");
		expect(saved.uiThemeId).toBe("plugin:sakura-dark");
		expect(saved.accent).toBe("theme");
		expect(saved.contrast).toBe("strong");
		expect(typeof saved.vars?.["--bg"]).toBe("string");
		expect(typeof saved.vars?.["--bg-raised"]).toBe("string");
		expect(typeof saved.vars?.["--fg"]).toBe("string");
		expect(typeof saved.vars?.["--theme-sidebar-bg"]).toBe("string");
		expect(typeof saved.vars?.["--theme-home-glow"]).toBe("string");
		expect(typeof saved.vars?.["--border"]).toBe("string");

		// After hydration, removing the plugin theme falls back to default and updates the cache.
		setPluginThemes([]);
		expect(document.documentElement.dataset.uiTheme).toBe("default");
		const fallback = JSON.parse(localStorage.getItem(THEME_BOOT_CACHE_KEY) ?? "{}") as {
			uiTheme?: string;
			uiThemeId?: string;
		};
		expect(fallback.uiTheme).toBe("default");
		expect(fallback.uiThemeId).toBeUndefined();
	});

	it("applies matching boot cache synchronously in apps/desktop/index.html pre-React script", () => {
		const htmlPath = resolve(import.meta.dir, "../index.html");
		const html = readFileSync(htmlPath, "utf8");
		const scriptMatch = /<script>(\(function\(\)\{[\s\S]*?\}\)\(\);)<\/script>/.exec(html);
		expect(Boolean(scriptMatch?.[1])).toBe(true);
		const scriptBody = scriptMatch![1]!;

		const runBoot = (store: Record<string, string>, sysDark: boolean) => {
			const attrs: Record<string, string> = {};
			const styles: Record<string, string> = {};
			const fakeDoc = {
				documentElement: {
					dataset: attrs,
					style: {
						colorScheme: "",
						setProperty(k: string, v: string) {
							styles[k] = v;
						},
					},
				},
			};
			const fakeStorage = {
				getItem(k: string) {
					return Object.hasOwn(store, k) ? store[k]! : null;
				},
			};
			const runner = new Function("document", "localStorage", "matchMedia", scriptBody);
			runner(fakeDoc, fakeStorage, () => ({ matches: sysDark }));
			return { attrs, styles, colorScheme: fakeDoc.documentElement.style.colorScheme };
		};

		const matched = runBoot(
			{
				"musepi.theme.preference.v1": "dark",
				[CACHE_KEY]: JSON.stringify({
					scheme: "dark",
					uiTheme: "plugin",
					uiThemeId: "plugin:sakura-dark",
					accent: "ocean",
					contrast: "strong",
					vars: { "--bg": "#1c1318", "--accent": "#f085a6" },
				}),
			},
			false,
		);
		expect(matched.attrs.theme).toBe("dark");
		expect(matched.attrs.uiTheme).toBe("plugin");
		expect(matched.attrs.uiThemeId).toBe("plugin:sakura-dark");
		expect(matched.attrs.accent).toBe("ocean");
		expect(matched.attrs.contrast).toBe("strong");
		expect(matched.styles["--bg"]).toBe("#1c1318");
		expect(matched.styles["--accent"]).toBe("#f085a6");

		// Mismatched scheme must NOT apply stale dark vars onto a light boot.
		const mismatched = runBoot(
			{
				"musepi.theme.preference.v1": "light",
				[CACHE_KEY]: JSON.stringify({
					scheme: "dark",
					uiTheme: "plugin",
					uiThemeId: "plugin:sakura-dark",
					accent: "ocean",
					contrast: "strong",
					vars: { "--bg": "#1c1318" },
				}),
			},
			true,
		);
		expect(mismatched.attrs.theme).toBe("light");
		expect(mismatched.attrs.uiTheme).toBeUndefined();
		expect(mismatched.styles["--bg"]).toBeUndefined();
	});
});

describe("Wave 24B — Unified theme-aware StartupSplash", () => {
	it("mounts ThemeWallpaperLayer surface='home' behind .gui-splash-inner and respects wallpapersEnabled", async () => {
		setNativeColorMode("dark");
		localStorage.setItem("musepi.theme.preference.v1", "dark");
		reloadThemeStateFromStorageForTests();
		setPluginThemes([SAKURA_DARK]);
		applySyncedThemePreference({ darkThemeId: SAKURA_DARK.id, wallpapersEnabled: true });

		const host = await mountReact(<StartupSplash phase="connect" />);
		const splash = host.querySelector(".gui-splash");
		const wallpaper = host.querySelector('.gui-theme-wallpaper[data-wallpaper-surface="home"]');
		const inner = host.querySelector(".gui-splash-inner");
		const img = host.querySelector(".gui-theme-wallpaper-img--home");

		expect(splash instanceof HTMLElement).toBe(true);
		expect(wallpaper instanceof HTMLElement).toBe(true);
		expect(inner instanceof HTMLElement).toBe(true);
		expect(img instanceof HTMLImageElement).toBe(true);
		expect((splash as HTMLElement).style.isolation).toBe("isolate");
		expect((inner as HTMLElement).style.zIndex).toBe("2");

		// Disabling wallpapers removes the wallpaper image while keeping the layer mount.
		await act(async () => {
			setWallpapersEnabled(false);
		});
		expect(host.querySelector(".gui-theme-wallpaper-img--home") instanceof HTMLImageElement).toBe(false);
	});
});

describe("Wave 24B — Themed frosted tray menu", () => {
	it("syncTrayThemeFromStorage applies cached theme vars and clears them on switch or scheme mismatch", () => {
		const root = document.documentElement;
		clearRootInlineThemeVars();

		localStorage.setItem("musepi.theme.preference.v1", "dark");
		localStorage.setItem(CACHE_KEY, SEEDED_CACHE);
		localStorage.setItem("musepi.theme.accent.v1", "jade");
		syncTrayThemeFromStorage(root, localStorage);

		expect(root.dataset.theme).toBe("dark");
		expect(root.dataset.uiTheme).toBe("plugin");
		expect(root.dataset.uiThemeId).toBe("plugin:sakura-dark");
		expect(root.dataset.accent).toBe("jade");
		expect(root.dataset.contrast).toBe("strong");
		expect(root.style.getPropertyValue("--bg")).toBe("#1c1318");
		expect(root.style.getPropertyValue("--accent")).toBe("#f085a6");

		// Scheme mismatch falls back cleanly to stored built-in UI theme and wipes stale plugin vars.
		localStorage.setItem("musepi.theme.preference.v1", "light");
		localStorage.setItem("musepi.theme.ui-light.v1", "warm");
		localStorage.removeItem("musepi.theme.strong-contrast.v1");
		syncTrayThemeFromStorage(root, localStorage);

		expect(root.dataset.theme).toBe("light");
		expect(root.dataset.uiTheme).toBe("warm");
		expect(root.dataset.uiThemeId).toBeUndefined();
		expect(root.dataset.contrast).toBeUndefined();
		expect(root.style.getPropertyValue("--bg")).toBe("");
		expect(root.style.getPropertyValue("--accent")).toBe("");
	});
});

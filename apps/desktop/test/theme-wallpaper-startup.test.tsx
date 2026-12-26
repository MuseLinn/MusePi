import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	getLocaleSnapshot,
	setLocale,
	setPluginThemes,
	setWallpapersEnabled,
	ThemeWallpaperLayer,
	useUiThemePreferences,
} from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import { type SessionTabRow, SessionTabsStrip } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	readStartupMode,
	STARTUP_MODE_CHANGED_EVENT,
	STARTUP_MODE_KEY,
	shouldAutoRestoreOnBoot,
	writeStartupMode,
} from "../src/app";
import { ACTIVE_SESSION_KEY } from "../src/lib/boot-restore";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

function memoryStorage(initial: Record<string, string> = {}): Storage {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, String(value)),
		removeItem: (key: string) => void data.delete(key),
		clear: () => data.clear(),
		key: (index: number) => [...data.keys()][index] ?? null,
		get length() {
			return data.size;
		},
	} as Storage;
}

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

beforeEach(() => {
	setLocale("en-US");
	setWallpapersEnabled(true);
});

afterEach(async () => {
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	setPluginThemes([], []);
	setNativeColorMode(null);
	localStorage.clear();
});

afterAll(() => {
	setLocale(previousLocale);
});

describe("Wave 11A — Cold-boot Empty Home default & startup-mode preference", () => {
	it("defaults to empty Home on cold boot even when a prior active session is persisted", () => {
		const storage = memoryStorage({ [ACTIVE_SESSION_KEY]: "sess-heavy-123" });
		expect(readStartupMode(storage)).toBe("home");
		expect(shouldAutoRestoreOnBoot(storage)).toBe(false);
	});

	it("restores the last active session when the user opts into startup-mode=restore", () => {
		const storage = memoryStorage({ [ACTIVE_SESSION_KEY]: "sess-heavy-123" });
		let eventMode: string | null = null;
		const onEvent = (ev: Event) => {
			eventMode = (ev as CustomEvent<string>).detail;
		};
		window.addEventListener(STARTUP_MODE_CHANGED_EVENT, onEvent);
		try {
			writeStartupMode("restore", storage);
			expect(storage.getItem(STARTUP_MODE_KEY)).toBe("restore");
			expect(readStartupMode(storage)).toBe("restore");
			expect(eventMode).toBe("restore");
			expect(shouldAutoRestoreOnBoot(storage)).toBe(true);
		} finally {
			window.removeEventListener(STARTUP_MODE_CHANGED_EVENT, onEvent);
		}
	});

	it("never auto-restores in mini windows or when an explicit session deep-link is supplied", () => {
		const storage = memoryStorage({
			[ACTIVE_SESSION_KEY]: "sess-heavy-123",
			[STARTUP_MODE_KEY]: "restore",
		});
		expect(shouldAutoRestoreOnBoot(storage, { isMini: true })).toBe(false);
		expect(shouldAutoRestoreOnBoot(storage, { hasDeepLinkSession: true })).toBe(false);
		expect(shouldAutoRestoreOnBoot(memoryStorage({ [STARTUP_MODE_KEY]: "restore" }))).toBe(false);
	});
});

describe("Wave 11A — Window-responsive ThemeWallpaperLayer & CSS contracts", () => {
	it("renders responsive chat wallpaper opacity via CSS variable and chatColumn layer", async () => {
		setNativeColorMode("dark");
		setPluginThemes([
			{
				id: "user:sample-dark",
				rawId: "sample-dark",
				label: "Sample Theme",
				mode: "dark",
				source: "user",
				pluginId: "sample",
				pluginName: "Sample",
				seeds: { background: "#1e2236", foreground: "#f4ead8", primary: "#f49ab5" },
				swatches: { bg: "#1e2236", card: "#262b42", fg: "#f4ead8", accent: "#f49ab5" },
				wallpapers: {
					home: {
						dataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
						rendering: "auto",
						opacity: 1,
						kind: "svg",
					},
					chat: {
						dataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
						rendering: "auto",
						opacity: 0.9,
						kind: "svg",
					},
					chatColumn: {
						dataUrl: "data:image/svg+xml;base64,PHN2Zy8+",
						rendering: "auto",
						opacity: 1,
						kind: "svg",
					},
				},
			},
		]);

		let resetTheme: (() => void) | null = null;
		function ChatWallpaperHarness() {
			const { setDarkTheme } = useUiThemePreferences();
			const setDarkRef = { current: setDarkTheme };
			useEffect(() => {
				setDarkRef.current("user:sample-dark");
				resetTheme = () => setDarkRef.current("default");
			}, []);
			return <ThemeWallpaperLayer surface="chat" />;
		}

		const host = await mount(<ChatWallpaperHarness />);
		try {
			const root = host.querySelector<HTMLElement>(".gui-theme-wallpaper--chat");
			const chatImg = host.querySelector<HTMLImageElement>(".gui-theme-wallpaper-img--chat");
			const col = host.querySelector<HTMLElement>(".gui-theme-wallpaper-column");
			const veil = host.querySelector<HTMLElement>(".gui-theme-wallpaper-veil");

			expect(root !== null).toBe(true);
			expect(root?.getAttribute("data-wallpaper-surface")).toBe("chat");
			expect(chatImg !== null).toBe(true);
			expect(chatImg?.style.getPropertyValue("--gui-wallpaper-opacity")).toBe("0.9");
			expect(col !== null).toBe(true);
			expect(veil !== null).toBe(true);
		} finally {
			await act(async () => resetTheme?.());
		}
	});

	it("pins Home bottom fade (82%->98%), chatWidth sync, container queries, and secondary split wallpaper in CSS/app", () => {
		const css = fs.readFileSync(path.join(import.meta.dir, "..", "src", "styles", "gui-chat.css"), "utf8");
		expect(css).toContain("rgba(0, 0, 0, 1) 82%");
		expect(css).toContain("rgba(0, 0, 0, 0) 98%");
		expect(css).toContain("container-type: inline-size;");
		expect(css).toContain("container-name: gui-wallpaper-chat;");
		expect(css).toContain("@container gui-wallpaper-chat (max-width: 860px)");
		expect(css).toContain("calc(820px + 5rem)");
		expect(css).toContain(':root[data-chat-width="full"] .gui-theme-wallpaper-column');
		expect(css).toContain(".gui-side-session-stage");

		const appSource = fs.readFileSync(path.join(import.meta.dir, "..", "src", "app.tsx"), "utf8");
		expect(appSource).toContain('className="gui-side-session-stage"');
		expect(appSource).toContain('<ThemeWallpaperLayer surface="chat" />');
	});
});

describe("Wave 11A — Single-session clean breadcrumb header vs multi-tab strip", () => {
	const noopActions = {
		onSelect: () => {},
		onKeepOpen: () => {},
		onRename: () => {},
		onCopyId: () => {},
		onExport: () => {},
		onOpenMiniChat: () => {},
		onMoveToWorktree: () => {},
		onArchive: () => {},
		onDelete: () => {},
		onCloseOthers: () => {},
		onClose: () => {},
		onReorder: () => {},
	};

	it("renders a sleek Project / Session Title breadcrumb when only 1 active session is open", async () => {
		const tabs: SessionTabRow[] = [
			{
				id: "s-1",
				label: "Fix theme wallpaper mask",
				working: false,
				unread: false,
				cwd: "D:\\Projects\\Agents\\MusePi",
			},
		];
		const host = await mount(<SessionTabsStrip {...noopActions} tabs={tabs} activeId="s-1" previewTabId={null} />);

		const strip = host.querySelector<HTMLElement>(".gui-session-tabs");
		expect(strip?.getAttribute("data-tabs-mode")).toBe("breadcrumb");
		expect(strip?.classList.contains("gui-session-tabs--single")).toBe(true);

		const projectEl = host.querySelector<HTMLElement>(".gui-session-breadcrumb-project");
		const sepEl = host.querySelector<HTMLElement>(".gui-session-breadcrumb-sep");
		const titleEl = host.querySelector<HTMLElement>(".gui-session-breadcrumb-title");
		expect(projectEl?.textContent).toBe("MusePi");
		expect(sepEl?.textContent).toBe("/");
		expect(titleEl?.textContent).toBe("Fix theme wallpaper mask");
	});

	it("upgrades cleanly to the full multi-tab strip when 2 or more sessions are open", async () => {
		const tabs: SessionTabRow[] = [
			{ id: "s-1", label: "Alpha", working: false, unread: false, cwd: "/repo/MusePi" },
			{ id: "s-2", label: "Beta", working: false, unread: false, cwd: "/repo/MusePi" },
		];
		const host = await mount(<SessionTabsStrip {...noopActions} tabs={tabs} activeId="s-1" previewTabId={null} />);

		const strip = host.querySelector<HTMLElement>(".gui-session-tabs");
		expect(strip?.getAttribute("data-tabs-mode")).toBe("strip");
		expect(strip?.classList.contains("gui-session-tabs--single")).toBe(false);
		expect(host.querySelector(".gui-session-breadcrumb-project") === null).toBe(true);
		expect(host.querySelectorAll(".gui-session-tab")).toHaveLength(2);
	});
});

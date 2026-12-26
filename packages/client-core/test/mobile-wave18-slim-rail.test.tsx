import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LocalRuntimePanel } from "../src/components/shell/LocalRuntimePanel";
import { MobileTabBar } from "../src/components/shell/MobileTabBar";
import { setLocale } from "../src/i18n/index.js";
import type { LocalRuntimeFetch } from "../src/lib/local-runtime";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SRC = path.resolve(import.meta.dir, "../src");
const MOBILE_CSS = fs.readFileSync(path.join(SRC, "styles/mobile.css"), "utf8");
const MOBILE_SPLIT_CSS = fs.readFileSync(path.join(SRC, "styles/mobile-split.css"), "utf8");

function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function ruleBody(css: string, selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const matches = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))];
	return matches.length === 0 ? "" : (matches[matches.length - 1]![1] ?? "");
}

let mountedRoot: Root | null = null;
const originalFetch = globalThis.fetch;

afterAll(() => {
	globalThis.fetch = originalFetch;
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	vi.restoreAllMocks();
	globalThis.fetch = originalFetch;
	localStorage.clear();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("sh-side-rail", "gui-motion-off");
	setLocale("en-US");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

async function mountNode(element: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(element);
	});
	return host;
}

describe("Wave-18 Stream 18A: Slim 60px full-height flush left rail CSS contract", () => {
	const mobileClean = stripComments(MOBILE_CSS);
	const splitClean = stripComments(MOBILE_SPLIT_CSS);

	it("docks .sh-side-rail .sh-tabbar flush left at 60px full height with 1px hairline and zero floating shadow", () => {
		expect(mobileClean).toContain("--sh-rail-w: 60px");
		expect(splitClean).toContain("--sh-rail-w: 60px");

		const rail = ruleBody(mobileClean, ".sh-side-rail .sh-tabbar");
		expect(rail).toContain("position: fixed");
		expect(rail).toContain("left: 0");
		expect(rail).toContain("top: 0");
		expect(rail).toContain("bottom: 0");
		expect(rail).toContain("width: calc(var(--sh-rail-w, 60px) + var(--safe-left, 0px))");
		expect(rail).toContain("border-radius: 0");
		expect(rail).toContain("border-right: 1px solid var(--border)");
		expect(rail).toContain("box-shadow: none");
		expect(rail).toContain("padding: calc(10px + var(--safe-top, 0px)) 6px calc(12px + var(--safe-bottom, 0px))");

		// Liquid-glass floating drop-shadow and 4-sided bevel are suppressed on the docked rail.
		expect(ruleBody(mobileClean, ".sh-side-rail .sh-tabbar.gui-liquid-glass")).toContain("box-shadow: none");
		expect(ruleBody(mobileClean, ".sh-side-rail .sh-tabbar.gui-liquid-glass::after")).toContain("box-shadow: none");
	});

	it("sizes rail items to 48×48 with 10px labels, squircle indicator, bottom-pinned Settings, and hover/:focus-visible only", () => {
		const item = ruleBody(mobileClean, ".sh-side-rail .sh-tabbar-item");
		expect(item).toContain("width: 48px");
		expect(item).toContain("height: 48px");
		expect(item).toContain("border-radius: var(--radius-xl)");

		const label = ruleBody(mobileClean, ".sh-side-rail .sh-tabbar-item > span:last-child");
		expect(label).toContain("font-size: 10px");

		const indicator = ruleBody(mobileClean, ".sh-side-rail .sh-tabbar-indicator");
		expect(indicator).toContain("border-radius: var(--radius-xl)");
		expect(indicator).toContain("color-mix(in oklab, var(--color-accent) 16%");

		expect(mobileClean).toContain(".sh-side-rail .sh-tabbar-item:hover:not(:disabled)");
		expect(mobileClean).toContain(".sh-side-rail .sh-tabbar-item:focus-visible");
		expect(mobileClean).not.toContain(".sh-side-rail .sh-tabbar-item:focus-within");
		expect(mobileClean).toContain(".sh-side-rail .sh-tabbar-item--pinned-bottom");
		expect(mobileClean).toContain("margin-top: auto");
	});

	it("reserves exact --sh-rail-w (60px) across .sh-app, split sidebar, MobileSettings, and Connect with zero overlap on 940×820", () => {
		expect(mobileClean).toMatch(
			/\.sh-side-rail \.sh-app,\s*\.sh-side-rail \.sh-tab-page\s*\{[^}]*padding-left:\s*calc\(var\(--sh-rail-w,\s*60px\)\s*\+\s*var\(--safe-left,\s*0px\)\)/,
		);
		expect(ruleBody(mobileClean, ".sh-side-rail .sh-connect")).toContain(
			"padding-left: calc(var(--sh-rail-w, 60px) + var(--safe-left, 0px) + 16px)",
		);
		expect(ruleBody(splitClean, ".sh-side-rail .sh-app.sh-app--split")).toContain(
			"padding-left: calc(var(--sh-rail-w, 60px) + var(--safe-left, 0px))",
		);
		// Foldable 940×820 budget: 60 (rail) + 280 (sidebar) + 600 (detail) = 940px.
		expect(splitClean).toContain(".sh-side-rail .sh-app.sh-app--split .ms-sidebar");
		expect(splitClean).toContain("width: 280px");
		expect(splitClean).toContain('.sh-side-rail .sh-tab-page .sh-mobile-settings[data-layout="split"]');
	});
});

describe("Wave-18 Stream 18A: MobileTabBar slim-rail runtime behavior", () => {
	it("switches data-rail-mode reactively and tracks 48×48 flush-rail slots on a 940×820 screen", async () => {
		const host = await mountNode(
			createElement(MobileTabBar, {
				active: "connect",
				chatAvailable: true,
				onChange: () => {},
			}),
		);

		const nav = host.querySelector<HTMLElement>("nav.sh-tabbar");
		expect(nav !== null).toBe(true);
		expect(nav?.getAttribute("data-rail-mode")).toBe("bottom-pill");

		// MorphIcon size is 20px on every tab item.
		const svgs = [...host.querySelectorAll<SVGElement>(".sh-tabbar-icon svg")];
		expect(svgs.length).toBe(3);
		for (const svg of svgs) {
			expect(svg.getAttribute("width")).toBe("20");
			expect(svg.getAttribute("height")).toBe("20");
		}

		// Activate wide-screen slim rail (≥840px).
		await act(async () => {
			document.documentElement.classList.add("sh-side-rail");
			await Bun.sleep(10);
		});
		expect(nav?.getAttribute("data-rail-mode")).toBe("slim-rail");

		const connectBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="connect"]');
		const settingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
		const indicator = host.querySelector<HTMLElement>(".sh-tabbar-indicator");
		expect(connectBtn !== null).toBe(true);
		expect(settingsBtn !== null).toBe(true);
		expect(indicator !== null).toBe(true);
		expect(settingsBtn?.getAttribute("data-rail-pinned")).toBe("bottom");
		expect(settingsBtn?.classList.contains("sh-tabbar-item--pinned-bottom")).toBe(true);

		// Simulate 60px flush left rail on a 940×820 foldable: rail [0..60], 48×48 slots centered at x=6.
		if (nav && connectBtn && settingsBtn) {
			vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 60, 820));
			vi.spyOn(connectBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(6, 10, 48, 48));
			vi.spyOn(settingsBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(6, 760, 48, 48));
		}

		await act(async () => {
			mountedRoot?.render(
				createElement(MobileTabBar, {
					active: "settings",
					chatAvailable: true,
					onChange: () => {},
				}),
			);
			await Bun.sleep(10);
		});

		expect(indicator?.style.width).toBe("48px");
		expect(indicator?.style.height).toBe("48px");
		expect(indicator?.style.transform).toBe("translate(6px, 760px)");

		// Portrait return keeps bottom pill mode intact.
		await act(async () => {
			document.documentElement.classList.remove("sh-side-rail");
			await Bun.sleep(10);
		});
		expect(nav?.getAttribute("data-rail-mode")).toBe("bottom-pill");
	});

	it("continues to suppress web MobileTabBar on HarmonyOS native shell", async () => {
		(window as unknown as { harmonyNative?: Record<string, unknown> }).harmonyNative = {
			getSystemBars: () => "{}",
		};
		const host = await mountNode(
			createElement(MobileTabBar, {
				active: "connect",
				chatAvailable: true,
				onChange: () => {},
			}),
		);
		expect(host.querySelectorAll("nav.sh-tabbar").length).toBe(0);
	});
});

describe("Wave-18 Stream 18A: Android Local Linux Runtime edition labeling & runtime facts", () => {
	const offlineFetch: LocalRuntimeFetch = async () => {
		throw new TypeError("ECONNREFUSED");
	};

	it("displays zh-CN Android edition badge, Alpine spec, Termux fallback, desktop/HarmonyOS distinction, and runtime facts", async () => {
		setLocale("zh-CN");
		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				ports: [3113],
				fetchImpl: offlineFetch,
				autoProbeMirrors: false,
			}),
		);

		const editionBadge = host.querySelector('[data-runtime-edition="android-mobile"]');
		const specPill = host.querySelector('[data-runtime-spec="alpine"]');
		const termuxPill = host.querySelector('[data-runtime-fallback="termux"]');
		const distinction = host.querySelector('[data-runtime-distinction="true"]');
		const installPathFact = host.querySelector('[data-runtime-fact="install-path"]');
		const sizeFact = host.querySelector('[data-runtime-fact="bundle-size"]');
		const shaFact = host.querySelector('[data-runtime-fact="sha256"]');
		const loopbackFact = host.querySelector('[data-runtime-fact="loopback"]');

		expect(editionBadge !== null).toBe(true);
		expect(specPill !== null).toBe(true);
		expect(termuxPill !== null).toBe(true);
		expect(distinction !== null).toBe(true);
		expect(installPathFact !== null).toBe(true);
		expect(sizeFact !== null).toBe(true);
		expect(shaFact !== null).toBe(true);
		expect(loopbackFact !== null).toBe(true);

		expect(editionBadge?.textContent ?? "").toContain("Android 移动版 · 内置轻量 Linux 容器");
		expect(specPill?.textContent ?? "").toContain("Ubuntu 24.04.5 LTS · arm64/x86_64 · 应用沙箱");
		expect(termuxPill?.textContent ?? "").toContain("Termux 终端兼容兜底");
		expect(distinction?.textContent ?? "").toContain("桌面端");
		expect(distinction?.textContent ?? "").toContain("HarmonyOS PC 融合开发引擎");
		expect(installPathFact?.textContent ?? "").toContain("/data/user/0/com.musepi.mobile/files/linux-runtime/");
		expect(sizeFact?.textContent ?? "").toContain("85.0 MB");
		expect(shaFact?.textContent ?? "").toContain("SHA-256");
		expect(loopbackFact?.textContent ?? "").toContain("127.0.0.1:3113");
	});

	it("displays en-US edition labels and reflects native Android runtimeDir, downloaded size, verified SHA-256, and loopback port", async () => {
		setLocale("en-US");
		const sampleDigest = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				LocalRuntime: {
					getEnvironment: async () => ({
						apiLevel: 35,
						avfSupported: true,
						installed: true,
						installedBytes: 89_128_960,
						runtimeDir: "/data/user/0/com.musepi.mobile/files/linux-runtime",
						version: "0.9.0",
						mirrorId: "tuna",
						fileName: "musepi-alpine-aarch64-v0.9.0.tar.gz",
						sha256: sampleDigest,
						downloading: false,
					}),
				},
			},
		};

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				ports: [3113],
				fetchImpl: offlineFetch,
				autoProbeMirrors: false,
			}),
		);
		await act(async () => {
			await Bun.sleep(20);
		});

		expect(host.querySelector('[data-runtime-edition="android-mobile"]')?.textContent ?? "").toContain(
			"Android Mobile · Built-in Lightweight Linux Container",
		);
		expect(host.querySelector('[data-runtime-spec="alpine"]')?.textContent ?? "").toContain(
			"Ubuntu 24.04.5 LTS · arm64/x86_64 · App Sandbox",
		);
		expect(host.querySelector('[data-runtime-fallback="termux"]')?.textContent ?? "").toContain(
			"Termux terminal fallback",
		);
		expect(host.querySelector('[data-runtime-distinction="true"]')?.textContent ?? "").toContain(
			"HarmonyOS PC Fusion Dev Engine",
		);
		expect(host.querySelector('[data-runtime-fact="install-path"]')?.textContent ?? "").toContain(
			"/data/user/0/com.musepi.mobile/files/linux-runtime",
		);
		expect(host.querySelector('[data-runtime-fact="bundle-size"]')?.textContent ?? "").toContain(
			"Linux rootfs downloaded & SHA-256 verified · 85.0 MB",
		);
		expect(host.querySelector('[data-runtime-fact="sha256"]')?.textContent ?? "").toContain(
			"Verified · a1b2c3d4…bcdef0",
		);
		expect(host.querySelector('[data-runtime-fact="loopback"]')?.textContent ?? "").toContain("127.0.0.1:3113");
	});

	it("also surfaces Android edition labeling in compact mode (ConnectScreen inline guide)", async () => {
		setLocale("zh-CN");
		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				compact: true,
				bare: true,
				autoProbe: false,
				autoProbeMirrors: false,
			}),
		);
		expect(host.querySelectorAll('[data-runtime-edition="android-mobile"]').length).toBe(1);
		expect(host.textContent ?? "").toContain("Android 移动版 · 内置轻量 Linux 容器");
		expect(host.textContent ?? "").toContain("Termux 终端兼容兜底");
	});
});

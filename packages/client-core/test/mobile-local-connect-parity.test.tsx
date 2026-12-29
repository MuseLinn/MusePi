import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConnectScreen } from "../src/components/shell/ConnectScreen";
import { MOBILE_ONBOARDING_DONE_KEY } from "../src/components/shell/MobileOnboarding";
import { setLocale } from "../src/i18n/index.js";
import { HostClient } from "../src/lib/host-client";
import { type LocalRuntimeFetch, readSavedLocalRuntimePort } from "../src/lib/local-runtime";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { App } = await import("../src/app");

let mountedRoot: Root | null = null;
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

afterAll(() => {
	globalThis.fetch = originalFetch;
	globalThis.WebSocket = originalWebSocket;
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	globalThis.fetch = originalFetch;
	globalThis.WebSocket = originalWebSocket;
	localStorage.clear();
	document.body.innerHTML = "";
	history.replaceState(null, "", "/");
	setLocale("en-US");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
	Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 844 });
	vi.restoreAllMocks();
});

async function mountNode(element: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(element);
		await Bun.sleep(10);
	});
	return host;
}

function installFakeWebSocket(capturedUrls: string[]): void {
	class FakeWebSocket {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		static readonly CLOSING = 2;
		static readonly CLOSED = 3;
		readonly url: string;
		readyState = 1;
		onopen: (() => void) | null = null;
		onmessage: ((ev: MessageEvent) => void) | null = null;
		onclose: ((ev: CloseEvent) => void) | null = null;
		onerror: (() => void) | null = null;

		constructor(url: string | URL) {
			this.url = String(url);
			capturedUrls.push(this.url);
		}

		send(_data: string): void {}

		close(): void {
			this.readyState = 3;
		}
	}

	globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
}

describe("ConnectScreen Local Linux Runtime integration", () => {
	it("probes 127.0.0.1, renders the atmospheric emblem + live status, and connects in 1 tap", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const connected: Array<{ link: string; name: string }> = [];
		const fakeFetch: LocalRuntimeFetch = async (input: string | URL | Request): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "http://127.0.0.1:3113/health") {
				return new Response(JSON.stringify({ ok: true, service: "musepi-local" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			throw new TypeError("ECONNREFUSED");
		};

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: (link, name) => connected.push({ link, name }),
				localRuntimePorts: [3113],
				localRuntimeFetch: fakeFetch,
			}),
		);

		expect(host.querySelectorAll(".sh-connect-atmosphere").length).toBe(1);
		expect(host.querySelectorAll('.sh-connect-emblem [data-brand-mark="orb"]').length).toBe(1);
		// Zero-rAF ConnectScreen: no background DotMatrixMark canvas is mounted.
		expect(host.querySelectorAll("canvas").length).toBe(0);
		expect(host.querySelector(".sh-connect-local")?.getAttribute("data-local-status")).toBe("running");
		expect(host.textContent ?? "").toContain("Running · 127.0.0.1:3113");

		const connectBtn = host.querySelector<HTMLButtonElement>("[data-local-connect]");
		expect(connectBtn === null).toBe(false);
		expect(connectBtn?.textContent ?? "").toContain("Connect Local");

		await act(async () => {
			connectBtn?.click();
		});
		expect(connected).toEqual([{ link: "http://127.0.0.1:3113", name: "Local Linux Runtime" }]);
	});

	it("shows Connected badge when currentLink already targets the detected loopback port", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const fakeFetch: LocalRuntimeFetch = async (): Promise<Response> =>
			new Response(JSON.stringify({ ok: true }), { status: 200 });

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				currentLink: "ws://127.0.0.1:3113/ws",
				error: null,
				destination: true,
				onConnect: () => {},
				localRuntimePorts: [3113],
				localRuntimeFetch: fakeFetch,
			}),
		);

		const connectBtn = host.querySelector<HTMLButtonElement>("[data-local-connect]");
		expect(connectBtn === null).toBe(false);
		expect(connectBtn?.textContent ?? "").toContain("Connected");
	});

	it("shows offline status and expands the inline LocalRuntimePanel setup guide on demand", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const fakeFetch: LocalRuntimeFetch = async (): Promise<Response> => {
			throw new TypeError("ECONNREFUSED");
		};

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: () => {},
				localRuntimePorts: [3113],
				localRuntimeFetch: fakeFetch,
			}),
		);

		expect(host.querySelector(".sh-connect-local")?.getAttribute("data-local-status")).toBe("unreachable");
		expect(host.textContent ?? "").toContain("Not running · View setup guide");
		expect(host.querySelectorAll("[data-local-guide-panel]").length).toBe(0);

		const toggleBtn = host.querySelector<HTMLButtonElement>("[data-local-guide-toggle]");
		expect(toggleBtn === null).toBe(false);

		await act(async () => {
			toggleBtn?.click();
		});

		expect(host.querySelectorAll("[data-local-guide-panel]").length).toBe(1);
		expect(host.querySelectorAll(".lr-panel--compact").length).toBe(1);
		expect(host.textContent ?? "").toContain("Quick bootstrap command");
		expect(host.textContent ?? "").toContain("~/.local/bin/musepi serve --port 3113 --host 127.0.0.1 --remote-token");
		expect(toggleBtn?.textContent ?? "").toContain("Hide guide");

		await act(async () => {
			toggleBtn?.click();
		});
		expect(host.querySelectorAll("[data-local-guide-panel]").length).toBe(0);
	});

	it("renders zh-CN local Linux labels cleanly when locale is zh-CN", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		setLocale("zh-CN");
		const fakeFetch: LocalRuntimeFetch = async (): Promise<Response> =>
			new Response(JSON.stringify({ ok: true }), { status: 200 });

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "华为平板",
				error: null,
				onConnect: () => {},
				localRuntimePorts: [3113],
				localRuntimeFetch: fakeFetch,
			}),
		);

		expect(host.textContent ?? "").toContain("本机 Linux 运行环境");
		expect(host.textContent ?? "").toContain("运行中 · 127.0.0.1:3113");
		expect(host.textContent ?? "").toContain("一键连接");
	});

	it("renders the refactored Remote Connect deck (Scan QR hero + 2 balanced glass tiles) with tap haptics and fluid panel switching", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const hapticKinds: string[] = [];
		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: string }) => void } } };
			}
		).Capacitor = {
			Plugins: { MuseHaptics: { trigger: ({ kind }) => hapticKinds.push(kind) } },
		};

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		const deck = host.querySelector('[data-connect-deck="true"]');
		expect(deck === null).toBe(false);
		expect(deck?.getAttribute("data-open-method")).toBe("none");

		const tiles = host.querySelectorAll('[data-connect-tiles="true"] .sh-connect-tile');
		expect(tiles.length).toBe(2);

		const pairBtn = host.querySelector<HTMLButtonElement>('[data-connect-method="pair"]');
		const linkBtn = host.querySelector<HTMLButtonElement>('[data-connect-method="link"]');
		expect(pairBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(linkBtn?.getAttribute("aria-expanded")).toBe("false");

		// Open Pair Code panel -> tap haptic + expanded panel below the 2-column tiles.
		await act(async () => {
			pairBtn?.click();
			await Bun.sleep(160);
		});
		expect(deck?.getAttribute("data-open-method")).toBe("pair");
		expect(pairBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(host.querySelector('[data-panel-method="pair"]')?.getAttribute("data-panel-open")).toBe("true");
		expect(host.querySelector('[data-panel-method="link"]')?.getAttribute("data-panel-open")).toBe(null);

		// Switch directly to Remote Access Link -> tap haptic + smooth panel swap.
		await act(async () => {
			linkBtn?.click();
			await Bun.sleep(160);
		});
		expect(deck?.getAttribute("data-open-method")).toBe("link");
		expect(pairBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(linkBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(host.querySelector('[data-panel-method="link"]')?.getAttribute("data-panel-open")).toBe("true");

		// Tapping active Remote Link tile collapses the panel cleanly.
		await act(async () => {
			linkBtn?.click();
		});
		expect(deck?.getAttribute("data-open-method")).toBe("none");
		expect(linkBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(hapticKinds).toEqual(["tap", "tap", "tap"]);
	});
});

describe("App end-to-end one-click Local Linux connect wiring", () => {
	it("connects HostClient cleanly with /__daemon.json wsPath + token when tapping Connect Local on ConnectScreen", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		window.Capacitor = { isNativePlatform: () => true };
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
		Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 844 });

		const openedSockets: string[] = [];
		installFakeWebSocket(openedSockets);
		const connectSpy = vi.spyOn(HostClient.prototype, "connect");

		globalThis.fetch = Object.assign(
			async (input: string | URL | Request): Promise<Response> => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				if (url === "http://127.0.0.1:3113/health") {
					return new Response(JSON.stringify({ ok: true, service: "musepi-local" }), { status: 200 });
				}
				if (url === "http://127.0.0.1:3113/__daemon.json") {
					return new Response(JSON.stringify({ wsPath: "/ws", token: "local-secret-tok" }), { status: 200 });
				}
				throw new TypeError("offline");
			},
			{ preconnect: originalFetch.preconnect },
		);

		const host = await mountNode(createElement(App));

		// Happy-dom starts at about:blank so auto-probe is skipped; click refresh to run the real probe.
		const refreshBtn = host.querySelector<HTMLButtonElement>(".sh-connect-local-refresh");
		expect(refreshBtn === null).toBe(false);
		await act(async () => {
			refreshBtn?.click();
			await Bun.sleep(20);
		});

		const connectBtn = host.querySelector<HTMLButtonElement>("[data-local-connect]");
		expect(connectBtn === null).toBe(false);
		await act(async () => {
			connectBtn?.click();
			await Bun.sleep(25);
		});

		expect(connectSpy).toHaveBeenCalledTimes(1);
		expect(openedSockets).toEqual(["ws://127.0.0.1:3113/ws?token=local-secret-tok"]);
		expect(readSavedLocalRuntimePort()).toBe(3113);
		// Transitioned off ConnectScreen into the live HostClient session surface.
		expect(host.querySelectorAll(".sh-app--host").length).toBe(1);
		expect(host.querySelectorAll(".sh-connect").length).toBe(0);
	});

	it("wires MobileSettings Code Workbench LocalRuntimePanel onConnect end-to-end when disconnected", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		window.Capacitor = { isNativePlatform: () => true };
		// Wide foldable viewport so MobileSettings opens in 2-column split with LocalRuntimePanel immediately visible.
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 900 });
		Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 760 });

		const openedSockets: string[] = [];
		installFakeWebSocket(openedSockets);
		const connectSpy = vi.spyOn(HostClient.prototype, "connect");

		globalThis.fetch = Object.assign(
			async (input: string | URL | Request): Promise<Response> => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				if (url === "http://127.0.0.1:8301/health") {
					return new Response(JSON.stringify({ ok: true }), { status: 200 });
				}
				if (url === "http://127.0.0.1:8301/__daemon.json") {
					return new Response("not found", { status: 404 });
				}
				throw new TypeError("ECONNREFUSED");
			},
			{ preconnect: originalFetch.preconnect },
		);

		const host = await mountNode(createElement(App));

		// Switch to Settings tab via the mobile tab bar.
		const settingsTab = [...host.querySelectorAll<HTMLButtonElement>(".sh-tabbar-item")].find(btn =>
			btn.textContent?.includes("Settings"),
		);
		expect(settingsTab === undefined).toBe(false);
		await act(async () => {
			settingsTab?.click();
			await Bun.sleep(20);
		});

		// Wait for lazy MobileSettings + LocalRuntimePanel to hydrate.
		for (let i = 0; i < 25 && host.querySelectorAll(".lr-panel").length === 0; i++) {
			await act(async () => {
				await Bun.sleep(15);
			});
		}
		expect(host.querySelectorAll(".lr-panel").length).toBe(1);

		// Trigger loopback probe inside LocalRuntimePanel.
		const refreshBtn = host.querySelector<HTMLButtonElement>(".lr-refresh-btn");
		expect(refreshBtn === null).toBe(false);
		await act(async () => {
			refreshBtn?.click();
			await Bun.sleep(25);
		});

		const connectBtn = host.querySelector<HTMLButtonElement>(".lr-connect-btn");
		expect(connectBtn === null).toBe(false);
		expect(connectBtn?.disabled).toBe(false);

		await act(async () => {
			connectBtn?.click();
			await Bun.sleep(25);
		});

		expect(connectSpy).toHaveBeenCalledTimes(1);
		expect(openedSockets).toEqual(["ws://127.0.0.1:8301/ws"]);
		expect(readSavedLocalRuntimePort()).toBe(8301);
		expect(host.querySelectorAll(".sh-app--host").length).toBe(1);
	});
});

describe("Android loopback & LAN cleartext network security config", () => {
	it("explicitly permits loopback 127.0.0.1/localhost while preserving dynamic RFC1918 LAN pairing", () => {
		const androidMain = path.resolve(import.meta.dir, "../../../apps/mobile/android/app/src/main");
		const manifest = fs.readFileSync(path.join(androidMain, "AndroidManifest.xml"), "utf8");
		const netSec = fs.readFileSync(path.join(androidMain, "res/xml/network_security_config.xml"), "utf8");

		expect(manifest).toContain('android:networkSecurityConfig="@xml/network_security_config"');
		expect(manifest).toContain('android:usesCleartextTraffic="true"');
		expect(netSec).toContain('<base-config cleartextTrafficPermitted="true">');
		expect(netSec).toContain('<domain-config cleartextTrafficPermitted="true">');
		expect(netSec).toContain('<domain includeSubdomains="false">127.0.0.1</domain>');
		expect(netSec).toContain('<domain includeSubdomains="false">localhost</domain>');
	});
});

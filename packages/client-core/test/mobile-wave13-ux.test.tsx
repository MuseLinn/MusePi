import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { formatCollabLink } from "@musepi/collab-proto";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConnectScreen } from "../src/components/shell/ConnectScreen";
import { MOBILE_ONBOARDING_DONE_KEY } from "../src/components/shell/MobileOnboarding";
import { MobileSettings } from "../src/components/shell/MobileSettings";
import { MobileSplitSidebar } from "../src/components/shell/MobileSplitSidebar";
import { MobileTabBar } from "../src/components/shell/MobileTabBar";
import { Segmented } from "../src/components/shell/Segmented";
import { PINNED_SESSIONS_KEY, rubberBandSwipe, SessionsSheet } from "../src/components/shell/SessionsSheet";
import { setLocale } from "../src/i18n/index.js";
import type { SessionClient } from "../src/lib/client";
import { rememberHost } from "../src/lib/hosts";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off", "sh-side-rail");
	setLocale("en-US");
	delete window.Capacitor;
	delete window.harmonyNative;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
	vi.restoreAllMocks();
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

async function mountNode(node: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(node);
		await Bun.sleep(15);
	});
	return host;
}

const SAMPLE_SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "sess-a",
		title: "Implement wave 13 gestures",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 8,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 60_000,
	},
	{
		id: "sess-b",
		title: "Audit Android widget layout",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 4,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 120_000,
	},
];

function createStubClient(rpcCalls: Array<{ method: string; params?: Record<string, unknown> }>): SessionClient {
	return {
		rpc: async (method: string, params?: Record<string, unknown>) => {
			rpcCalls.push({ method, params });
			if (method === "sessionStatus.list") return { states: [] };
			return { ok: true };
		},
	} as unknown as SessionClient;
}

describe("Wave-13 Stream 13B: Decluttered ConnectScreen + Near-Field LAN Discovery + Multi-Instance Manager", () => {
	it("declutters the 390px Hero and always surfaces Near-Field LAN Discovery + Multi-Instance Manager cards", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		// Clean compact Hero: official orb present, no duplicate top-left brand lockup, no extra badge pill.
		expect(host.querySelectorAll('.sh-connect-emblem [data-brand-mark="orb"]').length).toBe(1);
		expect(host.querySelectorAll(".sh-connect-head--minimal").length).toBe(1);
		expect(host.querySelectorAll(".sh-connect-head .sh-lockup").length).toBe(0);
		expect(host.querySelectorAll(".sh-connect-hero-badge").length).toBe(0);

		// Always-visible Near-Field LAN Discovery card even at 0 hosts.
		const lanCard = host.querySelector('[data-lan-discovery-card="true"]');
		expect(lanCard === null).toBe(false);
		expect(lanCard?.textContent ?? "").toContain("Nearby LAN computers");
		expect(lanCard?.querySelectorAll('[data-lan-refresh="true"]').length).toBe(1);

		// Always-visible Multi-Instance & Saved Computers card even at 0 saved hosts.
		const instancesCard = host.querySelector('[data-multi-instance-card="true"]');
		expect(instancesCard === null).toBe(false);
		expect(instancesCard?.textContent ?? "").toContain("Multi-instance & saved computers");
		expect(instancesCard?.querySelectorAll('[data-open-host-manager="true"]').length).toBe(1);
		expect(instancesCard?.querySelectorAll('[data-add-instance="true"]').length).toBe(1);
	});

	it("discovers LAN hosts automatically on native shell, supports 1-tap connect/prefill, and opens HostManager sheet", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
		const token = Uint8Array.from({ length: 16 }, (_, index) => index + 40);
		const validLink = formatCollabLink("ws://192.168.1.42:8301", "room-studio-1", key, token);
		await rememberHost(validLink, "Pixel 9", "Studio Mac");

		const listeners: Array<(event: unknown) => void> = [];
		const hapticKinds: string[] = [];
		let startScanCalls = 0;

		(window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseHaptics: { trigger: ({ kind }: { kind: string }) => hapticKinds.push(kind) },
				LanDiscovery: {
					addListener: async (_event: string, cb: (ev: unknown) => void) => {
						listeners.push(cb);
						return { remove: async () => {} };
					},
					startScan: async () => {
						startScanCalls += 1;
					},
					stopScan: async () => {},
				},
			},
		};

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				currentLink: validLink,
				error: null,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		expect(startScanCalls).toBe(1);
		expect(host.querySelector('[data-lan-discovery-card="true"]')?.getAttribute("data-lan-state")).toBe("scanning");

		// Emit a discovered LAN computer beacon.
		await act(async () => {
			listeners[0]?.({ name: "MacBook Pro", address: "192.168.1.88", pairPort: 8301 });
			await Bun.sleep(10);
		});

		const lanRow = host.querySelector<HTMLButtonElement>('[data-lan-host="192.168.1.88:8301"]');
		expect(lanRow === null).toBe(false);
		expect(lanRow?.textContent ?? "").toContain("MacBook Pro");

		// 1-tap discovered host starts push-pair handshake; manual code fallback opens Pair panel.
		const origWebSocket = globalThis.WebSocket;
		class FakeWebSocket {
			static OPEN = 1;
			static CONNECTING = 0;
			static CLOSING = 2;
			static CLOSED = 3;
			readyState = 0;
			onopen: (() => void) | null = null;
			onmessage: ((ev: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			addEventListener() {}
			removeEventListener() {}
			send() {}
			close() {
				this.readyState = 3;
			}
		}
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		try {
			await act(async () => {
				lanRow?.click();
				await Bun.sleep(10);
			});
			expect(host.querySelector("[data-pair-handshake]")?.getAttribute("data-pair-handshake")).toBe("requesting");
			expect(hapticKinds).toContain("select");

			const useCodeBtn = host.querySelector<HTMLButtonElement>('[data-pair-use-code="true"]');
			expect(useCodeBtn === null).toBe(false);
			await act(async () => {
				useCodeBtn?.click();
				await Bun.sleep(10);
			});
			expect(host.querySelector('[data-connect-deck="true"]')?.getAttribute("data-open-method")).toBe("pair");
		} finally {
			globalThis.WebSocket = origWebSocket;
		}

		// Refresh button re-triggers scan with tick haptic.
		const refreshBtn = host.querySelector<HTMLButtonElement>('[data-lan-refresh="true"]');
		await act(async () => {
			refreshBtn?.click();
			await Bun.sleep(10);
		});
		expect(startScanCalls).toBe(2);
		expect(hapticKinds).toContain("tick");

		// Saved instance renders live Connected pill + Manage button opens HostManager dialog.
		const savedRow = host.querySelector('[data-instance-status="connected"]');
		expect(savedRow === null).toBe(false);
		expect(savedRow?.textContent ?? "").toContain("Studio Mac");
		expect(savedRow?.textContent ?? "").toContain("Connected");

		const manageBtn = host.querySelector<HTMLButtonElement>('[data-open-host-manager="true"]');
		await act(async () => {
			manageBtn?.click();
			await Bun.sleep(20);
		});
		const managerDialog = document.querySelector(".sh-host-manager");
		expect(managerDialog === null).toBe(false);
		expect(managerDialog?.querySelectorAll('[data-host-manager-add="true"]').length).toBe(1);
	});
});

describe("Wave-13 Stream 13B: Smooth Gliding Segmented Pill Thumb (zero rAF)", () => {
	it("glides smoothly with 220ms cubic-bezier GPU transform and snaps instantly under .gui-motion-off", async () => {
		const source = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/Segmented.tsx"), "utf8");
		expect(source).toContain("setTimeout(() => setArmed(true), 0)");

		let current = "all";
		const host = await mountNode(
			createElement(Segmented, {
				value: current,
				ariaLabel: "Lane",
				options: [
					{ value: "all", label: "All" },
					{ value: "workbench", label: "Workbench" },
					{ value: "bot", label: "Bot" },
				],
				onChange: next => {
					current = next;
				},
			}),
		);

		const thumb = host.querySelector<HTMLElement>("[data-seg-thumb]");
		expect(thumb === null).toBe(false);
		expect(thumb?.style.transform).toBe("translateX(0%)");
		await act(async () => {
			await Bun.sleep(20);
		});
		expect(thumb?.style.transition).toBe("transform 220ms cubic-bezier(0.22, 1, 0.36, 1)");

		const origRaf = window.requestAnimationFrame;
		let rafCalls = 0;
		window.requestAnimationFrame = cb => {
			rafCalls += 1;
			return origRaf(cb);
		};
		try {
			await act(async () => {
				mountedRoot?.render(
					createElement(Segmented, {
						value: "bot",
						ariaLabel: "Lane",
						options: [
							{ value: "all", label: "All" },
							{ value: "workbench", label: "Workbench" },
							{ value: "bot", label: "Bot" },
						],
						onChange: () => {},
					}),
				);
				await Bun.sleep(10);
			});
			expect(rafCalls).toBe(0);
		} finally {
			window.requestAnimationFrame = origRaf;
		}
		expect(thumb?.style.transform).toBe("translateX(200%)");
		expect(thumb?.getAttribute("data-seg-index")).toBe("2");

		// Motion-off disables transition immediately.
		document.documentElement.classList.add("gui-motion-off");
		await act(async () => {
			await Bun.sleep(15);
		});
		expect(thumb?.style.transition).toBe("none");
	});
});

describe("Wave-13 Stream 13B: Wide Side Rail bottom-pinned Settings & indicator tracking", () => {
	it("marks Settings as bottom-pinned in MobileTabBar and tracks its rect accurately via getBoundingClientRect", async () => {
		document.documentElement.classList.add("sh-side-rail");
		const css = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile.css"), "utf8");
		expect(css).toContain(".sh-side-rail .sh-tabbar-item--pinned-bottom");
		expect(css).toContain("margin-top: auto");

		const host = await mountNode(
			createElement(MobileTabBar, {
				active: "connect",
				chatAvailable: true,
				onChange: () => {},
			}),
		);

		const nav = host.querySelector<HTMLElement>("nav.sh-tabbar");
		const settingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
		const indicator = host.querySelector<HTMLElement>(".sh-tabbar-indicator");
		expect(settingsBtn?.getAttribute("data-rail-pinned")).toBe("bottom");
		expect(settingsBtn?.classList.contains("sh-tabbar-item--pinned-bottom")).toBe(true);

		// Simulate vertical side-rail geometry with Settings pinned at bottom (y=620).
		if (nav && settingsBtn) {
			vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(8, 64, 72, 680));
			vi.spyOn(settingsBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(14, 680, 60, 54));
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

		expect(indicator?.style.width).toBe("60px");
		expect(indicator?.style.height).toBe("54px");
		expect(indicator?.style.transform).toBe("translate(6px, 616px)");
	});
});

describe("Wave-13 Stream 13B: Session Long-Press Context Menu + Left/Right Swipe Actions", () => {
	it("opens context menu on >=450ms long-press without selecting row and executes Pin/Delete in MobileSplitSidebar", async () => {
		const hapticKinds: string[] = [];
		const selected: string[] = [];
		const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		(window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: { MuseHaptics: { trigger: ({ kind }: { kind: string }) => hapticKinds.push(kind) } },
		};

		const host = await mountNode(
			createElement(MobileSplitSidebar, {
				open: true,
				sessions: SAMPLE_SESSIONS,
				focusedSessionId: "sess-a",
				hostPillLabel: "All devices",
				hostRowName: "studio",
				client: createStubClient(rpcCalls),
				onOpenDevices: () => {},
				onOpenSettings: () => {},
				onSelectSession: id => selected.push(id),
				onNewSession: () => {},
				onRefresh: () => {},
			}),
		);

		const row = host.querySelector<HTMLButtonElement>('[data-split-session-id="sess-b"]');
		expect(row === null).toBe(false);

		// Long press >=450ms opens floating context menu with impact haptic and does NOT select row.
		await act(async () => {
			row?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, clientX: 60, clientY: 120, pointerId: 1 }),
			);
			await Bun.sleep(480);
			row?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 60, clientY: 120, pointerId: 1 }));
			row?.click();
		});

		expect(selected).toEqual([]);
		expect(hapticKinds).toContain("impact");
		const menu = document.querySelector('[data-session-context-menu="sess-b"]');
		expect(menu === null).toBe(false);

		// Pin from context menu updates persisted pinned state and pins sess-b.
		const pinBtn = menu?.querySelector<HTMLButtonElement>('[data-context-action="pin"]');
		expect(pinBtn === null).toBe(false);
		await act(async () => {
			pinBtn?.click();
			await Bun.sleep(10);
		});
		expect(JSON.parse(localStorage.getItem(PINNED_SESSIONS_KEY) ?? "[]")).toContain("sess-b");
		expect(host.querySelector('[data-split-session-id="sess-b"]')?.getAttribute("data-pinned")).toBe("true");
	});

	it("discriminates vertical scroll vs horizontal swipe right (Pin) & left (Delete) with threshold tick haptic", async () => {
		expect(rubberBandSwipe(120, -84, 84)).toBe(93);
		const hapticKinds: string[] = [];
		const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		(window as unknown as { Capacitor?: Record<string, unknown> }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: { MuseHaptics: { trigger: ({ kind }: { kind: string }) => hapticKinds.push(kind) } },
		};

		await mountNode(
			createElement(SessionsSheet, {
				client: createStubClient(rpcCalls),
				sessions: SAMPLE_SESSIONS,
				currentId: "sess-a",
				onSelect: () => {},
				open: true,
				onClose: () => {},
			}),
		);

		const row = document.querySelector<HTMLButtonElement>('[data-session-id="sess-a"]');
		expect(row === null).toBe(false);

		// 1. Vertical scroll drag must NOT reveal horizontal swipe actions.
		await act(async () => {
			row?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100, pointerId: 2 }),
			);
			row?.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, clientX: 108, clientY: 165, pointerId: 2 }),
			);
			row?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 108, clientY: 165, pointerId: 2 }));
		});
		expect(document.querySelector('[data-swipe-session-id="sess-a"]')?.getAttribute("data-swipe-offset")).toBe("0");

		// 2. Horizontal swipe right reveals Pin tray and triggers tick haptic at threshold.
		await act(async () => {
			row?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, clientX: 40, clientY: 100, pointerId: 3 }),
			);
			row?.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, clientX: 112, clientY: 102, pointerId: 3 }),
			);
			row?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 112, clientY: 102, pointerId: 3 }));
		});
		expect(hapticKinds).toContain("tick");
		const pinAction = document.querySelector<HTMLButtonElement>(
			'[data-swipe-session-id="sess-a"] [data-swipe-action="pin"]',
		);
		expect(pinAction === null).toBe(false);
		await act(async () => {
			pinAction?.click();
			await Bun.sleep(10);
		});
		expect(row?.getAttribute("data-pinned")).toBe("true");

		// 3. ContextMenu right-click opens floating actions and Delete asks for confirmation before invoking session.delete RPC.
		await act(async () => {
			row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		});
		const deleteItem = document.querySelector<HTMLButtonElement>(
			'[data-session-context-menu="sess-a"] [data-context-action="delete"]',
		);
		expect(deleteItem === null).toBe(false);
		await act(async () => {
			deleteItem?.click();
			await Bun.sleep(10);
		});
		expect(rpcCalls.some(call => call.method === "session.delete" && call.params?.sessionId === "sess-a")).toBe(
			false,
		);
		const confirmBtns = [...document.querySelectorAll<HTMLButtonElement>(".ss-card--confirm button")];
		const confirmDeleteBtn = confirmBtns[confirmBtns.length - 1];
		expect(confirmDeleteBtn !== undefined).toBe(true);
		await act(async () => {
			confirmDeleteBtn?.click();
			await Bun.sleep(10);
		});
		expect(rpcCalls.some(call => call.method === "session.delete" && call.params?.sessionId === "sess-a")).toBe(true);
	});
});

describe("Wave-13 Stream 13B: Animated Hero Showcase Cards on MobileSettings & Android AppWidget", () => {
	it("renders bespoke animated Hero Showcase cards across Appearance, Computers, Notifications, Local Linux, Storage & About", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 900 });
		const host = await mountNode(createElement(MobileSettings, {}));

		// Inline sections + default Local Linux detail pane each display a bespoke animated hero.
		expect(host.querySelectorAll('[data-settings-hero="appearance"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-hero="computers"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-hero="notifications"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-hero="local-linux"]').length).toBe(1);

		// Navigate to Storage detail pane -> glowing storage arc hero.
		const storageRow = [...host.querySelectorAll<HTMLButtonElement>(".sh-mobile-setting-row")].find(btn =>
			btn.textContent?.includes("Storage & privacy"),
		);
		await act(async () => {
			storageRow?.click();
		});
		expect(host.querySelectorAll('[data-settings-hero="storage"]').length).toBe(1);
		expect(host.querySelectorAll(".ms-hero-storage-arc").length).toBe(1);

		// Navigate to About detail pane -> branded MusePi halo hero.
		const aboutRow = [...host.querySelectorAll<HTMLButtonElement>(".sh-mobile-setting-row")].find(btn =>
			btn.textContent?.includes("About"),
		);
		await act(async () => {
			aboutRow?.click();
		});
		expect(host.querySelectorAll('[data-settings-hero="about"]').length).toBe(1);
		expect(host.querySelectorAll('[data-settings-hero="about"] [data-brand-mark="orb"]').length).toBe(1);

		// CSS reduced-motion + .gui-motion-off guard pauses every settings hero keyframe.
		const css = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile-settings-split.css"), "utf8");
		const reducedIdx = css.indexOf("@media (prefers-reduced-motion: reduce)");
		const motionOffIdx = css.indexOf(":root.gui-motion-off .lr-spin");
		expect(reducedIdx).toBeGreaterThan(-1);
		expect(motionOffIdx).toBeGreaterThan(-1);
		for (const selector of [".ms-hero-accent-orb", ".ms-hero-beacon-ring", ".ms-hero-orbit-track", ".ms-hero-bell"]) {
			expect(css.slice(reducedIdx, motionOffIdx)).toContain(selector);
			expect(css.slice(motionOffIdx)).toContain(selector);
		}
	});

	it("ships Android Home Screen AppWidget provider, XML resources, and manifest deep-link registration", () => {
		const androidMain = path.resolve(import.meta.dir, "../../../apps/mobile/android/app/src/main");
		const javaSrc = fs.readFileSync(
			path.join(androidMain, "java/com/musepi/mobile/MusePiWidgetProvider.java"),
			"utf8",
		);
		const layoutXml = fs.readFileSync(path.join(androidMain, "res/layout/widget_musepi.xml"), "utf8");
		const infoXml = fs.readFileSync(path.join(androidMain, "res/xml/musepi_widget_info.xml"), "utf8");
		const bgXml = fs.readFileSync(path.join(androidMain, "res/drawable/widget_musepi_bg.xml"), "utf8");
		const manifest = fs.readFileSync(path.join(androidMain, "AndroidManifest.xml"), "utf8");
		const strings = fs.readFileSync(path.join(androidMain, "res/values/strings.xml"), "utf8");
		const stringsZh = fs.readFileSync(path.join(androidMain, "res/values-zh-rCN/strings.xml"), "utf8");

		expect(javaSrc).toContain("extends AppWidgetProvider");
		expect(javaSrc).toContain("musepi://new");
		expect(javaSrc).toContain("musepi://sessions");
		expect(layoutXml).toContain("@drawable/widget_musepi_bg");
		expect(layoutXml).toContain("@+id/widget_btn_new");
		expect(layoutXml).toContain("@+id/widget_btn_sessions");
		expect(infoXml).toContain("@layout/widget_musepi");
		expect(bgXml).toContain("<corners");
		expect(manifest).toContain('android:name=".MusePiWidgetProvider"');
		expect(manifest).toContain('android:host="new"');
		expect(manifest).toContain('android:host="sessions"');
		expect(strings).toContain("New chat");
		expect(strings).toContain("Resume");
		expect(stringsZh).toContain("新建对话");
		expect(stringsZh).toContain("继续会话");
	});
});

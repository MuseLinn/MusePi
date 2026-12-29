import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	MOBILE_TAB_ICONS,
	type MobileTab,
	MobileTabBar,
	mobileTabDirection,
} from "../src/components/shell/MobileTabBar";
import { setLocale } from "../src/i18n/index.js";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

beforeEach(() => {
	setLocale("en-US");
	document.documentElement.classList.remove("gui-motion-off");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

async function mountTabBar(
	props: { active: MobileTab; chatAvailable: boolean; working?: boolean; onChange?: (t: MobileTab) => void },
	wrapperClass?: string,
): Promise<{ host: HTMLDivElement; root: Root }> {
	const host = document.createElement("div");
	if (wrapperClass) host.className = wrapperClass;
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(
			createElement(MobileTabBar, {
				active: props.active,
				chatAvailable: props.chatAvailable,
				working: props.working,
				onChange: props.onChange ?? (() => {}),
			}),
		);
	});
	return { host, root };
}

describe("MobileTabBar MorphIcon upgrade", () => {
	it("renders distinct idle ↔ active MorphIcon Lucide pairs for Connect, Chat, and Settings", async () => {
		expect(MOBILE_TAB_ICONS.connect.idleName).toBe("Plug");
		expect(MOBILE_TAB_ICONS.connect.activeName).toBe("PlugZap");
		expect(MOBILE_TAB_ICONS.chat.idleName).toBe("MessageCircle");
		expect(MOBILE_TAB_ICONS.chat.activeName).toBe("MessageCircleMore");
		expect(MOBILE_TAB_ICONS.settings.idleName).toBe("SlidersHorizontal");
		expect(MOBILE_TAB_ICONS.settings.activeName).toBe("Settings2");

		const { host, root } = await mountTabBar({ active: "connect", chatAvailable: true });

		const connectIcon = host.querySelector('[data-tab-slot="connect"] .sh-tabbar-icon');
		const chatIcon = host.querySelector('[data-tab-slot="chat"] .sh-tabbar-icon');
		const settingsIcon = host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon');

		expect(connectIcon?.getAttribute("data-morph-state")).toBe("active");
		expect(connectIcon?.getAttribute("data-morph-icon")).toBe("PlugZap");
		expect(connectIcon?.classList.contains("sh-tabbar-icon--active")).toBe(true);
		expect(connectIcon?.querySelector("svg")).not.toBeNull();

		expect(chatIcon?.getAttribute("data-morph-state")).toBe("idle");
		expect(chatIcon?.getAttribute("data-morph-icon")).toBe("MessageCircle");
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");
		expect(settingsIcon?.getAttribute("data-morph-icon")).toBe("SlidersHorizontal");

		// Switching active tab to settings morphs Settings → active and Connect → idle.
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "settings", chatAvailable: true, onChange: () => {} }));
		});

		expect(host.querySelector('[data-tab-slot="connect"] .sh-tabbar-icon')?.getAttribute("data-morph-state")).toBe(
			"idle",
		);
		expect(host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon')?.getAttribute("data-morph-state")).toBe(
			"active",
		);
		expect(host.querySelector('[data-tab-slot="settings"] .sh-tabbar-icon')?.getAttribute("data-morph-icon")).toBe(
			"Settings2",
		);
	});

	it("supports MorphIcon press feedback and wide side-rail mode cleanly", async () => {
		const clicked: MobileTab[] = [];
		const { host } = await mountTabBar(
			{ active: "connect", chatAvailable: false, working: false, onChange: tab => clicked.push(tab) },
			"sh-side-rail",
		);

		const settingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
		const settingsIcon = settingsBtn?.querySelector(".sh-tabbar-icon");
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");

		// PointerDown begins morphing the pressed tab immediately; PointerUp reverts it.
		await act(async () => {
			settingsBtn?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("active");
		expect(settingsIcon?.getAttribute("data-morph-icon")).toBe("Settings2");

		await act(async () => {
			settingsBtn?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
		});
		expect(settingsIcon?.getAttribute("data-morph-state")).toBe("idle");

		// Disabled chat tab does not morph on pointerDown.
		const chatBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="chat"]');
		expect(chatBtn?.disabled).toBe(true);
		await act(async () => {
			chatBtn?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		expect(chatBtn?.querySelector(".sh-tabbar-icon")?.getAttribute("data-morph-state")).toBe("idle");

		// Clicking Settings calls onChange.
		await act(async () => {
			settingsBtn?.click();
		});
		expect(clicked).toEqual(["settings"]);
	});

	it("renders cleanly under .gui-motion-off instant swap and returns null on HarmonyOS native shell", async () => {
		document.documentElement.classList.add("gui-motion-off");
		const { host, root } = await mountTabBar({ active: "chat", chatAvailable: true, working: true });

		expect(host.querySelector('[data-tab-slot="chat"] .sh-tabbar-dot')).not.toBeNull();
		expect(host.querySelector('[data-tab-slot="chat"] .sh-tabbar-icon')?.getAttribute("data-morph-icon")).toBe(
			"MessageCircleMore",
		);

		// HarmonyOS renders its own native ArkUI Tabs bar, so MobileTabBar returns null.
		(window as unknown as { harmonyNative?: unknown }).harmonyNative = { getSystemBars: () => "{}" };
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "chat", chatAvailable: true, onChange: () => {} }));
		});
		expect(host.querySelectorAll("nav.sh-tabbar").length).toBe(0);
	});

	it("triggers same-tab spring nudge + tick haptic without flickering MorphIcon across bottom pill and side rail", async () => {
		const hapticCalls: string[] = [];
		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: string }) => void } } };
			}
		).Capacitor = {
			Plugins: { MuseHaptics: { trigger: ({ kind }) => hapticCalls.push(kind) } },
		};

		try {
			// 1. Phone bottom floating pill
			const switched: MobileTab[] = [];
			const { host, root } = await mountTabBar({
				active: "connect",
				chatAvailable: true,
				onChange: tab => switched.push(tab),
			});

			const connectBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="connect"]');
			const settingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
			expect(connectBtn?.getAttribute("data-tab-nudge")).toBe(null);

			// Tapping already-active tab fires tick haptic, sets data-tab-nudge, and keeps SVG visible.
			await act(async () => {
				connectBtn?.click();
			});
			expect(connectBtn?.getAttribute("data-tab-nudge")).toBe("true");
			expect(hapticCalls).toEqual(["tick"]);
			expect(connectBtn?.querySelectorAll(".sh-tabbar-icon svg").length).toBe(1);

			// AnimationEnd clears data-tab-nudge cleanly.
			await act(async () => {
				connectBtn?.dispatchEvent(new Event("animationend", { bubbles: true }));
			});
			expect(connectBtn?.getAttribute("data-tab-nudge")).toBe(null);

			// Switching to a different tab fires select haptic and keeps SVG mounted.
			await act(async () => {
				settingsBtn?.click();
			});
			expect(hapticCalls).toEqual(["tick", "select"]);
			expect(switched).toEqual(["connect", "settings"]);
			expect(settingsBtn?.querySelectorAll(".sh-tabbar-icon svg").length).toBe(1);

			// 2. Foldable side-rail mode: same-tab nudge works identically and clears on timeout.
			host.className = "sh-side-rail";
			await act(async () => {
				root.render(
					createElement(MobileTabBar, {
						active: "settings",
						chatAvailable: true,
						onChange: tab => switched.push(tab),
					}),
				);
			});
			const railSettingsBtn = host.querySelector<HTMLButtonElement>('[data-tab-slot="settings"]');
			await act(async () => {
				railSettingsBtn?.click();
			});
			expect(railSettingsBtn?.getAttribute("data-tab-nudge")).toBe("true");
			expect(hapticCalls).toEqual(["tick", "select", "tick"]);

			// Fallback timer clears data-tab-nudge even when animationend never fires.
			await act(async () => {
				await Bun.sleep(380);
			});
			expect(railSettingsBtn?.getAttribute("data-tab-nudge")).toBe(null);

			// Motion-off suppresses the visual nudge while preserving tick haptic.
			document.documentElement.classList.add("gui-motion-off");
			await act(async () => {
				await Bun.sleep(10);
			});
			await act(async () => {
				railSettingsBtn?.click();
			});
			expect(railSettingsBtn?.getAttribute("data-tab-nudge")).toBe(null);
			expect(hapticCalls).toEqual(["tick", "select", "tick", "tick"]);
		} finally {
			delete (window as unknown as { Capacitor?: unknown }).Capacitor;
		}
	});

	it("slides the indicator tile smoothly inside the tab bar without wiping out its resting translate", async () => {
		const { host, root } = await mountTabBar({ active: "connect", chatAvailable: true });
		const nav = host.querySelector<HTMLElement>("nav.sh-tabbar")!;
		const indicator = host.querySelector<HTMLSpanElement>(".sh-tabbar-indicator")!;
		const connectSlot = host.querySelector<HTMLElement>('[data-tab-slot="connect"]')!;
		const chatSlot = host.querySelector<HTMLElement>('[data-tab-slot="chat"]')!;
		const settingsSlot = host.querySelector<HTMLElement>('[data-tab-slot="settings"]')!;

		const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
			({
				left,
				top,
				width,
				height,
				right: left + width,
				bottom: top + height,
				x: left,
				y: top,
				toJSON: () => ({}),
			}) as DOMRect;

		const navRect = rectOf(86, 840, 236, 60);
		const slotRects: Record<MobileTab, DOMRect> = {
			connect: rectOf(92, 846, 72, 48),
			chat: rectOf(168, 846, 72, 48),
			settings: rectOf(244, 846, 72, 48),
		};

		nav.getBoundingClientRect = () => navRect;
		connectSlot.getBoundingClientRect = () => slotRects.connect;
		chatSlot.getBoundingClientRect = () => slotRects.chat;
		settingsSlot.getBoundingClientRect = () => slotRects.settings;
		// Reflect the indicator's resting translate(tx, ty) in its live rect.
		indicator.getBoundingClientRect = () => {
			const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(indicator.style.transform);
			const width = Number.parseFloat(indicator.style.width) || 0;
			const height = Number.parseFloat(indicator.style.height) || 0;
			if (!match || width <= 0 || height <= 0) return rectOf(navRect.left, navRect.top, 0, 0);
			return rectOf(navRect.left + Number(match[1]), navRect.top + Number(match[2]), width, height);
		};

		const animateCalls: Array<{
			frames: Keyframe[];
			options: KeyframeAnimationOptions | undefined;
			cancelled: boolean;
		}> = [];
		indicator.animate = ((frames: Keyframe[], options?: KeyframeAnimationOptions) => {
			const entry = { frames, options, cancelled: false };
			animateCalls.push(entry);
			return {
				cancel: () => {
					entry.cancelled = true;
				},
			} as unknown as Animation;
		}) as unknown as typeof indicator.animate;

		// Re-seat on connect with measured geometry (no external cacheMorphRects call).
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "chat", chatAvailable: true, onChange: () => {} }));
		});
		expect(indicator.style.transform).toBe("translate(82px, 6px)");

		// Switch from chat (local 82,6) to settings (local 158,6):
		// Resting transform is translate(158px, 6px); delta from chat is -76px.
		// Every WAAPI keyframe must preserve the resting translate so the tile
		// slides from 82px -> 158px inside the bar instead of jumping to -76px.
		animateCalls.length = 0;
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "settings", chatAvailable: true, onChange: () => {} }));
		});
		expect(indicator.style.transform).toBe("translate(158px, 6px)");
		expect(animateCalls.length).toBe(1);
		expect(animateCalls[0]!.options?.duration).toBe(420);
		expect(animateCalls[0]!.options?.fill).toBe("backwards");
		const firstTransform = String(animateCalls[0]!.frames[0]!.transform);
		const lastTransform = String(animateCalls[0]!.frames[animateCalls[0]!.frames.length - 1]!.transform);
		expect(firstTransform).toContain("translate(158px, 6px) translate(-76px, 0px)");
		expect(lastTransform).toContain("translate(158px, 6px) translate(0px, 0px)");

		// Rapid switch back to connect (2-slot jump, 152px) uses 520ms and holds frame 0.
		await act(async () => {
			root.render(createElement(MobileTabBar, { active: "connect", chatAvailable: true, onChange: () => {} }));
		});
		expect(animateCalls[0]!.cancelled).toBe(true);
		expect(indicator.style.transform).toBe("translate(6px, 6px)");
		expect(animateCalls.length).toBe(2);
		expect(animateCalls[1]!.options?.duration).toBe(520);
		expect(animateCalls[1]!.options?.fill).toBe("backwards");
		expect(String(animateCalls[1]!.frames[0]!.transform)).toContain("translate(6px, 6px) translate(152px, 0px)");
	});

	it("computes directional tab travel and keeps in-flight slide alive across no-op ResizeObserver and unrelated class mutations", async () => {
		expect(mobileTabDirection("connect", "chat")).toBe("forward");
		expect(mobileTabDirection("connect", "settings")).toBe("forward");
		expect(mobileTabDirection("chat", "settings")).toBe("forward");
		expect(mobileTabDirection("settings", "chat")).toBe("backward");
		expect(mobileTabDirection("settings", "connect")).toBe("backward");
		expect(mobileTabDirection("chat", "connect")).toBe("backward");
		expect(mobileTabDirection("connect", "connect")).toBe("none");

		const roCallbacks: Array<() => void> = [];
		const OriginalRO = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class MockRO {
			private cb: () => void;
			constructor(cb: () => void) {
				this.cb = cb;
				roCallbacks.push(cb);
			}
			observe(): void {}
			disconnect(): void {}
			unobserve(): void {}
		} as unknown as typeof ResizeObserver;

		try {
			const { host, root } = await mountTabBar({ active: "connect", chatAvailable: true });
			const nav = host.querySelector<HTMLElement>("nav.sh-tabbar")!;
			const indicator = host.querySelector<HTMLSpanElement>(".sh-tabbar-indicator")!;
			const slots: Record<MobileTab, HTMLElement> = {
				connect: host.querySelector<HTMLElement>('[data-tab-slot="connect"]')!,
				chat: host.querySelector<HTMLElement>('[data-tab-slot="chat"]')!,
				settings: host.querySelector<HTMLElement>('[data-tab-slot="settings"]')!,
			};
			const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
				({
					left,
					top,
					width,
					height,
					right: left + width,
					bottom: top + height,
					x: left,
					y: top,
					toJSON: () => ({}),
				}) as DOMRect;
			let navSize = { width: 236, height: 60 };
			nav.getBoundingClientRect = () => rectOf(86, 840, navSize.width, navSize.height);
			slots.connect.getBoundingClientRect = () => rectOf(92, 846, 72, 48);
			slots.chat.getBoundingClientRect = () => rectOf(168, 846, 72, 48);
			slots.settings.getBoundingClientRect = () => rectOf(244, 846, 72, 48);
			indicator.getBoundingClientRect = () => {
				const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(indicator.style.transform);
				const width = Number.parseFloat(indicator.style.width) || 0;
				const height = Number.parseFloat(indicator.style.height) || 0;
				if (!match || width <= 0 || height <= 0) return rectOf(86, 840, 0, 0);
				return rectOf(86 + Number(match[1]), 840 + Number(match[2]), width, height);
			};
			const anims: Array<{ cancelled: boolean }> = [];
			indicator.animate = (() => {
				const rec = { cancelled: false };
				anims.push(rec);
				return {
					cancel: () => {
						rec.cancelled = true;
					},
				} as unknown as Animation;
			}) as unknown as typeof indicator.animate;

			// Trigger mount geometry seed, then switch connect -> settings.
			await act(async () => {
				root.render(createElement(MobileTabBar, { active: "chat", chatAvailable: true, onChange: () => {} }));
			});
			anims.length = 0;
			await act(async () => {
				root.render(createElement(MobileTabBar, { active: "settings", chatAvailable: true, onChange: () => {} }));
			});
			expect(anims.length).toBe(1);
			expect(anims[0]!.cancelled).toBe(false);

			// Initial no-op ResizeObserver delivery (same nav size) must NOT cancel the slide.
			for (const cb of roCallbacks) cb();
			expect(anims[0]!.cancelled).toBe(false);

			// Unrelated class mutation on <html> (not sh-side-rail) must NOT cancel the slide.
			await act(async () => {
				document.documentElement.classList.add("sh-unrelated-flag");
				await Promise.resolve();
			});
			expect(anims[0]!.cancelled).toBe(false);
			document.documentElement.classList.remove("sh-unrelated-flag");

			// A real nav resize (e.g. rotating into side rail) MUST re-seat and cancel.
			navSize = { width: 72, height: 220 };
			for (const cb of roCallbacks) cb();
			expect(anims[0]!.cancelled).toBe(true);
		} finally {
			globalThis.ResizeObserver = OriginalRO;
		}
	});
});

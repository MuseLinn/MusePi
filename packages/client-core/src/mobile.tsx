import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { ErrorBoundary } from "./components/common/error-boundary.js";
import { DotMatrixMark } from "./components/shell/DotMatrixMark";
import "./styles/tokens.css";
import "./styles/liquid-glass.css";
import "./styles/generated/layout-tokens.css";
import "./styles/generated/motion-tokens.css";
import "./styles/composer-editor.css";
import "./styles/fonts.css";
import "./styles/base.css";
import "./styles/mobile.css";
import "./styles/mobile-ask-card.css";
import "./styles/fold-posture.css";
import "./styles/overlay-fallback.css";
import * as i18n from "./i18n";
import * as agentRole from "./lib/agent-role";
import {
	getSystemBarInsets,
	isHarmonyShell,
	isNativeShell,
	type NativeInsets,
	setKeyboardInset,
	setupAndroidBackHandler,
	setupDeepLinkHandler,
	setupNotificationTapHandler,
} from "./lib/capacitor";
import { type CapacitorPluginListenerHandle, getInsetsPlugin } from "./lib/capacitor-plugins";
import { cssColorToHex } from "./lib/color";
import { ensureLiquidGlass } from "./lib/liquid-glass";
import { installNativePrefBridge, pushAccentPalette, syncNativePrefs } from "./lib/native-prefs";
import { initPointerLightAutoBind } from "./lib/pointer-light-bus";
import { setupShareTargetHandler } from "./lib/share-target";
import { applyTextScale } from "./lib/text-scale";
import { getActiveThemeSurfacePalette } from "./lib/theme";
import { initTooltips } from "./lib/tooltips";

// Capacitor keyboard bridge: with Keyboard resize 'none' the WebView keeps its
// full height when the soft keyboard opens, so the visual viewport never
// shrinks. Drive the --mp-keyboard-inset CSS variable from the plugin events
// instead; the composer and header consume it. This entry only runs inside the
// Capacitor shell (mobile.html); the desktop web entry never touches it.
// Native plugins are reached through their JS modules (platform-specific,
// dynamic imports); shell detection lives in lib/capacitor.ts.

async function setupCapacitorKeyboardInset(): Promise<void> {
	if (!isNativeShell()) return;
	// Platform-specific module: the Keyboard plugin module registers itself
	// on window.Capacitor.Plugins when imported; `window.Capacitor.plugins`
	// (lowercase) is never populated on real Android WebViews.
	const { Keyboard } = await import("@capacitor/keyboard");
	await Keyboard.removeAllListeners();
	const applyKeyboardHeight = (info: { keyboardHeight: number }): void => {
		setKeyboardInset(info.keyboardHeight);
		// Lift the focused input above the IME inside the connect guide
		// (the guide is a scroll container — scrollIntoView scrolls it).
		const el = document.activeElement;
		if (el instanceof HTMLElement && el.closest(".sh-connect")) {
			el.scrollIntoView({ block: "center", behavior: "smooth" });
		}
	};
	// Will events fire before the IME animation; Did events correct the
	// final height on devices whose Will payload is stale or zero.
	Keyboard.addListener("keyboardWillShow", applyKeyboardHeight);
	Keyboard.addListener("keyboardDidShow", applyKeyboardHeight);
	Keyboard.addListener("keyboardWillHide", () => {
		setKeyboardInset(0);
	});
	Keyboard.addListener("keyboardDidHide", () => {
		setKeyboardInset(0);
	});
}

// Browser/PWA path: there is NO keyboard inset here, on purpose.
//
// The shell is sized from --viewport-height, which app.tsx keeps equal to
// visualViewport.height on every surface. When an IME opens in a browser the
// visual viewport shrinks, the shell shrinks with it, and the composer is
// already clear of the keyboard. The previous fallback ALSO wrote
// --mp-keyboard-inset from `innerHeight - vv.height`, so the composer was
// lifted a second time by a full keyboard height and floated in the middle of
// the screen. Worse, pinch-zoom shrinks the visual viewport without any
// keyboard, which that delta read as one.
//
// The native shells are the opposite contract — Keyboard resize:'none' keeps
// the WebView at full height, so there the inset (from the plugin events above
// or ArkTS) is the only keyboard avoidance and the shell height does not
// change. One mechanism per surface, never both.

// Edge-to-edge: paint under the system bars and keep their icons readable.
//
// Android: the StatusBar plugin owns the bars. HarmonyOS: the ArkTS window
// owns them, so the page only pushes its resolved scheme through
// harmonyNative.setThemeColor(dark) — EntryAbility makes the bars transparent
// and picks the content colour from it. Both paths re-sync on every scheme
// flip, including follow-system changes delivered over the native bridge.
function setupImmersiveSystemBars(): void {
	const root = document.documentElement;
	// The native bar paints its own selection colour, so it needs the accent as
	// a concrete rgb value; `--accent` is authored in oklch, so the conversion
	// lives in lib/color.ts next to the palette reader.
	let lastAccent = "";
	let lastPalette = "";
	const syncNative = (): void => {
		const dark = root.dataset.theme !== "light";
		if (isHarmonyShell()) {
			try {
				// Always mirror the resolved web theme back to the native window/bars
				// so system-bar contrast stays synchronized on every theme flip.
				window.harmonyNative?.setThemeColor?.(dark);
				const accent = cssColorToHex(getComputedStyle(root).getPropertyValue("--accent"));
				if (accent && accent !== lastAccent) {
					lastAccent = accent;
					window.harmonyNative?.setAccentColor?.(accent);
					// The palette is scheme-dependent: a light flip recolours every
					// preset, and the native swatches would keep the dark values.
					pushAccentPalette();
				}
				const paletteJson = JSON.stringify(getActiveThemeSurfacePalette());
				if (paletteJson !== lastPalette) {
					lastPalette = paletteJson;
					window.harmonyNative?.setThemePalette?.(paletteJson);
				}
			} catch {
				// bridge not injected yet — the delayed pass below retries
			}
		} else if (isNativeShell()) {
			void (async () => {
				try {
					const { StatusBar, Style } = await import("@capacitor/status-bar");
					await StatusBar.setOverlaysWebView({ overlay: true });
					await StatusBar.setBackgroundColor({ color: "#00000000" });
					// Style.Dark = light text (dark backgrounds), Style.Light = dark text.
					await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
				} catch {
					// Browser / desktop web — no native bars to paint under.
				}
				try {
					const insets = getInsetsPlugin();
					if (typeof insets?.setSystemBarLight === "function") {
						await insets.setSystemBarLight({ light: !dark });
					} else {
						await window.Capacitor?.nativePromise?.("Insets", "setSystemBarLight", { light: !dark });
					}
				} catch {
					// Older Android shell without Insets.setSystemBarLight.
				}
			})();
		}
	};
	syncNative();
	// javaScriptProxy may land a tick after the module graph executes.
	window.setTimeout(syncNative, 60);
	window.addEventListener("musepi-ui-theme-changed", syncNative);
	const observer = new MutationObserver(records => {
		syncNative();
		// A custom accent or plugin theme lands as inline vars right after
		// the attribute flip, so one more pass after style flush sees them.
		if (
			records.some(
				r =>
					r.attributeName === "data-accent" ||
					r.attributeName === "data-theme" ||
					r.attributeName === "data-ui-theme" ||
					r.attributeName === "data-ui-theme-id",
			)
		) {
			requestAnimationFrame(syncNative);
		}
	});
	// `style` is deliberately not observed: the shell itself writes inline
	// variables on <html> (safe areas, bar reserve, font scale), so watching it
	// would re-enter this callback on every layout change.
	observer.observe(root, {
		attributes: true,
		attributeFilter: ["data-theme", "data-color-scheme", "data-accent", "data-ui-theme", "data-ui-theme-id"],
	});
}

/**
 * Safe-area insets.
 *
 * ArkWeb implements the W3C `env(safe-area-inset-*)` variables when the shell
 * enables immersive layout with `viewport-fit=cover`; the engine continuously
 * recomputes them from the overlap between the Web component and the system
 * avoid areas, so they already account for fold state, rotation, cutouts and
 * free windows. Prefer them. Only when the engine reports 0 do we fall back to
 * the native bridge's `getSystemBars()` (Capacitor WebViews do not expose
 * env()). Never hard-code status-bar/gesture-bar heights: Pura X View and the
 * Pura X Max inner screen have larger top avoid areas than a phone.
 */
type EnvInsets = { top: number; bottom: number; left: number; right: number };

function readEnvInsets(): EnvInsets {
	if (typeof document === "undefined" || !document.body) {
		return { top: 0, bottom: 0, left: 0, right: 0 };
	}
	const probe = document.createElement("div");
	probe.style.cssText =
		"position:absolute;visibility:hidden;pointer-events:none;" +
		"padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);" +
		"padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px);";
	document.body.appendChild(probe);
	const cs = getComputedStyle(probe);
	const num = (value: string): number => Number.parseFloat(value) || 0;
	const result = {
		top: num(cs.paddingTop),
		bottom: num(cs.paddingBottom),
		left: num(cs.paddingLeft),
		right: num(cs.paddingRight),
	};
	probe.remove();
	return result;
}

async function setupSafeAreaFallback(): Promise<() => void> {
	const css = document.documentElement;
	let disposed = false;
	let insetsHandle: CapacitorPluginListenerHandle | null = null;
	const apply = (native?: NativeInsets, preferNative = false): void => {
		const env = readEnvInsets();
		const pick = (envValue: number, nativeValue?: number): number =>
			preferNative && typeof nativeValue === "number" && nativeValue > 0
				? nativeValue
				: envValue || nativeValue || 0;
		css.style.setProperty("--safe-top", `${pick(env.top, native?.top)}px`);
		css.style.setProperty("--safe-bottom", `${pick(env.bottom, native?.bottom)}px`);
		// The horizontal pair matters on landscape cutouts and folded edges. A
		// shell that cannot report it (Capacitor) leaves it at env()'s value.
		css.style.setProperty("--safe-left", `${pick(env.left, native?.left)}px`);
		css.style.setProperty("--safe-right", `${pick(env.right, native?.right)}px`);
		// Insets.ime is the IME overlap in dp. Keyboard plugin events remain
		// the primary source; this covers devices that report insets first
		// or skip a Will/Did pair during rotation.
		if (typeof native?.ime === "number") {
			setKeyboardInset(native.ime);
		}
	};
	apply();
	try {
		const insets = await getSystemBarInsets();
		if (!disposed) apply(insets);
	} catch {
		// plugin absent — env() or zero stands
	}
	// Fold / rotate / free-window changes move the avoid areas; the HarmonyOS
	// bridge answers synchronously from AppStorage, so re-reading is cheap.
	const resync = (): void => {
		if (disposed) return;
		apply();
		void getSystemBarInsets()
			.then(insets => {
				if (!disposed) apply(insets);
			})
			.catch(() => {});
	};
	window.addEventListener("resize", resync);
	window.addEventListener("orientationchange", resync);

	// On Android Capacitor shells, subscribe to pushed inset updates so cold
	// start and runtime bar/cutout changes land immediately without waiting on
	// resize.
	if (isNativeShell()) {
		const insetsPlugin = getInsetsPlugin();
		if (typeof insetsPlugin?.addListener === "function") {
			try {
				const handle = await insetsPlugin.addListener("insetsChanged", next => {
					if (!disposed) apply(next, true);
				});
				if (disposed) void handle.remove().catch(() => {});
				else insetsHandle = handle;
			} catch {
				// Older Android shell without Insets.addListener("insetsChanged").
			}
		}
	}

	const cleanup = (): void => {
		if (disposed) return;
		disposed = true;
		window.removeEventListener("resize", resync);
		window.removeEventListener("orientationchange", resync);
		const handle = insetsHandle;
		insetsHandle = null;
		if (handle) void handle.remove().catch(() => {});
	};
	window.addEventListener("pagehide", cleanup, { once: true });
	return cleanup;
}

void setupCapacitorKeyboardInset();
void setupSafeAreaFallback();
setupImmersiveSystemBars();
// Settings moved into the shell on HarmonyOS: adopt its stored values (or hand
// it ours on first launch) and listen for changes made in the native page.
installNativePrefBridge();
syncNativePrefs();
void setupAndroidBackHandler();
void setupDeepLinkHandler();
void setupShareTargetHandler();
void setupNotificationTapHandler();
// Physical-density text correction (text only — geometry keeps its scale).
void applyTextScale();

/** Launch splash — an overlay above the live app, so connection and initial
 * state loading start immediately instead of waiting for the brand animation.
 *
 * Reduced motion skips it entirely (the design-system contract: the cold-start
 * reveal is decorative — "system reduced-motion skips it"), and it never holds
 * the shell for its full duration once the app is interactive: a tap or the
 * exit timer both release it, and the exit timer is short because the brand
 * beat is 1.4 s of someone's life on every cold start. */
function BootSplash({ onDone }: { onDone: () => void }): React.JSX.Element | null {
	const [leaving, setLeaving] = useState(false);
	// Read once per mount: a mid-launch preference change is not worth a
	// re-render, and the reveal has already started by then.
	const reduced =
		typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
	useEffect(() => {
		if (reduced) {
			onDone();
			return;
		}
		let exitTimer: ReturnType<typeof setTimeout> | undefined;
		const timer = setTimeout(() => {
			setLeaving(true);
			exitTimer = setTimeout(onDone, 260);
		}, 1400);
		return () => {
			clearTimeout(timer);
			if (exitTimer) clearTimeout(exitTimer);
		};
	}, [onDone, reduced]);
	if (reduced) return null;
	return (
		<div className={`sh-boot-splash${leaving ? " sh-boot-splash--leave" : ""}`} onClick={onDone} role="presentation">
			<div className="sh-boot-splash-dots">
				<DotMatrixMark text="MusePi" fontSize={48} gridGap={6} dotRadius={1.6} />
			</div>
		</div>
	);
}

function Root(): React.JSX.Element {
	const [splash, setSplash] = useState(true);
	return (
		<>
			<ErrorBoundary variant="page">
				<App />
			</ErrorBoundary>
			{splash && <BootSplash onDone={() => setSplash(false)} />}
		</>
	);
}

// Slot-host contract, identical to the desktop entry (main.tsx): compiled
// extension components reference React through window.MusePiReact so they
// bind to THIS bundle's React instance, and peer-artifacts.ts mounts the
// host's components into the compat registry below. The mobile entry skipped
// both inits, so mountHostExtensions found no host and silently mounted
// nothing on Android — the built-in UI was the only thing that ever showed.
(window as unknown as { MusePiReact?: unknown }).MusePiReact = { ...React, createPortal };

// Compiled widget renderers (registerWidget) read the shared locale through
// `window.MusePiHostModules.i18n`; publish it here so peer/mobile boards show
// the plugin cards' text in the user's language instead of the fallback.
const hostModules = (window as unknown as { MusePiHostModules?: Record<string, unknown> }).MusePiHostModules ?? {};
(window as unknown as { MusePiHostModules: Record<string, unknown> }).MusePiHostModules = {
	...hostModules,
	i18n,
	"agent-role": agentRole,
};

// The compat slot-host registry: peer-artifacts registers each compiled
// extension component here; the bundle's Transcript / CompatSlotHost read
// get()/getForSlot() to render them. Initialized before mount so the page is
// the host even before any injection script runs — until now the mobile
// entry had no registry at all, which is why host plugins never appeared.
if (!(globalThis as { MusePiCompatHost?: unknown }).MusePiCompatHost) {
	const bySlot = new Map<string, Array<{ entryKinds: string[]; Component: unknown; extensionId: string }>>();
	(globalThis as { MusePiCompatHost?: unknown }).MusePiCompatHost = {
		register(slot: string, entryKinds: string[], Component: unknown, extensionId: string): void {
			let list = bySlot.get(slot);
			if (!list) {
				list = [];
				bySlot.set(slot, list);
			}
			// Replace, never append: remounting the same extension (every
			// reconnect re-runs the mount) must not double the slot.
			const existing = list.findIndex(entry => entry.extensionId === extensionId);
			if (existing >= 0) list.splice(existing, 1);
			list.push({ entryKinds, Component, extensionId });
		},
		getForSlot(slot: string): unknown[] {
			return (bySlot.get(slot) ?? []).map(({ Component, extensionId, entryKinds }) => ({
				Component,
				extensionId,
				entryKinds,
			}));
		},
		get(slot: string, kind: string): unknown {
			const hit = (bySlot.get(slot) ?? []).find(
				item => item.entryKinds.includes(kind) || item.entryKinds.length === 0,
			);
			return hit ? { Component: hit.Component, extensionId: hit.extensionId } : undefined;
		},
		reset(): void {
			bySlot.clear();
		},
	};
}

// Arm hover tooltips immediately when a fine/hover pointer is already present,
// or lazily on the first mouse/pen hover event (e.g. a Bluetooth mouse, trackpad,
// or stylus hot-plugged onto an Android/HarmonyOS phone or tablet). Pure touch
// sessions pay zero MutationObserver overhead.
if (typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
	initTooltips();
} else if (typeof window !== "undefined") {
	const armOnFinePointer = (event: PointerEvent): void => {
		if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
		window.removeEventListener("pointermove", armOnFinePointer);
		window.removeEventListener("pointerover", armOnFinePointer);
		initTooltips();
	};
	window.addEventListener("pointermove", armOnFinePointer, { passive: true });
	window.addEventListener("pointerover", armOnFinePointer, { passive: true });
}
ensureLiquidGlass({ frostOnly: true });
initPointerLightAutoBind();
const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");
createRoot(root).render(<Root />);

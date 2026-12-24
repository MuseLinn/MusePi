/**
 * Which surface is rendering the client.
 *
 * Three answers exist because three different questions keep getting
 * conflated:
 *
 * - `isMobileShell()` (lib/capacitor) — is there a native shell around this
 *   page? Capacitor and ArkWeb both answer yes. This is the question native
 *   chrome asks: the keyboard plugin, `env(safe-area-inset-*)` fallbacks,
 *   status-bar painting, haptics, local notifications.
 * - `isMobileSurface()` here — should the page present the phone-shaped
 *   information architecture (bottom destinations, draft-first session flow,
 *   touch-sized targets)? A phone or tablet browser answers yes even though
 *   nothing native surrounds it. A narrow desktop window answers no: the
 *   pointer is fine, and dragging a window edge must not delete the desktop
 *   workspace directory.
 * - `hasNativeKeyboard()` — who owns the soft-keyboard inset. Only the native
 *   shells do (they run `resize: "none"` and report the IME height); a browser
 *   shrinks its visual viewport instead, so compensating there as well lifts
 *   the composer by a second keyboard height.
 *
 * The touch test is the primary-pointer media query, not the user agent: a
 * tablet with a trackpad and a touchscreen laptop both report `fine`, and both
 * are desktop-shaped surfaces. The width guard keeps a large tablet in
 * landscape on the multi-column layout, where the rail already carries every
 * destination and a floating bar would only cover the transcript.
 */

import type { ClientSurfaceDisplayContext } from "@musepi/pi-wire";
import { isHarmonyShell, isMobileShell, isNativeShell } from "./capacitor";

/**
 * No hovering capability — the honest finger-first signal.
 *
 * `(pointer: coarse)` is NOT the right test: on a foldable (or any laptop
 * with a touchscreen) the PRIMARY pointer is the trackpad, so the browser
 * reports `fine` while the screen still has no hover. Measured on a Huawei
 * Pura X Max: `hover: none` true, `pointer: coarse` false, `innerWidth` 940.
 * `hover: none` is what "you cannot hover here" actually means.
 */
const NO_HOVER = "(hover: none)";

/**
 * Widest viewport that still reads as a phone-shaped surface (CSS px).
 *
 * A foldable opened up reports ~940 CSS px, so the phone IA has to survive
 * past the old 840 cut — otherwise the same page shows the phone layout in
 * the shell and the desktop layout in a browser.
 */
const PHONE_MAX_WIDTH = 1100;

function mediaMatches(query: string): boolean {
	return typeof window !== "undefined" && window.matchMedia?.(query).matches === true;
}

/**
 * True on a finger-first screen in the phone/tablet size range.
 *
 * The width bound is what keeps a narrow DESKTOP window on the desktop
 * layout: dragging an editor window narrow must not delete the workspace
 * directory. The touch signal alone cannot carry that distinction — a
 * touchscreen laptop reports no-hover too.
 */
export function isTouchSurface(): boolean {
	if (typeof window === "undefined") return false;
	return mediaMatches(NO_HOVER) && window.innerWidth < PHONE_MAX_WIDTH;
}

/**
 * True when the page should present the phone information architecture:
 * a native mobile shell, or a touch-first browser narrow enough to need it.
 */
export function isMobileSurface(): boolean {
	return isMobileShell() || isTouchSurface();
}

/**
 * True when the shell around the page owns the soft-keyboard inset, i.e. the
 * page must NOT also compensate from the visual viewport.
 */
export function hasNativeKeyboard(): boolean {
	return isMobileShell();
}

/**
 * Desktop capability reported by the native shell, or null when it has not
 * reported one.
 *
 * A phone-shaped page on a real desktop window is the case this exists for:
 * HarmonyOS PC and the MatePad Edge desktop mode run the same bundle the phone
 * does, and the person there expects the desktop arrangement — the session
 * rail, a resizable column, no floating pill taking a strip off the transcript.
 *
 * Why the shell reports a COMBINATION rather than one boolean: an unfolded
 * foldable is about 940 CSS px, past the 840px cut, while its only input is a
 * finger. Width alone therefore cannot distinguish "desktop window" from "big
 * phone". The shell is the only party that can tell them apart, and it reports
 * what it knows: `desktopMode`, `pointer` and `hasHardwareKeyboard`.
 *
 * `hasHardwareKeyboard` deliberately does NOT participate in the decision. It
 * is the shell's own evidence for `desktopMode`; a WebView cannot see a
 * keyboard attach reliably (the event lags the dock event, and a soft keyboard
 * reports nothing at all), so the page must not try to infer it a second time.
 */
export interface DesktopCapability {
	desktopMode: boolean;
	/** `"fine"` for a mouse/trackpad. The shell reports it, not a media query. */
	pointer: "fine" | "coarse";
	/** The shell's own evidence; consumed by the shell, not by this page. */
	hasHardwareKeyboard: boolean;
}

let reportedDesktop: DesktopCapability | null = null;
const desktopListeners = new Set<() => void>();

/**
 * Read the last capability the native shell reported.
 *
 * Null until the shell says something. That is the correct default: a phone
 * whose shell has not reported yet must keep the phone layout rather than
 * briefly flashing a desktop one.
 */
export function reportedDesktopCapability(): DesktopCapability | null {
	return reportedDesktop;
}

/** Record what the shell reported and notify subscribers. */
export function setReportedDesktopCapability(next: DesktopCapability | null): void {
	const same =
		(next === null && reportedDesktop === null) ||
		(next !== null &&
			reportedDesktop !== null &&
			next.desktopMode === reportedDesktop.desktopMode &&
			next.pointer === reportedDesktop.pointer &&
			next.hasHardwareKeyboard === reportedDesktop.hasHardwareKeyboard);
	if (same) return;
	reportedDesktop = next;
	for (const listener of [...desktopListeners]) listener();
}

/**
 * Should this page present the desktop arrangement?
 *
 * Both halves are required: a desktop MODE with a fine pointer. A desktop mode
 * driven by a finger (a tablet docked into a keyboard-less stand) still gets
 * touch-shaped layout, and a fine pointer on a phone-shaped device (a foldable
 * with a trackpad) keeps the phone IA — the rail would cover a transcript that
 * has nowhere else to go.
 */
export function isDesktopSurface(): boolean {
	const reported = reportedDesktop;
	return reported !== null && reported.desktopMode === true && reported.pointer === "fine";
}

/** Subscribe to changes in the reported desktop capability. */
export function subscribeDesktopCapability(listener: () => void): () => void {
	desktopListeners.add(listener);
	return () => {
		desktopListeners.delete(listener);
	};
}

/**
 * True when this page can drive the camera scanner itself.
 *
 * `getUserMedia` is a web capability, not a native one, so gating the scan
 * entry on `isMobileShell()` hid it from phone browsers that have a perfectly
 * working camera and showed it inside shells that may refuse the permission.
 * The two real requirements are a secure context (the relay serves HTTPS, or
 * localhost) and a camera-backed `getUserMedia`.
 */
export function canScanQr(): boolean {
	if (typeof window === "undefined" || typeof navigator === "undefined") return false;
	return window.isSecureContext === true && typeof navigator.mediaDevices?.getUserMedia === "function";
}

/**
 * Subscribe to surface changes. Rotation, folding, an attached keyboard and a
 * resized window all move this answer, and the listener list is the same two
 * queries `isTouchSurface` reads.
 */
export function subscribeSurfaceChange(listener: () => void): () => void {
	if (typeof window === "undefined" || !window.matchMedia) return () => {};
	const queries = [NO_HOVER, `(max-width: ${PHONE_MAX_WIDTH - 1}px)`].map(query => window.matchMedia(query));
	for (const query of queries) query.addEventListener("change", listener);
	window.addEventListener("resize", listener);
	window.addEventListener("orientationchange", listener);
	return () => {
		for (const query of queries) query.removeEventListener("change", listener);
		window.removeEventListener("resize", listener);
		window.removeEventListener("orientationchange", listener);
	};
}

function detectDesktopPlatform(): string | undefined {
	if (typeof navigator === "undefined") return undefined;
	const raw = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
	if (raw.includes("win")) return "Windows";
	if (raw.includes("mac")) return "macOS";
	if (raw.includes("linux")) return "Linux";
	return undefined;
}

function detectMobilePlatform(): string | undefined {
	if (typeof navigator === "undefined") return undefined;
	const ua = (navigator.userAgent ?? "").toLowerCase();
	if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ipod") || ua.includes("ios")) return "iOS";
	if (ua.includes("android")) return "Android";
	return undefined;
}

/** Detect the first-party client surface for lightweight per-turn model provenance. */
export function detectClientSurface(): ClientSurfaceDisplayContext {
	if (isHarmonyShell()) {
		return { kind: "client-surface", surface: "harmony", platform: "HarmonyOS" };
	}
	if (isNativeShell()) {
		const platform = detectMobilePlatform();
		return { kind: "client-surface", surface: "mobile", ...(platform ? { platform } : {}) };
	}
	if (typeof window !== "undefined" && "electronAPI" in window) {
		let isMini = false;
		try {
			isMini =
				new URLSearchParams(window.location.search).get("mini") === "1" ||
				(typeof document !== "undefined" && document.querySelector(".gui-mini-chat") !== null);
		} catch {
			isMini = false;
		}
		const platform = detectDesktopPlatform();
		return {
			kind: "client-surface",
			surface: isMini ? "mini-chat" : "desktop",
			...(platform ? { platform } : {}),
		};
	}
	if (isMobileSurface()) {
		const platform = detectMobilePlatform();
		return { kind: "client-surface", surface: "mobile", ...(platform ? { platform } : {}) };
	}
	const platform = detectDesktopPlatform();
	return { kind: "client-surface", surface: "web", ...(platform ? { platform } : {}) };
}

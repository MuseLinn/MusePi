import type { MobileTab } from "../components/shell/MobileTabBar";

/**
 * What the page tells the shell, expressed as intent.
 *
 * The page must not ask "am I on HarmonyOS" — that question makes every product
 * decision a three-way branch and grows a fourth arm per platform. It asks a
 * CAPABILITY instead: if the shell offers a call, publish to it; if it does
 * not, the call is a no-op and the page carries on. Nothing here is a setting.
 */
function bridge(): NonNullable<Window["harmonyNative"]> | null {
	return (window as Window).harmonyNative ?? null;
}

/** The bridge, but only when it actually offers `name` as a callable. */
function withMethod<K extends keyof NonNullable<Window["harmonyNative"]>>(
	name: K,
): NonNullable<Window["harmonyNative"]> | null {
	const native = bridge();
	return native !== null && typeof native[name] === "function" ? native : null;
}

/**
 * CSS facts the page cannot derive from its own DOM.
 *
 * `nativeChrome` means "a native bar floats over this page, and the engine does
 * not composite blur over scrolling content" — ArkWeb shows crisp half-clipped
 * bubbles through a glass header. The page cannot detect the engine; the shell
 * can, so this is it saying so. Naming the fact rather than the platform keeps
 * the stylesheet from growing one arm per OS.
 */
export function chromeProfile(): { nativeChrome: boolean; tabBarSpace: string } {
	const nativeChrome = withMethod("setThemeColor") !== null;
	return {
		nativeChrome,
		// A native bar is taller than the web pill: it carries the shell's own
		// height plus the gesture inset. Both float over the page, so this is a
		// reservation, not a layout.
		tabBarSpace: nativeChrome ? "96px" : "76px",
	};
}

/** Mirror the current tab into a native bar that owns its own selection. */
export function mirrorActiveTab(tab: MobileTab): void {
	const native = withMethod("setActiveTab");
	if (native === null) return;
	const index = tab === "connect" ? 0 : tab === "chat" ? 1 : 2;
	try {
		native.setActiveTab?.(index);
	} catch {
		// A bridge that throws is a shell mid-teardown; nothing to mirror.
	}
}

/** Publish the live activity of the current turn (system Live View). */
export function mirrorLiveActivity(active: boolean, title: string, detail: string): void {
	const native = withMethod("setLiveView");
	if (native === null) return;
	try {
		native.setLiveView?.(active, title, detail);
	} catch {
		// Entitlement-gated on the shell side; a no-op there is expected.
	}
}

/** Report a finished turn, for shells that can reach the user out of app. */
export function mirrorTurnFinished(title: string, text: string): void {
	const native = withMethod("notify");
	if (native === null) return;
	try {
		native.notify?.(title, text);
	} catch {
		// Notifications denied: the in-app transcript is still correct.
	}
}

/** Whether the shell reports its window form, so the page can follow it. */
export function hasWindowForm(): boolean {
	return withMethod("getChromeLayout") !== null;
}

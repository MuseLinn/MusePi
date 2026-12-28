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

/**
 * Whether this shell draws its OWN connect screen and only borrows this one's
 * logic (pair-code resolution, saved hosts, scanning).
 *
 * One capability answers three questions that would otherwise each spell out
 * "and not HarmonyOS": may the page render its connect UI, may it publish the
 * guide state, and may it publish the host list. A shell that answers
 * `setConnectInfo` is a shell with a native connect page; any other shell is
 * the one that renders.
 */
export function hasConnectGuide(): boolean {
	return withMethod("setConnectInfo") !== null;
}

/** Everything a shell can ask the connect screen to do. */
export interface ConnectIntentHandlers {
	/** Pair code + optional host hint, from the native pair sheet. */
	pair(code: string, host: string): void;
	/** A pasted/typed remote link, from the native link sheet. */
	connectLink(url: string, deviceName: string): void;
	/** Connect to a row in the saved-computer list. */
	connectHost(id: string): void;
	/** Leave the guide for the session surface. */
	skip(): void;
	/** Come back to the guide from the session surface. */
	returnToGuide(): void;
	/** Open the native scanner. */
	openScanner(): void;
	/** A decoded scan result. */
	scanResult(link: string): void;
	/** Cancel an in-flight connection attempt. */
	cancelConnect?(): void;
}

const connectIntentNames = [
	"__musepiPair",
	"__musepiConnectLink",
	"__musepiConnectHost",
	"__musepiSkipConnect",
	"__musepiReturnToConnect",
	"__musepiOpenScanner",
	"__musepiScanResult",
	"__musepiCancelConnect",
] as const;

const connectIntentStack: ConnectIntentHandlers[] = [];

function activeConnectIntent(): ConnectIntentHandlers | undefined {
	return connectIntentStack[connectIntentStack.length - 1];
}

function installConnectIntentGlobals(): void {
	const w = window as unknown as Record<string, unknown>;
	w.__musepiPair = (code: string, host: string): void => activeConnectIntent()?.pair(code, host);
	w.__musepiConnectLink = (url: string, deviceName: string): void =>
		activeConnectIntent()?.connectLink(url, deviceName);
	w.__musepiConnectHost = (id: string): void => activeConnectIntent()?.connectHost(id);
	w.__musepiSkipConnect = (): void => activeConnectIntent()?.skip();
	w.__musepiReturnToConnect = (): void => activeConnectIntent()?.returnToGuide();
	w.__musepiOpenScanner = (): void => activeConnectIntent()?.openScanner();
	w.__musepiScanResult = (link: string): void => {
		// A shell can hand back an empty scan; that is a cancelled scan, not a
		// link to connect to.
		if (typeof link === "string" && link !== "") activeConnectIntent()?.scanResult(link);
	};
	w.__musepiCancelConnect = (): void => activeConnectIntent()?.cancelConnect?.();
}

function clearConnectIntentGlobals(): void {
	const w = window as unknown as Record<string, unknown>;
	for (const name of connectIntentNames) {
		delete w[name];
	}
}

/**
 * Register the shell → page connect intents. Returns the teardown.
 *
 * Uses a handler stack so `App` can hold a persistent fallback handler across
 * every tab (including the disconnected wide-window welcome overlay where
 * `ConnectScreen` is not mounted), while `ConnectScreen` pushes its UI-aware
 * handler on top while mounted. Removing `ConnectScreen`'s handler leaves
 * `App`'s handler installed instead of deleting the window globals.
 */
export function onNativeConnectIntent(handlers: ConnectIntentHandlers): () => void {
	if (!hasConnectGuide()) return () => {};
	if (connectIntentStack.length === 0) installConnectIntentGlobals();
	connectIntentStack.push(handlers);
	return () => {
		const index = connectIntentStack.lastIndexOf(handlers);
		if (index >= 0) connectIntentStack.splice(index, 1);
		if (connectIntentStack.length === 0) clearConnectIntentGlobals();
	};
}

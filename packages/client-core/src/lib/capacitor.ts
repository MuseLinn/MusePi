/**
 * Capacitor shell detection + native chrome wiring for the mobile entry.
 *
 * The desktop web entry never imports this module, so the Capacitor globals
 * stay out of the browser bundle. `isNativeShell()` is the single source of
 * truth for "are we inside the Android/iOS WebView?" — everything else that
 * needs to know (connect screen QR, notification permission, back button)
 * asks here instead of re-probing `window.Capacitor` inline.
 *
 * Native plugins are reached through their JS modules (`await import()`,
 * platform-specific modules that only exist in the shell build) — NOT
 * `window.Capacitor.plugins` (lowercase), which is not populated on real
 * Android WebViews; the runtime registry is `window.Capacitor.Plugins`
 * (capital P) and only lists JS-imported plugin modules anyway.
 *
 * HarmonyOS WebView shell uses the same module but routes through
 * `window.harmonyNative` (ArkTS javaScriptProxy) instead of Capacitor.
 * `isMobileShell()` returns true for either shell.
 */

import { dispatchBack, dispatchBackProgress, subscribeBackLayers } from "./back-stack";
import { markNativeAuthVerified } from "./biometric-auth";
import { getInsetsPlugin } from "./capacitor-plugins";
import { setNativeColorMode } from "./theme";

export interface HarmonyBridgePort {
	ready: boolean;
	origin: string;
	invoke: (action: string, params?: Record<string, string>) => Promise<string | undefined>;
	onEvent?: (fn: (event: string, payload: string) => void) => () => void;
}

declare global {
	interface Window {
		__musepiBackProgress?: (phase: string, progress: number, edge: string) => void;
		__musepiBridgePort?: HarmonyBridgePort;
		__musepiRenameHost?: (id: string, label: string) => void;
		__musepiForgetHost?: (id: string) => Promise<boolean>;
		__musepiMarkNativeAuthVerified?: (ttlMs?: number) => void;
		__musepiNativeAuthVerified?: number;
		Capacitor?: {
			/** Platform check remains false for Capacitor's browser bridge. */
			isNativePlatform?: () => boolean;
			/** Low-level bridge: call a native-registered plugin by name. */
			nativePromise?: <T = unknown>(
				pluginName: string,
				methodName: string,
				options?: Record<string, unknown>,
			) => Promise<T>;
			plugins?: {
				Keyboard?: {
					removeAllListeners: () => Promise<void>;
					addListener: (eventName: string, cb: (info: { keyboardHeight: number }) => void) => Promise<unknown>;
				};
				LocalNotifications?: unknown;
			};
			// Runtime registry of registered plugins (capital P). The
			// lowercase `plugins` above is a legacy declaration that is never
			// populated on real Android WebViews; reach plugins through the
			// JS modules or this registry instead.
			Plugins?: {
				Insets?: {
					getSystemBars: () => Promise<{ top: number; bottom: number }>;
				};
				Badge?: {
					get: () => Promise<{ count: number }>;
					set: (o: { count: number }) => Promise<void>;
					clear: () => Promise<void>;
				};
			};
		};
		/**
		 * HarmonyOS WebView shell bridge — the ArkTS javaScriptProxy object
		 * named `harmonyNative`. Methods are synchronous and return JSON
		 * strings (JavaProxy contract). Injected by the shell's
		 * Web({ javaScriptProxy }) and absent in browsers.
		 */
		harmonyNative?: {
			getSystemBars: () => string;
			/** System colour mode reported by ArkTS (`"dark"` / `"light"`). */
			getColorMode?: () => string;
			/** Push the page's resolved scheme to the native window/bars. */
			setThemeColor?: (dark: boolean) => void;
			/**
			 * Push the resolved accent as `#RRGGBB`. The native TabBar and rail
			 * cannot read the page's CSS variables, so without this they keep a
			 * hard-coded brand gold while the page shows whatever preset the
			 * user picked — two accents in one screen.
			 */
			setAccentColor?: (hex: string) => void;
			/**
			 * `{key: value}` of every preference the shell has stored (`theme`,
			 * `accent`, `fontScale`, `locale`, `tabBarMaterial`). Empty object on
			 * a fresh install → the page migrates its localStorage values in.
			 */
			getPrefs?: () => string;
			/** Persist one preference in the shell's store (native settings). */
			setPref?: (key: string, value: string) => void;
			/** `{theme,brand,mono,ocean,jade}` → hex, for the native swatch row. */
			setAccentPalette?: (json: string) => void;
			/** `{dark,bg,sidebar,card,fg,muted,accent,border}` → concrete hex palette. */
			setThemePalette?: (json: string) => void;
			getBadge: () => string;
			setBadgeCount: (count: number) => void;
			clearBadge: () => void;
			consumeDeepLink: () => string;
			/**
			 * Mirror of the page's back-layer depth. `onBackPress()` in ArkTS is
			 * synchronous and cannot await `runJavaScript`, so the page pushes the
			 * number on every register/unregister change and the shell decides
			 * from it whether back belongs to the app (a sheet/panel/rail is open)
			 * or to the system. Optional: older shells simply never call it.
			 */
			setBackDepth?: (depth: number) => void;
			/** Mirrors the page's bottom-tab destination in the native Tabs bar. */
			setActiveTab?: (index: number) => void;
			/** `"rail"` when the shell moved its destinations to a side rail
			 *  (tablet / unfolded foldable / landscape), `"bottom"` otherwise.
			 *  The page reserves the rail's width instead of the bar's height. */
			getChromeLayout?: () => string;
			/**
			 * `{width, height, fold, rail}` — the HarmonyOS width breakpoint
			 * (`xs|sm|md|lg|xl`), the aspect-ratio breakpoint (`flat|square|tall`),
			 * the fold form (`unknown|folded|expanded|half|dual`) and the rail
			 * width in vp. Layout follows the window, not the device, so this is
			 * the only device-shape signal the page consumes.
			 */
			getWindowForm?: () => string;
			/** Hide the native bar under a full-screen overlay (QR scanner). */
			setTabBarVisible?: (visible: boolean) => void;
			/** System permission page for the camera (denied-once recovery). */
			openCameraSettings?: () => void;
			/** `{origin, auth}` of the last camera request — bring-up diagnostics. */
			getCameraDiagnostics?: () => string;
			/** Bar material thickness: 0 regular / 1 thin / 2 ultra-thin. */
			setTabBarMaterial?: (style: number) => void;
			/**
			 * Mirror of everything the NATIVE composer bar renders.
			 *
			 * The composer is moving out of the WebView: it has to share a row
			 * with the native tab bar, and cross-boundary layout only stays
			 * honest if one side owns each fact. The page still owns the session
			 * (drafts, streaming, queue, model, attachments) because that state
			 * is the collab client; the native bar is a view. This pushes the
			 * view's inputs, and `window.__musepiComposer` carries its intents
			 * back. JSON because the payload grows faster than a positional
			 * signature survives.
			 *
			 * `{draft, placeholder, canSend, streaming, queueCount, modelLabel,
			 *   thinkingLabel, attachments:[{id,name,state}], voice:{state,level}}`
			 */
			setComposerState?: (json: string) => void;
			/**
			 * Mirror of the active session header for the native HarmonyOS
			 * floating glass title bar and native Menu popovers. The page
			 * stays the single source of truth; `window.__musepiHeader` carries
			 * button/menu intents back.
			 */
			setHeaderState?: (json: string) => void;
			/** Native半模态 sheet for the pair-code form. */
			openPairSheet?: () => void;
			/** Native半模态 sheet for the remote-link form. */
			openLinkSheet?: () => void;
			/** Close the connect sheet after the page accepted a submission.
			 *  Rejections keep it open so the values can be corrected. */
			closeConnectSheet?: () => void;
			/**
			 * Native session switcher. The page owns the list and its localized
			 * text; the sheet only renders and reports the chosen row, so the
			 * native list never needs i18n or session state of its own.
			 */
			openSessionsSheet?: (payload: string) => void;
			/** Refresh the rows of an open session sheet (session list changed). */
			setSessions?: (payload: string) => void;
			/**
			 * Mirror the connect guide into the native connect page (tab 0):
			 * `{skipped, offline, error}` — the page owns connect state.
			 */
			setConnectInfo?: (payload: string) => void;
			/**
			 * Public metadata of the saved computers for the native connect
			 * page: `[{id, label, subtitle}]`. Credentials never leave the page.
			 */
			setHosts?: (payload: string) => void;
			/**
			 * HarmonyOS Live View（实况窗）capsule: `active` mirrors the agent's
			 * working state. No-ops when the Live View entitlement is closed, so
			 * callers never need to probe for support.
			 */
			setLiveView?: (active: boolean, title: string, detail: string, phase?: string, approvalJson?: string) => void;
			/**
			 * System notification. The session socket does not survive the app
			 * going to the background (the platform cuts TCP without a working
			 * long task), so anything the user must learn while away — a turn
			 * that finished, a prompt that is waiting — goes through here.
			 * Silently does nothing when the user has not allowed
			 * notifications, so callers never need to probe.
			 * `uri` is the tap target (`musepi://…`); `notifyId` keeps distinct
			 * events from replacing each other.
			 */
			notify?: (title: string, text: string, uri?: string, notifyId?: number) => void;
			/**
			 * One tactile pulse, clamped shell-side. `haptics.ts` prefers
			 * this rung on HarmonyOS: ArkWeb's `navigator.vibrate` is not
			 * wired to the system vibrator there.
			 */
			vibrate?: (ms: number) => void;
			/** Semantic haptic preset (`tap` | `select` | `toggle` | …). */
			haptic?: (kind: string) => void;
			/**
			 * Write plain text to the system clipboard. ArkWeb's async
			 * Clipboard API is gesture/permission-bound, so the copy path
			 * prefers this rung when the shell offers it. Resolves instead
			 * of rejecting.
			 */
			setClipboard?: (text: string) => Promise<boolean>;
			putCredential?: (key: string, secret: string) => Promise<boolean>;
			getCredential?: (key: string) => Promise<string | null>;
			deleteCredential?: (key: string) => Promise<boolean>;
			authenticate?: (title?: string, subtitle?: string) => Promise<boolean> | boolean;
			isAuthAvailable?: () => Promise<boolean> | boolean;
			getSpeechCapabilities?: () => unknown;
			startDictation?: (locale?: string) => Promise<boolean> | boolean;
			stopDictation?: () => void;
			speakText?: (text: string, locale?: string, rate?: number, pitch?: number) => Promise<boolean> | boolean;
			stopSpeaking?: () => void;
			reportSettingsAgentResult?: (json: string, requestId: string) => void;
			consumePendingShare?: () => string;
			consumePendingApprovalAction?: () => string;
			/**
			 * API 26 ImageSRAnalyzer capability JSON: `{available, api, reason}`.
			 * Absent or `available: false` hides the preview enhance control.
			 */
			getImageSrCapability?: () => string | Promise<string>;
			/** Super-resolve one data-URL image; JSON result with 4× pixels or an error. */
			superResolveImage?: (dataUrl: string) => string | Promise<string>;
			cancelImageSr?: () => void;
		};
	}
}

/** True only in the native WebView, not in Capacitor's browser bridge. */
export function isNativeShell(): boolean {
	return typeof window !== "undefined" && window.Capacitor?.isNativePlatform?.() === true;
}

/** True inside the HarmonyOS WebView shell (ArkTS javaScriptProxy present). */
export function isHarmonyShell(): boolean {
	return typeof window !== "undefined" && window.harmonyNative != null;
}

/** True in any mobile shell (Capacitor or HarmonyOS WebView). */
export function isMobileShell(): boolean {
	return isNativeShell() || isHarmonyShell();
}

/**
 * Current soft-keyboard height in CSS px, as tracked by the shell bridges
 * (`mobile.tsx` writes `--mp-keyboard-inset` from the Keyboard plugin, the
 * visualViewport fallback, or ArkTS). Returns 0 when no IME is up.
 */
export function keyboardInsetPx(): number {
	if (typeof document === "undefined") return 0;
	const raw = document.documentElement.style.getPropertyValue("--mp-keyboard-inset");
	const px = Number.parseFloat(raw);
	return Number.isFinite(px) && px > 0 ? px : 0;
}

/**
 * Publish a keyboard inset from a native shell bridge. Writes the CSS
 * variable the composer and header consume, and the `sh-ime-open` class the
 * bottom strip keys off — with the keyboard up the tab bar sits behind the
 * IME, so its reserved strip would leave a dead gap above the keys.
 */
export function setKeyboardInset(px: number): void {
	if (typeof document === "undefined") return;
	const height = Number.isFinite(px) && px > 0 ? px : 0;
	const root = document.documentElement;
	root.style.setProperty("--mp-keyboard-inset", `${height}px`);
	root.classList.toggle("sh-ime-open", height > 0);
}

/**
 * Close the soft keyboard if one is up. Returns true when a keyboard was
 * dismissed, so the caller can consume the interaction.
 */
export function dismissKeyboardIfOpen(): boolean {
	if (keyboardInsetPx() <= 0) return false;
	const focused = document.activeElement;
	if (focused instanceof HTMLElement) focused.blur();
	return true;
}

/** True when the HarmonyOS exact-origin `WebMessagePort` adapter is attached. */
export function hasHarmonyBridgePort(): boolean {
	if (typeof window === "undefined") return false;
	const port = window.__musepiBridgePort;
	return Boolean(port && port.ready === true && typeof port.invoke === "function");
}

function readHarmonyBridgePort(): HarmonyBridgePort | null {
	if (!hasHarmonyBridgePort()) return null;
	return window.__musepiBridgePort ?? null;
}

/** Write a credential via `window.__musepiBridgePort` when attached, else `harmonyNative`. */
export async function putHarmonyCredential(key: string, secret: string): Promise<boolean> {
	const port = readHarmonyBridgePort();
	if (port) {
		try {
			const raw = await port.invoke("credential.put", { key, secret });
			return raw === undefined ? true : JSON.parse(raw) === true;
		} catch {
			// Fall back to harmonyNative proxy below.
		}
	}
	const native = window.harmonyNative as { putCredential?: (k: string, s: string) => Promise<boolean> } | undefined;
	if (typeof native?.putCredential === "function") {
		return native.putCredential(key, secret);
	}
	return false;
}

/** Read a credential via `window.__musepiBridgePort` when attached, else `harmonyNative`. */
export async function getHarmonyCredential(key: string): Promise<string | null> {
	const port = readHarmonyBridgePort();
	if (port) {
		try {
			const raw = await port.invoke("credential.get", { key });
			if (raw === undefined) return null;
			const parsed = JSON.parse(raw) as unknown;
			return typeof parsed === "string" ? parsed : null;
		} catch {
			// Fall back to harmonyNative proxy below.
		}
	}
	const native = window.harmonyNative as { getCredential?: (k: string) => Promise<string | null> } | undefined;
	if (typeof native?.getCredential === "function") {
		return native.getCredential(key);
	}
	return null;
}

/** Delete a credential via `window.__musepiBridgePort` when attached, else `harmonyNative`. */
export async function deleteHarmonyCredential(key: string): Promise<boolean> {
	const port = readHarmonyBridgePort();
	if (port) {
		try {
			const raw = await port.invoke("credential.delete", { key });
			return raw === undefined ? true : JSON.parse(raw) === true;
		} catch {
			// Fall back to harmonyNative proxy below.
		}
	}
	const native = window.harmonyNative as { deleteCredential?: (k: string) => Promise<boolean> } | undefined;
	if (typeof native?.deleteCredential === "function") {
		return native.deleteCredential(key);
	}
	return false;
}

/** Authenticate via `window.__musepiBridgePort` when attached, else `harmonyNative`. */
export async function authenticateHarmonyViaPort(title?: string): Promise<boolean> {
	const port = readHarmonyBridgePort();
	if (port) {
		try {
			const raw = await port.invoke("auth.authenticate", title ? { title } : {});
			return raw !== undefined && JSON.parse(raw) === true;
		} catch {
			// Fall back to harmonyNative proxy below.
		}
	}
	const native = window.harmonyNative as { authenticate?: (t?: string) => Promise<boolean> } | undefined;
	if (typeof native?.authenticate === "function") {
		return native.authenticate(title);
	}
	return false;
}

/**
 * Mirror the page's back-layer depth to whichever native shell is active:
 * HarmonyOS `harmonyNative.setBackDepth` and Android `Insets.setBackDepth`.
 */
export function setNativeBackDepth(depth: number): void {
	const safeDepth = Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : 0;
	if (isHarmonyShell()) {
		try {
			window.harmonyNative?.setBackDepth?.(safeDepth);
		} catch {
			// bridge not ready yet — the next change re-syncs
		}
	}
	if (isNativeShell()) {
		try {
			const insets = getInsetsPlugin();
			if (typeof insets?.setBackDepth === "function") {
				void Promise.resolve(insets.setBackDepth({ depth: safeDepth })).catch(() => {});
				return;
			}
			void window.Capacitor?.nativePromise?.("Insets", "setBackDepth", { depth: safeDepth })?.catch?.(() => {});
		} catch {
			// older Android shell without setBackDepth
		}
	}
}

/**
 * Wire the Android hardware back key to the app's layer stack.
 *
 * Capacitor's default back behavior pops WebView history and eventually
 * finishes the activity — which would exit the app with the agents rail,
 * a panel, or the agent drawer still open. Instead: dismiss an open keyboard,
 * then dispatch through the shared layer stack (`dispatchBack` in
 * ./back-stack); if a layer consumed the press, stop here. Otherwise pop hash
 * history (deep-link entries) first, then exit.
 *
 * The keyboard step is not optional: Android's own back gesture hides the IME
 * before anything else, but Capacitor intercepts the key at the Activity, so
 * without it "back to put the keyboard away" closed a sheet — or, on the
 * draft screen where no layer is active and WebView history is empty,
 * quit the app with the keyboard still up.
 *
 * Desktop web never calls this — browsers keep their own history semantics.
 * HarmonyOS shell: back is handled in ArkTS onBackPress -> accessStep(); the
 * ArkTS side must do the same IME check.
 */
export async function setupAndroidBackHandler(): Promise<void> {
	if (!isNativeShell()) return;
	// Platform-specific module: the App plugin only exists in the shell —
	// static import would pull it into the desktop web bundle (and it is not
	// part of the peer-client dependency tree's runtime surface).
	const { App } = await import("@capacitor/app");
	void App.addListener("backButton", ({ canGoBack }) => {
		// IME first (Android convention): one press hides the keyboard, the
		// next one acts on the layer stack.
		if (dismissKeyboardIfOpen()) return;
		// Layer-stack dispatch: every modal (agent drawer, sessions sheet,
		// server switcher, rail, panel, QR scanner) registered its own close
		// handler; the topmost consumes the press first. Only when no layer
		// claims it do we fall through to history / exit.
		if (dispatchBack()) return;
		if (canGoBack) {
			window.history.back();
		} else {
			void App.exitApp();
		}
	});
	window.__musepiBackProgress = (phase: string, progress: number, edge: string): void => {
		if (phase !== "start" && phase !== "progress" && phase !== "cancel" && phase !== "commit") return;
		if (edge !== "left" && edge !== "right") return;
		if (typeof progress !== "number" || !Number.isFinite(progress)) return;
		dispatchBackProgress({ phase, progress, edge });
	};
	subscribeBackLayers(depth => setNativeBackDepth(depth));
}
/**
 * DOM event carrying a native deep link (musepi://connect?link=<collab link>)
 * delivered by the OS — opened from a notification, a QR scanner, or a
 * `musepi://` URL. The app listener connects to the collab link directly,
 * bypassing the connect screen.
 */
export const DEEP_LINK_EVENT = "musepi:deep-link";

/**
 * A launcher shortcut was used (`musepi://shortcut?action=<action>`).
 *
 * Separate from DEEP_LINK_EVENT because the two carry different payloads: a
 * deep link names a collab room to join, a shortcut names an in-app
 * destination to open. Folding them into one event would force every listener
 * to check the shape before it could act.
 */
export const SHORTCUT_EVENT = "musepi:shortcut";

/**
 * The destination changed: close any transient popover.
 *
 * A menu or popover belongs to the screen it was opened on. Leaving one open
 * across a destination change shows a menu that owns no row on the new screen —
 * measured on device: tapping a tab under the header's "more" menu navigated to
 * Settings and left the menu floating over it, with its scrim still eating
 * taps. The same happens without a tap when the tab auto-switches on
 * connect/disconnect, so the dismissal cannot live in the tab handler alone.
 */
export const DISMISS_TRANSIENT_EVENT = "musepi:dismiss-transient";

/**
 * Route one ArkTS launch URI to the listener that understands it.
 *
 * Supported shapes:
 *  - `musepi://pair?...`
 *  - `musepi://connect?link=...` or `musepi://connect?url=...`
 *  - `musepi://chat`
 *  - `musepi://session/<id>`
 *  - `musepi://sessions?focus=...`
 *  - `musepi://shortcut?action=...`
 *  - `musepi://intent?action=ask&prompt=...` / `action=continue&sessionId=...` / `action=workbench`
 *  - `musepi://approval?requestId=...&approve=1|0`
 */
export function dispatchHarmonyIntent(raw: string): void {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return; // malformed
	}
	if (parsed.protocol !== "musepi:") return;

	const host = parsed.hostname.toLowerCase();
	if (host === "pair") {
		pendingDeepLink = raw;
		window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link: raw } }));
		return;
	}

	if (host === "connect") {
		const link = parsed.searchParams.get("link") ?? parsed.searchParams.get("url");
		if (!link) return;
		pendingDeepLink = link;
		window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link } }));
		return;
	}

	if (host === "chat") {
		pendingDeepLink = "musepi://chat";
		window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link: "musepi://chat" } }));
		return;
	}

	if (host === "session") {
		const sessionId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
		const target = sessionId ? `musepi://session/${sessionId}` : `musepi://session${parsed.pathname}`;
		pendingDeepLink = target;
		window.dispatchEvent(
			new CustomEvent(DEEP_LINK_EVENT, {
				detail: { link: target, ...(sessionId ? { sessionId } : {}) },
			}),
		);
		return;
	}

	if (host === "approval") {
		const requestId = parsed.searchParams.get("requestId")?.trim() ?? "";
		const approveRaw = (parsed.searchParams.get("approve") ?? "").trim().toLowerCase();
		if (requestId !== "") {
			window.dispatchEvent(
				new CustomEvent("musepi:approval-action", {
					detail: { requestId, approve: approveRaw === "1" || approveRaw === "true" },
				}),
			);
		}
		dispatchShortcutAction("sessions", { focus: "approval" });
		return;
	}

	if (host === "sessions") {
		const focus = parsed.searchParams.get("focus") ?? undefined;
		dispatchShortcutAction("sessions", focus ? { focus } : undefined);
		return;
	}

	if (host === "intent" || host === "shortcut") {
		const action = parsed.searchParams.get("action");
		if (!action) return;
		const prompt = parsed.searchParams.get("prompt") ?? undefined;
		const sessionId = parsed.searchParams.get("sessionId") ?? undefined;
		const focus = parsed.searchParams.get("focus") ?? undefined;
		dispatchShortcutAction(action, {
			...(prompt !== undefined ? { prompt } : {}),
			...(sessionId !== undefined ? { sessionId } : {}),
			...(focus !== undefined ? { focus } : {}),
		});
		return;
	}

	const link = parsed.searchParams.get("link") ?? parsed.searchParams.get("url");
	if (link) {
		pendingDeepLink = link;
		window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link } }));
		return;
	}

	const action = parsed.searchParams.get("action");
	if (action) {
		dispatchShortcutAction(action);
	}
}

/**
 * Result of a native session sheet gesture, delivered by the ArkTS shell:
 * `pick` (with the chosen id), `new`, `settings`, `hosts`, or `closed` when
 * the sheet was dismissed. The header owns the list, so the sheet only ever
 * reports an intent back.
 */
export const SESSION_ACTION_EVENT = "musepi:session-action";

/** Geometry rect (WebView viewport coordinates) passed across the native bridge. */
export interface MorphRectPayload {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Safely parse a JSON-encoded source rect from the HarmonyOS session sheet. */
export function parseMorphRectJson(raw: string | undefined): MorphRectPayload | undefined {
	if (typeof raw !== "string" || raw.trim() === "") return undefined;
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const left = parsed.left;
		const top = parsed.top;
		const width = parsed.width;
		const height = parsed.height;
		if (
			typeof left !== "number" ||
			typeof top !== "number" ||
			typeof width !== "number" ||
			typeof height !== "number" ||
			!Number.isFinite(left) ||
			!Number.isFinite(top) ||
			!Number.isFinite(width) ||
			!Number.isFinite(height) ||
			width <= 0 ||
			height <= 0
		) {
			return undefined;
		}
		return { left, top, width, height };
	} catch {
		return undefined;
	}
}

/** Detail carried by `SESSION_ACTION_EVENT`. */
export interface SessionActionDetail {
	type:
		| "pick"
		| "new"
		| "settings"
		| "hosts"
		| "openBot"
		| "openGroup"
		| "deleteBot"
		| "deleteGroup"
		| "deleteSession"
		| "createBot"
		| "createGroup"
		| "markRead"
		| "markUnread"
		| "markAllRead"
		| "rename"
		| "fork"
		| "pin"
		| "unpin"
		| "closed";
	id: string;
	/** Optional viewport-space source rect for bridged shared-element flights. */
	originRect?: MorphRectPayload;
}

/** The native sheet actions the page accepts; anything else reads as dismissed. */
const SESSION_ACTION_TYPES: ReadonlySet<string> = new Set([
	"pick",
	"new",
	"settings",
	"hosts",
	"openBot",
	"openGroup",
	"deleteBot",
	"deleteGroup",
	"deleteSession",
	"createBot",
	"createGroup",
	"markRead",
	"markUnread",
	"markAllRead",
	"rename",
	"fork",
	"pin",
	"unpin",
]);

/**
 * Deep link that arrived before the app's event listener mounted (cold start:
 * the boot splash delays React mount past Capacitor's appUrlOpen replay).
 * `consumePendingDeepLink()` drains it once on mount; later links flow
 * through DEEP_LINK_EVENT.
 */
let pendingDeepLink: string | null = null;
let pendingShortcut: string | null = null;

function dispatchShortcutAction(action: string, extra?: { prompt?: string; sessionId?: string; focus?: string }): void {
	pendingShortcut = action;
	window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: { action, ...extra } }));
}

/** Drain the pre-mount deep link (returns it at most once). */
export function consumePendingDeepLink(): string | null {
	const link = pendingDeepLink;
	pendingDeepLink = null;
	return link;
}

/**
 * Drain a pre-mount launcher shortcut or Android home-widget action.
 * When `match` is provided, leaves non-matching actions buffered so a deeper
 * layer (e.g. Session mounting after auto-restore) can claim them.
 */
export function consumePendingShortcut(match?: readonly string[]): string | null {
	if (!pendingShortcut) return null;
	if (match && !match.includes(pendingShortcut)) return null;
	const action = pendingShortcut;
	pendingShortcut = null;
	return action;
}

/**
 * Wire the native deep-link channel.
 *
 * Android: the `musepi://` intent filter (see AndroidManifest.xml) delivers
 * `appUrlOpen` on cold start (via the intent stash) and warm start.
 * HarmonyOS: the UIAbility's onNewWant/onCreate store the URI; the JS side
 * drains via harmonyNative.consumeDeepLink() or receives push via
 * window.__harmonyDeepLink callback.
 *
 * The URL shape is `musepi://connect?link=<url-encoded collab ws link>`.
 * Desktop web never calls this — browsers use the hash deep link instead.
 */
export async function setupDeepLinkHandler(): Promise<void> {
	if (isNativeShell()) {
		const { App } = await import("@capacitor/app");
		const handle = (url: string): void => {
			try {
				const parsed = new URL(url);
				if (parsed.protocol !== "musepi:") return;
				const host = parsed.hostname.toLowerCase();
				if (host === "shortcut") {
					const action = parsed.searchParams.get("action");
					if (action) dispatchShortcutAction(action);
					return;
				}
				if (host === "new") {
					dispatchShortcutAction("new-session");
					return;
				}
				if (host === "sessions") {
					const focus = parsed.searchParams.get("focus") ?? undefined;
					dispatchShortcutAction("sessions", focus ? { focus } : undefined);
					return;
				}
				if (host === "chat") {
					pendingDeepLink = "musepi://chat";
					window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link: "musepi://chat" } }));
					return;
				}
				if (host === "session") {
					const sessionId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
					const target = sessionId ? `musepi://session/${sessionId}` : `musepi://session${parsed.pathname}`;
					pendingDeepLink = target;
					window.dispatchEvent(
						new CustomEvent(DEEP_LINK_EVENT, {
							detail: { link: target, ...(sessionId ? { sessionId } : {}) },
						}),
					);
					return;
				}
				if (host === "pair") {
					pendingDeepLink = url;
					window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link: url } }));
					return;
				}
				if (host === "connect") {
					const link = parsed.searchParams.get("link") ?? parsed.searchParams.get("url");
					if (!link) return;
					pendingDeepLink = link;
					window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link } }));
				}
			} catch {
				// malformed deep link — ignore
			}
		};
		void App.addListener("appUrlOpen", (data: { url: string }) => handle(data.url));
		void App.getLaunchUrl().then(launch => {
			if (launch?.url) handle(launch.url);
		});
	}

	if (isHarmonyShell()) {
		// HarmonyOS reports the authoritative system colour mode through the
		// bridge. `prefers-color-scheme` inside ArkWeb only tracks the OS once
		// the shell sets `.darkMode(WebDarkMode.Auto)`; native wins when both
		// exist, and the follow-system preference stays correct even while the
		// web engine is still warming up.
		try {
			const mode = window.harmonyNative?.getColorMode?.();
			if (mode === "dark" || mode === "light") setNativeColorMode(mode);
		} catch {
			// older shell without the colour-mode method — matchMedia stands in
		}
		(window as unknown as Record<string, unknown>).__harmonyColorMode = (raw: string): void => {
			if (raw === "dark" || raw === "light") setNativeColorMode(raw);
		};

		// Cold start: drain the pending want URI stored by EntryAbility.
		try {
			const raw = window.harmonyNative!.consumeDeepLink();
			if (raw) {
				dispatchHarmonyIntent(raw);
			}
		} catch {
			// bridge not ready — rely on WebView warm-start push
		} // Warm-start deep links are pushed from ArkTS via
		// controller.runJavaScript('window.__harmonyDeepLink("...")').
		// Register the handler once.
		(window as unknown as Record<string, unknown>).__harmonyDeepLink = (raw: string): void => {
			dispatchHarmonyIntent(raw);
		};
		// Also register the keyboard callback from ArkTS.
		(window as unknown as Record<string, unknown>).__harmonyKeyboard = (height: number): void => {
			setKeyboardInset(height);
			const el = document.activeElement;
			if (el instanceof HTMLElement && el.closest(".sh-connect")) {
				el.scrollIntoView({ block: "center", behavior: "smooth" });
			}
		};
		// Back-key entry point. The ArkTS page cannot await `runJavaScript`, so
		// it only calls in here when its mirrored depth says a layer is open;
		// this closes exactly one layer (back-stack semantics), the same
		// `dispatchBack()` the Capacitor `backButton` listener uses.
		(window as unknown as Record<string, unknown>).__harmonyBack = (): boolean => dispatchBack();
		// Native session sheet gestures. The sheet renders localized strings the
		// page handed it, so the reply is just the intent plus the chosen id
		// (and an optional JSON-encoded source rect for bridged FLIP flights).
		(window as unknown as Record<string, unknown>).__musepiSessionAction = (
			type: string,
			id: string,
			rectJson?: string,
		): void => {
			const originRect = parseMorphRectJson(rectJson);
			const detail: SessionActionDetail = {
				type: SESSION_ACTION_TYPES.has(type) ? (type as SessionActionDetail["type"]) : "closed",
				id: id,
				...(originRect ? { originRect } : {}),
			};
			window.dispatchEvent(new CustomEvent(SESSION_ACTION_EVENT, { detail: detail }));
		};
		// Single-layer live blur discipline: suspend underlying WebView
		// backdrop-filter while a native ArkUI half-sheet owns the top glass.
		(window as unknown as Record<string, unknown>).__musepiNativeModal = (open: boolean): void => {
			if (open === true) {
				document.documentElement.dataset.nativeModalOpen = "true";
			} else {
				delete document.documentElement.dataset.nativeModalOpen;
			}
		};
		window.__musepiMarkNativeAuthVerified = (ttlMs?: number): void => {
			markNativeAuthVerified(ttlMs);
		};
		// Keep the shell's copy of the depth current. HarmonyOS `onBackPress()`
		// consults it synchronously (see the interface note above); the first
		// call also seeds the shell on boot.
		subscribeBackLayers(depth => setNativeBackDepth(depth));
		// Native host management callbacks pushed by ArkTS. Loaded lazily so
		// importing `capacitor.ts` (e.g. from `notify.ts`) never pulls `hosts`
		// or `i18n` into minimal shell/test contexts, and awaited after the
		// synchronous handlers above are installed.
		const { forgetHostById, renameHostById } = await import("./hosts");
		window.__musepiRenameHost = (id: string, label: string): void => {
			renameHostById(id, label);
		};
		window.__musepiForgetHost = (id: string): Promise<boolean> => {
			return forgetHostById(id);
		};
	}
}

/**
 * Notification-tap routing: LocalNotifications fires
 * `localNotificationActionPerformed` when the user taps a scheduled
 * notification (including cold start — the plugin replays the pending
 * action). The schedule payload carries `extra.link`; route it through the
 * same DEEP_LINK_EVENT the musepi:// handler uses.
 *
 * HarmonyOS: notification-tap routing is handled by EntryAbility's
 * onNewWant (the notification Intent carries the URI). Deep links from
 * notifications arrive through the same setupDeepLinkHandler path.
 */
export async function setupNotificationTapHandler(): Promise<void> {
	if (!isNativeShell()) return;
	const { LocalNotifications } = await import("@capacitor/local-notifications");
	void LocalNotifications.addListener("localNotificationActionPerformed", action => {
		const link = (action.notification.extra as { link?: string } | undefined)?.link;
		if (link) {
			window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: { link } }));
		}
	});
}

/**
 * The settled-reply watcher's notification id (app.tsx). Reusing it makes
 * a later turn REPLACE that card rather than stack one per turn. The
 * notify.ts dispatcher posts under its own per-event ids
 * (NATIVE_NOTIFICATION_IDS there) so an approval card is never overwritten
 * by a completion card — same-source replaces, different sources coexist.
 */
export const MOBILE_NOTIFICATION_ID = 1;

let notificationLinkValue: string | null = null;

/** The connect link notifications should carry when they name no session. */
export function setNotificationLink(link: string | null): void {
	notificationLinkValue = link;
}

export function notificationLink(): string | null {
	return notificationLinkValue;
}

/**
 * Native system-bar insets in dp/vp (CSS px). `left`/`right` exist because a
 * landscape cutout sits on the side; a shell that cannot report them leaves
 * them undefined and the CSS falls back to env(safe-area-inset-*).
 */
export type NativeInsets = { top: number; bottom: number; left?: number; right?: number; ime?: number };

/**
 * Fetch system-bar insets from the active shell. Returns dp/vp values
 * matching CSS px. Returns undefined when neither shell is available.
 */
export async function getSystemBarInsets(): Promise<NativeInsets | undefined> {
	if (isHarmonyShell()) {
		try {
			const raw = window.harmonyNative!.getSystemBars();
			const parsed = JSON.parse(raw) as NativeInsets;
			// A zero top inset is legitimate (no status bar / free window), but
			// another edge may still be non-zero — do not discard the rest.
			if (
				parsed != null &&
				(parsed.top > 0 || parsed.bottom > 0 || (parsed.left ?? 0) > 0 || (parsed.right ?? 0) > 0)
			) {
				return parsed;
			}
		} catch {
			// plugin absent — fall through to Capacitor
		}
	}
	if (isNativeShell()) {
		try {
			const insets = getInsetsPlugin();
			if (typeof insets?.getSystemBars === "function") {
				return await insets.getSystemBars();
			}
			return (await window.Capacitor?.nativePromise?.("Insets", "getSystemBars")) as
				{ top: number; bottom: number } | undefined;
		} catch {
			// plugin absent — fall through
		}
	}
	return undefined;
}

/**
 * The registered badge plugin, or its native bridge.
 *
 * `window.Capacitor.Plugins` only gains an entry after `registerPlugin("Badge")`
 * — nothing in the app calls it, so reading `Plugins.Badge` directly was always
 * undefined and every badge update silently failed. `nativePromise` reaches a
 * plugin the native shell registered in `capacitor.plugins.json` without the
 * proxy needing to exist.
 */
interface BadgeBridge {
	get: () => Promise<{ count: number }>;
	set: (options: { count: number }) => Promise<void>;
	clear: () => Promise<void>;
}

function badgeBridge(): BadgeBridge | null {
	const cap = window.Capacitor as unknown as {
		Plugins?: Record<string, unknown>;
		nativePromise?: <O, R>(pluginName: string, methodName: string, options?: O) => Promise<R>;
	};
	const registered = cap.Plugins?.Badge as BadgeBridge | undefined;
	if (registered) return registered;
	const nativePromise = cap.nativePromise;
	if (typeof nativePromise !== "function") return null;
	return {
		get: () => nativePromise<Record<string, never>, { count: number }>("Badge", "get", {}),
		set: options => nativePromise<{ count: number }, void>("Badge", "set", options),
		clear: () => nativePromise<Record<string, never>, void>("Badge", "clear", {}),
	};
}

/**
 * Launcher icon badge (unread count) — Capacitor ShortcutBadger or
 * Harmony BadgeManager. Silently no-ops on unsupported launchers.
 */
export async function incrementBadge(): Promise<void> {
	if (!isMobileShell()) return;
	try {
		if (isHarmonyShell()) {
			const raw = window.harmonyNative!.getBadge();
			const { count } = JSON.parse(raw) as { count: number };
			window.harmonyNative!.setBadgeCount(count + 1);
			return;
		}
		if (isNativeShell()) {
			const badge = badgeBridge();
			if (!badge) return;
			const { count } = await badge.get();
			await badge.set({ count: count + 1 });
		}
	} catch {
		// launcher without badge support — silent
	}
}

/** Clear the launcher badge (foreground return / all read). */
export async function clearBadge(): Promise<void> {
	if (!isMobileShell()) return;
	try {
		if (isHarmonyShell()) {
			window.harmonyNative!.clearBadge();
			return;
		}
		if (isNativeShell()) {
			await badgeBridge()?.clear();
		}
	} catch {
		// launcher without badge support — silent
	}
}

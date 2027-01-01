/**
 * 托管浏览器渲染端宿主状态。
 *
 * 页面是 **DOM 里的 `<webview>`**(OOPIF):标签、导航、可见性都归渲染端;
 * 主进程只保留 CDP 桥(9230)、分区策略与活动台账(见 `electron/managed-browser.cjs`)。
 *
 * 实测约束(Electron 43,勿改):
 * - `<webview>` 在 DOM 中被移动会**销毁 guest**(元素留在 DOM 里成死壳)⇒ 元素必须挂在
 *   同一个稳定父节点下,永不 reparent、永不卸载。
 * - 隐藏只能用 `opacity` 或叠放:`display:none` / 移出视口会让 `capturePage()` **永不返回**,
 *   零尺寸返回空图 —— agent 截图会挂死或拿到空帧。
 * - 元素以 `src` 定值创建;后台标签的 imperative 导航不可靠,创建后一律走 `loadURL()`。
 */
import type {
	ElectronAPI,
	ManagedBrowserActivity,
	ManagedBrowserConfirmRequest,
	ManagedBrowserUploadRequest,
} from "./electron";

/** The desktop bridge, or null in a plain browser (peer web never has one). */
function electronApi(): ElectronAPI | undefined {
	return (window as unknown as { electronAPI?: ElectronAPI }).electronAPI;
}

// ── Guest-unmount race guard(启动时装配,一次)───────────────────────────
//
// 实测竞态(Electron 43,压测下 12/12 复现):主进程 closeTab 销毁 guest 后,
// 渲染端才收到 close 推送并卸载元素,Electron webview 的 disconnectedCallback
// 按 guestInstanceId 反查主进程注册表失败,同步抛出 "Invalid guestInstanceId"
// —— 抛在 React commit 的 removeChild 里,unwind 整棵树进错误边界,GUI 崩溃。
// 主修复在 managed-browser.cjs(dispose 推迟到渲染端真实卸载之后);这里是兜底:
// 该异常的 DOM 变更已完成(detach 先于回调抛出),只吞这一个精确错误,其余照常上抛。
try {
	const originalRemoveChild = Node.prototype.removeChild;
	Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
		try {
			return originalRemoveChild.call(this, child) as T;
		} catch (error) {
			// Electron 的 isolated bundle 抛出的异常跨 realm —— 在主世界里
			// `instanceof Error` 为 false,只能按消息文本匹配。
			const message = error instanceof Error ? error.message : String(error);
			if (/Invalid guestInstanceId/.test(message)) {
				// guest 已被主进程注销(卸载竞态)——元素已是死壳,无可释放。
				return child;
			}
			throw error;
		}
	} as typeof Node.prototype.removeChild;
} catch {
	// 非 DOM 环境 —— 无需守卫。
}

/** 元素上我们会用到的 electron webview 方法子集(JSX 类型只有属性)。 */
export interface HostWebview extends HTMLElement {
	loadURL(url: string): Promise<void>;
	getURL(): string;
	getTitle(): string;
	getWebContentsId(): number;
	canGoBack(): boolean;
	canGoForward(): boolean;
	goBack(): void;
	goForward(): void;
	reload(): void;
	reloadIgnoringCache(): void;
	stop(): void;
	isLoading(): boolean;
	executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
	findInPage(text: string): number;
	stopFindInPage(action: "clearSelection" | "keepSelection" | "activateSelection"): void;
	setAudioMuted(muted: boolean): void;
	copy(): void;
	paste(): void;
	inspectElement(x: number, y: number): void;
	openDevTools(): void;
	addEventListener(event: string, listener: (event: Event) => void, useCapture?: boolean): void;
	removeEventListener(event: string, listener: (event: Event) => void, useCapture?: boolean): void;
}

export interface ManagedTab {
	id: string;
	/** Creation URL — set once as the element's `src`. */
	url: string;
	title: string;
	/** User rename; survives page-title updates for this runtime. */
	customTitle: string | null;
	muted: boolean;
	/** Whether the tab is currently emitting audio (HTML5 media or Web Audio). */
	audible: boolean;
	/** Owning chat session — panel/browser tabs never leak across sessions. */
	ownerSessionId: string | null;
	/** Agent that created this tab; null for user tabs and restored tabs. */
	agentId: string | null;
	/** Display name of {@link agentId}, so the panel can say WHO is driving. */
	agentName: string | null;
	loading: boolean;
	/** about:blank resting state: the React start page is layered over the guest. */
	blank: boolean;
	/** Created by the agent (CDP `Target.createTarget`). */
	agent: boolean;
	favicon: string | null;
	themeColor: string | null;
	canGoBack: boolean;
	canGoForward: boolean;
	/** Last user/agent activity (load, navigation, selection) — residency LRU. */
	lastActivityAt: number;
	/** Page paused via CDP `Page.setWebLifecycleState` (see enforceResidency). */
	frozen: boolean;
}

export interface HostRect {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Viewport-preset fit: layout is `width` wide and visually scaled by this. */
	scale?: number;
	/** Scrollport clipping in the transformed host's local coordinates. */
	clip?: { top: number; right: number; bottom: number; left: number };
}

/** Guest `context-menu` event payload (Electron's webview params subset). */
export interface BrowserPageContextParams {
	x: number;
	y: number;
	linkURL?: string;
	selectionText?: string;
	isEditable?: boolean;
}

/** Viewport coordinates + page details for the pane's right-click menu. */
export interface BrowserPageContextDetail {
	tabId: string;
	x: number;
	y: number;
	linkURL: string;
	selectionText: string;
	isEditable: boolean;
	/** Pointer position inside the guest's own layout box (inspectElement). */
	elementX: number;
	elementY: number;
}

export interface ManagedBrowserHostState {
	tabs: readonly ManagedTab[];
	activeId: string | null;
	/** Chat session whose tabs the panel is currently showing. */
	sessionId: string | null;
	/** Panel content slot rect; null while the panel is closed (guest stays mounted). */
	rect: HostRect | null;
	paneVisible: boolean;
	port: number | null;
	activity: ManagedBrowserActivity | null;
	busyTabIds: readonly string[];
	/** Tabs the user took over: agent commands on them are refused. */
	userOwnedTabIds: readonly string[];
	agentActivity: boolean;
	confirm: ManagedBrowserConfirmRequest | null;
	/** In-app upload confirmation (site picker or agent tab.uploadFile). */
	upload: ManagedBrowserUploadRequest | null;
	error: string | null;
}

let state: ManagedBrowserHostState = {
	tabs: [],
	activeId: null,
	sessionId: null,
	rect: null,
	paneVisible: false,
	port: null,
	activity: null,
	busyTabIds: [],
	userOwnedTabIds: [],
	agentActivity: false,
	confirm: null,
	upload: null,
	error: null,
};

const listeners = new Set<() => void>();
/** Geometry-only subscribers: rect moves must not re-render the host tree. */
const geometryListeners = new Set<() => void>();
const elements = new Map<string, HostWebview>();
const pendingCreates = new Map<string, PromiseWithResolvers<string>>();
/** Elements already wired (ref callbacks re-invoke on every re-render). */
const wiredElements = new WeakSet<HostWebview>();
/** Last active tab per chat session, so switching sessions restores its view. */
const activeBySession = new Map<string | null, string | null>();

let tabSeq = 0;

function set(patch: Partial<ManagedBrowserHostState>): void {
	state = { ...state, ...patch };
	for (const fn of listeners) fn();
}

/** Update host state without waking tab/activity subscribers. */
function setSilent(patch: Partial<ManagedBrowserHostState>): void {
	state = { ...state, ...patch };
}

let geometrySnapshot: { rect: HostRect | null; paneVisible: boolean } = {
	rect: state.rect,
	paneVisible: state.paneVisible,
};

function publishGeometry(): void {
	geometrySnapshot = { rect: state.rect, paneVisible: state.paneVisible };
	for (const fn of geometryListeners) fn();
}

export function getHostState(): ManagedBrowserHostState {
	return state;
}

export function browserTabsForSession(
	sessionId: string | null,
	snapshot: ManagedBrowserHostState = state,
): readonly ManagedTab[] {
	return snapshot.tabs.filter(tab => tab.ownerSessionId === sessionId);
}

/**
 * Agent driving a tab, when it is an agent-created one. The control overlay
 * resolves the operator through the activity's `tabId` so a subagent's run is
 * attributed even when main's activity ledger carries no agent fields.
 */
export function tabAgent(tabId: string): { id: string; name: string } | null {
	const tab = state.tabs.find(candidate => candidate.id === tabId);
	if (!tab?.agentId) return null;
	return { id: tab.agentId, name: tab.agentName ?? tab.agentId };
}

/** Switch the panel's browser view to one chat session. Webviews for every
 *  session stay mounted; only the visible/active tab changes. */
export function setBrowserSession(sessionId: string | null): void {
	if (state.sessionId === sessionId) return;
	activeBySession.set(state.sessionId, state.activeId);
	// Legacy restore had no owner. The first real session adopts those tabs
	// once; later switches keep every session's set separate.
	const adopted =
		state.sessionId === null && sessionId !== null && state.tabs.some(tab => tab.ownerSessionId === null)
			? state.tabs.map(tab => (tab.ownerSessionId === null ? { ...tab, ownerSessionId: sessionId } : tab))
			: state.tabs;
	const rememberedOwner = state.sessionId;
	const rememberedTabs = adopted.filter(tab => tab.ownerSessionId === rememberedOwner);
	activeBySession.set(
		rememberedOwner,
		rememberedTabs.find(tab => tab.id === state.activeId)?.id ?? rememberedTabs.at(-1)?.id ?? null,
	);
	const candidates = adopted.filter(tab => tab.ownerSessionId === sessionId);
	const remembered = activeBySession.get(sessionId);
	const activeId = candidates.find(tab => tab.id === remembered)?.id ?? candidates.at(-1)?.id ?? null;
	set({ tabs: adopted, sessionId, activeId });
	activeBySession.set(sessionId, activeId);
	if (state.paneVisible && activeId) reportActive(activeId);
}
/**
 * The `src` a tab's element was created with — fixed for the element's life.
 *
 * Re-driving `src` from live state is a feedback loop: the guest's own
 * navigation updates that state, React re-sets the attribute, and the guest
 * reloads — which also aborts the in-flight load (`ERR_ABORTED (-3)` over a page
 * that was loading fine). The element's URL is set once; later navigations go
 * through `loadURL`/main, never through the attribute.
 */
const entrySrcs = new Map<string, string>();

export function entrySrc(tabId: string, url: string): string {
	const existing = entrySrcs.get(tabId);
	if (existing !== undefined) return existing;
	const initial = url || "about:blank";
	entrySrcs.set(tabId, initial);
	return initial;
}

/** Forget an entry URL once its tab is gone (the map must not grow). */
export function forgetEntrySrc(tabId: string): void {
	entrySrcs.delete(tabId);
}

export function subscribeHost(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** Rect/visibility channel for the page host. Independent of tab/activity. */
export function subscribePaneGeometry(fn: () => void): () => void {
	geometryListeners.add(fn);
	return () => geometryListeners.delete(fn);
}

export function getPaneGeometry(): { rect: HostRect | null; paneVisible: boolean } {
	return geometrySnapshot;
}

export function hostElement(tabId: string): HostWebview | null {
	return elements.get(tabId) ?? null;
}

function patchTab(tabId: string, patch: Partial<ManagedTab>): void {
	if (!state.tabs.some(tab => tab.id === tabId)) return;
	const tabs = state.tabs.map(tab => (tab.id === tabId ? { ...tab, ...patch } : tab));
	set({ tabs });
}

/** Residency LRU touch: any load/navigation/selection counts as activity. */
function touchTab(tabId: string): void {
	const tab = state.tabs.find(x => x.id === tabId);
	if (!tab) return;
	if (Date.now() - tab.lastActivityAt < 1000) return;
	patchTab(tabId, { lastActivityAt: Date.now() });
}

function isBlankUrl(url: string): boolean {
	return url === "" || url === "about:blank";
}

/** Guest ids already reported to main (one report per tab; elements never remount). */
const reportedGuests = new Set<string>();

// ── Address-bar submission (search fallback) ─────────────────────────

/** Per-engine query templates for the settings' default search engine. */
const SEARCH_ENGINE_TEMPLATES: Record<string, string> = {
	google: "https://www.google.com/search?q=",
	bing: "https://www.bing.com/search?q=",
	duckduckgo: "https://duckduckgo.com/?q=",
	baidu: "https://www.baidu.com/s?wd=",
};

/** Search URL for raw address-bar text; unknown engines fall back to Google. */
function searchUrl(engine: string | undefined, query: string): string {
	const key = String(engine ?? "")
		.trim()
		.toLowerCase();
	const template = SEARCH_ENGINE_TEMPLATES[key] ?? SEARCH_ENGINE_TEMPLATES.google;
	return `${template}${encodeURIComponent(query.trim())}`;
}

/** Does the typed text address a host rather than ask a question? Mirrors
 *  main's `normalizeAddressBarUrl` accept set (scheme, localhost, dotted
 *  host), so anything accepted here keeps the existing URL path. */
function looksLikeAddress(input: string): boolean {
	const value = input.trim();
	if (!value || /\s/.test(value)) return false;
	if (value.startsWith("//")) return false;
	if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) return true;
	if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/|$)/i.test(value)) return true;
	const [host = ""] = value.split(/[/?#]/);
	const name = /^([^\s/:]+)(?::\d{1,5})?$/.exec(host)?.[1] ?? "";
	return name.includes(".") && !name.startsWith(".") && !name.endsWith(".");
}

/** Address-bar Enter: URLs keep main's normalization; anything else becomes
 *  a web search through the configured engine. */
export function resolveAddressBarInput(value: string, engine: string | undefined): string {
	const input = value.trim();
	if (!input) return "";
	return looksLikeAddress(input) ? input : searchUrl(engine, input);
}

/**
 * Map a guest `context-menu` event into the pane's viewport coordinates.
 *
 * The guest reports pointer coordinates in its OWN layout box, while the host
 * may be transform-scaled to fit a viewport preset and clipped to the pane's
 * scrollport — the menu has to open where the user actually sees the pointer.
 */
export function browserPageContextDetail(
	tabId: string,
	params: BrowserPageContextParams,
	rect: HostRect | null,
): BrowserPageContextDetail {
	const scale = rect?.scale ?? 1;
	return {
		tabId,
		x: (rect?.x ?? 0) + (params.x - (rect?.clip?.left ?? 0)) * scale,
		y: (rect?.y ?? 0) + (params.y - (rect?.clip?.top ?? 0)) * scale,
		linkURL: params.linkURL ?? "",
		selectionText: params.selectionText ?? "",
		isEditable: params.isEditable === true,
		elementX: params.x,
		elementY: params.y,
	};
}

/** Element lifecycle: registered by the host renderer, reported to main. */
export function attachElement(tabId: string, el: HostWebview | null): void {
	if (el === null) {
		const had = elements.delete(tabId);
		// The null ref is only a REAL unmount when no element re-attaches in the
		// same commit. ManagedBrowserHost passes an INLINE ref callback, so React
		// detaches (null) + re-attaches (el) on EVERY re-render — firing
		// guest-gone for those would make main dispose live guests mid-scroll.
		// One microtask later the transient swap has re-registered; a genuine
		// unmount (tab removed from state) has not — that is when main may
		// dispose the guest (disposing earlier reopens the Invalid
		// guestInstanceId crash — see disposeAfterUnmount in managed-browser.cjs).
		if (had) {
			queueMicrotask(() => {
				if (!elements.has(tabId)) {
					void electronApi()
						?.managedBrowserGuestGone?.(tabId)
						.catch(() => {});
				}
			});
		}
		return;
	}
	elements.set(tabId, el);
	// A re-rendered ref callback re-invokes this with the same element; wiring
	// the listeners twice would double every state patch.
	if (wiredElements.has(el)) return;
	wiredElements.add(el);
	// `did-attach` is the moment the guest exists (`getWebContentsId()` becomes
	// callable) — the CDP bridge cannot bind the webContents without that id.
	const onAttach = (): void => {
		// Apply the tab's mute state to the guest (user tabs default unmuted,
		// agent tabs default muted, and restored v3 tabs keep their explicit choice).
		try {
			const tab = state.tabs.find(candidate => candidate.id === tabId);
			if (tab) elements.get(tabId)?.setAudioMuted(tab.muted);
		} catch {
			// guest not ready yet — dom-ready retries
		}
		reportGuestReady(tabId);
	};
	const onFavicon = (event: Event): void => {
		const urls = (event as Event & { favicons?: string[] }).favicons;
		if (Array.isArray(urls) && urls.length > 0) patchTab(tabId, { favicon: urls[0] ?? null });
	};
	const onLoadStart = (): void => {
		touchTab(tabId);
		patchTab(tabId, { loading: true });
	};
	const onLoadEnd = (): void => {
		const current = elements.get(tabId);
		if (!current) return;
		touchTab(tabId);
		let url = state.tabs.find(x => x.id === tabId)?.url ?? "";
		let title = "";
		let canGoBack = false;
		let canGoForward = false;
		try {
			url = current.getURL() || url;
			title = current.getTitle();
			canGoBack = current.canGoBack();
			canGoForward = current.canGoForward();
		} catch {
			// not attached yet — keep the previous values
		}
		patchTab(tabId, { loading: false, url, title: title || url, canGoBack, canGoForward, blank: isBlankUrl(url) });
		// A successful load clears any previous failure banner.
		set({ error: null });
		void refreshThemeColor(tabId);
	};
	const onTitle = (event: Event): void => {
		const title = (event as Event & { title?: string }).title;
		if (typeof title === "string" && title) patchTab(tabId, { title });
	};
	const onDidNavigate = (): void => {
		patchTab(tabId, { audible: false });
		onLoadEnd();
	};
	const onMediaStarted = (): void => {
		patchTab(tabId, { audible: true });
	};
	const onMediaPaused = (): void => {
		patchTab(tabId, { audible: false });
	};
	const onFail = (event: Event): void => {
		const detail = event as Event & {
			errorCode?: number;
			errorDescription?: string;
			validatedURL?: string;
			isMainFrame?: boolean;
		};
		// Sub-resource failures are noise; ERR_ABORTED (-3) means the load was
		// superseded by a newer navigation, i.e. the page IS loading.
		if (detail.isMainFrame === false) return;
		patchTab(tabId, { loading: false });
		if (detail.errorCode === -3) return;
		set({
			error: `${detail.errorDescription ?? "load failed"}${detail.validatedURL ? ` · ${detail.validatedURL}` : ""}`,
		});
	};
	const onGone = (): void => {
		if (!elements.has(tabId)) return;
		elements.delete(tabId);
		// Lifecycle reports are fire-and-forget: a main process that has not
		// registered the handler yet (boot) must not surface an unhandled
		// rejection in the renderer.
		void electronApi()
			?.managedBrowserGuestGone?.(tabId)
			.catch(() => {});
	};
	const onDestroyed = (): void => onGone();
	const onContextMenu = (raw: Event): void => {
		const event = raw as Event & { params?: BrowserPageContextParams };
		const params = event.params;
		if (!params) return;
		event.preventDefault();
		window.dispatchEvent(
			new CustomEvent("musepi-browser-page-context-menu", {
				detail: browserPageContextDetail(tabId, params, state.rect),
			}),
		);
	};
	el.addEventListener("page-favicon-updated", onFavicon);
	el.addEventListener("did-start-loading", onLoadStart);
	el.addEventListener("did-stop-loading", onLoadEnd);
	el.addEventListener("did-finish-load", onLoadEnd);
	el.addEventListener("did-navigate", onDidNavigate);
	el.addEventListener("did-navigate-in-page", onLoadEnd);
	el.addEventListener("media-started-playing", onMediaStarted);
	el.addEventListener("media-paused", onMediaPaused);
	el.addEventListener("did-fail-load", onFail);
	el.addEventListener("page-title-updated", onTitle);
	el.addEventListener("context-menu", onContextMenu);
	// `dom-ready` — NOT `did-attach` — is the readiness gate: the webview API
	// throws "must be attached to the DOM and the dom-ready event emitted"
	// before it (measured). `did-attach` stays registered as an early trigger;
	// reportGuestReady is idempotent and swallows the not-ready throw.
	el.addEventListener("dom-ready", onAttach);
	el.addEventListener("render-process-gone", onGone);
	el.addEventListener("destroyed", onDestroyed);
	el.addEventListener("did-attach", onAttach);
	// The element may already be attached (a blank guest attaches fast): probe
	// now instead of relying on the event alone.
	reportGuestReady(tabId);
}

/** Called by the host renderer once the guest exists (`did-attach`, or an
 *  immediate probe for an element that attached before the listener landed —
 *  an about:blank guest can attach faster than React's ref callback). */
function reportGuestReady(tabId: string): void {
	if (reportedGuests.has(tabId)) return;
	const el = elements.get(tabId);
	if (!el) return;
	let webContentsId: number;
	try {
		// Throws until the guest is attached — that IS the readiness signal.
		webContentsId = el.getWebContentsId();
	} catch {
		return;
	}
	reportedGuests.add(tabId);
	const settleCreate = (): void => {
		const started = pendingCreates.get(tabId);
		if (started) {
			pendingCreates.delete(tabId);
			started.resolve(tabId);
		}
	};
	const ready = electronApi()?.managedBrowserGuestReady?.({ tabId, webContentsId });
	if (ready && typeof ready.then === "function") {
		void ready.then(settleCreate, settleCreate);
	} else {
		settleCreate();
	}
	// Reflect the live URL/title now that the guest can be queried.
	pumpTabFromElement(tabId);
}
function pumpTabFromElement(tabId: string): void {
	const el = elements.get(tabId);
	if (!el) return;
	let title = "";
	let url = state.tabs.find(x => x.id === tabId)?.url ?? "";
	let canGoBack = false;
	let canGoForward = false;
	try {
		url = el.getURL() || url;
		title = el.getTitle();
		canGoBack = el.canGoBack();
		canGoForward = el.canGoForward();
	} catch {
		return;
	}
	patchTab(tabId, {
		url,
		title: title || url,
		canGoBack,
		canGoForward,
		blank: isBlankUrl(url),
		loading: el.isLoading(),
	});
}

/**
 * Create a tab. `tabId` is supplied by main for agent-created tabs (so the CDP
 * bridge can name the target before the DOM element exists); user tabs get a
 * local id. Resolves once the guest is attached and reported.
 */
export function createTab(
	url: string,
	options?: {
		tabId?: string;
		agent?: boolean;
		sessionId?: string | null;
		/** Initial mute state; user tabs default unmuted, agent tabs default muted. */
		muted?: boolean;
		/** Agent that asked main to create this tab; the panel badges it. */
		agentId?: string | null;
		agentName?: string | null;
	},
): Promise<string> {
	const id = options?.tabId ?? `local-${++tabSeq}`;
	const target = url || "about:blank";
	const ownerSessionId = options?.sessionId === undefined ? state.sessionId : options.sessionId;
	const agentId = options?.agentId ?? null;
	const tab: ManagedTab = {
		id,
		url: target,
		title: target,
		customTitle: null,
		muted: options?.muted ?? options?.agent === true,
		audible: false,
		ownerSessionId,
		agentId,
		agentName: agentId ? (options?.agentName ?? agentId) : null,
		loading: true,
		blank: isBlankUrl(target),
		agent: options?.agent === true,
		favicon: null,
		themeColor: null,
		canGoBack: false,
		canGoForward: false,
		lastActivityAt: Date.now(),
		frozen: false,
	};
	const created = Promise.withResolvers<string>();
	pendingCreates.set(id, created);
	const isCurrentSession = ownerSessionId === state.sessionId;
	set({ tabs: [...state.tabs, tab], ...(isCurrentSession ? { activeId: id } : {}) });
	if (isCurrentSession) {
		activeBySession.set(ownerSessionId, id);
		if (state.paneVisible) reportActive(id);
	}
	// A new tab can push the set past the residency cap — reap in the background.
	enforceResidency();
	// A guest that never attaches (window closed mid-create) must not hang main.
	window.setTimeout(() => {
		const pending = pendingCreates.get(id);
		if (!pending) return;
		pendingCreates.delete(id);
		pending.reject(new Error("guest did not attach"));
	}, 10_000);
	return created.promise;
}

export function closeTab(tabId: string, options?: { notifyMain?: boolean }): void {
	const tabs = state.tabs.filter(tab => tab.id !== tabId);
	// The element is gone with the tab: drop its creation URL.
	forgetEntrySrc(tabId);
	// Deliberately keep the element in `elements` until React's ref detach
	// (attachElement(null)) — that detach is the element's REAL unmount, and it
	// owns the elements-map delete AND the main notification. Deleting here
	// would make the detach a no-op, and any notify here fires before the DOM
	// removal, which races main's dispose (Invalid guestInstanceId crash).
	const elementNeverMounted = !elements.has(tabId);
	const pending = pendingCreates.get(tabId);
	if (pending) {
		pendingCreates.delete(tabId);
		pending.reject(new Error("tab closed before attach"));
	}
	const closing = state.tabs.find(tab => tab.id === tabId);
	const sameSession = tabs.filter(tab => tab.ownerSessionId === (closing?.ownerSessionId ?? state.sessionId));
	const activeId = state.activeId === tabId ? (sameSession[sameSession.length - 1]?.id ?? null) : state.activeId;
	set({ tabs, activeId });
	if (state.sessionId === (closing?.ownerSessionId ?? state.sessionId)) {
		activeBySession.set(state.sessionId, activeId);
	}
	if (elementNeverMounted && options?.notifyMain !== false) {
		// Never mounted ⇒ no ref will ever detach: main must hear the demise
		// from here (its dispose-then has no element to race).
		void electronApi()
			?.managedBrowserGuestGone?.(tabId)
			.catch(() => {});
	}
	if (activeId) reportActive(activeId);
	// React unmounts the element on the next render, which destroys the guest —
	// removing it here too would fight the reconciler.
}

export function selectTab(tabId: string): void {
	const tab = state.tabs.find(candidate => candidate.id === tabId);
	if (!tab || tab.ownerSessionId !== state.sessionId) return;
	set({ activeId: tabId });
	activeBySession.set(state.sessionId, tabId);
	touchTab(tabId);
	reportActive(tabId);
	// A frozen page is dead to input — always thaw on activation.
	if (tab.frozen) void thawTab(tabId);
}

function reportActive(tabId: string): void {
	void electronApi()
		?.managedBrowserActiveTab?.(tabId)
		.catch(() => {});
}

export function activeTab(): ManagedTab | null {
	return state.tabs.find(tab => tab.id === state.activeId) ?? null;
}

function sameHostRect(current: HostRect | null, rect: HostRect): boolean {
	return (
		current !== null &&
		current.x === rect.x &&
		current.y === rect.y &&
		current.width === rect.width &&
		current.height === rect.height &&
		(current.scale ?? 1) === (rect.scale ?? 1) &&
		(current.clip?.top ?? 0) === (rect.clip?.top ?? 0) &&
		(current.clip?.right ?? 0) === (rect.clip?.right ?? 0) &&
		(current.clip?.bottom ?? 0) === (rect.clip?.bottom ?? 0) &&
		(current.clip?.left ?? 0) === (rect.clip?.left ?? 0)
	);
}

/** Panel slot geometry: the host positions itself over this rect (pure DOM, no IPC). */
export function setPaneRect(rect: HostRect | null): void {
	if (rect === null) {
		if (state.rect === null && !state.paneVisible) return;
		set({ rect: null, paneVisible: false });
		publishGeometry();
		void electronApi()
			?.managedBrowserVisibility?.(false)
			.catch(() => {});
		return;
	}
	// A folded panel keeps the pane mounted and animates its width to 0, so the
	// measured rect exists but is degenerate. Main must hear that as hidden:
	// otherwise its `panelVisible` stays true, the agent-activity reveal never
	// fires, and the agent's work (highlight included) stays unseen. The rect
	// itself is kept — the guest keeps its composited surface (capturePage
	// parity), only the visibility report changes.
	if (rect.width < 1 || rect.height < 1) {
		if (!state.paneVisible) return;
		set({ paneVisible: false });
		publishGeometry();
		void electronApi()
			?.managedBrowserVisibility?.(false)
			.catch(() => {});
		return;
	}
	// Unchanged geometry must not re-render the host, notify main, or re-select
	// the active tab. Split-pane drags emit a new rect every animation frame.
	if (state.paneVisible && sameHostRect(state.rect, rect)) {
		return;
	}
	const becameVisible = !state.paneVisible;
	if (becameVisible) {
		set({ rect, paneVisible: true });
	} else {
		// Stay-visible moves only update geometry. Host tab/activity subscribers
		// (pane chrome, bridge watchers, instance menus) must not re-render.
		setSilent({ rect, paneVisible: true });
	}
	publishGeometry();
	if (!becameVisible) return;
	// The first blank tab is usually created before the slot reports a visible
	// rect. Re-report selection now so main can navigate that initial tab.
	if (state.activeId) reportActive(state.activeId);
	void electronApi()
		?.managedBrowserVisibility?.(true)
		.catch(() => {});
}

/** Navigate the active tab through main (URL normalization + risk policy live there). */
export async function navigate(url: string): Promise<boolean> {
	const tab = activeTab();
	if (!tab) return false;
	const api = electronApi();
	if (!api?.managedBrowserNavigate) return false;
	const targetTabId = tab.id;
	const pending = pendingCreates.get(targetTabId);
	if (pending) {
		try {
			await pending.promise;
		} catch {
			return false;
		}
		if (!state.tabs.some(candidate => candidate.id === targetTabId)) return false;
	}
	if (state.activeId === targetTabId) {
		await api.managedBrowserActiveTab?.(targetTabId).catch(() => {});
	}
	const res = await api.managedBrowserNavigate({ url, tabId: targetTabId });
	if (res && res.ok === false) {
		set({ error: res.error ?? null });
		return false;
	}
	set({ error: null });
	pumpTabFromElement(targetTabId);
	touchTab(targetTabId);
	return true;
}

export function goBack(): void {
	const tab = activeTab();
	if (!tab) return;
	const el = elements.get(tab.id);
	try {
		if (el?.canGoBack()) {
			el.goBack();
			touchTab(tab.id);
		}
	} catch {
		// element not attached
	}
}

export function goForward(): void {
	const tab = activeTab();
	if (!tab) return;
	const el = elements.get(tab.id);
	try {
		if (el?.canGoForward()) {
			el.goForward();
			touchTab(tab.id);
		}
	} catch {
		// element not attached
	}
}

export function reloadTab(tabId: string, hard = false): void {
	if (!state.tabs.some(tab => tab.id === tabId)) return;
	const el = elements.get(tabId);
	try {
		if (hard) el?.reloadIgnoringCache();
		else el?.reload();
		if (el) touchTab(tabId);
	} catch {
		// element not attached
	}
}

export function reload(hard = false): void {
	const tab = activeTab();
	if (tab) reloadTab(tab.id, hard);
}

/** User rename wins over later page-title updates for this runtime. */
export function renameTab(tabId: string, title: string): void {
	if (!state.tabs.some(tab => tab.id === tabId)) return;
	const trimmed = title.trim();
	patchTab(tabId, { customTitle: trimmed || null });
}

export function setTabMuted(tabId: string, muted: boolean): void {
	if (!state.tabs.some(tab => tab.id === tabId)) return;
	const el = elements.get(tabId);
	try {
		el?.setAudioMuted(muted);
	} catch {
		// element not attached yet — onAttach applies tab.muted once ready
	}
	patchTab(tabId, { muted });
	touchTab(tabId);
}

// ── Tab residency (batch B, sidepanel browser rendering design) ─────────
//
// The panel embeds pages as DOM `<webview>`s, which have NO native suspend:
// every background tab keeps rendering and running timers. The cap freezes
// the coldest eligible tabs through CDP `Page.setWebLifecycleState` (Chromium
// page freezing — DOM and in-page state survive, thaw has no reload cost).
// Protection matrix: never freeze the active tab, a loading tab, a blank
// resting tab, the tab the agent is mid-operation on, or (preferentially) an
// agent-created tab; an idle grace keeps just-switched tabs from flapping.

/** Panel-embedded cap (zcode's desktop BrowserView keeps 32; ours is a pane). */
const RESIDENCY_LIMIT = 16;
/** A tab younger than this is never frozen (about-to-be-switched-back guard). */
const RESIDENCY_IDLE_MS = 30_000;

async function setLifecycle(tabId: string, lifecycle: "frozen" | "active"): Promise<boolean> {
	const res = await electronApi()
		?.managedBrowserSetLifecycle?.({ tabId, state: lifecycle })
		.catch(() => null);
	return res?.ok === true;
}

/** Pause a background tab. Fire-and-forget: residency is best-effort by design. */
function freezeTab(tabId: string): void {
	void setLifecycle(tabId, "frozen").then(ok => {
		if (ok) patchTab(tabId, { frozen: true, audible: false });
	});
}

/** Resume a tab on activation; a frozen page is dead to input, so a failed
 *  thaw falls back to a reload (the partition keeps logins, in-page state
 *  is what a reload costs). */
async function thawTab(tabId: string): Promise<void> {
	if (await setLifecycle(tabId, "active")) {
		patchTab(tabId, { frozen: false });
		touchTab(tabId);
		return;
	}
	try {
		elements.get(tabId)?.reload();
		patchTab(tabId, { frozen: false });
	} catch {
		// guest gone
	}
}

/** Freeze the coldest eligible tabs when the set exceeds the cap. */
export function enforceResidency(): void {
	const tabs = state.tabs;
	if (tabs.length <= RESIDENCY_LIMIT) return;
	const busyTabIds = new Set(state.busyTabIds);
	const idleBefore = Date.now() - RESIDENCY_IDLE_MS;
	const eligible = (tab: ManagedTab): boolean =>
		tab.id !== state.activeId &&
		!busyTabIds.has(tab.id) &&
		!tab.loading &&
		!tab.blank &&
		!tab.frozen &&
		tab.lastActivityAt <= idleBefore;
	// User tabs are the freeze-first pool; agent-created tabs only when no
	// user tab can take the hit.
	let pool = tabs.filter(tab => eligible(tab) && !tab.agent);
	if (pool.length === 0) pool = tabs.filter(eligible);
	pool.sort((a, b) => a.lastActivityAt - b.lastActivityAt);
	const excess = tabs.length - RESIDENCY_LIMIT;
	for (const victim of pool.slice(0, excess)) freezeTab(victim.id);
}

export async function stopAgentOp(tabId?: string): Promise<void> {
	await electronApi()?.managedBrowserStop?.(tabId);
}

export async function takeoverAgentOp(tabId?: string): Promise<void> {
	await electronApi()?.managedBrowserTakeover?.(tabId);
}

/** Give an agent-controlled tab back to the agent (explicit user action). */
export async function handBackAgentTab(tabId: string): Promise<void> {
	await electronApi()?.managedBrowserHandBack?.(tabId);
}

async function requireBrowserActionOk(
	request: Promise<{ ok: boolean; error?: string }> | undefined,
	fallback: string,
): Promise<void> {
	const result = await request;
	if (!result?.ok) throw new Error(result?.error || fallback);
}

export function findInActivePage(query: string): void {
	const tab = activeTab();
	if (!tab) return;
	if (!query) {
		stopFindInActivePage();
		return;
	}
	try {
		elements.get(tab.id)?.findInPage(query);
	} catch {
		// element not attached
	}
}

export function stopFindInActivePage(): void {
	const tab = activeTab();
	if (!tab) return;
	try {
		elements.get(tab.id)?.stopFindInPage("clearSelection");
	} catch {
		// element not attached
	}
}

export async function printActivePage(): Promise<void> {
	const tab = activeTab();
	if (!tab) throw new Error("No active browser page");
	await requireBrowserActionOk(electronApi()?.managedBrowserPrint?.({ tabId: tab.id }), "Print unavailable");
}

export async function captureActivePage(): Promise<{ mime: string; base64: string; width: number; height: number }> {
	const tab = activeTab();
	const webview = tab ? elements.get(tab.id) : null;
	if (!webview) throw new Error("No active browser page");
	const webContentsId = webview.getWebContentsId();
	const capture = await electronApi()?.managedBrowserCapturePage?.({ webContentsId });
	if (!capture) throw new Error("Screenshot unavailable");
	return capture;
}

export async function saveActivePageScreenshot(): Promise<{
	ok: boolean;
	path?: string;
	canceled?: boolean;
	error?: string;
}> {
	const tab = activeTab();
	if (!tab) throw new Error("No active browser page");
	const result = await electronApi()?.managedBrowserSaveScreenshot?.({ tabId: tab.id });
	if (!result) throw new Error("Screenshot unavailable");
	if (result.canceled) return result;
	if (!result.ok) throw new Error(result.error || "Screenshot unavailable");
	return result;
}

export async function showDownloads(): Promise<void> {
	await requireBrowserActionOk(electronApi()?.managedBrowserShowDownloads?.(), "Downloads unavailable");
}

export async function clearData(mode: "cookies" | "all"): Promise<void> {
	await requireBrowserActionOk(electronApi()?.managedBrowserClearData?.(mode), "Clear data unavailable");
}

export async function answerConfirm(requestId: string, allow: boolean): Promise<void> {
	set({ confirm: null });
	await electronApi()?.managedBrowserConfirmResult?.({ requestId, allow });
}

/** Cancel the upload card; main cancels the intercepted chooser. */
export async function cancelUpload(requestId: string): Promise<void> {
	set({ upload: null });
	await electronApi()?.managedBrowserUploadResult?.({ requestId, accepted: false, reason: "canceled" });
}

/** Open the OS picker for the card, then accept with the chosen paths. The
 *  card stays open when the picker is canceled so the user can retry. */
export async function chooseUploadFiles(request: ManagedBrowserUploadRequest): Promise<void> {
	const api = electronApi();
	if (!api?.managedBrowserPickUploadFiles) return;
	const picked = await api
		.managedBrowserPickUploadFiles({ accept: request.accept, multiple: request.multiple })
		.catch(() => ({ paths: [] as string[] }));
	if (!picked.paths || picked.paths.length === 0) return;
	set({ upload: null });
	await api.managedBrowserUploadResult?.({ requestId: request.requestId, accepted: true, paths: picked.paths });
}

/** Agent-initiated card: files are already chosen by the agent; accept sends
 *  the decision, main reuses the worker's validated paths. */
export async function allowAgentUpload(requestId: string): Promise<void> {
	set({ upload: null });
	await electronApi()?.managedBrowserUploadResult?.({ requestId, accepted: true });
}

/**
 * Live tab styling hint: `<meta name="theme-color">` has no webview event, so it
 * is read from the guest on navigation (best-effort, ignore failures).
 */
export async function refreshThemeColor(tabId: string): Promise<void> {
	const el = elements.get(tabId);
	if (!el) return;
	try {
		const raw = await el.executeJavaScript(
			`(()=>{const m=document.querySelector('meta[name="theme-color"]');return m?m.getAttribute('content'):null})()`,
			true,
		);
		if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw)) patchTab(tabId, { themeColor: raw });
	} catch {
		// guest not scriptable (about:blank / crashed)
	}
}

function applyAudibleTabIds(
	tabs: readonly ManagedTab[],
	audibleTabIds: readonly string[] | undefined,
): readonly ManagedTab[] {
	if (audibleTabIds === undefined) return tabs;
	const audibleSet = new Set(audibleTabIds);
	let changed = false;
	for (const tab of tabs) {
		if (tab.audible !== audibleSet.has(tab.id)) {
			changed = true;
			break;
		}
	}
	if (!changed) return tabs;
	return tabs.map(tab => {
		const audible = audibleSet.has(tab.id);
		return tab.audible === audible ? tab : { ...tab, audible };
	});
}

let wired = false;
let wireDisposers: Array<() => void> = [];
let residencyTimer: number | null = null;

/** Bind main-process pushes once (idempotent; called by the host component). */
export function wireHost(): void {
	if (wired) return;
	const api = electronApi();
	if (!api) return;
	wired = true;
	wireDisposers = [
		api.onManagedBrowserState(push => {
			const tabs = applyAudibleTabIds(state.tabs, push.audibleTabIds);
			set({
				...(tabs === state.tabs ? {} : { tabs }),
				port: push.port ?? null,
				activity: push.activity ?? null,
				busyTabIds: push.busyTabIds,
				userOwnedTabIds: push.userOwnedTabIds ?? [],
				agentActivity: push.agentActivity === true,
			});
		}),
		api.onManagedBrowserConfirm(input => set({ confirm: input })),
		api.onManagedBrowserUploadRequest?.(input => set({ upload: input })) ?? (() => {}),
		api.onManagedBrowserUploadDismiss?.(({ requestId }) => {
			if (state.upload?.requestId === requestId) set({ upload: null });
		}) ?? (() => {}),
		api.onManagedBrowserCreateTab(input => {
			// Main may publish the creating agent alongside the tab. The preload
			// contract predates agent attribution, so read the fields
			// structurally and treat their absence as a user/app tab.
			const push = input as {
				tabId: string;
				url: string;
				agentId?: string | null;
				agentName?: string | null;
			};
			void createTab(push.url, {
				tabId: push.tabId,
				agent: true,
				agentId: push.agentId ?? null,
				agentName: push.agentName ?? null,
			}).catch(() => {
				void api.managedBrowserGuestGone?.(push.tabId)?.catch(() => {});
			});
		}),
		api.onManagedBrowserSelectTab(input => selectTab(input.tabId)),
		api.onManagedBrowserCloseTab(input => closeTab(input.tabId)),
	];
	void api.managedBrowserGetState().then(snapshot => {
		// The host may have unmounted while the snapshot was in flight.
		if (!wired) return;
		const tabs = applyAudibleTabIds(state.tabs, snapshot.audibleTabIds);
		set({
			...(tabs === state.tabs ? {} : { tabs }),
			port: snapshot.port ?? null,
			activity: snapshot.activity ?? null,
			busyTabIds: snapshot.busyTabIds,
			userOwnedTabIds: snapshot.userOwnedTabIds ?? state.userOwnedTabIds,
		});
	});
	// Long-lived sets can exceed the cap without any new tab (restored tabs
	// all arrive at once); re-check periodically rather than only on create.
	residencyTimer = window.setInterval(enforceResidency, 30_000);
	void api.managedBrowserHostReady?.().catch(() => {});
}

/**
 * Release the renderer-side wiring when the host unmounts.
 *
 * The bridge stays up in main (the CDP server outlives the panel), but the
 * advertised port must go: a bridge nobody renders into would send the agent
 * to a browser with no UI. Dropping it makes the daemon fall back to headless
 * until a host re-wires and publishes the port again.
 */
export function unwireHost(): void {
	if (!wired) return;
	wired = false;
	for (const dispose of wireDisposers) dispose();
	wireDisposers = [];
	if (residencyTimer !== null) {
		window.clearInterval(residencyTimer);
		residencyTimer = null;
	}
	set({ port: null, upload: null });
}

/**
 * Persisted tab set (URLs + which one was active).
 *
 * A renderer reload destroys every guest (dev hot-reload, window reload,
 * renderer crash): the pages reload from these URLs — logins survive in the
 * partition — but their in-page state does not, so the tab strip and the
 * user's place in it are what this restores.
 */
const TABS_KEY = "musepi-gui-managed-browser-tabs";

/** Pre-rename local-preview spelling inside the persisted record. Rewritten on
 *  read (and written back) so a restored guest never loads through it. */
const LEGACY_LOCAL_PREVIEW_URL = /omp-file:\/\//gi;

interface PersistedTab {
	url: string;
	sessionId: string | null;
	customTitle?: string | null;
	muted?: boolean;
}

export function persistTabs(): void {
	try {
		localStorage.setItem(
			TABS_KEY,
			JSON.stringify({
				v: 3,
				tabs: state.tabs.map(tab => ({
					url: tab.url,
					sessionId: tab.ownerSessionId,
					customTitle: tab.customTitle,
					muted: tab.muted,
				})),
			}),
		);
	} catch {
		// storage unavailable
	}
}

export function restoreTabs(): void {
	try {
		const stored = localStorage.getItem(TABS_KEY);
		if (!stored) return;
		const raw = stored.replace(LEGACY_LOCAL_PREVIEW_URL, "musepi-file://");
		if (raw !== stored) {
			try {
				localStorage.setItem(TABS_KEY, raw);
			} catch {
				// Storage full / disabled — the restored guests still use the
				// canonical scheme.
			}
		}
		const parsed: unknown = JSON.parse(raw);
		// Schema v3 persists explicit mute toggles. Earlier records (v <= 2)
		// wrote the old hardcoded `muted: true` default for every user tab, so
		// drop it on upgrade to let restored user tabs open unmuted.
		const version = typeof (parsed as { v?: unknown })?.v === "number" ? (parsed as { v: number }).v : 0;
		const preserveMuted = version >= 3;
		// Older records were a URL array or `{ urls, active }`; both belong to
		// the session current at restore time (null), which the first session
		// switch adopts explicitly.
		const records: PersistedTab[] = Array.isArray(parsed)
			? (parsed as unknown[]).flatMap(url => (typeof url === "string" && url ? [{ url, sessionId: null }] : []))
			: Array.isArray((parsed as { urls?: unknown })?.urls)
				? ((parsed as { urls: unknown[] }).urls ?? []).flatMap(url =>
						typeof url === "string" && url ? [{ url, sessionId: null }] : [],
					)
				: Array.isArray((parsed as { tabs?: unknown })?.tabs)
					? ((parsed as { tabs: unknown[] }).tabs ?? []).flatMap(entry => {
							if (!entry || typeof entry !== "object") return [];
							const value = entry as Partial<PersistedTab>;
							if (typeof value.url !== "string" || !value.url) return [];
							return [
								{
									url: value.url,
									sessionId: typeof value.sessionId === "string" ? value.sessionId : null,
									customTitle: typeof value.customTitle === "string" ? value.customTitle : null,
									muted: preserveMuted && typeof value.muted === "boolean" ? value.muted : undefined,
								},
							];
						})
					: [];
		for (const entry of records.slice(0, 8)) {
			void createTab(entry.url, {
				sessionId: entry.sessionId,
				...(entry.muted === undefined ? {} : { muted: entry.muted }),
			})
				.then(id => {
					if (entry.customTitle) renameTab(id, entry.customTitle);
				})
				.catch(() => {});
		}
	} catch {
		// corrupted record — start clean
	}
}

import type { ImageContent, TextContent } from "@musepi/pi-ai";

export type Transferable = Bun.Transferable;

export interface ObservationEntry {
	id: number;
	role: string;
	name?: string;
	value?: string | number;
	description?: string;
	keyshortcuts?: string;
	states: string[];
}

export interface Observation {
	url: string;
	title?: string;
	viewport: { width: number; height: number; deviceScaleFactor?: number };
	scroll: {
		x: number;
		y: number;
		width: number;
		height: number;
		scrollWidth: number;
		scrollHeight: number;
	};
	elements: ObservationEntry[];
}

export interface ScreenshotResult {
	dest: string;
	mimeType: string;
	bytes: number;
	width: number;
	height: number;
}

export interface BrowserDialogInfo {
	dialogId: string;
	tabId: string;
	kind: "alert" | "confirm" | "prompt" | "beforeunload";
	message: string;
	defaultValue?: string;
	ageMs: number;
}

export interface BrowserHandledDialog extends Omit<BrowserDialogInfo, "ageMs"> {
	outcome: "accepted" | "dismissed" | "cancelled";
	answerer: "agent" | "user" | "auto";
	text?: string;
}

/** Page identity captured around one operation so a step can show what it
 *  changed instead of restating the whole page state. */
export interface BrowserPageState {
	url: string;
	title?: string;
	scrollY?: number;
	loading?: boolean;
}

export type BrowserOperationAction =
	| "goto"
	| "observe"
	| "click"
	| "fill"
	| "type"
	| "press"
	| "select"
	| "scroll"
	| "drag"
	| "hover"
	| "screenshot"
	| "evaluate"
	| "upload"
	| "wait";

export interface BrowserOperation {
	id: string;
	action: BrowserOperationAction;
	status: "running" | "completed" | "failed" | "canceled";
	startedAt: number;
	endedAt?: number;
	target?: string;
	elementCount?: number;
	truncated?: boolean;
	error?: string;
	/** Element box at the moment the action started (CSS px, viewport space). */
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	/** Page title when the action ran, so a step reads as site context. */
	pageTitle?: string;
	/** Page URL after the action (grouping + jump target), credentials redacted. */
	pageUrl?: string;
	/** Small JPEG data URL of the page right after the action (managed GUI only). */
	thumbnail?: string;
	/** Page identity just before the action, when sampling won the race. */
	stateBefore?: BrowserPageState;
	/** Page identity just after the action; together with `stateBefore` this is
	 *  what the step changed. */
	stateAfter?: BrowserPageState;
}

export interface SessionSnapshot {
	cwd: string;
	browserScreenshotDir?: string;
	/** Force non-WebP screenshot encoding (e.g. for Ollama). Unset honors `MUSEPI_NO_WEBP`. */
	excludeWebP?: boolean;
	/** Strip host filesystem/env/tool/agent prelude helpers from `action: "run"` JsRuntime. */
	restrictHostAccess?: boolean;
	/** Enforce `browser.policy.restrictToPublic` inside `tab.goto()` during `action: "run"`. */
	restrictToPublic?: boolean;
}

export type WorkerInitPayload =
	| {
			mode: "headless";
			browserWSEndpoint: string;
			safeDir: string;
			viewport?: { width: number; height: number; deviceScaleFactor?: number };
			dialogs?: "accept" | "dismiss";
			url?: string;
			waitUntil?: "load" | "domcontentloaded" | "networkidle0" | "networkidle2";
			timeoutMs: number;
	  }
	| {
			mode: "attach";
			browserWSEndpoint: string;
			safeDir: string;
			targetId: string;
			dialogs?: "accept" | "dismiss";
			url?: string;
			waitUntil?: "load" | "domcontentloaded" | "networkidle0" | "networkidle2";
			timeoutMs: number;
			/**
			 * Post-timeout recycle: before adopting the page, dismiss any open JS dialog and
			 * stop a pending navigation so a blocked target cannot stall worker init (which
			 * previously force-killed the tab). Never set for first-time Electron attach.
			 */
			recover?: boolean;
			/**
			 * Whether the worker may raise this tab before capturing a screenshot. Unset
			 * behaves as `true`; the supervisor clears it for browsers we did not launch.
			 */
			activateForScreenshot?: boolean;
			/**
			 * Managed-browser bridge origin (`http://127.0.0.1:<port>`). When set, the
			 * worker intercepts the page's file chooser and asks the desktop shell for
			 * an in-app decision instead of letting a native dialog appear. Absent for
			 * every other backend: they keep their own file-picker behavior.
			 */
			uploadBridge?: string;
			/**
			 * Attached browser is the desktop app's managed browser. With no
			 * `uploadBridge` (older shell), intercepted site pickers still cancel
			 * instead of falling back to a native dialog.
			 */
			managedGui?: boolean;
	  };

export type ToolReply = { ok: true; value: unknown } | { ok: false; error: RunErrorPayload };

export type WorkerInbound =
	| { type: "init"; payload: WorkerInitPayload }
	| { type: "run"; id: string; name: string; code: string; timeoutMs: number; session: SessionSnapshot }
	| { type: "abort"; id: string; expectedCleanup?: boolean }
	| { type: "stop-loading" }
	| { type: "tool-reply"; id: string; reply: ToolReply }
	| { type: "close" };

export interface ReadyInfo {
	url: string;
	title?: string;
	viewport: { width: number; height: number; deviceScaleFactor?: number };
	targetId: string;
}

export interface RunResultOk {
	displays: Array<TextContent | ImageContent>;
	returnValue: unknown;
	screenshots: ScreenshotResult[];
	operations?: BrowserOperation[];
	pendingDialogs?: BrowserDialogInfo[];
	handledDialogs?: BrowserHandledDialog[];
}

export interface RunErrorPayload {
	name: string;
	message: string;
	stack?: string;
	isToolError: boolean;
	isAbort: boolean;
	/** The worker could not restore tab-scoped browser state and must be recycled. */
	recoverTab?: boolean;
	operations?: BrowserOperation[];
}

export type WorkerOutbound =
	| { type: "ready"; info: ReadyInfo }
	| { type: "init-failed"; error: RunErrorPayload }
	| { type: "result"; id: string; ok: true; payload: RunResultOk }
	| { type: "result"; id: string; ok: false; error: RunErrorPayload }
	| { type: "activity"; id: string; operations: BrowserOperation[] }
	| { type: "dialog"; pending?: BrowserDialogInfo; handled?: BrowserHandledDialog }
	| { type: "tool-call"; id: string; runId: string; name: string; args: unknown }
	| { type: "log"; level: "debug" | "warn" | "error"; msg: string; meta?: Record<string, unknown> }
	| { type: "closed" };

export interface Transport {
	send(msg: WorkerOutbound | WorkerInbound, transferList?: Transferable[]): void;
	onMessage(handler: (msg: WorkerOutbound | WorkerInbound) => void): () => void;
	close(): void;
}

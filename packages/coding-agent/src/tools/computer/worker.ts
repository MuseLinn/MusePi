import { AsyncLocalStorage } from "node:async_hooks";
import * as os from "node:os";
import * as path from "node:path";

import type {
	AxNode,
	AxQuery,
	AxSnapshotOptions,
	DesktopCapabilities,
	DesktopDisplay,
	DesktopPoint,
	DesktopSessionOptions,
	DesktopWindow,
	HeldInput,
	PointerOptions,
	VisualRegions,
	VisualRegionsOptions,
} from "@musepi/pi-natives";
import { createDesktopSession } from "@musepi/pi-natives/desktop";
import * as postmortem from "@musepi/pi-utils/postmortem";
import { Snowflake } from "@musepi/pi-utils/snowflake";
import type { ComputerAccessRequest } from "../../computer/access";
import { JsRuntime, type RuntimeHooks } from "../../eval/js/shared/runtime";
import { copyToClipboard, readTextFromClipboard } from "../../utils/clipboard";
import { compressImagePreserveDimensions } from "../../utils/image-resize";
import { cloneSafe, RunOutput } from "../browser/run-output";
import {
	bindRunFacade,
	markHandled,
	resolvePredicateTimeout,
	type WaitPredicateOptions,
	waitForRun,
} from "../run-scope";
import { ToolAbortError, ToolError, throwIfAborted } from "../tool-errors";
import type { ApplicationEntry } from "./app-provider";
import {
	annotateRunning,
	type DesktopApp,
	hostInstalledApps,
	isPathLikeLaunchTarget,
	launchCommand,
	resolveApp,
	resolveDirectLaunchTarget,
} from "./apps";
import { DesktopToolError, desktopErrorFrom } from "./errors";
import {
	type ComputerInputEvent,
	type ComputerScreenshot,
	type ComputerSessionSnapshot,
	type ComputerViewerFrame,
	type ComputerWorkerInbound,
	type ComputerWorkerTransport,
	type RunErrorPayload,
	type ToolReply,
	VIEWER_FRAME_INTERVAL_MS,
	VIEWER_FRAME_MAX_EDGE,
	VIEWER_MAX_FAILURES,
} from "./protocol";

/** One immediate child of a window's native menu. */
interface NativeMenuItem {
	title: string;
	path: string[];
	enabled: boolean;
	checked: boolean;
	hasSubmenu: boolean;
	shortcut?: string;
}

/** One application the native catalogue reports. */
interface NativeApplication {
	id: string;
	name: string;
	path: string;
	running: boolean;
	pid?: number;
}

/** Native desktop operations consumed by the script runtime. */
export interface NativeDesktopSession {
	readonly capabilities: DesktopCapabilities;
	/** Physical-Escape takeover stops counted by the native session
	 *  (absent on older addons); the worker polls it mid-run (W337). */
	readonly escapeStops?: number;
	listDisplays(): Promise<DesktopDisplay[]>;
	listWindows(): Promise<DesktopWindow[]>;
	/** Native application catalogue; absent on addons built before it. */
	listApplications?(query?: { query?: string; runningOnly?: boolean }): Promise<NativeApplication[]>;
	/** Native menu level; absent on addons built before menus. */
	menuItems?(window: string, path: string[]): Promise<NativeMenuItem[]>;
	/** Hold keys down for a bounded duration; absent on older addons. */
	holdKeys?(target: string, keys: string[], durationMs: number, opts?: PointerOptions | null): Promise<void>;
	/** Press and hold a mouse button at a point; absent on older addons. */
	holdPointer?(target: string, x: number, y: number, durationMs: number, opts?: PointerOptions | null): Promise<void>;
	/** Cross-call held input primitive: press or release one key. */
	sendKeyEvent?(target: string, key: string, direction: "down" | "up", opts?: PointerOptions | null): Promise<void>;
	/** Cross-call held pointer primitive: press or release a button at the current pointer. */
	toggleMouse?(target: string, button: string, direction: "down" | "up", opts?: PointerOptions | null): Promise<void>;
	/** Inputs currently held down by this native session. */
	heldInputs?(): Promise<HeldInput[]>;
	/** Release every held input in reverse dispatch order. */
	releaseHeldInputs?(): Promise<HeldInput[]>;
	menuSelect?(window: string, path: string[]): Promise<void>;
	openApplication?(target: string, options?: { activate?: boolean }): Promise<NativeApplication>;
	capture(
		target: string,
		caps?: { maxWidth?: number; maxHeight?: number } | null,
	): Promise<{
		data: Uint8Array;
		width: number;
		height: number;
		sourceWidth: number;
		sourceHeight: number;
		target: string;
	}>;
	click(target: string, x: number, y: number, opts?: PointerOptions | null): Promise<void>;
	moveMouse(target: string, x: number, y: number, opts?: PointerOptions | null): Promise<void>;
	drag(target: string, points: DesktopPoint[], opts?: PointerOptions | null): Promise<void>;
	scroll(target: string, x: number, y: number, dx: number, dy: number, opts?: PointerOptions | null): Promise<void>;
	typeText(target: string, text: string, opts?: PointerOptions | null): Promise<void>;
	keyChord(target: string, keys: string[], opts?: PointerOptions | null): Promise<void>;
	raiseWindow(windowId: string): Promise<void>;
	axSnapshot(target: string, opts?: AxSnapshotOptions | null): Promise<{ text: string }>;
	axQuery(target: string, query: AxQuery): Promise<AxNode[]>;
	axElementAt(target: string, x: number, y: number): Promise<AxNode | null | undefined>;
	axFocused(): Promise<AxNode | null | undefined>;
	axNode(ref: string): Promise<AxNode>;
	axAttributes(ref: string): Promise<Array<[string, string]>>;
	axChildren(ref: string): Promise<AxNode[]>;
	axParent(ref: string): Promise<AxNode | null | undefined>;
	axPerform(ref: string, action: string): Promise<void>;
	axSetValue(ref: string, value: string): Promise<void>;
	axFocus(ref: string): Promise<void>;
	axClick(ref: string, opts?: PointerOptions | null): Promise<void>;
	/** Region proposals from the last screenshot of `target`; absent on older addons. */
	visualRegions?(target: string, options?: VisualRegionsOptions | null): Promise<VisualRegions>;
	close(): Promise<void>;
}

/** Creates the native session co-located with the computer worker runtime. */
export type NativeDesktopSessionFactory = (options: DesktopSessionOptions) => NativeDesktopSession;

type WindowFilter = { app?: string; title?: string };
type DeliveryOptions = { delivery?: string };
type ScreenshotOptions = { silent?: boolean };
type ClickOptions = DeliveryOptions & { button?: string; count?: number; modifiers?: string[] };
type DragOptions = DeliveryOptions & { modifiers?: string[] };
type ScrollOptions = DeliveryOptions & { dx?: number; dy?: number };
type AxOptions = Pick<AxSnapshotOptions, "all" | "maxDepth">;

type PendingTool = { resolve(value: unknown): void; reject(reason?: unknown): void };
interface ActiveRun {
	id: string;
	ac: AbortController;
	signal: AbortSignal;
	pendingTools: Map<string, PendingTool>;
	/** Host provider calls in flight, keyed by call id. */
	pendingProviders: Map<string, PendingTool>;
	/** Host consent calls in flight, keyed by call id. */
	pendingAccess: Map<string, PendingTool>;
}

interface ComputerRunContext {
	signal: AbortSignal;
	readOnly: boolean;
	snapshot: ComputerSessionSnapshot;
	output: RunOutput;
	screenshots: ComputerScreenshot[];
	/** Streams a desktop input action to the supervisor for UI feedback
	 *  (the computer-use glow overlay). No-op in run contexts without a
	 *  transport (tests). */
	emitInput: (event: ComputerInputEvent) => void;
	/** Note the window the glow outline should follow (latest action wins). */
	followTarget?: (windowId: string) => void;
	/** Size of the most recent screenshot PER TARGET ("desktop" or a
	 *  window id) — click coords are pixels in the target's own last
	 *  screenshot, so the scaling baseline must follow the target, not
	 *  the run (interleaved windows would otherwise mis-scale). */
	shotSizes?: Map<string, { width: number; height: number }>;
	/** Target of the most recent model-visible screenshot; the viewer
	 *  preview follows it. */
	lastShotTarget?: string;
	/** Host-mediated per-application consent; absent when appConsent is off. */
	ensureAccess?: (request: ComputerAccessRequest) => Promise<void>;
	/** Per-run dedupe so repeated actions on one app ask the host once. */
	accessCache?: Map<string, Promise<void>>;
}

type RunContextAccessor = () => ComputerRunContext;

function heldInputReminder(inputs: readonly HeldInput[]): string {
	const rows = inputs.map(input =>
		input.kind === "key"
			? `key ${JSON.stringify(input.key ?? "")} on ${input.target} (${input.mode})`
			: `mouse ${input.button ?? ""} on ${input.target} (${input.mode})`,
	);
	return `Held inputs remain: ${rows.join("; ")}. Release them with desktop.releaseHeldInputs() or the matching up event before ending the task.`;
}

function errorPayload(error: unknown): RunErrorPayload {
	if (error instanceof ToolAbortError) {
		return { name: error.name, message: error.message, stack: error.stack, isToolError: false, isAbort: true };
	}
	if (error instanceof ToolError) {
		return { name: error.name, message: error.message, stack: error.stack, isToolError: true, isAbort: false };
	}
	if (error instanceof Error) {
		return { name: error.name, message: error.message, stack: error.stack, isToolError: false, isAbort: false };
	}
	return { name: "Error", message: String(error), isToolError: false, isAbort: false };
}

function replyError(payload: RunErrorPayload): Error {
	if (payload.isAbort) {
		const error = new ToolAbortError(payload.message || "Tool call aborted");
		if (payload.stack) error.stack = payload.stack;
		return error;
	}
	const ErrorType = payload.isToolError ? ToolError : Error;
	const error = new ErrorType(payload.message);
	if (payload.name) error.name = payload.name;
	if (payload.stack) error.stack = payload.stack;
	return error;
}

function nativeError(error: unknown): ToolError {
	const wrapped = desktopErrorFrom(error);
	return wrapped;
}

async function nativeCall<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
	throwIfAborted(signal);
	try {
		const value = await call();
		throwIfAborted(signal);
		return value;
	} catch (error) {
		if (error instanceof ToolAbortError) throw error;
		throw nativeError(error);
	}
}

const BACKGROUND_UNAVAILABLE = "BackgroundUnavailable: ";
const BACKGROUND_ROUTE = "Window input and screenshots reach a covered window, so no foreground call is needed.";

/**
 * Per-bot computer tier (`computer.level`, dsbot five-tier parity), by action
 * kind: observe < background < foreground < full. A tier admits every kind
 * at or below it; `off` admits nothing (the tool refuses before any run).
 *
 * - observe: screenshots, window/app/display queries, AX reads, menu reads,
 *   clipboard reads — nothing that changes the desktop or leaves a trace.
 * - background: window-targeted input that never takes the user's focus or
 *   pointer (click/type/press/drag/scroll/move through the native session,
 *   AX perform/setValue), plus clipboard writes and background launches.
 * - foreground: the calls that by construction take focus or the pointer —
 *   explicit `delivery:"foreground"` requests, AX focus, `raise()`, and
 *   app launches with `activate:true`.
 * - full: everything above (the workbench default when no tier is set).
 *
 * An absent tier (workbench/group sessions) admits every kind: for those
 * sessions `backgroundFallback`/`blockSystemInput` remain the only policies,
 * exactly as before this gate existed.
 */
export type ComputerActionKind = "observe" | "background" | "foreground" | "full";

export type ComputerLevel = "off" | "view" | "background" | "foreground" | "full";

const LEVEL_ORDER: Readonly<Record<ComputerLevel, number>> = {
	off: 0,
	view: 1,
	background: 2,
	foreground: 3,
	full: 4,
};

const KIND_ORDER: Readonly<Record<ComputerActionKind, number>> = {
	observe: 1,
	background: 2,
	foreground: 3,
	full: 4,
};

/** Whether `level` admits `kind`. Absent level (unscoped session) admits all. */
export function levelAllows(level: ComputerLevel | undefined, kind: ComputerActionKind): boolean {
	if (level === undefined) return true;
	return LEVEL_ORDER[level] >= KIND_ORDER[kind];
}

const LEVEL_GUIDANCE: Readonly<Record<ComputerLevel, string>> = {
	off: "the computer tool is turned off for this bot; do not retry desktop actions in this session",
	view: "this bot may only observe the desktop; input, clipboard writes and focus-taking calls are refused",
	background:
		"this bot may act only in the background; foreground delivery, window raising, AX focus and activate launches are refused",
	foreground:
		"this bot may use the foreground but not the full tier's unchecked actions; the full tier also skips computer-tool approval prompts",
	full: "",
};

/** The tier refusal sentence, naming the tier and what it does allow. */
export function levelRefusal(level: ComputerLevel, call: string, kind: ComputerActionKind): string {
	return `${call} needs the "${kind}" tier, but this bot's computer level is "${level}" (${LEVEL_GUIDANCE[level]}); nothing was sent.`;
}

/** Refuse `call` when the run's tier does not admit `kind` (absent tier admits). */
export function guardComputerLevel(context: ComputerRunContext, call: string, kind: ComputerActionKind): void {
	const level = context.snapshot.computerLevel;
	if (level === undefined || levelAllows(level, kind)) return;
	throw new ToolError(levelRefusal(level, call, kind));
}

/**
 * `computer.backgroundFallback: "refuse"` keeps the agent in the background:
 * a call that would take the user's focus or pointer fails before anything is
 * sent, and a native background refusal is not retried in the foreground.
 * `effect` names what the call would do; `route` names the background way to
 * the same end.
 */
export function foregroundRefusal(
	context: Pick<ComputerRunContext, "snapshot">,
	call: string,
	effect: string,
	route: string,
	target?: string,
): string | null {
	if (context.snapshot.backgroundFallback !== "refuse") return null;
	const to = target === undefined ? "" : ` to ${target}`;
	return `${BACKGROUND_UNAVAILABLE}${call} would ${effect}, and the user's computer.backgroundFallback setting is "refuse", which keeps the agent in the background; nothing was sent${to}. ${route}`;
}

function refuseForeground(
	context: ComputerRunContext,
	call: string,
	effect: string,
	route: string,
	target?: string,
): void {
	const refusal = foregroundRefusal(context, call, effect, route, target);
	if (refusal !== null) throw new ToolError(refusal);
}

/** Window input that honours the fallback policy for both directions: a
 *  foreground request under `refuse`, and a native refusal under `refuse`. */
async function sendWindowInput<T>(
	context: ComputerRunContext,
	call: string,
	effect: string,
	send: () => Promise<T>,
	options?: { delivery?: string },
	target?: string,
): Promise<T> {
	// Plugin preference: foreground delivery is the system-input route; when
	// blocked, refuse before anything is sent (the background route default
	// still applies to delivery-less calls).
	if (options?.delivery === "foreground" && context.snapshot.blockSystemInput === true) {
		throw new ToolError(
			`${call} requested foreground (system) input delivery, but the computer.blockSystemInput preference refuses it; nothing was sent${target === undefined ? "" : ` to ${target}`}. Use the default background delivery instead.`,
		);
	}
	if (options?.delivery === "foreground") {
		guardComputerLevel(context, `${call} with delivery:"foreground"`, "foreground");
		refuseForeground(context, `${call} with delivery:"foreground"`, effect, BACKGROUND_ROUTE, target);
	}
	try {
		return await send();
	} catch (error) {
		if (context.snapshot.backgroundFallback !== "refuse") throw error;
		// Typed at the native boundary, so this is a code check rather than a
		// message-prefix match.
		if (!(error instanceof DesktopToolError) || error.code !== "BackgroundUnavailable") throw error;
		throw new ToolError(
			`${error.message}; the user's computer.backgroundFallback setting is "refuse", which keeps the agent in the background, so no foreground retry is allowed`,
		);
	}
}

function pointerOptions(options?: ClickOptions | DragOptions | DeliveryOptions): PointerOptions | undefined {
	if (!options) return undefined;
	const mapped: PointerOptions = {};
	if ("button" in options && options.button !== undefined) mapped.button = options.button;
	if ("count" in options && options.count !== undefined) mapped.count = options.count;
	if ("modifiers" in options && options.modifiers !== undefined) mapped.modifiers = options.modifiers;
	if (options.delivery !== undefined) mapped.deliveryMode = options.delivery;
	return mapped;
}

function chordKeys(chord: string | string[]): string[] {
	return typeof chord === "string"
		? chord
				.split("+")
				.map(key => key.trim())
				.filter(Boolean)
		: chord;
}

/** Internal MusePi Electron windows must not be offered as desktop targets. */
export function isInternalMusePiWindow(window: Pick<DesktopWindow, "app" | "title">): boolean {
	const title = window.title.trim();
	if (/^MusePi (Pet Bubbles|Pet|Glow|Computer Indicator|Control)\b/i.test(title)) return true;
	return window.app.toLowerCase() === "electron" && (title === "" || /^MusePi\b/i.test(title));
}

export function visibleDesktopWindows(windows: readonly DesktopWindow[]): DesktopWindow[] {
	return windows.filter(window => !isInternalMusePiWindow(window));
}

async function listVisibleWindows(session: NativeDesktopSession, signal: AbortSignal): Promise<DesktopWindow[]> {
	return visibleDesktopWindows(await nativeCall(signal, () => session.listWindows()));
}

function accessCacheKey(request: ComputerAccessRequest): string {
	const app = request.app.trim().replace(/\\/g, "/").toLowerCase();
	if (app !== "") return app;
	const title = request.title?.trim().toLowerCase();
	if (title) return `title:${title}`;
	return `window:${(request.windowId ?? "").trim()}`;
}

/** Ask the host for consent once per app per run; the host owns caching and
 *  the UI prompt. A missing seam means the session opted out (direct tests). */
async function requireAccess(context: ComputerRunContext, request: ComputerAccessRequest): Promise<void> {
	if (!context.ensureAccess) return;
	const key = accessCacheKey(request);
	if (!context.accessCache) context.accessCache = new Map();
	const cache = context.accessCache;
	let pending = cache.get(key);
	if (!pending) {
		pending = context.ensureAccess(request);
		cache.set(key, pending);
		pending.catch(() => {
			if (cache.get(key) === pending) cache.delete(key);
		});
	}
	await pending;
	throwIfAborted(context.signal);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeWindowFilter(filter: unknown): WindowFilter {
	if (!isPlainRecord(filter)) {
		throw new ToolError(
			'window filter must be an object with a non-empty "app" or "title" string (for example {app:"Notepad"}); use await desktop.window("id") for a window id.',
		);
	}
	const app = typeof filter.app === "string" ? filter.app.trim() : "";
	const title = typeof filter.title === "string" ? filter.title.trim() : "";
	if (filter.app !== undefined && typeof filter.app !== "string") {
		throw new ToolError('window filter "app" must be a string');
	}
	if (filter.title !== undefined && typeof filter.title !== "string") {
		throw new ToolError('window filter "title" must be a string');
	}
	if (app === "" && title === "") {
		throw new ToolError(
			'window filter needs a non-empty "app" or "title"; an empty filter never matches every window',
		);
	}
	return { ...(app !== "" ? { app } : {}), ...(title !== "" ? { title } : {}) };
}

function matchesFilter(window: DesktopWindow, filter?: WindowFilter): boolean {
	if (!filter) return false;
	const app = filter.app?.trim().toLocaleLowerCase();
	const title = filter.title?.trim().toLocaleLowerCase();
	if (!app && !title) return false;
	return (
		(!app || window.app.toLocaleLowerCase().includes(app)) &&
		(!title || window.title.toLocaleLowerCase().includes(title))
	);
}

/**
 * Windows applications whose background window messages are known to be
 * dropped by the framework (WinUI 3 / UWP / Chromium / Electron). A warning
 * here is advisory: AX setValue/invoke remains the reliable path.
 */
export function backgroundInputWarning(app: string): string | undefined {
	const normalized = app.replace(/\\/g, "/").toLowerCase();
	const executable = normalized.slice(normalized.lastIndexOf("/") + 1);
	const dropping =
		normalized.includes("/windowsapps/") ||
		normalized.includes("/microsoft/windowsapps/") ||
		/^(notepad|calculator|settings|photos|paint|windowsterminal|msedge|chrome|chromium|electron|code|slack|discord|teams|whatsapp)\.exe$/.test(
			executable,
		);
	if (!dropping) return undefined;
	return `warning: background keyboard input may be silently dropped by ${app || "this window"} (WinUI 3/UWP/Chromium/Electron). Verify the field changed or prefer AX: win.find({role:"textarea"|"edit"}) then el.setValue(...) / el.perform(...).`;
}

const AX_ROLE_ALIASES: Readonly<Record<string, readonly string[]>> = {
	"editable text": ["edit", "textarea"],
	"text field": ["edit", "textarea"],
	"text input": ["edit", "textarea"],
	textfield: ["edit", "textarea"],
	textbox: ["edit", "textarea"],
	"text box": ["edit", "textarea"],
	"combo box": ["combobox"],
	"check box": ["checkbox"],
	"radio button": ["radiobutton"],
	"menu item": ["menuitem"],
	"tab item": ["tabitem"],
	"list item": ["listitem"],
	"tree item": ["treeitem"],
	"push button": ["button"],
};

function axDiagnosticRoles(snapshotText: string): string[] {
	const roles: string[] = [];
	for (const line of snapshotText.split(/\r?\n/)) {
		const match = /^\s*-\s+([A-Za-z][\w-]*)\b/.exec(line);
		if (match && !roles.includes(match[1]!)) roles.push(match[1]!);
	}
	return roles;
}

function guardRun(context: ComputerRunContext, method: string): void {
	if (context.readOnly) throw new ToolError(`read-only run: '${method}' requires read_only: false`);
	throwIfAborted(context.signal);
}

async function captureScreenshot(
	session: NativeDesktopSession,
	getContext: RunContextAccessor,
	target: string,
	options?: ScreenshotOptions,
): Promise<{ path: string; width: number; height: number }> {
	const context = getContext();
	const frame = await nativeCall(context.signal, () =>
		session.capture(target, {
			maxWidth: context.snapshot.captureMaxWidth,
			maxHeight: context.snapshot.captureMaxHeight,
		}),
	);
	const destination = path.join(os.tmpdir(), `musepi-computer-${Snowflake.next()}.png`);
	await Bun.write(destination, frame.data);
	// Remember the frame the model saw — click coords are pixels in this
	// exact frame (scaled or not), scaled onto the window bounds later.
	// Keyed by target so interleaved window/desktop captures stay correct.
	context.shotSizes ??= new Map();
	context.shotSizes.set(frame.target, { width: frame.width, height: frame.height });
	context.lastShotTarget = frame.target;
	const scaled = frame.width !== frame.sourceWidth || frame.height !== frame.sourceHeight;
	context.screenshots.push({
		path: destination,
		width: frame.width,
		height: frame.height,
		sourceWidth: frame.sourceWidth,
		sourceHeight: frame.sourceHeight,
		target: frame.target,
	});
	if (!options?.silent) {
		context.output.push({
			type: "text",
			text: scaled
				? `screenshot ${frame.target} ${frame.width}×${frame.height} (scaled from ${frame.sourceWidth}×${frame.sourceHeight}) → ${destination}`
				: `screenshot ${frame.target} ${frame.width}×${frame.height} → ${destination}`,
		});
		const normalized = await compressImagePreserveDimensions(frame.data, "image/png");
		context.output.push({
			type: "image",
			data: normalized.data,
			mimeType: normalized.mimeType,
		});
	}
	return { path: destination, width: frame.width, height: frame.height };
}

class El {
	readonly ref: string;
	readonly role: string;
	readonly nativeRole: string;
	readonly title?: string;
	readonly description?: string;
	readonly enabled: boolean;
	readonly focused: boolean;
	readonly childCount: number;
	readonly #session: NativeDesktopSession;
	readonly #getContext: RunContextAccessor;
	/** Owning window id when known (element actions frame the element but
	 *  follow the window); absent for scope-level elements. */
	readonly windowId?: string;
	readonly #access?: { windowId: string; app: string; title: string };

	constructor(
		session: NativeDesktopSession,
		getContext: RunContextAccessor,
		node: AxNode,
		windowId?: string,
		access?: { app: string; title: string },
	) {
		this.#session = session;
		this.#getContext = getContext;
		this.windowId = windowId;
		this.#access = windowId && access ? { windowId, ...access } : undefined;
		this.ref = node.ref;
		this.role = node.role;
		this.nativeRole = node.nativeRole;
		this.title = node.title;
		this.description = node.description;
		this.enabled = node.enabled;
		this.focused = node.focused;
		this.childCount = node.childCount;
	}

	async #ensureAccess(action: ComputerAccessRequest["action"]): Promise<void> {
		if (!this.#access) return;
		await requireAccess(this.#getContext(), { ...this.#access, action });
	}

	async value(): Promise<string | undefined> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return (await nativeCall(signal, () => this.#session.axNode(this.ref))).value;
	}

	/** Reports an AX input action with the element's screen frame. */
	async #emit(kind: ComputerInputEvent["kind"]): Promise<void> {
		try {
			const context = this.#getContext();
			const bounds = await this.bounds();
			context.emitInput({
				kind,
				...(this.windowId ? { windowId: this.windowId } : {}),
				...(bounds ? { rect: bounds } : {}),
			});
			if (this.windowId) context.followTarget?.(this.windowId);
		} catch {
			// Input reporting is best-effort — never fail the action on it.
		}
	}

	async setValue(value: string): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "setValue");
		guardComputerLevel(context, "setValue", "background");
		await this.#ensureAccess("input");
		await this.#emit("setValue");
		await nativeCall(context.signal, () => this.#session.axSetValue(this.ref, value));
	}

	async bounds(): Promise<{ x: number; y: number; width: number; height: number } | null> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		const node = await nativeCall(signal, () => this.#session.axNode(this.ref));
		if (node.x === undefined || node.y === undefined || node.width === undefined || node.height === undefined)
			return null;
		return { x: node.x, y: node.y, width: node.width, height: node.height };
	}

	async attributes(): Promise<Record<string, string>> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return Object.fromEntries(await nativeCall(signal, () => this.#session.axAttributes(this.ref)));
	}

	async actions(): Promise<string[]> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return (await nativeCall(signal, () => this.#session.axNode(this.ref))).actions ?? [];
	}

	async perform(action: string): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "perform");
		guardComputerLevel(context, "perform", "background");
		await this.#ensureAccess("input");
		await this.#emit("perform");
		await nativeCall(context.signal, () => this.#session.axPerform(this.ref, action));
	}

	async press(): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "press");
		guardComputerLevel(context, "press", "background");
		await this.#ensureAccess("input");
		await this.#emit("press");
		await nativeCall(context.signal, () => this.#session.axPerform(this.ref, "press"));
	}

	async click(options?: DeliveryOptions): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "click");
		guardComputerLevel(context, "click", "background");
		await this.#ensureAccess("input");
		await this.#emit("click");
		await nativeCall(context.signal, () => this.#session.axClick(this.ref, pointerOptions(options)));
	}

	async focus(): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "focus");
		guardComputerLevel(context, "focus", "foreground");
		await this.#ensureAccess("input");
		await this.#emit("focus");
		refuseForeground(
			context,
			"focus",
			"move the user's keyboard focus",
			"Use setValue or an element click, which do not depend on focus.",
			this.ref,
		);
		await nativeCall(context.signal, () => this.#session.axFocus(this.ref));
	}

	async parent(): Promise<El | null> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		const node = await nativeCall(signal, () => this.#session.axParent(this.ref));
		return node ? new El(this.#session, this.#getContext, node, this.windowId, this.#access) : null;
	}

	async children(): Promise<El[]> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return (await nativeCall(signal, () => this.#session.axChildren(this.ref))).map(
			node => new El(this.#session, this.#getContext, node, this.windowId, this.#access),
		);
	}
}

class Win {
	readonly id: string;
	readonly app: string;
	readonly title: string;
	readonly pid?: number;
	readonly bounds: { x: number; y: number; width: number; height: number };
	readonly focused: boolean;
	readonly #session: NativeDesktopSession;
	readonly #getContext: RunContextAccessor;

	constructor(session: NativeDesktopSession, getContext: RunContextAccessor, window: DesktopWindow) {
		this.#session = session;
		this.#getContext = getContext;
		this.id = window.id;
		this.app = window.app;
		this.title = window.title;
		this.pid = window.pid;
		this.bounds = { x: window.x, y: window.y, width: window.width, height: window.height };
		this.focused = window.focused;
	}

	/** Ask the host for per-application access before a window operation. */
	async #ensureAccess(action: ComputerAccessRequest["action"]): Promise<void> {
		if (this.id === "desktop") return;
		await requireAccess(this.#getContext(), {
			app: this.app,
			title: this.title,
			windowId: this.id,
			action,
		});
	}

	/** Scales a screenshot-pixel point onto the window's screen frame. */
	#screenPoint(x: number, y: number): { x: number; y: number } | undefined {
		const shot = this.#getContext().shotSizes?.get(this.id);
		if (!shot || shot.width === 0 || shot.height === 0) return undefined;
		if (this.bounds.width <= 0 || this.bounds.height <= 0) return undefined;
		return {
			x: Math.round(this.bounds.x + (x * this.bounds.width) / shot.width),
			y: Math.round(this.bounds.y + (y * this.bounds.height) / shot.height),
		};
	}

	/** Reports an input action to the supervisor (computer-use glow). */
	#emit(kind: ComputerInputEvent["kind"], point?: { x: number; y: number }): void {
		const rect =
			this.bounds.width > 0 && this.bounds.height > 0
				? { x: this.bounds.x, y: this.bounds.y, width: this.bounds.width, height: this.bounds.height }
				: undefined;
		const context = this.#getContext();
		context.emitInput({
			kind,
			windowId: this.id,
			...(this.app ? { app: this.app } : {}),
			...(this.title ? { title: this.title } : {}),
			...(rect ? { rect } : {}),
			...(point ? { point } : {}),
		});
		// The glow outline follows this window while the run holds it.
		context.followTarget?.(this.id);
	}

	async screenshot(options?: ScreenshotOptions): Promise<{ path: string; width: number; height: number }> {
		await this.#ensureAccess("observe");
		return await captureScreenshot(this.#session, this.#getContext, this.id, options);
	}

	/**
	 * Proposes regions from the pixels of this target's most recent
	 * screenshot. A pure read: sends no input, moves no focus and takes no
	 * input lease. Rectangles are half-open pixels of that screenshot, the
	 * same space `click()` reads. Regions are proposals, not elements: an
	 * empty list with a `reason` means the frame had nothing to propose, and
	 * anything you act on must be re-observed afterwards.
	 */
	async regions(options?: { maxRegions?: number }): Promise<VisualRegions> {
		const context = this.#getContext();
		throwIfAborted(context.signal);
		await this.#ensureAccess("observe");
		if (!this.#session.visualRegions) {
			throw new ToolError("region proposals need a newer native addon (visualRegions is missing)");
		}
		return await nativeCall(context.signal, () => this.#session.visualRegions!(this.id, options ?? null));
	}

	async click(x: number, y: number, options?: ClickOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "click", "background");
		guardRun(context, "click");
		await this.#ensureAccess("input");
		this.#emit("click", this.#screenPoint(x, y));
		await sendWindowInput(
			context,
			"click",
			"drive the user's pointer",
			() => nativeCall(context.signal, () => this.#session.click(this.id, x, y, pointerOptions(options))),
			options,
			this.id,
		);
	}

	async doubleClick(x: number, y: number, options?: Omit<ClickOptions, "count">): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "doubleClick", "background");
		guardRun(context, "doubleClick");
		await this.#ensureAccess("input");
		this.#emit("doubleClick", this.#screenPoint(x, y));
		await sendWindowInput(
			context,
			"doubleClick",
			"drive the user's pointer",
			() =>
				nativeCall(context.signal, () =>
					this.#session.click(this.id, x, y, pointerOptions({ ...options, count: 2 })),
				),
			options,
			this.id,
		);
	}

	async move(x: number, y: number): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "move", "background");
		guardRun(context, "move");
		await this.#ensureAccess("input");
		this.#emit("move", this.#screenPoint(x, y));
		await sendWindowInput(
			context,
			"move",
			"drive the user's pointer",
			() => nativeCall(context.signal, () => this.#session.moveMouse(this.id, x, y)),
			undefined,
			this.id,
		);
	}

	async drag(points: Array<[number, number]>, options?: DragOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "drag", "background");
		guardRun(context, "drag");
		await this.#ensureAccess("input");
		this.#emit("drag");
		await sendWindowInput(
			context,
			"drag",
			"drive the user's pointer",
			() =>
				nativeCall(context.signal, () =>
					this.#session.drag(
						this.id,
						points.map(([x, y]) => ({ x, y })),
						pointerOptions(options),
					),
				),
			options,
			this.id,
		);
	}

	async scroll(x: number, y: number, options: ScrollOptions = {}): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "scroll", "background");
		guardRun(context, "scroll");
		await this.#ensureAccess("input");
		this.#emit("scroll", this.#screenPoint(x, y));
		await sendWindowInput(
			context,
			"scroll",
			"drive the user's pointer",
			() =>
				nativeCall(context.signal, () =>
					this.#session.scroll(this.id, x, y, options.dx ?? 0, options.dy ?? 0, pointerOptions(options)),
				),
			options,
			this.id,
		);
	}

	async type(text: string, options?: DeliveryOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "type", "background");
		guardRun(context, "type");
		await this.#ensureAccess("input");
		this.#emit("type");
		await sendWindowInput(
			context,
			"type",
			"take the user's keyboard",
			() => nativeCall(context.signal, () => this.#session.typeText(this.id, text, pointerOptions(options))),
			options,
			this.id,
		);
		if (options?.delivery !== "foreground") {
			const warning = backgroundInputWarning(this.app);
			if (warning) context.output.push({ type: "text", text: warning });
		}
	}

	async press(chord: string | string[], options?: DeliveryOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "press", "background");
		guardRun(context, "press");
		await this.#ensureAccess("input");
		this.#emit("press");
		await sendWindowInput(
			context,
			"press",
			"take the user's keyboard",
			() =>
				nativeCall(context.signal, () =>
					this.#session.keyChord(this.id, chordKeys(chord), pointerOptions(options)),
				),
			options,
			this.id,
		);
	}

	/** Press `button` at a screenshot point for `durationMs`, then release it. */
	async holdPointer(x: number, y: number, options: ClickOptions & { durationMs?: number } = {}): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "holdPointer", "background");
		guardRun(context, "holdPointer");
		if (!this.#session.holdPointer) {
			throw new ToolError("This native addon has no pointer-hold support; use drag instead.");
		}
		const durationMs = options.durationMs ?? 500;
		if (!Number.isInteger(durationMs) || durationMs < 50 || durationMs > 10_000) {
			throw new ToolError("holdPointer durationMs must be an integer between 50 and 10000");
		}
		await this.#ensureAccess("input");
		this.#emit("click", this.#screenPoint(x, y));
		await sendWindowInput(
			context,
			"holdPointer",
			"hold the user's pointer button",
			() =>
				nativeCall(context.signal, () =>
					this.#session.holdPointer!(this.id, x, y, durationMs, pointerOptions(options)),
				),
			options,
			this.id,
		);
	}

	/** Hold keys down for `durationMs`, then release them in reverse order.
	 *  Bounded so a hold can never strand the user's keyboard. */
	async holdKeys(chord: string | string[], options: DeliveryOptions & { durationMs?: number } = {}): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "holdKeys", "background");
		guardRun(context, "holdKeys");
		if (!this.#session.holdKeys) {
			throw new ToolError("This native addon has no hold support; use press or drag instead.");
		}
		const keys = chordKeys(chord);
		if (keys.length === 0) throw new ToolError("holdKeys requires at least one key");
		const durationMs = options.durationMs ?? 500;
		if (!Number.isInteger(durationMs) || durationMs < 50 || durationMs > 10_000) {
			throw new ToolError("holdKeys durationMs must be an integer between 50 and 10000");
		}
		await this.#ensureAccess("input");
		this.#emit("press");
		await sendWindowInput(
			context,
			"holdKeys",
			"hold the user's keyboard",
			() =>
				nativeCall(context.signal, () =>
					this.#session.holdKeys!(this.id, keys, durationMs, pointerOptions(options)),
				),
			options,
			this.id,
		);
	}

	/** Cross-call held key: down stays pressed until the matching up or
	 *  session/failure cleanup. Releases are never blocked by background policies. */
	async sendKeyEvent(key: string, direction: "down" | "up", options?: DeliveryOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "sendKeyEvent", "background");
		guardRun(context, "sendKeyEvent");
		if (!this.#session.sendKeyEvent) {
			throw new ToolError("This native addon has no cross-call held-input support; use press or holdKeys instead.");
		}
		if (direction !== "down" && direction !== "up") {
			throw new ToolError('sendKeyEvent direction must be "down" or "up"');
		}
		const normalized = key.trim();
		if (normalized === "") throw new ToolError("sendKeyEvent requires one key name");
		await this.#ensureAccess("input");
		this.#emit("press");
		const send = (): Promise<void> =>
			nativeCall(context.signal, () =>
				this.#session.sendKeyEvent!(this.id, normalized, direction, pointerOptions(options)),
			);
		if (direction === "down") {
			await sendWindowInput(context, "sendKeyEvent", "hold the user's keyboard", send, options, this.id);
		} else {
			// Always let an explicit up reach the native session even under a
			// background-refuse policy: stranding a held key is worse than the policy.
			await send();
		}
	}

	/** Cross-call held mouse button at the current pointer; releases use the
	 *  route and target saved by the matching down. */
	async toggleMouse(button: string, direction: "down" | "up", options?: DeliveryOptions): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "toggleMouse", "background");
		guardRun(context, "toggleMouse");
		if (!this.#session.toggleMouse) {
			throw new ToolError("This native addon has no cross-call held-input support; use click or drag instead.");
		}
		if (direction !== "down" && direction !== "up") {
			throw new ToolError('toggleMouse direction must be "down" or "up"');
		}
		const normalized = button.trim().toLowerCase();
		if (normalized !== "left" && normalized !== "right" && normalized !== "middle") {
			throw new ToolError("toggleMouse button must be left, right or middle");
		}
		await this.#ensureAccess("input");
		this.#emit("click");
		const send = (): Promise<void> =>
			nativeCall(context.signal, () =>
				this.#session.toggleMouse!(this.id, normalized, direction, pointerOptions(options)),
			);
		if (direction === "down") {
			await sendWindowInput(context, "toggleMouse", "hold the user's pointer button", send, options, this.id);
		} else {
			await send();
		}
	}

	async raise(): Promise<void> {
		const context = this.#getContext();
		guardComputerLevel(context, "raise", "foreground");
		guardRun(context, "raise");
		await this.#ensureAccess("input");
		this.#emit("raise");
		refuseForeground(
			context,
			"raise",
			"bring the window to the front and take the user's keyboard",
			"Window input and screenshots reach a covered window, so no raise is needed.",
			this.id,
		);
		await nativeCall(context.signal, () => this.#session.raiseWindow(this.id));
	}

	/** Immediate children of the window's native menu (top level when `path`
	 *  is empty). Windows that draw their own menus refuse explicitly. */
	async menu(path: string[] = []): Promise<NativeMenuItem[]> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		if (!this.#session.menuItems) {
			throw new ToolError("This native addon has no menu support; read AX menuitem roles instead.");
		}
		return await nativeCall(signal, () => this.#session.menuItems!(this.id, path));
	}

	/** Choose one leaf command by label path. Matching is strict: exact
	 *  case-insensitive first, ellipsis-normalized second, never a guess. */
	async menuSelect(path: string[]): Promise<void> {
		const context = this.#getContext();
		guardRun(context, "menuSelect");
		await this.#ensureAccess("input");
		this.#emit("perform");
		if (!this.#session.menuSelect) {
			throw new ToolError("This native addon has no menu support; read AX menuitem roles instead.");
		}
		await nativeCall(context.signal, () => this.#session.menuSelect!(this.id, path));
	}

	async ax(options?: AxOptions): Promise<string> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return (await nativeCall(signal, () => this.#session.axSnapshot(this.id, options))).text;
	}

	async find(query: AxQuery): Promise<El[]> {
		const context = this.#getContext();
		const { signal } = context;
		await this.#ensureAccess("observe");
		const raw = await nativeCall(signal, () => this.#session.axQuery(this.id, query));
		const role = typeof query.role === "string" ? query.role.trim() : "";
		const aliases = role !== "" ? AX_ROLE_ALIASES[role.toLowerCase()] : undefined;
		if (raw.length === 0 && aliases) {
			const seen = new Set(raw.map(node => node.ref));
			for (const alias of aliases) {
				const next = await nativeCall(signal, () => this.#session.axQuery(this.id, { ...query, role: alias }));
				for (const node of next) {
					if (seen.has(node.ref)) continue;
					seen.add(node.ref);
					raw.push(node);
				}
			}
		}
		if (raw.length === 0) {
			let roleHint = "";
			try {
				const snapshot = await nativeCall(signal, () => this.#session.axSnapshot(this.id, { maxDepth: 2 }));
				const available = axDiagnosticRoles(snapshot.text);
				roleHint =
					available.length > 0
						? ` Roles visible at depth 2: ${available.slice(0, 12).join(", ")}.`
						: " Call win.ax({maxDepth:2}) to inspect the tree and its real role names.";
			} catch {
				roleHint = " Call win.ax({maxDepth:2}) to inspect the tree and its real role names.";
			}
			const aliasHint = aliases
				? ` Tried role aliases: ${aliases.join(", ")}.`
				: " Common roles: textarea, edit, button, menuitem, tabitem, listitem, checkbox, combobox, text, window, group.";
			const requested = role !== "" ? `role ${JSON.stringify(role)}` : `query ${JSON.stringify(query)}`;
			context.output.push({
				type: "text",
				text: `No AX element matched ${requested}.${roleHint}${aliasHint} Prefer "textarea" or "edit" for editable fields.`,
			});
		}
		return raw.map(
			node => new El(this.#session, this.#getContext, node, this.id, { app: this.app, title: this.title }),
		);
	}

	async ref(ref: string): Promise<El> {
		const { signal } = this.#getContext();
		await this.#ensureAccess("observe");
		return new El(
			this.#session,
			this.#getContext,
			await nativeCall(signal, () => this.#session.axNode(ref)),
			this.id,
			{ app: this.app, title: this.title },
		);
	}
}

/**
 * Keeps the glow outline glued to the window the run last acted on.
 *
 * While a run is alive and a target window is noted, polls `listWindows` at
 * 20 Hz and streams a `follow` input event whenever the frame changes; the
 * poller stops the moment the window vanishes (one last event without a
 * rect) or the run ends. No target noted = no timer at all, so an idle or
 * input-free run pays nothing. The pointer never follows — only the frame.
 */
class FollowController {
	static readonly INTERVAL_MS = 50;
	readonly #session: NativeDesktopSession;
	readonly #signal: AbortSignal;
	readonly #emit: (event: ComputerInputEvent) => void;
	#windowId: string | undefined;
	#timer: Timer | undefined;
	#inFlight = false;
	#lastKey = "";

	constructor(session: NativeDesktopSession, signal: AbortSignal, emit: (event: ComputerInputEvent) => void) {
		this.#session = session;
		this.#signal = signal;
		this.#emit = emit;
	}

	/** Latest action wins: retarget (or forget) between polls. */
	note(windowId: string): void {
		if (this.#windowId === windowId) return;
		this.#windowId = windowId;
		this.#lastKey = "";
		this.#ensureTimer();
	}

	stop(): void {
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = undefined;
		this.#windowId = undefined;
	}

	#ensureTimer(): void {
		if (this.#timer || !this.#windowId) return;
		this.#timer = setInterval(() => void this.#tick(), FollowController.INTERVAL_MS);
		this.#timer.unref?.();
	}

	async #tick(): Promise<void> {
		if (this.#inFlight || !this.#windowId || this.#signal.aborted) return;
		this.#inFlight = true;
		try {
			const windowId = this.#windowId;
			const windows = await listVisibleWindows(this.#session, this.#signal);
			if (this.#windowId !== windowId) return; // retargeted mid-poll
			const current = windows.find(candidate => candidate.id === windowId);
			if (!current) {
				this.#emit({ kind: "follow", windowId });
				this.stop();
				return;
			}
			const rect = { x: current.x, y: current.y, width: current.width, height: current.height };
			const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
			if (key !== this.#lastKey) {
				this.#lastKey = key;
				this.#emit({
					kind: "follow",
					windowId,
					...(current.app ? { app: current.app } : {}),
					...(current.title ? { title: current.title } : {}),
					rect,
				});
			}
		} catch {
			// A transient listing failure keeps the poller: the window may
			// still be there next tick, and the run's own calls surface real
			// desktop errors. The run signal aborting stops us for good.
			if (this.#signal.aborted) this.stop();
		} finally {
			this.#inFlight = false;
		}
	}
}

/** Hosts the persistent JavaScript runtime and native desktop session. */
/** Polls the native session's physical-Escape stop counter for one run
 *  (W337 takeover): a rise over the run-start baseline fires `onTakeover`
 *  exactly once. Sessions without the counter (fakes, older natives) get
 *  a no-op stopper. */
function startEscapeWatch(session: { escapeStops?: number }, onTakeover: () => void): () => void {
	if (typeof session.escapeStops !== "number") return () => {};
	const baseline = session.escapeStops;
	let fired = false;
	const timer = setInterval(() => {
		try {
			if (!fired && typeof session.escapeStops === "number" && session.escapeStops > baseline) {
				fired = true;
				clearInterval(timer);
				onTakeover();
			}
		} catch {
			// Native session already gone; the run's own exit path reports it.
		}
	}, 250);
	timer.unref?.();
	return () => clearInterval(timer);
}

export class ComputerWorkerCore {
	readonly #transport: ComputerWorkerTransport;
	readonly #createSession: NativeDesktopSessionFactory;
	readonly #unsubscribe: () => void;
	#session?: NativeDesktopSession;
	#runtime?: JsRuntime;
	#active: ActiveRun | null = null;
	/**
	 * Per-run context, carried through AsyncLocalStorage so async work leaked
	 * from an ended run (timers, dangling promises) keeps that run's aborted
	 * context instead of borrowing the next run's signal and read-only policy.
	 */
	readonly #runContexts = new AsyncLocalStorage<ComputerRunContext>();
	#closed = false;
	/** Monotonic id source for capability-seam calls. */
	#providerSeq = 0;
	/** Monotonic id source for host consent calls. */
	#accessSeq = 0;

	constructor(transport: ComputerWorkerTransport, createSession: NativeDesktopSessionFactory = createDesktopSession) {
		this.#transport = transport;
		this.#createSession = createSession;
		this.#unsubscribe = transport.onMessage(message => this.handle(message));
		this.#transport.send({ type: "ready" });
	}

	/**
	 * Ask the host's registered provider for one answer. The reply is JSON-shaped
	 * data, never a live object: the provider lives on another thread.
	 */
	#callHostProvider(active: ActiveRun, method: "list" | "open", args: unknown): Promise<unknown> {
		const id = `provider-${active.id}-${++this.#providerSeq}`;
		const pending = Promise.withResolvers<unknown>();
		const signal = active.signal;
		const onAbort = (): void => {
			active.pendingProviders.delete(id);
			pending.reject(new ToolAbortError());
		};
		if (signal.aborted) {
			onAbort();
			return pending.promise;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		active.pendingProviders.set(id, {
			resolve: value => {
				signal.removeEventListener("abort", onAbort);
				pending.resolve(value);
			},
			reject: error => {
				signal.removeEventListener("abort", onAbort);
				pending.reject(error);
			},
		});
		this.#transport.send({ type: "provider-call", id, provider: "applications", method, args });
		return pending.promise;
	}

	/** Ask the host to authorize one app/window operation. The host owns the
	 *  human prompt, durable grants and fail-closed decisions. */
	#callHostAccess(active: ActiveRun, request: ComputerAccessRequest): Promise<void> {
		const id = `access-${active.id}-${++this.#accessSeq}`;
		const pending = Promise.withResolvers<void>();
		const signal = active.signal;
		const onAbort = (): void => {
			active.pendingAccess.delete(id);
			pending.reject(new ToolAbortError());
		};
		if (signal.aborted) {
			onAbort();
			return pending.promise;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		active.pendingAccess.set(id, {
			resolve: () => {
				signal.removeEventListener("abort", onAbort);
				pending.resolve();
			},
			reject: error => {
				signal.removeEventListener("abort", onAbort);
				pending.reject(error);
			},
		});
		this.#transport.send({ type: "access-request", id, runId: active.id, request });
		return pending.promise;
	}

	/** Routes one supervisor command into the persistent worker state. */
	handle(message: ComputerWorkerInbound): void {
		switch (message.type) {
			case "ping":
				this.#transport.send({ type: "pong", id: message.id });
				return;
			case "run":
				void this.#run(message);
				return;
			case "abort":
				if (this.#active?.id === message.id) this.#active.ac.abort(new ToolAbortError());
				return;
			case "tool-reply":
				this.#deliverToolReply(message.id, message.reply);
				return;
			case "provider-reply": {
				const pending = this.#active?.pendingProviders.get(message.id);
				if (!pending) return;
				this.#active?.pendingProviders.delete(message.id);
				if (message.reply.ok) pending.resolve(message.reply.value);
				else pending.reject(replyError(message.reply.error));
				return;
			}
			case "access-reply": {
				const pending = this.#active?.pendingAccess.get(message.id);
				if (!pending) return;
				this.#active?.pendingAccess.delete(message.id);
				if (message.reply.ok) pending.resolve(undefined);
				else pending.reject(replyError(message.reply.error));
				return;
			}
			case "close":
				void this.#close();
		}
	}

	#ensureSession(snapshot: ComputerSessionSnapshot): NativeDesktopSession {
		if (this.#session) return this.#session;
		try {
			this.#session = this.#createSession({ display: snapshot.display });
			return this.#session;
		} catch (error) {
			throw nativeError(error);
		}
	}

	#ensureRuntime(snapshot: ComputerSessionSnapshot): JsRuntime {
		if (this.#runtime) return this.#runtime;
		this.#runtime = new JsRuntime({ initialCwd: snapshot.cwd, sessionId: snapshot.sessionId });
		return this.#runtime;
	}

	async #run(message: Extract<ComputerWorkerInbound, { type: "run" }>): Promise<void> {
		if (this.#closed) {
			this.#transport.send({
				type: "result",
				id: message.id,
				ok: false,
				error: errorPayload(new ToolError("Computer worker is closed")),
			});
			return;
		}
		if (this.#active) {
			this.#transport.send({
				type: "result",
				id: message.id,
				ok: false,
				error: errorPayload(new ToolError("Computer worker is busy")),
			});
			return;
		}
		const timeoutSignal = AbortSignal.timeout(message.timeoutMs);
		const ac = new AbortController();
		const runAc = new AbortController();
		const signal = AbortSignal.any([timeoutSignal, ac.signal, runAc.signal]);
		const active: ActiveRun = {
			id: message.id,
			ac,
			signal,
			pendingTools: new Map(),
			pendingProviders: new Map(),
			pendingAccess: new Map(),
		};
		this.#active = active;
		const output = new RunOutput();
		const screenshots: ComputerScreenshot[] = [];
		const runContext: ComputerRunContext = {
			signal,
			readOnly: message.session.readOnly,
			snapshot: message.session,
			output,
			screenshots,
			emitInput: (event: ComputerInputEvent): void => {
				this.#transport.send({
					type: "input",
					id: `computer-in-${message.id}-${crypto.randomUUID()}`,
					runId: message.id,
					event,
				});
			},
			...(message.session.appConsent
				? {
						ensureAccess: (request: ComputerAccessRequest) => this.#callHostAccess(active, request),
						accessCache: new Map<string, Promise<void>>(),
					}
				: {}),
		};
		let runSession: NativeDesktopSession | undefined;
		let stopViewer: (() => void) | undefined;
		let follow: FollowController | undefined;
		let stopTakeoverWatch: (() => void) | undefined;
		let returnValue: unknown;
		let failure: { error: unknown } | undefined;
		let completed = false;
		try {
			throwIfAborted(signal);
			const session = this.#ensureSession(message.session);
			runSession = session;
			const runtime = this.#ensureRuntime(message.session);
			// User takeover (W337): the native session counts physical-Escape
			// stops of takeover input; a rise mid-run aborts this run with a
			// named error instead of the script charging on after the person
			// at the keyboard already said stop.
			stopTakeoverWatch = startEscapeWatch(session, () =>
				ac.abort(new ToolAbortError("the user took over the desktop (physical Escape) — computer run aborted")),
			);
			runtime.setCwd(message.session.cwd);
			// A viewer loop exists only when the session asked for one: without
			// a GUI subscriber the worker issues no preview capture at all. It
			// starts after the run session exists so the preview session is a
			// separate, later native session.
			if (message.session.viewer) {
				stopViewer = this.#startViewer(message.id, message.session, runContext, signal);
			}
			// Glow follow: starts polling only once an action notes a target
			// window, and stops with the run (see FollowController).
			follow = new FollowController(session, signal, runContext.emitInput);
			runContext.followTarget = (windowId: string): void => follow?.note(windowId);
			const desktop = this.#createDesktopScope(session);
			runtime.setRunScope({
				desktop: bindRunFacade(desktop, signal),
				assert: (condition: unknown, text?: string): void => {
					if (!condition) throw new ToolError(text ?? "Assertion failed");
				},
				wait: (msOrPredicate: number | (() => unknown), options?: WaitPredicateOptions): Promise<unknown> => {
					const resolved =
						typeof msOrPredicate === "number"
							? undefined
							: {
									timeout: resolvePredicateTimeout(message.timeoutMs, options?.timeout),
									interval: options?.interval,
								};
					return markHandled(waitForRun(msOrPredicate, signal, resolved));
				},
			});
			const { promise: cancelRejection, reject: rejectCancel } = Promise.withResolvers<never>();
			const onCancel = (): void => {
				const abortError =
					signal.reason instanceof ToolAbortError
						? signal.reason
						: new ToolAbortError(undefined, { cause: signal.reason });
				rejectCancel(
					timeoutSignal.aborted
						? new ToolError(`Computer code execution timed out after ${message.timeoutMs}ms`)
						: abortError,
				);
				const toolAbort = timeoutSignal.aborted
					? postmortem.markExpectedCleanupError(new ToolAbortError(undefined, { cause: timeoutSignal.reason }))
					: abortError;
				for (const pending of active.pendingTools.values()) pending.reject(toolAbort);
				active.pendingTools.clear();
				for (const pending of active.pendingProviders.values()) pending.reject(toolAbort);
				active.pendingProviders.clear();
				for (const pending of active.pendingAccess.values()) pending.reject(toolAbort);
				active.pendingAccess.clear();
			};
			if (signal.aborted) onCancel();
			else signal.addEventListener("abort", onCancel, { once: true });
			try {
				returnValue = await Promise.race([
					this.#runContexts.run(runContext, () =>
						runtime.run(message.code, `computer-run-${message.id}.js`, this.#runtimeHooks(active, output), {
							runId: message.id,
							cwd: message.session.cwd,
						}),
					),
					cancelRejection,
				]);
				completed = true;
			} finally {
				signal.removeEventListener("abort", onCancel);
			}
		} catch (error) {
			failure = { error };
		} finally {
			runAc.abort(postmortem.markExpectedCleanupError(new ToolAbortError("Computer run ended")));
			stopViewer?.();
			stopTakeoverWatch?.();
			follow?.stop();
			if (this.#active?.id === message.id) this.#active = null;
		}
		if (failure !== undefined) {
			// Failed/cancelled runs release every held input in reverse order;
			// successful runs keep them and report the remaining holds below.
			let cleanupError: unknown;
			try {
				await runSession?.releaseHeldInputs?.();
			} catch (error) {
				cleanupError = error;
			}
			const error =
				cleanupError === undefined
					? failure.error
					: new ToolError(
							`${failure.error instanceof Error ? failure.error.message : String(failure.error)}\nHeld-input cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
						);
			this.#transport.send({ type: "result", id: message.id, ok: false, error: errorPayload(error) });
			return;
		}
		if (completed) {
			let capabilities: DesktopCapabilities;
			try {
				capabilities = this.#ensureSession(message.session).capabilities;
			} catch (error) {
				this.#transport.send({
					type: "result",
					id: message.id,
					ok: false,
					error: errorPayload(nativeError(error)),
				});
				return;
			}
			try {
				const held = (await runSession?.heldInputs?.()) ?? [];
				if (held.length > 0) output.push({ type: "text", text: heldInputReminder(held) });
			} catch {
				// The reminder is best-effort; native state queries can fail after
				// a teardown race. The next held-input action still learns the truth.
			}
			this.#transport.send({
				type: "result",
				id: message.id,
				ok: true,
				payload: { displays: output.finish(), returnValue: cloneSafe(returnValue), screenshots, capabilities },
			});
		}
	}

	/**
	 * Streams throttled previews for the GUI picture-in-picture. Captures run
	 * in their own preview session: a native capture replaces the target's
	 * coordinate frame, and the run's frame is the one pointer input maps
	 * against, so a thumbnail must never touch it. Frames are best-effort —
	 * a preview failure never fails the agent's script.
	 */
	#startViewer(
		runId: string,
		snapshot: ComputerSessionSnapshot,
		runContext: ComputerRunContext,
		signal: AbortSignal,
	): () => void {
		let preview: NativeDesktopSession | undefined;
		let timer: ReturnType<typeof setInterval> | undefined;
		let inFlight = false;
		let failures = 0;
		let disposed = false;
		const stop = (): void => {
			if (disposed) return;
			disposed = true;
			if (timer !== undefined) clearInterval(timer);
			timer = undefined;
			void preview?.close().catch(() => undefined);
			preview = undefined;
		};
		const tick = async (): Promise<void> => {
			if (disposed || inFlight || signal.aborted) return;
			inFlight = true;
			try {
				preview ??= this.#createSession({ display: snapshot.display });
				const frame = await preview.capture(runContext.lastShotTarget ?? "desktop", {
					maxWidth: VIEWER_FRAME_MAX_EDGE,
					maxHeight: VIEWER_FRAME_MAX_EDGE,
				});
				if (disposed || signal.aborted) return;
				failures = 0;
				const latest: ComputerViewerFrame = {
					data: Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength).toString("base64"),
					mimeType: "image/png",
					width: frame.width,
					height: frame.height,
					target: frame.target,
					at: Date.now(),
				};
				// Sent immediately, never queued: the previous frame is dropped
				// here, so at most one frame is in flight per tick.
				this.#transport.send({
					type: "frame",
					id: `computer-frame-${runId}-${crypto.randomUUID()}`,
					runId,
					frame: latest,
				});
			} catch {
				// Give up after repeated refusals (no capture permission, the
				// previewed desktop went away) instead of hammering the backend.
				if (++failures >= VIEWER_MAX_FAILURES) stop();
			} finally {
				inFlight = false;
			}
		};
		timer = setInterval(() => void tick(), VIEWER_FRAME_INTERVAL_MS);
		timer.unref?.();
		void tick();
		return stop;
	}

	#runtimeHooks(active: ActiveRun, output: RunOutput): RuntimeHooks {
		return {
			onText: chunk => {
				throwIfAborted(active.signal);
				output.pushText(chunk);
			},
			onDisplay: display => {
				throwIfAborted(active.signal);
				output.pushDisplay(display);
			},
			callTool: (name, args) => {
				throwIfAborted(active.signal);
				return this.#callTool(active, name, args);
			},
		};
	}

	async #callTool(active: ActiveRun, name: string, args: unknown): Promise<unknown> {
		const id = `computer-tc-${active.id}-${crypto.randomUUID()}`;
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		active.pendingTools.set(id, { resolve, reject });
		this.#transport.send({ type: "tool-call", id, runId: active.id, name, args });
		return await promise;
	}

	#deliverToolReply(id: string, reply: ToolReply): void {
		const pending = this.#active?.pendingTools.get(id);
		if (!pending) return;
		this.#active?.pendingTools.delete(id);
		if (reply.ok) pending.resolve(reply.value);
		else pending.reject(replyError(reply.error));
	}

	#currentRunContext = (): ComputerRunContext => {
		const context = this.#runContexts.getStore();
		if (!context) throw new ToolError("no active computer run");
		return context;
	};

	#createDesktopScope(session: NativeDesktopSession): object {
		const getContext = this.#currentRunContext;
		const makeWin = (window: DesktopWindow): Win => new Win(session, getContext, window);
		const el = (node: AxNode, window?: DesktopWindow): El =>
			new El(session, getContext, node, window?.id, window ? { app: window.app, title: window.title } : undefined);
		const desktopTarget = new Win(session, getContext, {
			id: "desktop",
			app: "desktop",
			title: "desktop",
			x: 0,
			y: 0,
			width: 0,
			height: 0,
			focused: false,
		});
		return {
			capabilities: (): DesktopCapabilities => {
				const { signal } = getContext();
				throwIfAborted(signal);
				try {
					return session.capabilities;
				} catch (error) {
					throw nativeError(error);
				}
			},
			displays: async (): Promise<DesktopDisplay[]> => {
				const { signal } = getContext();
				return await nativeCall(signal, () => session.listDisplays());
			},
			windows: async (filter?: { app?: string; title?: string }): Promise<DesktopWindow[]> => {
				const { signal } = getContext();
				const windows = await listVisibleWindows(session, signal);
				if (filter === undefined) return windows;
				const normalized = normalizeWindowFilter(filter);
				return windows.filter(window => matchesFilter(window, normalized));
			},
			window: async (selector: string | number | { app?: string; title?: string }): Promise<Win> => {
				const { signal } = getContext();
				const windows = await listVisibleWindows(session, signal);
				let matches: DesktopWindow[];
				if (typeof selector === "number") {
					if (!Number.isSafeInteger(selector) || selector < 0) {
						throw new ToolError(
							"window id must be a non-negative safe integer; for larger handles pass the string id from desktop.windows()",
						);
					}
					matches = windows.filter(window => window.id === String(selector));
				} else if (typeof selector === "string") {
					if (selector.trim() === "") throw new ToolError("window id must not be empty");
					matches = windows.filter(window => window.id === selector);
				} else if (isPlainRecord(selector)) {
					const normalized = normalizeWindowFilter(selector);
					matches = windows.filter(window => matchesFilter(window, normalized));
				} else {
					throw new ToolError(
						"desktop.window(selector) expects a window id (string or safe integer) or a filter {app?, title?} with a non-empty field; remember to await desktop.window(...).",
					);
				}
				if (matches.length === 0) {
					throw new ToolError(
						`no window matches ${JSON.stringify(selector)}; use await desktop.windows() to inspect the visible ids, apps and titles`,
					);
				}
				if (matches.length > 1) {
					const candidates = matches
						.map(window => `${window.id} ${window.app} ${JSON.stringify(window.title)}`)
						.join("\n");
					throw new ToolError(`multiple windows match ${JSON.stringify(selector)}:\n${candidates}`);
				}
				return makeWin(matches[0]!);
			},
			focusedWindow: async (): Promise<Win | null> => {
				const { signal } = getContext();
				const window = (await listVisibleWindows(session, signal)).find(candidate => candidate.focused);
				return window ? makeWin(window) : null;
			},
			screenshot: (options?: ScreenshotOptions) => captureScreenshot(session, getContext, "desktop", options),
			regions: (options?: { maxRegions?: number }) => desktopTarget.regions(options),
			click: desktopTarget.click.bind(desktopTarget),
			doubleClick: desktopTarget.doubleClick.bind(desktopTarget),
			move: desktopTarget.move.bind(desktopTarget),
			drag: desktopTarget.drag.bind(desktopTarget),
			scroll: desktopTarget.scroll.bind(desktopTarget),
			type: desktopTarget.type.bind(desktopTarget),
			press: desktopTarget.press.bind(desktopTarget),
			holdKeys: desktopTarget.holdKeys.bind(desktopTarget),
			holdPointer: desktopTarget.holdPointer.bind(desktopTarget),
			sendKeyEvent: desktopTarget.sendKeyEvent.bind(desktopTarget),
			toggleMouse: desktopTarget.toggleMouse.bind(desktopTarget),
			heldInputs: async (): Promise<HeldInput[]> => {
				const { signal } = getContext();
				throwIfAborted(signal);
				if (!session.heldInputs) return [];
				return await nativeCall(signal, () => session.heldInputs!());
			},
			releaseHeldInputs: async (): Promise<HeldInput[]> => {
				const { signal } = getContext();
				throwIfAborted(signal);
				if (!session.releaseHeldInputs) return [];
				return await nativeCall(signal, () => session.releaseHeldInputs!());
			},
			elementAt: async (x: number, y: number): Promise<El | null> => {
				const context = getContext();
				const { signal } = context;
				const windows = await listVisibleWindows(session, signal);
				const owner = windows.find(
					window => x >= window.x && x < window.x + window.width && y >= window.y && y < window.y + window.height,
				);
				if (owner) {
					await requireAccess(context, {
						app: owner.app,
						title: owner.title,
						windowId: owner.id,
						action: "observe",
					});
				}
				const node = await nativeCall(signal, () => session.axElementAt("desktop", x, y));
				return node ? el(node, owner) : null;
			},
			focusedElement: async (): Promise<El | null> => {
				const context = getContext();
				const { signal } = context;
				const owner = (await listVisibleWindows(session, signal)).find(window => window.focused);
				if (owner) {
					await requireAccess(context, {
						app: owner.app,
						title: owner.title,
						windowId: owner.id,
						action: "observe",
					});
				}
				const node = await nativeCall(signal, () => session.axFocused());
				return node ? el(node, owner) : null;
			},
			apps: async (filter?: { name?: string; runningOnly?: boolean }): Promise<DesktopApp[]> => {
				const context = getContext();
				const { signal } = context;
				throwIfAborted(signal);
				const name = filter?.name?.trim().toLowerCase();
				const runningOnly = filter?.runningOnly === true;
				// A host-registered provider owns the catalogue for this run; the
				// worker's built-in source only answers when nobody claimed the slot.
				if (context.snapshot.applicationProvider && this.#active) {
					const entries = await this.#callHostProvider(this.#active, "list", {
						...(name && name.length > 0 ? { query: name } : {}),
						...(runningOnly ? { runningOnly } : {}),
					});
					if (!Array.isArray(entries)) {
						throw new ToolError("Application provider returned a non-list result");
					}
					return entries.map(entry => {
						const app = entry as ApplicationEntry;
						return {
							id: String(app.id),
							name: String(app.name),
							path: String(app.path),
							kind: app.kind,
							...(app.running !== undefined ? { running: app.running } : {}),
							...(app.pid !== undefined ? { pid: app.pid } : {}),
						} satisfies DesktopApp;
					});
				}
				const fromFilesystem = async (): Promise<DesktopApp[]> => {
					const installed = await hostInstalledApps();
					throwIfAborted(signal);
					// Running state comes from the windows the OS reports, not from a
					// process scan: an app with no window is not something the agent can
					// drive yet.
					let running: Array<{ app: string; pid?: number }> = [];
					try {
						running = (await listVisibleWindows(session, signal)).map(window => ({
							app: window.app,
							...(window.pid !== undefined ? { pid: window.pid } : {}),
						}));
					} catch {
						// Catalogue still answers without window attribution.
					}
					const annotated = annotateRunning(installed, running);
					const named = name ? annotated.filter(app => app.name.toLowerCase().includes(name)) : annotated;
					return runningOnly ? named.filter(app => app.running === true) : named;
				};
				// Native catalogue first: it owns the platform's own app list and its
				// running state. When it has no answer for a name (Start Menu-only
				// Windows catalogue misses Store/UWP aliases and direct tools), fall
				// back to the filesystem catalogue instead of refusing.
				if (session.listApplications) {
					const native = await nativeCall(signal, () =>
						session.listApplications!(name && name.length > 0 ? { query: name } : {}),
					);
					if (native.length > 0) {
						return native.map(app => ({
							id: app.id,
							name: app.name,
							path: app.path,
							kind: "shortcut" as const,
							running: app.running,
							...(app.pid !== undefined ? { pid: app.pid } : {}),
						}));
					}
					return await fromFilesystem();
				}
				return await fromFilesystem();
			},
			launch: async (
				target: string,
				options?: { args?: string[]; activate?: boolean },
			): Promise<{ pid?: number; path: string }> => {
				const context = getContext();
				guardRun(context, "desktop.launch");
				guardComputerLevel(context, "desktop.launch", "background");
				const activate = options?.activate === true;
				if (activate) {
					guardComputerLevel(context, "desktop.launch with activate: true", "foreground");
					refuseForeground(
						context,
						"desktop.launch with activate: true",
						"bring the application to the front and take the user's keyboard",
						"Launch without activate to open behind the user.",
						target,
					);
				}
				const launchPath = (resolved: string): { pid?: number; path: string } => {
					const [command, ...rest] = launchCommand(process.platform, resolved);
					const child = Bun.spawn([command!, ...rest, ...(options?.args ?? [])], {
						detached: true,
						stdio: ["ignore", "ignore", "ignore"],
					});
					child.unref();
					throwIfAborted(context.signal);
					return { ...(child.pid !== undefined ? { pid: child.pid } : {}), path: resolved };
				};
				if (context.snapshot.applicationProvider && this.#active) {
					await requireAccess(context, { app: target, title: target, action: "launch" });
					const opened = (await this.#callHostProvider(this.#active, "open", {
						target,
						...(activate ? { activate } : {}),
					})) as {
						pid?: number;
						path?: unknown;
					};
					if (typeof opened?.path !== "string") {
						throw new ToolError("Application provider returned no launch path");
					}
					return { ...(opened.pid !== undefined ? { pid: opened.pid } : {}), path: opened.path };
				}
				// Direct executable/shortcut path (e.g. a Store app's Notepad.exe):
				// allowed only for an existing regular file with a safe executable
				// extension — never scripts or arbitrary command lines.
				if (isPathLikeLaunchTarget(target)) {
					const direct = await resolveDirectLaunchTarget(target);
					if (direct === null) {
						throw new ToolError(
							`desktop.launch cannot launch path ${JSON.stringify(target)}: it must exist and be an allowed target (.exe/.lnk/.url/.msc/.appref-ms on Windows, .app on macOS, .desktop on Linux); scripts and command lines are not launched this way.`,
						);
					}
					await requireAccess(context, { app: direct, title: target, action: "launch" });
					return launchPath(direct);
				}
				await requireAccess(context, { app: target, title: target, action: "launch" });
				if (session.openApplication) {
					try {
						const opened = await nativeCall(context.signal, () =>
							session.openApplication!(target, activate ? { activate } : undefined),
						);
						return { ...(opened.pid !== undefined ? { pid: opened.pid } : {}), path: opened.path };
					} catch (error) {
						// The Windows native catalogue only crawls Start Menu .lnk
						// files. On an unknown target, retry the filesystem catalogue
						// (Start Menu + WindowsApps execution aliases + system tools)
						// before giving up; genuine launch failures still propagate.
						if (!(error instanceof DesktopToolError) || error.code !== "InvalidTarget") throw error;
						const app = resolveApp(await hostInstalledApps(), target);
						return launchPath(app.id);
					}
				}
				const app = resolveApp(await hostInstalledApps(), target);
				return launchPath(app.id);
			},
			clipboard: {
				read: async (): Promise<string> => {
					const { signal } = getContext();
					throwIfAborted(signal);
					const text = await readTextFromClipboard();
					throwIfAborted(signal);
					return text;
				},
				write: async (text: string): Promise<void> => {
					const context = getContext();
					guardRun(context, "clipboard.write");
					guardComputerLevel(context, "clipboard.write", "background");
					await copyToClipboard(text);
					throwIfAborted(context.signal);
				},
			},
		};
	}

	async #close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#active?.ac.abort(new ToolAbortError());
		try {
			await this.#session?.close();
		} catch {
			// Closing is best-effort; the worker is exiting and has no request to report this against.
		} finally {
			this.#session = undefined;
			this.#unsubscribe();
			this.#transport.send({ type: "closed" });
			this.#transport.close();
		}
	}
}

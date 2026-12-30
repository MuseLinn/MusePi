import type { IconName } from "@musepi/client-ui-primitives";

/** Compact visual kinds for the agent browser-action capsule. */
export type BrowserControlActionKind =
	"navigate" | "click" | "type" | "scroll" | "wait" | "capture" | "inspect" | "script" | "hold" | "error" | "handoff";

const KIND_ICON: Record<BrowserControlActionKind, IconName> = {
	navigate: "global",
	click: "cursor",
	type: "edit",
	scroll: "expand-up-down",
	wait: "time",
	capture: "camera",
	inspect: "eye",
	script: "code",
	hold: "robot",
	error: "error-warning",
	handoff: "user",
};

/** Map a ledger action + status onto one capsule kind. */
export function browserControlActionKind(
	action: string | undefined,
	status: string | undefined,
): BrowserControlActionKind {
	if (status === "failed") return "error";
	const token = (action ?? "").toLowerCase();
	if (/(?:navigate|goto|open|reload|back|forward)/.test(token)) return "navigate";
	if (/(?:click|hover|tap)/.test(token)) return "click";
	if (/(?:fill|type|press|select|upload)/.test(token)) return "type";
	if (/(?:scroll|drag)/.test(token)) return "scroll";
	if (/(?:wait|idle|sleep)/.test(token)) return "wait";
	if (/(?:screenshot|capture|snapshot)/.test(token)) return "capture";
	if (/(?:observe|read|inspect|extract|query|text|html|dom|a11y|accessibility)/.test(token)) return "inspect";
	if (/(?:eval|script)/.test(token)) return "script";
	return "hold";
}

export function browserControlActionIcon(kind: BrowserControlActionKind): IconName {
	return KIND_ICON[kind];
}

export interface BrowserControlFrameRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

let controlFrame: BrowserControlFrameRect | null = null;
const controlFrameListeners = new Set<() => void>();

function sameFrame(left: BrowserControlFrameRect | null, right: BrowserControlFrameRect | null): boolean {
	if (left === right) return true;
	if (!left || !right) return false;
	return (
		Math.abs(left.x - right.x) < 1 &&
		Math.abs(left.y - right.y) < 1 &&
		Math.abs(left.width - right.width) < 1 &&
		Math.abs(left.height - right.height) < 1
	);
}

/** Overlay geometry lives outside pane React state so resize does not rebuild chrome. */
export function setBrowserControlFrame(rect: BrowserControlFrameRect | null): void {
	if (sameFrame(controlFrame, rect)) return;
	controlFrame = rect;
	for (const fn of controlFrameListeners) fn();
}

export function getBrowserControlFrame(): BrowserControlFrameRect | null {
	return controlFrame;
}

export function subscribeBrowserControlFrame(fn: () => void): () => void {
	controlFrameListeners.add(fn);
	return () => controlFrameListeners.delete(fn);
}

/** Write overlay geometry onto the portaled frame without a React commit. */
export function applyBrowserControlFrameGeometry(el: HTMLElement, rect: BrowserControlFrameRect | null): void {
	el.style.left = `${rect?.x ?? 5}px`;
	el.style.top = `${rect?.y ?? 5}px`;
	el.style.width = rect ? `${rect.width}px` : "calc(100% - 10px)";
	el.style.height = rect ? `${rect.height}px` : "calc(100% - 10px)";
}

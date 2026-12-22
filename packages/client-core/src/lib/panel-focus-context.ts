/**
 * Lightweight reactive snapshot of what the user is currently viewing in the
 * right-hand ContextPanel.
 *
 * Bridges the right panel to the composer & model prompt path so:
 *  - the composer can show a lightweight, user-dismissible context chip for the
 *    active right-panel file (with line), diff review file, or browser page;
 *  - when kept attached, the prompt path sends a concise context pointer to the
 *    model without relying on fragile keyword regexes or touching the static
 *    system prompt prefix (preserving KV cache).
 */

export interface ActivePanelFocus {
	surface: string;
	label: string;
	target?: string;
	filePath?: string;
	/** 1-based active line in the open file, when known. */
	line?: number;
	/** Optional 1-based inclusive end line for a selected range. */
	endLine?: number;
	/** Currently inspected file path in the Review diff surface. */
	reviewPath?: string;
	/** Active right-panel MCP App key (`<server>/<tool>`). */
	mcpAppKey?: string;
	url?: string;
	sessionId?: string | null;
}

export interface ActivePanelContextSnapshot {
	focus: ActivePanelFocus | null;
	dismissed: boolean;
}

type Listener = (focus: ActivePanelFocus | null) => void;

let currentFocus: ActivePanelFocus | null = null;
let dismissedKey: string | null = null;
let currentSnapshot: ActivePanelContextSnapshot = { focus: null, dismissed: false };
const listeners = new Set<Listener>();

function focusIdentityKey(focus: ActivePanelFocus | null): string | null {
	if (!focus) return null;
	if (focus.reviewPath) return `${focus.sessionId ?? ""}|review|${focus.reviewPath}`;
	if (focus.filePath) return `${focus.sessionId ?? ""}|file|${focus.filePath}`;
	if (focus.mcpAppKey) return `${focus.sessionId ?? ""}|mcp-app|${focus.mcpAppKey}`;
	if (focus.url && /^https?:\/\//i.test(focus.url)) return `${focus.sessionId ?? ""}|browser|${focus.url}`;
	return null;
}

function sameFocus(a: ActivePanelFocus | null, b: ActivePanelFocus | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.surface === b.surface &&
		a.label === b.label &&
		a.target === b.target &&
		a.filePath === b.filePath &&
		a.line === b.line &&
		a.endLine === b.endLine &&
		a.reviewPath === b.reviewPath &&
		a.mcpAppKey === b.mcpAppKey &&
		a.url === b.url &&
		a.sessionId === b.sessionId
	);
}

function refreshSnapshot(): void {
	const key = focusIdentityKey(currentFocus);
	const dismissed = key !== null && dismissedKey === key;
	currentSnapshot = { focus: currentFocus, dismissed };
}

function notify(): void {
	refreshSnapshot();
	for (const listener of listeners) {
		listener(currentFocus);
	}
}

export function setActivePanelFocus(focus: ActivePanelFocus | null): void {
	if (sameFocus(currentFocus, focus)) return;
	const prevKey = focusIdentityKey(currentFocus);
	const nextKey = focusIdentityKey(focus);
	currentFocus = focus;
	// Switching to a different file/diff/page clears any prior dismissal so the
	// new panel target surfaces automatically.
	if (prevKey !== nextKey && dismissedKey !== nextKey) {
		dismissedKey = null;
	}
	notify();
}

export function getActivePanelFocus(): ActivePanelFocus | null {
	return currentFocus;
}

export function getActivePanelContextSnapshot(): ActivePanelContextSnapshot {
	return currentSnapshot;
}

export function dismissActivePanelContext(): void {
	const key = focusIdentityKey(currentFocus);
	if (!key || dismissedKey === key) return;
	dismissedKey = key;
	notify();
}

export function restoreActivePanelContext(): void {
	if (dismissedKey === null) return;
	dismissedKey = null;
	notify();
}

export function isActivePanelContextDismissed(): boolean {
	return currentSnapshot.dismissed;
}

export function subscribeActivePanelFocus(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function shortFileName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/");
	const parts = normalized.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? filePath;
}

function formatLineSuffix(line?: number, endLine?: number): string {
	if (typeof line !== "number" || !Number.isInteger(line) || line <= 0) return "";
	if (typeof endLine === "number" && Number.isInteger(endLine) && endLine > line) {
		return `:${line}-${endLine}`;
	}
	return `:${line}`;
}

export interface ActivePanelChipInfo {
	kind: "file" | "review" | "browser" | "mcp-app";
	label: string;
	detail: string;
}

/**
 * Compact display metadata for the composer's controllable panel-context chip.
 * Returns `null` when there is no actionable focus for the given session.
 */
export function getActivePanelChipInfo(
	focus: ActivePanelFocus | null,
	sessionId?: string | null,
): ActivePanelChipInfo | null {
	if (!focus) return null;
	if (focus.sessionId && sessionId && focus.sessionId !== sessionId) return null;
	if (focus.reviewPath) {
		return {
			kind: "review",
			label: `Diff · ${shortFileName(focus.reviewPath)}`,
			detail: focus.reviewPath,
		};
	}
	if (focus.filePath) {
		const lineSuffix = formatLineSuffix(focus.line, focus.endLine);
		return {
			kind: "file",
			label: `${shortFileName(focus.filePath)}${lineSuffix}`,
			detail: `${focus.filePath}${lineSuffix}`,
		};
	}
	if (focus.mcpAppKey) {
		return {
			kind: "mcp-app",
			label: focus.label || focus.mcpAppKey,
			detail: `MCP App: ${focus.mcpAppKey}`,
		};
	}
	if (focus.url && /^https?:\/\//i.test(focus.url)) {
		let fallbackHost = focus.url;
		try {
			fallbackHost = new URL(focus.url).hostname || focus.url;
		} catch {
			// keep raw url
		}
		const label = focus.label && focus.label !== focus.url ? focus.label : fallbackHost;
		return {
			kind: "browser",
			label,
			detail: focus.url,
		};
	}
	return null;
}

/**
 * Formats a concise, single-line context hint for the model when the user has
 * an actionable right-panel target open (a local file, diff review, or browser
 * URL).
 *
 * Returns `null` when the panel is closed, belongs to a different session, or
 * has no concrete target so routine prompts stay completely clean.
 */
export function formatActivePanelContextHint(focus: ActivePanelFocus | null, sessionId?: string | null): string | null {
	if (!focus) return null;
	if (focus.sessionId && sessionId && focus.sessionId !== sessionId) return null;
	if (focus.reviewPath) {
		return `[Active right panel: diff review "${focus.reviewPath}"]`;
	}
	if (focus.filePath) {
		const hasLine = typeof focus.line === "number" && Number.isInteger(focus.line) && focus.line > 0;
		const linePart = hasLine
			? typeof focus.endLine === "number" && Number.isInteger(focus.endLine) && focus.endLine > focus.line!
				? ` (lines ${focus.line}-${focus.endLine})`
				: ` (line ${focus.line})`
			: "";
		return `[Active right panel: file "${focus.filePath}"${linePart}]`;
	}
	if (focus.mcpAppKey) {
		const title = focus.label && focus.label !== focus.mcpAppKey ? ` (${focus.label})` : "";
		return `[Active right panel: MCP App "${focus.mcpAppKey}"${title}]`;
	}
	if (focus.url && /^https?:\/\//i.test(focus.url)) {
		const title = focus.label && focus.label !== focus.url ? ` (${focus.label})` : "";
		return `[Active right panel: browser "${focus.url}"${title}]`;
	}
	return null;
}

const PANEL_DEICTIC_RE =
	/(?:右边|右侧|这个文件|当前文件|这个页面|当前页面|这个网页|打开的文件|打开的页面|这个\s*diff|当前\s*diff|right\s+panel|this\s+file|current\s+file|this\s+page|current\s+page|this\s+diff|open\s+file|open\s+tab)/i;

/**
 * Resolves the right-panel context hint for a composer submission.
 *
 * When `attached` is true (the user kept the visible composer context chip
 * active), the hint is attached directly unless the prompt already spells out
 * that exact target—no brittle regex guessing required. When `attached` is
 * false (user dismissed the chip), returns `null`.
 */
export function resolvePanelContextHintForSend(
	text: string,
	focus: ActivePanelFocus | null,
	sessionId?: string | null,
	options?: { attached?: boolean },
): string | null {
	if (options?.attached === false) return null;
	const hint = formatActivePanelContextHint(focus, sessionId);
	if (!hint || !focus) return null;
	if (focus.reviewPath && text.includes(focus.reviewPath)) return null;
	if (focus.filePath && text.includes(focus.filePath)) return null;
	if (focus.mcpAppKey && text.includes(focus.mcpAppKey)) return null;
	if (focus.url && text.includes(focus.url)) return null;
	if (options?.attached === true) return hint;
	if (!PANEL_DEICTIC_RE.test(text)) return null;
	return hint;
}

/**
 * Returns the formatted right-panel context hint only when the user's prompt
 * implicitly refers to the open right panel / current file / current page and
 * does not already spell out that file path or URL.
 */
export function resolvePanelContextHintForPrompt(
	text: string,
	focus: ActivePanelFocus | null,
	sessionId?: string | null,
): string | null {
	return resolvePanelContextHintForSend(text, focus, sessionId);
}

import type { ReactNode } from "react";

/**
 * `daimon-canvas` preview blocks (kimi parity): the agent ends a board-build
 * reply with a fenced block so the user can jump straight from chat to the
 * dashboard it just created:
 *
 * ```daimon-canvas
 * canvasId: <board id>
 * title: <board title>
 * ```
 *
 * The block is extracted out of the message text (never rendered as code)
 * and replaced by an "open board" card. Clicking dispatches a window-level
 * event; the desktop shell (GUI) listens and swaps to the board view.
 */

const CANVAS_FENCE_RE = /```daimon-canvas[^\S\r\n]*\r?\n([\s\S]{0,2048}?)```/g;
const CANVAS_ID_RE = /\bcanvasId[ \t]*:[ \t]*([A-Za-z0-9_-]+)/;
const CANVAS_TITLE_RE = /\btitle[ \t]*:[ \t]*([^\r\n]+)/;

export interface CanvasJumpBlock {
	canvasId: string;
	title?: string;
}

/** Extract ```daimon-canvas fences; returns remaining content + blocks. */
export function extractCanvasJumpBlocks(content: string): { content: string; blocks: CanvasJumpBlock[] } {
	if (!content.includes("```daimon-canvas")) return { content, blocks: [] };
	const blocks: CanvasJumpBlock[] = [];
	const seen = new Set<string>();
	const out = content.replace(CANVAS_FENCE_RE, (full, inner: string) => {
		const canvasId = CANVAS_ID_RE.exec(inner)?.[1]?.trim();
		if (!canvasId || seen.has(canvasId)) return full;
		seen.add(canvasId);
		const title = CANVAS_TITLE_RE.exec(inner)?.[1]?.trim();
		blocks.push({ canvasId, title });
		return "";
	});
	return { content: out, blocks };
}

/** Open-board card dispatched to the desktop shell. */
export function openBoardFromChat(canvasId: string, title?: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-board", {
			detail: { id: canvasId, title: title ?? "" },
		}),
	);
}

/** Open-library jump (W475): the desktop shell listens on
 *  `musepi-open-library` and opens the resource library at this entry
 *  (`app:<appId>` for an app, or a LibraryItem id from a list row). */
export function openLibraryFromChat(id: string): void {
	window.dispatchEvent(new CustomEvent("musepi-open-library", { detail: { id } }));
}

export function CanvasJumpCard({ block }: { block: CanvasJumpBlock }): ReactNode {
	return (
		<button type="button" className="tr-canvas-jump" onClick={() => openBoardFromChat(block.canvasId, block.title)}>
			<span className="tr-canvas-jump-icon" aria-hidden="true">
				▦
			</span>
			<span className="tr-canvas-jump-text">
				<span className="tr-canvas-jump-title">{block.title || block.canvasId}</span>
				<span className="tr-canvas-jump-sub">打开看板</span>
			</span>
			<span className="tr-canvas-jump-arrow" aria-hidden="true">
				→
			</span>
		</button>
	);
}

/** Open-scheduled-task card dispatched to the desktop shell (issue #11): the
 *  agent created or listed a scheduled task in chat, and the card's button
 *  hops to the 任务中心 with that task selected in the editor. */
export function openScheduledTaskFromChat(taskId: string, name?: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-scheduled-task", {
			detail: { id: taskId, name: name ?? "" },
		}),
	);
}

/**
 * The `knowledge` tool's `show`: put a project plan in front of the user.
 *
 * Same bridge as the two above — the tool runs on the daemon and cannot touch
 * the panel, so it dispatches and the shell opens the project-knowledge surface
 * on that plan. `directory` matters because knowledge is per-project: showing a
 * plan must open the project it belongs to, not whichever one is on screen.
 */
export function openPlanFromChat(directory: string, planId: string, title?: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-plan", {
			detail: { directory, id: planId, title: title ?? "" },
		}),
	);
}

/** The note twin of {@link openPlanFromChat}: the shell opens the
 *  project-knowledge surface on the notes section and expands that note. */
export function openNoteFromChat(directory: string, noteId: string, title?: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-note", {
			detail: { directory, id: noteId, title: title ?? "" },
		}),
	);
}

/**
 * Generic content channel (dsh `openContent` parity): open-or-focus the tab
 * for `kind` (a surface id, built-in or `ext:<slot>`) and deliver `content`
 * to it as transient navigation parameters. `key` is the tab's target —
 * reusing a key in the same kind updates that tab instead of opening
 * another. The shell dispatches `musepi-panel-content` with `{ tabId,
 * content }` after the open; tab bodies subscribe via
 * {@link subscribePanelContent}. Content is never persisted in tab layout:
 * a reload restores the tab, not this payload.
 */
export function openContentFromChat(kind: string, content: unknown, key?: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-content", {
			detail: { kind, content, key: key ?? null },
		}),
	);
}

/**
 * Turn-changes review (dsh `changes-review` parity): open the host's review
 * surface on `path`'s turn. The desktop host sets `__musepiReviewHost` while
 * mounted; {@link canOpenReviewFromChat} gates the turn-files card's row
 * click so hosts without the surface keep opening the file directly.
 */
export function canOpenReviewFromChat(): boolean {
	return (
		typeof window !== "undefined" &&
		(window as unknown as { __musepiReviewHost?: boolean }).__musepiReviewHost === true
	);
}

export function openReviewFromChat(path: string): void {
	window.dispatchEvent(
		new CustomEvent("musepi-open-review", {
			detail: { path },
		}),
	);
}

/** Subscribe to content delivered to `tabId` via {@link openContentFromChat}. */
export function subscribePanelContent(tabId: string, handler: (content: unknown) => void): () => void {
	const onEvent = (event: Event): void => {
		const detail = (event as CustomEvent<{ tabId?: string; content?: unknown }>).detail;
		if (detail?.tabId === tabId) handler(detail.content);
	};
	window.addEventListener("musepi-panel-content", onEvent);
	return () => window.removeEventListener("musepi-panel-content", onEvent);
}

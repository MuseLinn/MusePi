/**
 * The table cell region the reader dragged out, published for the host's
 * selection toolbar.
 *
 * A cell rectangle is not a DOM text selection: the cells are separate boxes,
 * a rectangle across rows is not one Range, and the block clears the native
 * selection so the reader sees one highlight instead of two. So the block owns
 * the gesture and publishes what it selected here, and the host that owns a
 * selection toolbar (the desktop transcript) renders its normal actions against
 * this payload — the same 引用到聊天 / 评论 / 复制 / 新建会话 / 添加到笔记 the
 * reader gets for selected prose. There is no second floating button.
 *
 * Both directions share one event: the block publishes a region (or `null`
 * when the selection is gone), and the toolbar publishes `null` for the
 * element it dismissed so the block clears its highlight.
 */

/** A selected cell rectangle, ready to quote. */
export interface TableRegionQuote {
	/** The region as Markdown; the header is supplied when the selection starts
	 *  below it, so a body-only selection is still a valid table. */
	markdown: string;
	/** The selected cells' bounding box in viewport coordinates. */
	rect: { left: number; top: number; right: number; bottom: number };
	/** The transcript entry that owns the table, when it sits in a message row. */
	messageId?: string;
}

export interface TableRegionEvent {
	/** The table block the selection belongs to; a host filters by containment
	 *  so two mounted transcripts (chat and file preview) do not both answer. */
	element: HTMLElement;
	/** The selection, or `null` once it is dismissed. */
	quote: TableRegionQuote | null;
}

export const TABLE_REGION_EVENT = "musepi-gui-table-region";

export function publishTableRegionEvent(element: HTMLElement, quote: TableRegionQuote | null): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<TableRegionEvent>(TABLE_REGION_EVENT, { detail: { element, quote } }));
}

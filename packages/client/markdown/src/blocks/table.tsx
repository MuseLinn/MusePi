/**
 * A markdown table as React nodes.
 *
 * Why a component and not rendered HTML: a message's HTML arrives as one
 * string, and React re-applies `dangerouslySetInnerHTML` on every update —
 * measured in Chromium, appending a paragraph reset a finished table's
 * horizontal scroll from 40 to 0. Owning `<table>/<thead>/<tr>/<th>/<td>` puts
 * those nodes under React's reconciler, so a stable `hash` keeps them across a
 * stream tick; only the per-cell inline markup goes through `innerHTML`, which
 * changes nothing about the box around it.
 *
 * Everything the toolbar does lives here too, as state instead of the DOM
 * attributes and `WeakMap`s the string version needed: widen, one format menu,
 * copy feedback, region selection and the expanded view.
 *
 * Region selection is a table gesture, not a text selection. A drag that leaves
 * the anchor cell is a cell rectangle: only the cells highlight, the native
 * selection is cleared so no blue text highlight appears beside it, and the
 * block publishes the rectangle through {@link publishTableRegionEvent} for the
 * host's selection toolbar to quote. A drag that stays inside one cell is the
 * reader selecting text, and is left to the browser.
 */

import { Check, Copy, Download, Ellipsis, FoldHorizontal, Maximize2, UnfoldHorizontal, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MarkdownBlockProps, MarkdownTableCellPayload, MarkdownTablePayload } from "../registry";
import { sanitizeMarkdownHtml } from "../sanitize";
import { publishTableRegionEvent } from "../table-region";

/** Closes whichever format menu is open. A menu belongs to one table block,
 *  so a second block cannot see it; a document-level hook is the only way the
 *  page keeps to one open menu (two open menus read as one menu with doubled
 *  entries, and leaving one open behind a click elsewhere is worse). */
const openMenus = new Set<() => void>();

function closeOtherMenus(keep: () => void): void {
	for (const close of openMenus) {
		if (close !== keep) close();
	}
}

/** Widened-table hashes, persisted so a remount renders at the stored width. */
const WIDE_TABLES_KEY = "musepi-gui-wide-tables";
const WIDE_TABLES_LIMIT = 200;

/** Explicit per-table view mode overrides (`"grid"` | `"cards"`). */
type TableViewMode = "grid" | "cards";
const VIEW_MODES_KEY = "musepi-gui-table-view-modes";
const VIEW_MODES_LIMIT = 200;

function loadTableViewModes(): Map<string, TableViewMode> {
	if (typeof window === "undefined") return new Map();
	try {
		const parsed: unknown = JSON.parse(window.localStorage.getItem(VIEW_MODES_KEY) ?? "[]");
		if (!Array.isArray(parsed)) return new Map();
		const map = new Map<string, TableViewMode>();
		for (const entry of parsed.slice(-VIEW_MODES_LIMIT)) {
			if (
				Array.isArray(entry) &&
				entry.length === 2 &&
				typeof entry[0] === "string" &&
				(entry[1] === "grid" || entry[1] === "cards")
			) {
				map.set(entry[0], entry[1]);
			}
		}
		return map;
	} catch {
		return new Map();
	}
}

function saveTableViewModes(modes: Map<string, TableViewMode>): void {
	if (typeof window === "undefined") return;
	const overflow = modes.size - VIEW_MODES_LIMIT;
	if (overflow > 0) {
		const iterator = modes.keys();
		for (let i = 0; i < overflow; i++) modes.delete(iterator.next().value as string);
	}
	try {
		if (modes.size === 0) window.localStorage.removeItem(VIEW_MODES_KEY);
		else window.localStorage.setItem(VIEW_MODES_KEY, JSON.stringify(Array.from(modes.entries())));
	} catch {
		// storage quota / private mode — best effort
	}
}

function defaultViewMode(hash: string, table: MarkdownTablePayload): TableViewMode {
	const saved = loadTableViewModes().get(hash);
	if (saved) return saved;
	if (
		typeof window !== "undefined" &&
		window.matchMedia?.("(max-width: 520px)").matches === true &&
		table.header.length >= 2 &&
		table.rows.length > 0
	) {
		return "cards";
	}
	return "grid";
}

function loadWideTables(): Set<string> {
	if (typeof window === "undefined") return new Set();
	try {
		const parsed: unknown = JSON.parse(window.localStorage.getItem(WIDE_TABLES_KEY) ?? "[]");
		if (!Array.isArray(parsed)) return new Set();
		return new Set(parsed.filter((entry): entry is string => typeof entry === "string").slice(-WIDE_TABLES_LIMIT));
	} catch {
		return new Set();
	}
}

function saveWideTables(hashes: Set<string>): void {
	if (typeof window === "undefined") return;
	const overflow = hashes.size - WIDE_TABLES_LIMIT;
	if (overflow > 0) {
		const iterator = hashes.values();
		for (let i = 0; i < overflow; i++) hashes.delete(iterator.next().value as string);
	}
	try {
		if (hashes.size === 0) window.localStorage.removeItem(WIDE_TABLES_KEY);
		else window.localStorage.setItem(WIDE_TABLES_KEY, JSON.stringify(Array.from(hashes)));
	} catch {
		// storage quota / private mode — best effort
	}
}

const escapeCsv = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

function toCsv(payload: MarkdownTablePayload): string {
	const rows = [payload.header, ...payload.rows];
	return rows.map(row => row.map(cell => escapeCsv(cell.text)).join(",")).join("\n");
}

function toTsv(payload: MarkdownTablePayload): string {
	const rows = [payload.header, ...payload.rows];
	return rows.map(row => row.map(cell => cell.text).join("\t")).join("\n");
}

function toMarkdown(payload: MarkdownTablePayload): string {
	const line = (row: readonly MarkdownTableCellPayload[]): string =>
		`| ${row.map(cell => cell.text.replace(/\|/g, "\\|")).join(" | ")} |`;
	const separator = `| ${payload.header.map(() => "---").join(" | ")} |`;
	return [line(payload.header), separator, ...payload.rows.map(line)].join("\n");
}

function serialize(payload: MarkdownTablePayload, format: "csv" | "tsv" | "markdown"): string {
	if (format === "tsv") return toTsv(payload);
	if (format === "markdown") return toMarkdown(payload);
	return toCsv(payload);
}

function downloadBlob(name: string, content: string | Blob, mime?: string): void {
	const blob =
		typeof content === "string" ? new Blob([content], { type: mime ?? "application/octet-stream" }) : content;
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

type Format = "csv" | "tsv" | "markdown";
type Point = { row: number; column: number };

const pointKey = (point: Point): string => `${point.row}:${point.column}`;

/** Every cell in the rectangle spanned by two corners. Rows and columns are
 *  clamped to the table's own extent, so a drag that leaves the table still
 *  ends somewhere sensible. */
function selectRange(from: Point, to: Point, rows: number, columns: number): Set<string> {
	const selected = new Set<string>();
	const rowFrom = Math.min(from.row, to.row);
	const rowTo = Math.max(from.row, to.row);
	const columnFrom = Math.min(from.column, to.column);
	const columnTo = Math.max(from.column, to.column);
	for (let row = rowFrom; row <= rowTo; row++) {
		for (let column = columnFrom; column <= columnTo; column++) {
			if (row >= 0 && row < rows && column >= 0 && column < columns) selected.add(pointKey({ row, column }));
		}
	}
	return selected;
}

/** The selected rectangle as Markdown, header supplied when the selection
 *  starts below it — a body-only selection would otherwise not be a table. */
function selectionMarkdown(payload: MarkdownTablePayload, selected: ReadonlySet<string>): string | null {
	if (selected.size === 0) return null;
	const rows: number[] = [];
	const columns: number[] = [];
	for (const key of selected) {
		const [row, column] = key.split(":").map(Number) as [number, number];
		if (!rows.includes(row)) rows.push(row);
		if (!columns.includes(column)) columns.push(column);
	}
	rows.sort((a, b) => a - b);
	columns.sort((a, b) => a - b);
	const cellAt = (row: number, column: number): MarkdownTableCellPayload | undefined =>
		row === 0 ? payload.header[column] : payload.rows[row - 1]?.[column];
	const body = rows.map(row => columns.map(column => cellAt(row, column)?.text ?? ""));
	const hasHeader = rows[0] === 0;
	const header = hasHeader ? (body.shift() ?? []) : columns.map(column => payload.header[column]?.text ?? "");
	return [
		`| ${header.map(value => value.replace(/\|/g, "\\|")).join(" | ")} |`,
		`| ${header.map(() => "---").join(" | ")} |`,
		...body.map(row => `| ${row.map(value => value.replace(/\|/g, "\\|")).join(" | ")} |`),
	].join("\n");
}

/** The rectangle's viewport box, read from the rendered cells so the host
 *  toolbar can sit over the selection. */
function rangeRect(
	table: HTMLTableElement,
	from: Point,
	to: Point,
): { left: number; top: number; right: number; bottom: number } | null {
	const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("thead > tr, tbody > tr"));
	const rowFrom = Math.min(from.row, to.row);
	const rowTo = Math.max(from.row, to.row);
	const columnFrom = Math.min(from.column, to.column);
	const columnTo = Math.max(from.column, to.column);
	let left = Number.POSITIVE_INFINITY;
	let top = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	let bottom = Number.NEGATIVE_INFINITY;
	for (let row = rowFrom; row <= rowTo; row++) {
		const cells = rows[row]?.children;
		if (!cells) continue;
		for (let column = columnFrom; column <= columnTo; column++) {
			const cell = cells[column];
			if (!(cell instanceof HTMLElement)) continue;
			const rect = cell.getBoundingClientRect();
			left = Math.min(left, rect.left);
			top = Math.min(top, rect.top);
			right = Math.max(right, rect.right);
			bottom = Math.max(bottom, rect.bottom);
		}
	}
	if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
	return { left, top, right, bottom };
}

/** A block without a payload has nothing to draw (a stale session's table).
 *  React requires the same hooks on every render, so the guard lives outside
 *  the component that owns them. */
export function MarkdownTableBlock(props: MarkdownBlockProps): ReactNode {
	if (!props.table) return null;
	return <TableBlock {...props} table={props.table} />;
}

function TableBlock({
	table,
	hash,
	labels,
	fly,
	motionDisabled,
}: MarkdownBlockProps & { table: MarkdownTablePayload }): ReactNode {
	const [wide, setWide] = useState(() => loadWideTables().has(hash));
	const [viewMode, setViewMode] = useState<TableViewMode>(() => defaultViewMode(hash, table));
	const [menu, setMenu] = useState<null | "formats">(null);
	const [copied, setCopied] = useState(false);
	const [selection, setSelection] = useState<{ anchor: Point; active: Point } | null>(null);
	const [dragging, setDragging] = useState(false);
	/** A rectangle is being painted: `user-select: none` while it is, but not
	 *  before the drag leaves the anchor cell — a drag inside one cell is the
	 *  reader selecting text. */
	const [selecting, setSelecting] = useState(false);
	const [dialog, setDialog] = useState(false);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const tableRef = useRef<HTMLTableElement | null>(null);
	const menuButtonRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const copyTimer = useRef<number | null>(null);
	/** The element last published to the host toolbar, so clearing publishes
	 *  `null` once instead of on every unrelated re-render. */
	const publishedRef = useRef<HTMLElement | null>(null);
	const drag = useRef<null | {
		anchor: Point;
		active: Point;
		kind: "cell" | "column";
		pointerId: number | undefined;
		startX: number;
		startY: number;
		/** A drag that never left the anchor cell is text selection. */
		text: boolean;
		/** A drag that left the anchor cell is a cell rectangle. */
		moved: boolean;
	}>(null);
	const menuId = useId();

	const rowCount = table.rows.length + 1;
	const columnCount = table.header.length;
	const sanitizedHeader = useMemo(() => table.header.map(h => sanitizeMarkdownHtml(h.html)), [table]);
	const sanitizedRows = useMemo(() => table.rows.map(row => row.map(c => sanitizeMarkdownHtml(c.html))), [table]);
	const canSwitchView = table.rows.length > 0 && table.header.length >= 2;
	const effectiveViewMode: TableViewMode = canSwitchView ? viewMode : "grid";

	const switchViewMode = useCallback(
		(next: TableViewMode) => {
			setViewMode(next);
			const modes = loadTableViewModes();
			modes.delete(hash);
			modes.set(hash, next);
			saveTableViewModes(modes);
			if (next === "cards") {
				setSelection(null);
				setDragging(false);
				setSelecting(false);
				const published = publishedRef.current;
				publishedRef.current = null;
				if (published) publishTableRegionEvent(published, null);
			}
		},
		[hash],
	);

	const selected = useMemo(
		() => (selection ? selectRange(selection.anchor, selection.active, rowCount, columnCount) : null),
		[selection, rowCount, columnCount],
	);

	// Toggling width is a state change on a component React already owns, so the
	// class is applied directly — no observer re-applying it after a rebuild,
	// which is what the string version needed.
	useLayoutEffect(() => {
		const widened = loadWideTables();
		if (wide) widened.add(hash);
		else widened.delete(hash);
		saveWideTables(widened);
	}, [wide, hash]);

	useEffect(
		() => () => {
			if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		},
		[],
	);

	// Unmounting (a virtualized transcript row, a session switch) must not leave
	// the host toolbar quoting a table that is gone.
	useEffect(
		() => () => {
			const published = publishedRef.current;
			publishedRef.current = null;
			if (published) publishTableRegionEvent(published, null);
		},
		[],
	);

	const announce = useCallback((now: boolean) => {
		setCopied(now);
		if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		if (now) copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
	}, []);

	const copy = useCallback(
		(format: Format) => {
			const text = serialize(table, format);
			void navigator.clipboard.writeText(text).then(() => announce(true));
			setMenu(null);
		},
		[table, announce],
	);

	const download = useCallback(
		(format: "csv" | "markdown") => {
			// CSV opens in Excel, which reads a UTF-8 file as the local codepage
			// without a BOM — every CJK cell then arrives as mojibake.
			const markdown = format === "markdown";
			downloadBlob(
				markdown ? "table.md" : "table.csv",
				markdown ? toMarkdown(table) : `\uFEFF${toCsv(table)}`,
				markdown ? "text/markdown" : "text/csv",
			);
			setMenu(null);
		},
		[table],
	);

	// One dismisser for the menu: a click anywhere else, a scroll, or Escape.
	useEffect(() => {
		if (menu === null) return;
		const self = (): void => setMenu(null);
		closeOtherMenus(self);
		openMenus.add(self);
		const close = (event?: Event): void => {
			if (event?.type === "pointerdown") {
				const target = event.target as Node | null;
				if (target && (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target))) return;
			}
			setMenu(null);
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") setMenu(null);
		};
		document.addEventListener("pointerdown", close, true);
		document.addEventListener("keydown", onKey);
		document.addEventListener("scroll", close, true);
		return () => {
			openMenus.delete(self);
			document.removeEventListener("pointerdown", close, true);
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("scroll", close, true);
		};
	}, [menu]);

	const pointOf = (cell: Element | null): Point | null => {
		if (!(cell instanceof HTMLTableCellElement)) return null;
		const row = Number(cell.dataset.row);
		const column = Number(cell.dataset.column);
		return Number.isInteger(row) && Number.isInteger(column) ? { row, column } : null;
	};

	/** Commit the rectangle to React state and publish it to the host toolbar. */
	const commitRegion = useCallback(
		(anchor: Point, active: Point): void => {
			const root = rootRef.current;
			const tableEl = tableRef.current;
			const next = selectRange(anchor, active, rowCount, columnCount);
			if (!root || !tableEl || next.size === 0) return;
			setSelection({ anchor, active });
			const markdown = selectionMarkdown(table, next);
			const rect = rangeRect(tableEl, anchor, active);
			if (!markdown || !rect) return;
			const messageId = root.closest<HTMLElement>("[data-entry-id]")?.dataset.entryId;
			publishTableRegionEvent(root, { markdown, rect, ...(messageId ? { messageId } : {}) });
			publishedRef.current = root;
		},
		[table, rowCount, columnCount],
	);

	const onPointerDown = (event: React.PointerEvent<HTMLTableElement>): void => {
		if (event.button !== 0) return;
		const target = event.target as Element | null;
		if (target?.closest("button, a, input, select, textarea")) return;
		const point = pointOf(target?.closest("th, td") ?? null);
		if (!point) return;
		if (!event.shiftKey) setSelection(null);
		drag.current = {
			anchor: event.shiftKey && selection ? selection.anchor : point,
			active: point,
			// A header cell takes its whole column; a body cell starts a rectangle.
			kind: point.row === 0 && !event.shiftKey ? "column" : "cell",
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			text: false,
			moved: false,
		};
		// Moving the listeners to the document keeps the gesture alive when the
		// pointer leaves the table (the rectangle then clamps to its edge).
		setDragging(true);
		if (event.shiftKey) event.preventDefault();
	};

	// The drag listeners live on the document, not on the table: a rectangle
	// clamped at the table's edge must keep tracking a pointer that has left it.
	useLayoutEffect(() => {
		if (!dragging) return;
		const root = rootRef.current;
		if (!root) return;
		const cellAt = (event: PointerEvent): Point | null => {
			// The event target is the cell under the pointer in the browser; the
			// hit test is the fallback for a pointer that left the table.
			const direct = pointOf((event.target as Element | null)?.closest?.("th, td") ?? null);
			if (direct) return direct;
			const under = document.elementFromPoint?.(event.clientX, event.clientY);
			return pointOf(under?.closest?.("th, td") ?? null);
		};
		const onMove = (event: PointerEvent): void => {
			const current = drag.current;
			if (!current || (current.pointerId !== undefined && event.pointerId !== current.pointerId)) return;
			if (!current.moved) {
				if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) return;
				const point = cellAt(event);
				// No cell under the pointer, or the pointer never left the anchor
				// cell: this is the reader selecting text inside one cell.
				if (!point || (point.row === current.anchor.row && point.column === current.anchor.column)) {
					current.text = true;
					return;
				}
				current.moved = true;
				current.active = current.kind === "column" ? { row: rowCount - 1, column: point.column } : point;
				event.preventDefault();
				setSelecting(true);
				// Clear whatever the browser already started painting: a cell
				// rectangle shows one highlight, never the text one beside it.
				window.getSelection?.()?.removeAllRanges();
				setSelection({ anchor: current.anchor, active: current.active });
				return;
			}
			const point = cellAt(event);
			if (!point) return;
			current.active = current.kind === "column" ? { row: rowCount - 1, column: point.column } : point;
			window.getSelection?.()?.removeAllRanges();
			setSelection({ anchor: current.anchor, active: current.active });
		};
		const onUp = (event: PointerEvent): void => {
			const current = drag.current;
			if (!current || (current.pointerId !== undefined && event.pointerId !== current.pointerId)) return;
			drag.current = null;
			setDragging(false);
			setSelecting(false);
			window.getSelection?.()?.removeAllRanges();
			if (!current.moved) {
				// A text drag inside the anchor cell leaves the browser's selection
				// alone; a clean header click selects its column.
				if (current.text) return;
				if (current.kind === "column" || event.shiftKey) {
					const active =
						current.kind === "column" ? { row: rowCount - 1, column: current.anchor.column } : current.anchor;
					commitRegion(current.anchor, active);
				}
				return;
			}
			const point = cellAt(event);
			const active =
				current.kind === "column"
					? { row: rowCount - 1, column: point?.column ?? current.active.column }
					: (point ?? current.active);
			commitRegion(current.anchor, active);
		};
		const onCancel = (): void => {
			drag.current = null;
			setDragging(false);
			setSelecting(false);
		};
		document.addEventListener("pointermove", onMove);
		document.addEventListener("pointerup", onUp);
		document.addEventListener("pointercancel", onCancel);
		return () => {
			document.removeEventListener("pointermove", onMove);
			document.removeEventListener("pointerup", onUp);
			document.removeEventListener("pointercancel", onCancel);
		};
	}, [dragging, rowCount, columnCount, commitRegion]);

	// The host toolbar dismissed the region it was showing: drop the highlight so
	// the table does not sit there with cells tinted and no action to take.
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const onRegion = (event: Event): void => {
			const detail = (event as CustomEvent<{ element?: HTMLElement; quote?: unknown }>).detail;
			if (!detail || detail.element !== root || detail.quote !== null) return;
			publishedRef.current = null;
			setSelection(null);
		};
		window.addEventListener("musepi-gui-table-region", onRegion);
		return () => window.removeEventListener("musepi-gui-table-region", onRegion);
	}, []);

	// A selection cleared some other way (Escape, a click outside the table)
	// must also close the host toolbar.
	useEffect(() => {
		const published = publishedRef.current;
		if (selection !== null || !published) return;
		publishedRef.current = null;
		publishTableRegionEvent(published, null);
	}, [selection]);

	const onTableKeyDown = (event: React.KeyboardEvent): void => {
		if (event.key === "Escape" && selection) setSelection(null);
	};

	const cell = (_payload: MarkdownTableCellPayload, row: number, column: number, header: boolean): ReactNode => {
		const isSelected = selected?.has(pointKey({ row, column })) === true;
		const Tag = header ? "th" : "td";
		const html = header ? (sanitizedHeader[column] ?? "") : (sanitizedRows[row - 1]?.[column] ?? "");
		return (
			<Tag
				key={`${row}:${column}`}
				data-row={row}
				data-column={column}
				data-selected={isSelected ? "true" : undefined}
				aria-selected={isSelected ? "true" : undefined}
				className={isSelected ? "tr-table-cell--selected" : undefined}
				align={table.align[column] ?? undefined}
			>
				{/* Only the cell's inline markup goes through innerHTML; the cell
				 * itself is a React node, so selection classes and the scroll box
				 * around it survive a stream tick. The markup goes on the cell
				 * directly — an extra wrapper turns into its own layout box, which
				 * collapses the column to the wrapper's width. */}
				<span style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: html }} />
			</Tag>
		);
	};

	const expand = (): void => {
		setDialog(true);
	};

	return (
		<div
			ref={rootRef}
			className={`tr-table${wide && effectiveViewMode === "grid" ? " tr-table--wide" : ""}${effectiveViewMode === "cards" ? " tr-table--cards" : ""}${selecting ? " tr-table--selecting" : ""}`}
			data-table-hash={hash}
			data-view-mode={effectiveViewMode}
		>
			<div className="tr-table-head">
				{canSwitchView ? (
					<div className="tr-table-view-switch" role="tablist" aria-label={labels.viewMode ?? "Table view"}>
						<button
							type="button"
							role="tab"
							className="tr-table-view-tab"
							aria-selected={effectiveViewMode === "cards"}
							onClick={() => switchViewMode("cards")}
						>
							{labels.viewCards ?? "Cards"}
						</button>
						<button
							type="button"
							role="tab"
							className="tr-table-view-tab"
							aria-selected={effectiveViewMode === "grid"}
							onClick={() => switchViewMode("grid")}
						>
							{labels.viewGrid ?? "Grid"}
						</button>
					</div>
				) : (
					<span />
				)}
				<div className="tr-table-meta">
					{table.rows.length > 0 && (
						<span className="tr-table-count">
							{labels.formatRows ? labels.formatRows(table.rows.length) : `${table.rows.length} rows`}
						</span>
					)}
					<div className="tr-table-bar">
						{effectiveViewMode === "grid" && (
							<button
								type="button"
								className="tr-code-btn tr-table-btn"
								aria-pressed={wide}
								aria-label={wide ? labels.resetWidth : labels.widen}
								title={wide ? labels.resetWidth : labels.widen}
								onClick={() => setWide(value => !value)}
							>
								<MorphIcon icon={wide ? FoldHorizontal : UnfoldHorizontal} size={14} spring="snappy" />
							</button>
						)}
						<button
							type="button"
							className="tr-code-btn tr-table-btn"
							aria-label={labels.copy}
							title={copied ? labels.copied : labels.copy}
							onClick={() => copy("markdown")}
						>
							<MorphIcon icon={copied ? Check : Copy} size={14} spring="snappy" />
						</button>
						<button
							type="button"
							className="tr-code-btn tr-table-btn"
							aria-label={labels.download}
							title={labels.download}
							onClick={() => download("csv")}
						>
							<MorphIcon icon={Download} size={14} strokeWidth={1.8} spring="snappy" />
						</button>
						<span className="tr-table-split">
							<button
								ref={menuButtonRef}
								type="button"
								className="tr-code-btn tr-table-btn tr-table-caret"
								aria-haspopup="menu"
								aria-expanded={menu !== null}
								aria-controls={menu !== null ? menuId : undefined}
								aria-label={labels.moreFormats}
								title={labels.moreFormats}
								onClick={() => setMenu(value => (value === null ? "formats" : null))}
							>
								<MorphIcon icon={Ellipsis} size={14} strokeWidth={1.8} spring="snappy" />
							</button>
							{menu !== null && (
								<span ref={menuRef} id={menuId} className="tr-table-menu" role="menu">
									<span className="tr-table-menu-label" role="presentation">
										{labels.copy}
									</span>
									<MenuItem onSelect={() => copy("csv")}>CSV</MenuItem>
									<MenuItem onSelect={() => copy("tsv")}>TSV</MenuItem>
									<MenuItem onSelect={() => copy("markdown")}>Markdown</MenuItem>
									<span className="tr-table-menu-sep" role="separator" />
									<span className="tr-table-menu-label" role="presentation">
										{labels.download}
									</span>
									<MenuItem onSelect={() => download("csv")}>CSV</MenuItem>
									<MenuItem onSelect={() => download("markdown")}>Markdown</MenuItem>
								</span>
							)}
						</span>
						<button
							type="button"
							className="tr-code-btn tr-table-btn"
							aria-label={labels.expand}
							title={labels.expand}
							onClick={expand}
						>
							<MorphIcon icon={Maximize2} size={14} strokeWidth={1.8} spring="snappy" />
						</button>
					</div>
				</div>
			</div>
			{effectiveViewMode === "cards" ? (
				<div className="tr-table-cards" role="list">
					{table.rows.map((row, rowIndex) => (
						<article key={rowIndex} className="tr-table-card" role="listitem">
							{table.header.map((_headerCell, column) => (
								<div key={column} className="tr-table-card-row">
									<span
										className="tr-table-card-key"
										dangerouslySetInnerHTML={{ __html: sanitizedHeader[column] ?? "" }}
									/>
									<span
										className="tr-table-card-val"
										dangerouslySetInnerHTML={{ __html: sanitizedRows[rowIndex]?.[column] ?? "" }}
									/>
								</div>
							))}
						</article>
					))}
				</div>
			) : (
				<div className="tr-table-scroll">
					<table ref={tableRef} onPointerDown={onPointerDown} onKeyDown={onTableKeyDown}>
						<thead>
							<tr>{table.header.map((payload, column) => cell(payload, 0, column, true))}</tr>
						</thead>
						<tbody>
							{table.rows.map((row, index) => (
								<tr key={index}>{row.map((payload, column) => cell(payload, index + 1, column, false))}</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{/* Announced on copy: a renamed focused button is announced unevenly
			 *  across screen readers, a status region is the reliable channel. */}
			<span className="tr-table-status" role="status" aria-live="polite">
				{copied ? labels.copied : ""}
			</span>
			{dialog &&
				createPortal(
					<ExpandDialog
						payload={table}
						labels={labels}
						hash={hash}
						origin={() =>
							tableRef.current?.getBoundingClientRect() ?? rootRef.current?.getBoundingClientRect() ?? null
						}
						fly={fly}
						motionDisabled={motionDisabled}
						onClose={() => setDialog(false)}
					/>,
					document.body,
				)}
		</div>
	);
}

function MenuItem({ children, onSelect }: { children: ReactNode; onSelect(): void }): ReactNode {
	return (
		<button type="button" role="menuitem" onClick={onSelect}>
			{children}
		</button>
	);
}

/**
 * Expanded view: a native `<dialog>` with `showModal()`, which supplies the
 * focus trap, Escape, the inert background and focus restoration. The table is
 * rendered again from the same payload, so the wide view needs no clone of the
 * live DOM, and it flies out of the source table and back.
 */
function ExpandDialog({
	payload,
	labels,
	hash,
	origin,
	fly,
	motionDisabled,
	onClose,
}: {
	payload: MarkdownTablePayload;
	labels: MarkdownBlockProps["labels"];
	hash: string;
	origin(): DOMRect | null;
	fly?: MarkdownBlockProps["fly"];
	motionDisabled?(): boolean;
	onClose(): void;
}): ReactNode {
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const [closing, setClosing] = useState(false);
	const titleId = useId();
	// The flight runs once, from the source table to the panel's final box.
	// The host passes `origin` as an inline callback, so a re-render of the
	// table block (a stream tick while the panel is open) produces a new
	// identity; routing the latest values through a ref keeps the effect
	// running on mount only. Otherwise the second call hit `showModal()` on an
	// already-open dialog (throws) and restarted the animation mid-flight.
	const latest = useRef({ origin, fly, motionDisabled });
	latest.current = { origin, fly, motionDisabled };

	useLayoutEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		// Measured before the panel is shown: the source table still holds its
		// place on screen.
		const from = latest.current.origin();
		if (!dialog.open) dialog.showModal();
		const { fly, motionDisabled } = latest.current;
		if (!from || !fly || (motionDisabled?.() ?? false)) return;
		// One frame later: `showModal()` moved the element to the top layer in
		// this commit, and its final rect only means something once the browser
		// has laid it out at the centred size. Flying from the stale (unlaid)
		// rect is why the transition read as a jump instead of a shared-element
		// flight.
		const frame = requestAnimationFrame(() => {
			if (dialog.open) fly(dialog, from, dialog.getBoundingClientRect());
		});
		return () => cancelAnimationFrame(frame);
	}, []);

	const requestClose = useCallback(() => {
		if (closing) return;
		const dialog = dialogRef.current;
		const from = origin();
		const flight =
			dialog && from && fly && !(motionDisabled?.() ?? false)
				? fly(dialog, from, dialog.getBoundingClientRect(), { reverse: true, fill: "forwards" })
				: null;
		if (!flight) {
			onClose();
			return;
		}
		setClosing(true);
		flight.onfinish = onClose;
	}, [closing, fly, motionDisabled, onClose, origin]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		const onCancel = (event: Event): void => {
			event.preventDefault();
			requestClose();
		};
		dialog.addEventListener("cancel", onCancel);
		return () => dialog.removeEventListener("cancel", onCancel);
	}, [requestClose]);

	const sanitizedHeader = useMemo(() => payload.header.map(c => sanitizeMarkdownHtml(c.html)), [payload]);
	const sanitizedRows = useMemo(() => payload.rows.map(row => row.map(c => sanitizeMarkdownHtml(c.html))), [payload]);

	return (
		<dialog
			ref={dialogRef}
			className="tr-table-expand"
			aria-labelledby={titleId}
			onClick={event => {
				if (event.target === event.currentTarget) requestClose();
			}}
		>
			<div className="tr-table-expand-head">
				<span id={titleId}>{labels.expand}</span>
				<button
					type="button"
					className="tr-code-btn"
					aria-label={labels.close}
					title={labels.close}
					onClick={requestClose}
				>
					<MorphIcon icon={X} size={14} strokeWidth={1.8} spring="snappy" />
				</button>
			</div>
			{/* `.tr-md` is the scope the table's frame, dividers and header fill
			 *  hang off; without it the table renders as an unstyled browser table. */}
			<div className="tr-md tr-table-expand-body" data-table-hash={hash}>
				<table>
					<thead>
						<tr>
							{payload.header.map((_cell, column) => (
								<th
									key={column}
									align={payload.align[column] ?? undefined}
									dangerouslySetInnerHTML={{ __html: sanitizedHeader[column] ?? "" }}
								/>
							))}
						</tr>
					</thead>
					<tbody>
						{payload.rows.map((row, index) => (
							<tr key={index}>
								{row.map((_cell, column) => (
									<td
										key={column}
										align={payload.align[column] ?? undefined}
										dangerouslySetInnerHTML={{ __html: sanitizedRows[index]?.[column] ?? "" }}
									/>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</dialog>
	);
}

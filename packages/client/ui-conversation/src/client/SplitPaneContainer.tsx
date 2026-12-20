import {
	clampSplitRatio,
	countLeafPanes,
	type SplitDirection,
	type SplitLeafNode,
	type SplitNode,
} from "@musepi/client-core/src/lib/split-tree";
import { Icon } from "@musepi/client-ui-primitives";
import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";

export interface SplitPaneRenderCtx {
	readonly focused: boolean;
	readonly isOnly: boolean;
	onFocus(): void;
	onSplitRight(): void;
	onSplitDown(): void;
	onClose(): void;
}

export interface SplitPaneContainerProps {
	readonly root: SplitNode;
	readonly focusedPaneId: string | null;
	readonly onFocusPane: (paneId: string) => void;
	readonly onResizeSplit: (splitId: string, ratio: number) => void;
	readonly onSplitPane: (paneId: string, direction: SplitDirection) => void;
	readonly onClosePane: (paneId: string) => void;
	readonly renderPane: (leaf: SplitLeafNode, ctx: SplitPaneRenderCtx) => ReactNode;
}

interface ActiveDrag {
	readonly splitId: string;
	readonly direction: SplitDirection;
	readonly pointerId: number;
	readonly startClient: number;
	readonly containerSize: number;
	readonly startRatio: number;
	readonly startLinePos: number;
	readonly crossPos: number;
	readonly crossSize: number;
}

/**
 * Recursive split-pane layout renderer with GPU-composited drag guide line.
 *
 * Dragging a splitter translates a fixed 2px hairline via `transform` without
 * mutating flex ratios per frame, committing the clamped ratio once on
 * `pointerup` so heavy conversation transcripts never thrash layout mid-drag.
 */
export function SplitPaneContainer({
	root,
	focusedPaneId,
	onFocusPane,
	onResizeSplit,
	onSplitPane,
	onClosePane,
	renderPane,
}: SplitPaneContainerProps): ReactNode {
	const isOnly = countLeafPanes(root) <= 1;
	const dragRef = useRef<ActiveDrag | null>(null);
	const ghostRef = useRef<HTMLDivElement | null>(null);
	const moveFrameRef = useRef(0);
	const pendingClientRef = useRef<number | null>(null);
	const [draggingDir, setDraggingDir] = useState<SplitDirection | null>(null);

	const clearDragState = useCallback(() => {
		if (moveFrameRef.current) {
			cancelAnimationFrame(moveFrameRef.current);
			moveFrameRef.current = 0;
		}
		pendingClientRef.current = null;
		dragRef.current = null;
		setDraggingDir(null);
		if (ghostRef.current) {
			ghostRef.current.style.transform = "";
		}
		document.body.classList.remove("gui-resizing");
	}, []);

	useEffect(() => {
		const onBlur = (): void => {
			if (dragRef.current) clearDragState();
		};
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("blur", onBlur);
			clearDragState();
		};
	}, [clearDragState]);

	const beginDrag = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>, splitId: string, direction: SplitDirection, ratio: number) => {
			if (e.button !== 0) return;
			const parent = e.currentTarget.parentElement;
			if (!parent) return;
			const rect = parent.getBoundingClientRect();
			const containerSize = direction === "row" ? rect.width : rect.height;
			if (containerSize <= 0) return;
			e.preventDefault();
			e.currentTarget.setPointerCapture?.(e.pointerId);
			const startLinePos = (direction === "row" ? rect.left : rect.top) + containerSize * ratio;
			dragRef.current = {
				splitId,
				direction,
				pointerId: e.pointerId,
				startClient: direction === "row" ? e.clientX : e.clientY,
				containerSize,
				startRatio: ratio,
				startLinePos,
				crossPos: direction === "row" ? rect.top : rect.left,
				crossSize: direction === "row" ? rect.height : rect.width,
			};
			document.body.classList.add("gui-resizing");
			setDraggingDir(direction);
		},
		[],
	);

	const onDragMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || e.pointerId !== drag.pointerId) return;
		pendingClientRef.current = drag.direction === "row" ? e.clientX : e.clientY;
		if (moveFrameRef.current) return;
		moveFrameRef.current = requestAnimationFrame(() => {
			moveFrameRef.current = 0;
			const currentDrag = dragRef.current;
			const ghost = ghostRef.current;
			const cur = pendingClientRef.current;
			if (!currentDrag || !ghost || cur === null) return;
			const nextRatio = clampSplitRatio(
				currentDrag.startRatio + (cur - currentDrag.startClient) / currentDrag.containerSize,
			);
			const delta = (nextRatio - currentDrag.startRatio) * currentDrag.containerSize;
			ghost.style.transform =
				currentDrag.direction === "row" ? `translate3d(${delta}px, 0, 0)` : `translate3d(0, ${delta}px, 0)`;
		});
	}, []);

	const finishDrag = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
			const drag = dragRef.current;
			if (!drag || e.pointerId !== drag.pointerId) return;
			if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
				e.currentTarget.releasePointerCapture(e.pointerId);
			}
			clearDragState();
			if (!commit) return;
			const cur = drag.direction === "row" ? e.clientX : e.clientY;
			const nextRatio = clampSplitRatio(drag.startRatio + (cur - drag.startClient) / drag.containerSize);
			if (nextRatio !== drag.startRatio) {
				onResizeSplit(drag.splitId, nextRatio);
			}
		},
		[clearDragState, onResizeSplit],
	);

	const renderNode = (node: SplitNode): ReactNode => {
		if (node.kind === "leaf") {
			const focused = !isOnly && node.id === focusedPaneId;
			return (
				<div
					key={node.id}
					className={`gui-split-leaf flex min-h-0 min-w-0 flex-1 flex-col${focused ? " gui-split-leaf--focused" : ""}`}
					onPointerDown={() => {
						if (!isOnly && node.id !== focusedPaneId) onFocusPane(node.id);
					}}
				>
					{renderPane(node, {
						focused,
						isOnly,
						onFocus: () => onFocusPane(node.id),
						onSplitRight: () => onSplitPane(node.id, "row"),
						onSplitDown: () => onSplitPane(node.id, "col"),
						onClose: () => onClosePane(node.id),
					})}
				</div>
			);
		}
		const isRow = node.direction === "row";
		const firstPct = `${(clampSplitRatio(node.ratio) * 100).toFixed(3)}%`;
		const secondPct = `${((1 - clampSplitRatio(node.ratio)) * 100).toFixed(3)}%`;
		return (
			<div
				key={node.id}
				className={`gui-split-branch flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}
			>
				<div className="flex min-h-0 min-w-0" style={{ flexBasis: firstPct, flexGrow: 0, flexShrink: 0 }}>
					{renderNode(node.first)}
				</div>
				<div
					role="separator"
					aria-orientation={isRow ? "vertical" : "horizontal"}
					tabIndex={-1}
					className={
						isRow
							? "gui-split-handle group relative w-1.5 shrink-0 cursor-col-resize select-none"
							: "gui-split-handle group relative h-1.5 shrink-0 cursor-row-resize select-none"
					}
					onPointerDown={e => beginDrag(e, node.id, node.direction, node.ratio)}
					onPointerMove={onDragMove}
					onPointerUp={e => finishDrag(e, true)}
					onPointerCancel={e => finishDrag(e, false)}
				>
					<span
						aria-hidden="true"
						className={
							isRow
								? "pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--border-subtle)] transition-colors group-hover:bg-[var(--color-accent)]"
								: "pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[var(--border-subtle)] transition-colors group-hover:bg-[var(--color-accent)]"
						}
					/>
				</div>
				<div className="flex min-h-0 min-w-0" style={{ flexBasis: secondPct, flexGrow: 1, flexShrink: 1 }}>
					{renderNode(node.second)}
				</div>
			</div>
		);
	};

	const activeDrag = dragRef.current;

	return (
		<>
			<div className="flex h-full min-h-0 min-w-0 flex-1">{renderNode(root)}</div>
			{draggingDir !== null &&
				activeDrag &&
				typeof document !== "undefined" &&
				createPortal(
					<>
						<div
							className="fixed inset-0 z-[9999]"
							style={{ cursor: draggingDir === "row" ? "col-resize" : "row-resize" }}
							onPointerMove={onDragMove}
							onPointerUp={e => finishDrag(e, true)}
							onPointerCancel={e => finishDrag(e, false)}
						/>
						<div
							ref={ghostRef}
							data-split-resize-ghost=""
							data-active=""
							className={draggingDir === "row" ? "gui-resize-guide" : "gui-resize-guide gui-resize-guide--row"}
							style={
								draggingDir === "row"
									? {
											top: activeDrag.crossPos,
											left: activeDrag.startLinePos - 1,
											height: activeDrag.crossSize,
											transform: "translate3d(0, 0, 0)",
										}
									: {
											left: activeDrag.crossPos,
											top: activeDrag.startLinePos - 1,
											width: activeDrag.crossSize,
											transform: "translate3d(0, 0, 0)",
										}
							}
						/>
					</>,
					document.body,
				)}
		</>
	);
}

/** Compact per-pane header bar shown when 2+ split panes are open. */
export function SplitPaneHeader({
	title,
	focused,
	onSplitRight,
	onSplitDown,
	onClose,
}: {
	readonly title: string;
	readonly focused: boolean;
	readonly onSplitRight: () => void;
	readonly onSplitDown: () => void;
	readonly onClose: () => void;
}): ReactNode {
	return (
		<div
			className={`flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 text-xs ${
				focused ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
			}`}
		>
			<span className="truncate font-medium">{title}</span>
			<div className="flex shrink-0 items-center gap-0.5">
				<button
					type="button"
					className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
					title="向右分栏"
					aria-label="向右分栏"
					onClick={e => {
						e.stopPropagation();
						onSplitRight();
					}}
				>
					<Icon name="layout-right" className="h-3.5 w-3.5" />
				</button>
				<button
					type="button"
					className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
					title="向下分栏"
					aria-label="向下分栏"
					onClick={e => {
						e.stopPropagation();
						onSplitDown();
					}}
				>
					<Icon name="layout-right" className="h-3.5 w-3.5 rotate-90" />
				</button>
				<button
					type="button"
					className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
					title="关闭分栏"
					aria-label="关闭分栏"
					onClick={e => {
						e.stopPropagation();
						onClose();
					}}
				>
					<Icon name="close" className="h-3.5 w-3.5" />
				</button>
			</div>
		</div>
	);
}

import { t } from "@musepi/client-core";
import { type SplitDropCenterMode, SplitDropOverlay } from "@musepi/client-core/src/components/shell/SplitDropOverlay";
import {
	clampSplitRatio,
	countLeafPanes,
	DEFAULT_SPLIT_RATIO,
	findSiblingPaneId,
	type SplitDirection,
	type SplitDropZone,
	type SplitEdge,
	type SplitLeafNode,
	type SplitNode,
} from "@musepi/client-core/src/lib/split-tree";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";
import { ArrowLeftRight, Columns2, Rows2, X } from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

export interface SplitPaneRenderCtx {
	readonly focused: boolean;
	readonly isOnly: boolean;
	readonly canSwap: boolean;
	readonly dropZone: SplitDropZone | null;
	onFocus(): void;
	onSplitRight(): void;
	onSplitDown(): void;
	onSplitLeft(): void;
	onSplitUp(): void;
	onSwap(): void;
	onClose(): void;
}

export interface SplitActiveDropTarget {
	readonly paneId: string;
	readonly zone: SplitDropZone;
	readonly centerMode?: SplitDropCenterMode;
	readonly label?: string;
	readonly sessionId?: string | null;
}

export interface SplitPaneContainerProps {
	readonly root: SplitNode;
	readonly focusedPaneId: string | null;
	readonly onFocusPane: (paneId: string) => void;
	readonly onResizeSplit: (splitId: string, ratio: number) => void;
	readonly onResetSplit?: (splitId: string) => void;
	readonly onSplitPane: (paneId: string, direction: SplitDirection | SplitEdge) => void;
	readonly onSwapPanes?: (paneIdA: string, paneIdB: string) => void;
	readonly onClosePane: (paneId: string) => void;
	readonly activeDropTarget?: SplitActiveDropTarget | null;
	readonly renderPane: (leaf: SplitLeafNode, ctx: SplitPaneRenderCtx) => ReactNode;
}

interface ActiveDrag {
	readonly splitId: string;
	readonly direction: SplitDirection;
	readonly pointerId: number;
	readonly startClient: number;
	readonly containerSize: number;
	readonly startRatio: number;
	readonly firstSlot: HTMLElement | null;
	readonly secondSlot: HTMLElement | null;
	lastRatio: number;
}

/**
 * Recursive 4-way split-pane layout renderer with zero-lag pointer-captured
 * dividers, double-click 50/50 reset, and per-leaf Drag-to-Split overlays.
 *
 * During a divider drag, the two sibling flex slots update `flexBasis`
 * directly on the DOM nodes without triggering React re-renders per frame;
 * the final clamped ratio commits once on `pointerup`.
 */
export function SplitPaneContainer({
	root,
	focusedPaneId,
	onFocusPane,
	onResizeSplit,
	onResetSplit,
	onSplitPane,
	onSwapPanes,
	onClosePane,
	activeDropTarget,
	renderPane,
}: SplitPaneContainerProps): ReactNode {
	const isOnly = countLeafPanes(root) <= 1;
	const dragRef = useRef<ActiveDrag | null>(null);
	const [draggingSplitId, setDraggingSplitId] = useState<string | null>(null);

	const applySlotBasis = useCallback((first: HTMLElement | null, second: HTMLElement | null, ratio: number): void => {
		const clamped = clampSplitRatio(ratio);
		if (first) first.style.flexBasis = `${(clamped * 100).toFixed(3)}%`;
		if (second) second.style.flexBasis = `${((1 - clamped) * 100).toFixed(3)}%`;
	}, []);

	const clearDragState = useCallback(
		(restoreOriginal: boolean): void => {
			const drag = dragRef.current;
			if (drag && restoreOriginal) {
				applySlotBasis(drag.firstSlot, drag.secondSlot, drag.startRatio);
			}
			dragRef.current = null;
			setDraggingSplitId(null);
			if (typeof document !== "undefined") {
				document.body.classList.remove("gui-resizing");
			}
		},
		[applySlotBasis],
	);

	useEffect(() => {
		const onBlur = (): void => {
			if (dragRef.current) clearDragState(true);
		};
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("blur", onBlur);
			clearDragState(false);
		};
	}, [clearDragState]);

	const beginDrag = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>, splitId: string, direction: SplitDirection, ratio: number) => {
			if (e.button !== 0) return;
			const handle = e.currentTarget;
			const parent = handle.parentElement;
			if (!parent) return;
			const rect = parent.getBoundingClientRect();
			const containerSize = direction === "row" ? rect.width : rect.height;
			if (containerSize <= 0) return;
			e.preventDefault();
			handle.setPointerCapture?.(e.pointerId);
			const firstSlot = handle.previousElementSibling instanceof HTMLElement ? handle.previousElementSibling : null;
			const secondSlot = handle.nextElementSibling instanceof HTMLElement ? handle.nextElementSibling : null;
			dragRef.current = {
				splitId,
				direction,
				pointerId: e.pointerId,
				startClient: direction === "row" ? e.clientX : e.clientY,
				containerSize,
				startRatio: clampSplitRatio(ratio),
				firstSlot,
				secondSlot,
				lastRatio: clampSplitRatio(ratio),
			};
			document.body.classList.add("gui-resizing");
			setDraggingSplitId(splitId);
		},
		[],
	);

	const onDragMove = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || e.pointerId !== drag.pointerId) return;
			const cur = drag.direction === "row" ? e.clientX : e.clientY;
			const nextRatio = clampSplitRatio(drag.startRatio + (cur - drag.startClient) / drag.containerSize);
			if (Math.abs(nextRatio - drag.lastRatio) < 0.0005) return;
			drag.lastRatio = nextRatio;
			applySlotBasis(drag.firstSlot, drag.secondSlot, nextRatio);
		},
		[applySlotBasis],
	);

	const finishDrag = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
			const drag = dragRef.current;
			if (!drag || e.pointerId !== drag.pointerId) return;
			if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
				e.currentTarget.releasePointerCapture(e.pointerId);
			}
			const cur = drag.direction === "row" ? e.clientX : e.clientY;
			const nextRatio = clampSplitRatio(drag.startRatio + (cur - drag.startClient) / drag.containerSize);
			clearDragState(!commit);
			if (commit && nextRatio !== drag.startRatio) {
				onResizeSplit(drag.splitId, nextRatio);
			}
		},
		[clearDragState, onResizeSplit],
	);

	const handleReset = useCallback(
		(splitId: string) => {
			if (onResetSplit) onResetSplit(splitId);
			else onResizeSplit(splitId, DEFAULT_SPLIT_RATIO);
		},
		[onResetSplit, onResizeSplit],
	);

	const handleDividerKeyDown = useCallback(
		(e: ReactKeyboardEvent<HTMLDivElement>, splitId: string, direction: SplitDirection, ratio: number) => {
			const step = 0.05;
			if (e.key === "Enter" || e.key === "0") {
				e.preventDefault();
				handleReset(splitId);
				return;
			}
			if (direction === "row" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
				e.preventDefault();
				onResizeSplit(splitId, clampSplitRatio(ratio + (e.key === "ArrowRight" ? step : -step)));
				return;
			}
			if (direction === "col" && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
				e.preventDefault();
				onResizeSplit(splitId, clampSplitRatio(ratio + (e.key === "ArrowDown" ? step : -step)));
			}
		},
		[handleReset, onResizeSplit],
	);

	const renderNode = (node: SplitNode): ReactNode => {
		if (node.kind === "leaf") {
			const focused = !isOnly && node.id === focusedPaneId;
			const siblingId = !isOnly && onSwapPanes ? findSiblingPaneId(root, node.id) : null;
			const isSameSessionDrop =
				Boolean(activeDropTarget?.sessionId) &&
				Boolean(node.sessionId) &&
				activeDropTarget?.sessionId === node.sessionId;
			const dropZone =
				activeDropTarget && activeDropTarget.paneId === node.id && !isSameSessionDrop
					? activeDropTarget.zone
					: null;
			return (
				<div
					key={node.id}
					data-split-pane-id={node.id}
					data-split-session-id={node.sessionId ?? ""}
					data-focused={focused ? "true" : undefined}
					className={`gui-split-leaf relative flex min-h-0 min-w-0 flex-1 flex-col${focused ? " gui-split-leaf--focused" : ""}`}
					onPointerDownCapture={() => {
						if (!isOnly && node.id !== focusedPaneId) onFocusPane(node.id);
					}}
					onFocusCapture={() => {
						if (!isOnly && node.id !== focusedPaneId) onFocusPane(node.id);
					}}
				>
					{renderPane(node, {
						focused,
						isOnly,
						canSwap: siblingId !== null,
						dropZone,
						onFocus: () => onFocusPane(node.id),
						onSplitRight: () => onSplitPane(node.id, "right"),
						onSplitDown: () => onSplitPane(node.id, "bottom"),
						onSplitLeft: () => onSplitPane(node.id, "left"),
						onSplitUp: () => onSplitPane(node.id, "top"),
						onSwap: () => {
							if (siblingId && onSwapPanes) onSwapPanes(node.id, siblingId);
						},
						onClose: () => onClosePane(node.id),
					})}
					<SplitDropOverlay
						active={dropZone !== null}
						zone={dropZone}
						centerMode={activeDropTarget?.centerMode}
						label={activeDropTarget?.label}
						draggedSessionId={activeDropTarget?.sessionId}
						targetSessionId={node.sessionId}
					/>
				</div>
			);
		}
		const isRow = node.direction === "row";
		const clamped = clampSplitRatio(node.ratio);
		const firstPct = `${(clamped * 100).toFixed(3)}%`;
		const secondPct = `${((1 - clamped) * 100).toFixed(3)}%`;
		const isDragging = draggingSplitId === node.id;
		return (
			<div
				key={node.id}
				data-split-branch-id={node.id}
				className={`gui-split-branch flex min-h-0 min-w-0 flex-1 ${isRow ? "flex-row" : "flex-col"}`}
			>
				<div className="flex min-h-0 min-w-0" style={{ flexBasis: firstPct, flexGrow: 0, flexShrink: 0 }}>
					{renderNode(node.first)}
				</div>
				<div
					role="separator"
					aria-orientation={isRow ? "vertical" : "horizontal"}
					aria-valuenow={Math.round(clamped * 100)}
					aria-valuemin={20}
					aria-valuemax={80}
					aria-label={t("sessions.resizeSplit")}
					title={`${t("sessions.resizeSplit")} · ${t("sessions.resetSplitRatio")}`}
					tabIndex={0}
					data-split-handle-id={node.id}
					data-dragging={isDragging ? "true" : undefined}
					className={isRow ? "gui-split-handle gui-split-handle--row" : "gui-split-handle gui-split-handle--col"}
					onPointerDown={e => beginDrag(e, node.id, node.direction, clamped)}
					onPointerMove={onDragMove}
					onPointerUp={e => finishDrag(e, true)}
					onPointerCancel={e => finishDrag(e, false)}
					onDoubleClick={e => {
						e.preventDefault();
						e.stopPropagation();
						handleReset(node.id);
					}}
					onKeyDown={e => handleDividerKeyDown(e, node.id, node.direction, clamped)}
				>
					<span aria-hidden="true" className="gui-split-handle-line" />
					<SplitterGrip orientation={isRow ? "vertical" : "horizontal"} />
				</div>
				<div className="flex min-h-0 min-w-0" style={{ flexBasis: secondPct, flexGrow: 1, flexShrink: 1 }}>
					{renderNode(node.second)}
				</div>
			</div>
		);
	};

	return <div className="gui-split-tree flex h-full min-h-0 min-w-0 flex-1">{renderNode(root)}</div>;
}

/** Alias for consumers referring to the recursive split-pane layout tree. */
export const SplitPaneTree = SplitPaneContainer;

/** Crisp per-pane header bar shown when 2+ split panes are open.
 *  Inactive panes reveal action buttons on hover / `:focus-visible` to keep
 *  multi-pane chrome quiet and readable. */
export function SplitPaneHeader({
	title,
	avatar,
	focused,
	working = false,
	canSplit = true,
	extraActions,
	onOpenInMain,
	onSplitRight,
	onSplitDown,
	onSwap,
	onClose,
}: {
	readonly title: string;
	readonly avatar?: ReactNode;
	readonly focused: boolean;
	readonly working?: boolean;
	readonly canSplit?: boolean;
	readonly extraActions?: ReactNode;
	readonly onOpenInMain?: () => void;
	readonly onSplitRight: () => void;
	readonly onSplitDown: () => void;
	readonly onSwap?: () => void;
	readonly onClose: () => void;
}): ReactNode {
	return (
		<div
			className={`gui-split-pane-header${focused ? " gui-split-pane-header--focused" : ""}`}
			data-focused={focused ? "true" : undefined}
			data-working={working ? "true" : undefined}
		>
			<div className="gui-split-pane-identity">
				<span className="gui-split-pane-indicator" aria-hidden="true" />
				{avatar ? (
					<span className="gui-split-pane-avatar" aria-hidden="true">
						{avatar}
					</span>
				) : null}
				<span className="gui-split-pane-title" dir="auto" title={title}>
					{title}
				</span>
			</div>
			<div className="gui-split-pane-actions">
				{extraActions}
				{onOpenInMain ? (
					<button
						type="button"
						className="gui-split-pane-btn"
						title={t("sessions.openInMainPane")}
						aria-label={t("sessions.openInMainPane")}
						onClick={e => {
							e.stopPropagation();
							onOpenInMain();
						}}
					>
						<span aria-hidden="true" className="text-[11px] leading-none">
							↗
						</span>
					</button>
				) : null}
				<button
					type="button"
					className="gui-split-pane-btn"
					title={t("sessions.splitRight")}
					aria-label={t("sessions.splitRight")}
					disabled={!canSplit}
					onClick={e => {
						e.stopPropagation();
						onSplitRight();
					}}
				>
					<Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
				</button>
				<button
					type="button"
					className="gui-split-pane-btn"
					title={t("sessions.splitDown")}
					aria-label={t("sessions.splitDown")}
					disabled={!canSplit}
					onClick={e => {
						e.stopPropagation();
						onSplitDown();
					}}
				>
					<Rows2 className="h-3.5 w-3.5" aria-hidden="true" />
				</button>
				{onSwap ? (
					<button
						type="button"
						className="gui-split-pane-btn"
						title={t("sessions.swapPanes")}
						aria-label={t("sessions.swapPanes")}
						onClick={e => {
							e.stopPropagation();
							onSwap();
						}}
					>
						<ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
					</button>
				) : null}
				<button
					type="button"
					className="gui-split-pane-btn gui-split-pane-btn--close"
					title={t("sessions.closePane")}
					aria-label={t("sessions.closePane")}
					onClick={e => {
						e.stopPropagation();
						onClose();
					}}
				>
					<X className="h-3.5 w-3.5" aria-hidden="true" />
				</button>
			</div>
		</div>
	);
}

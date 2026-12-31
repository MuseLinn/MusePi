import { isTopModal, Segmented, SpotlightCard, t, useModalFocus } from "@musepi/client-core";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { detectClientSurface } from "@musepi/client-core/src/lib/surface";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { morphSurfaceBack, morphSurfaceFrom, surfaceName } from "@musepi/client-core/src/lib/view-transition";
import { WidgetErrorBoundary } from "@musepi/client-core/src/widgets/error-boundary";
import { WidgetFit } from "@musepi/client-core/src/widgets/fit";
import { setWidgetResourceResolver, WidgetScopeContext } from "@musepi/client-core/src/widgets/html";
import {
	type BoardWidget,
	useWidgetRegistryVersion,
	type WidgetDef,
	widgetDef,
} from "@musepi/client-core/src/widgets/registry";
import { hasTask, type WidgetTask } from "@musepi/client-core/src/widgets/task";
import {
	executeWidgetTask,
	isTaskDue,
	runTimeString,
	type TaskRunResult,
} from "@musepi/client-core/src/widgets/task-run";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { Card, DialogFrame, Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { Bot as BotIconData, LoaderCircle as LoaderCircleIconData, Play as PlayIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ACTIVE_KEY,
	BASE_W,
	type BoardData,
	BOARDS_KEY,
	ensureBuiltinSeeds,
	forkBoard,
	GAP,
	type Ghost,
	isBoardTidy,
	legacyWidgetData,
	loadBoards,
	makeAndPlace,
	MAX_H,
	mergeDaemonBoards,
	MIN_H,
	MIN_W,
	nextId,
	packBoard,
	resolveCollisions,
	restoreBuiltinBoards,
	sampleTag,
	sanitizeBoard,
	SNAP_H,
	SNAP_W,
	tickerFxPatch,
	upgradeSampleWidget,
} from "../../lib/board-model";
import { BoardPreviewCell } from "./BoardPreview";
import { TaskModal, widgetHasTask } from "./TaskModal";
import { WidgetEditor } from "./WidgetEditor";

/**
 * BoardPage — widget board collection home and free-layout canvas.
 * Home uses pure-DOM, zero-iframe miniature previews (`BoardPreviewCell`) so
 * opening the collection mounts instantaneously with zero timers or scrollbars.
 * Canvases snap cards to an 8px grid inside a BASE_W (1092px) coordinate frame
 * scaled proportionally to the viewport.
 */

function resolveBoardWidget(w: BoardWidget): { def: WidgetDef; data: Record<string, unknown> } | null {
	const direct = widgetDef(w.type);
	if (direct) return { def: direct, data: w.data };
	const legacy = legacyWidgetData(w);
	const html = widgetDef("html");
	return legacy && html ? { def: html, data: legacy } : null;
}

function SampleNote({ onUpgrade }: { onUpgrade(): void }): ReactNode {
	return (
		<div className="gui-board-sample-note">
			<span className="gui-board-sample-tag">{t("settings.boardExample")}</span>
			<button
				type="button"
				className="gui-board-sample-upgrade"
				title={t("settings.widgetMakeInteractiveHint")}
				onClick={onUpgrade}
			>
				<Icon name="sparkling" className="h-3 w-3" />
				<span>{t("settings.widgetMakeInteractive")}</span>
			</button>
		</div>
	);
}

function boardSurfaceName(id: string): string {
	return surfaceName("board-widget", id);
}

function focusCardSize(): { width: number; height: number } {
	const FW = 760;
	const FH = 570;
	const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
	const vh = typeof window !== "undefined" ? window.innerHeight : 800;
	const w = Math.min(FW, vw - 48, (vh - 96) * (FW / FH));
	return { width: Math.round(w), height: Math.round(w * (FH / FW)) };
}

function CardMenuButton({
	onPin,
	onDelete,
	onViewTask,
}: {
	onPin(): void;
	onDelete(): void;
	onViewTask?(): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen);
	return (
		<span ref={anchorRef} onPointerDown={e => e.stopPropagation()}>
			<button
				type="button"
				className="gui-board-card-act"
				aria-label={t("settings.widgetMenu")}
				title={t("settings.widgetMenu")}
				onClick={() => setOpen(v => !v)}
			>
				<Icon name="more-2" className="h-3.5 w-3.5" />
			</button>
			{renderMenu(
				<div className="gui-context-menu" role="menu">
					<button
						type="button"
						className="gui-menu-item"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							onPin();
						}}
					>
						<Icon name="pushpin" className="h-4 w-4" />
						<span>{t("settings.widgetPinDesktop")}</span>
					</button>
					{onViewTask && (
						<button
							type="button"
							className="gui-menu-item"
							role="menuitem"
							onClick={() => {
								setOpen(false);
								onViewTask();
							}}
						>
							<Icon name="list-check-2" className="h-4 w-4" />
							<span>{t("settings.widgetViewTask")}</span>
						</button>
					)}
					<button
						type="button"
						className="gui-menu-item gui-menu-item--danger"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							onDelete();
						}}
					>
						<Icon name="delete-bin" className="h-4 w-4" />
						<span>{t("settings.widgetRemove")}</span>
					</button>
				</div>,
			)}
		</span>
	);
}

const BoardHomeCard = memo(function BoardHomeCard({
	board,
	index,
	removing,
	onOpen,
	onFork,
	onDelete,
	onContextMenu,
}: {
	board: BoardData;
	index: number;
	removing: boolean;
	onOpen(id: string): void;
	onFork(board: BoardData): void;
	onDelete(board: BoardData): void;
	onContextMenu(x: number, y: number, board: BoardData): void;
}): ReactNode {
	return (
		<div
			role="button"
			tabIndex={0}
			className={`gui-board-home-card${removing ? " gui-board-home-card--removing" : ""}`}
			style={{ animationDelay: `${index * 45}ms` }}
			onClick={() => onOpen(board.id)}
			onKeyDown={e => {
				if (e.target !== e.currentTarget) return;
				if (e.key !== "Enter" && e.key !== " ") return;
				e.preventDefault();
				onOpen(board.id);
			}}
			onContextMenu={e => {
				e.preventDefault();
				onContextMenu(e.clientX, e.clientY, board);
			}}
		>
			<div className="gui-board-home-card-actions" onClick={e => e.stopPropagation()}>
				{board.builtin ? (
					<button
						type="button"
						className="gui-board-home-card-act"
						aria-label={t("settings.boardFork")}
						title={t("settings.boardFork")}
						onClick={() => onFork(board)}
					>
						<Icon name="file-copy" className="h-3 w-3" />
						<span>{t("settings.boardFork")}</span>
					</button>
				) : (
					<button
						type="button"
						className="gui-board-home-card-act gui-board-home-card-act--danger"
						aria-label={t("settings.delete")}
						title={t("settings.delete")}
						onClick={() => onDelete(board)}
					>
						<Icon name="close" className="h-3 w-3" />
					</button>
				)}
			</div>
			<div className="gui-board-home-preview" aria-hidden="true">
				{board.widgets.slice(0, 4).map((w, wi) => (
					<BoardPreviewCell key={w.id} widget={w} delayMs={index * 20 + wi * 30} />
				))}
			</div>
			<div className="gui-board-home-card-foot">
				<div className="gui-board-home-card-title-row">
					<div className="gui-board-home-card-title">{board.title}</div>
					<span className="gui-board-home-count">
						{board.widgets.length} {t("settings.widgetsCount")}
					</span>
				</div>
				{board.subtitle && <div className="gui-board-home-card-sub">{board.subtitle}</div>}
				<div className="gui-board-home-card-meta">
					{board.builtin ? (
						<span className="gui-board-home-tag">{t("settings.boardExample")}</span>
					) : (
						<span className="gui-board-home-tag gui-board-home-tag--mine">{t("settings.boardMine")}</span>
					)}
				</div>
			</div>
		</div>
	);
});

type HomeFilter = "all" | "examples" | "mine";

function BoardHome({
	boards,
	onOpen,
	onCreate,
	onFork,
	onDelete,
	onChatCreate,
}: {
	boards: BoardData[];
	onOpen(id: string): void;
	onCreate(title: string): void;
	onFork(board: BoardData): void;
	onDelete(id: string): void;
	onChatCreate(text: string): void;
}): ReactNode {
	const [draft, setDraft] = useState("");
	const [filter, setFilter] = useState<HomeFilter>("all");
	const [menu, setMenu] = useState<{ x: number; y: number; board: BoardData } | null>(null);
	const [confirmBoard, setConfirmBoard] = useState<BoardData | null>(null);
	const [removing, setRemoving] = useState<Set<string>>(new Set());

	const counts = useMemo(() => {
		let examples = 0;
		let mine = 0;
		for (const b of boards) {
			if (b.builtin) examples += 1;
			else mine += 1;
		}
		return { all: boards.length, examples, mine };
	}, [boards]);

	const visibleBoards = useMemo(() => {
		if (filter === "examples") return boards.filter(b => b.builtin === true);
		if (filter === "mine") return boards.filter(b => b.builtin !== true);
		return boards;
	}, [boards, filter]);

	const requestDelete = useCallback((b: BoardData): void => {
		setMenu(null);
		setConfirmBoard(b);
	}, []);
	const handleContextMenu = useCallback((x: number, y: number, board: BoardData): void => {
		setMenu({ x, y, board });
	}, []);
	const doDelete = (): void => {
		if (!confirmBoard) return;
		tapFeedback(1);
		const id = confirmBoard.id;
		setConfirmBoard(null);
		setRemoving(prev => new Set(prev).add(id));
		window.setTimeout(() => {
			onDelete(id);
			setRemoving(prev => {
				const next = new Set(prev);
				next.delete(id);
				return next;
			});
		}, 380);
	};

	const filterOptions = useMemo<Array<{ value: HomeFilter; label: string }>>(
		() => [
			{ value: "all", label: `${t("settings.boardFilterAll")} ${counts.all}` },
			{ value: "examples", label: `${t("settings.boardFilterExamples")} ${counts.examples}` },
			{ value: "mine", label: `${t("settings.boardFilterMine")} ${counts.mine}` },
		],
		[counts],
	);

	return (
		<div className="gui-board-home">
			<WorkspacePageHeader
				icon="stack"
				title={t("settings.board")}
				description={t("settings.boardHomeDesc")}
				actions={
					<button type="button" className="gui-btn gui-board-home-chat" onClick={() => onChatCreate("")}>
						<Icon name="add" className="h-4 w-4" />
						<span>{t("settings.boardChatCreate")}</span>
					</button>
				}
			/>
			{boards.length > 0 && (
				<div className="gui-board-home-toolbar">
					<Segmented<HomeFilter>
						value={filter}
						options={filterOptions}
						onChange={setFilter}
						ariaLabel={t("settings.board")}
					/>
				</div>
			)}
			<div className="gui-board-home-grid">
				{visibleBoards.map((b, bi) => (
					<BoardHomeCard
						key={b.id}
						board={b}
						index={bi}
						removing={removing.has(b.id)}
						onOpen={onOpen}
						onFork={onFork}
						onDelete={requestDelete}
						onContextMenu={handleContextMenu}
					/>
				))}
				{filter !== "examples" && (
					<button
						type="button"
						className="gui-board-home-card gui-board-home-card--new"
						onClick={() => onCreate(t("settings.boardNewTitle"))}
					>
						<Icon name="add" className="h-5 w-5" />
						<span>{t("settings.boardNew")}</span>
					</button>
				)}
			</div>
			{menu && (
				<ContextMenu
					x={menu.x}
					y={menu.y}
					open
					onClose={() => setMenu(null)}
					items={[
						{
							label: t("settings.open"),
							icon: "folder-open",
							onSelect: () => onOpen(menu.board.id),
						},
						...(menu.board.builtin
							? [
									{
										label: t("settings.boardFork"),
										icon: "file-copy",
										onSelect: () => onFork(menu.board),
									},
									{
										label: t("settings.boardBuiltin"),
										icon: "lock",
										disabled: true,
									},
								]
							: [
									{
										label: t("settings.delete"),
										icon: "delete-bin",
										danger: true,
										onSelect: () => requestDelete(menu.board),
									},
								]),
					]}
				/>
			)}
			<DialogFrame
				open={confirmBoard !== null}
				onClose={() => setConfirmBoard(null)}
				label={t("settings.boardRemove")}
				className="gui-board-remove-dialog gui-dialog--confirm"
			>
				{confirmBoard && (
					<div className="gui-board-remove">
						<p className="gui-board-remove-desc">
							{t("settings.boardRemoveConfirm", { name: confirmBoard.title })}
						</p>
						<p className="gui-board-remove-hint">
							{t("settings.boardRemoveHint", { count: confirmBoard.widgets.length })}
						</p>
						<div className="gui-cron-form-actions">
							<button type="button" className="gui-btn" onClick={() => setConfirmBoard(null)}>
								{t("settings.cancel")}
							</button>
							<button type="button" className="gui-btn gui-scheduled-del" onClick={doDelete}>
								{t("settings.boardRemove")}
							</button>
						</div>
					</div>
				)}
			</DialogFrame>
			<SpotlightCard
				className="gui-board-home-create"
				spotlightColor="color-mix(in oklab, var(--color-accent) 10%, transparent)"
				glowSize={340}
			>
				<input
					className="gui-board-home-input"
					value={draft}
					placeholder={t("settings.boardCreatePlaceholder")}
					onChange={e => setDraft(e.target.value)}
					onKeyDown={e => {
						if (e.key === "Enter" && draft.trim()) {
							onChatCreate(draft.trim());
							setDraft("");
						}
					}}
				/>
				<button
					type="button"
					className="gui-board-home-send"
					disabled={!draft.trim()}
					aria-label={t("settings.boardChatCreate")}
					onClick={() => {
						tapFeedback();
						onChatCreate(draft.trim());
						setDraft("");
					}}
				>
					<Icon name="arrow-up" className="h-4 w-4" />
				</button>
			</SpotlightCard>
		</div>
	);
}

export interface BoardRpc {
	request(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

function useBoardResourceBridge(rpc: BoardRpc | undefined): void {
	useEffect(() => {
		if (!rpc) return;
		setWidgetResourceResolver(async (scope, op, path) => {
			if (op === "list") {
				const res = await rpc.request("board.resource.list", {
					boardId: scope.boardId,
					widgetId: scope.widgetId,
				});
				return { entries: (res as { entries?: unknown[] } | null)?.entries ?? [] };
			}
			const res = await rpc.request("board.resource.read", {
				boardId: scope.boardId,
				widgetId: scope.widgetId,
				path,
			});
			return { text: (res as { text?: string } | null)?.text ?? "" };
		});
		return () => setWidgetResourceResolver(null);
	}, [rpc]);
}

const BoardCanvasCard = memo(function BoardCanvasCard({
	widget,
	boardId,
	def,
	data,
	staticSample,
	dimmed,
	dragging,
	selected,
	editMode,
	running,
	rect,
	onSelect,
	onPointerDown,
	onRun,
	onFocus,
	onPin,
	onDelete,
	onViewTask,
	onUpdateData,
	onSendPrompt,
	onUpgradeSample,
}: {
	widget: BoardWidget;
	boardId: string;
	def: WidgetDef;
	data: Record<string, unknown>;
	staticSample: boolean;
	dimmed: boolean;
	dragging: boolean;
	selected: boolean;
	editMode: boolean;
	running: boolean;
	rect: { x: number; y: number; w: number; h: number };
	onSelect(id: string): void;
	onPointerDown(e: ReactPointerEvent, w: BoardWidget, mode: "move" | "resize" | "resize-w" | "resize-h"): void;
	onRun(w: BoardWidget): void;
	onFocus(w: BoardWidget): void;
	onPin(w: BoardWidget): void;
	onDelete(id: string): void;
	onViewTask?: (w: BoardWidget) => void;
	onUpdateData(id: string, patch: Record<string, unknown>): void;
	onSendPrompt?(widget: BoardWidget, text: string, payload?: unknown): void;
	onUpgradeSample(id: string): void;
}): ReactNode {
	return (
		<div
			className={`gui-board-card${dimmed ? " gui-board-card--dimmed" : ""}${dragging ? " gui-board-card--dragging" : ""}${editMode ? " gui-board-card--edit" : ""}${selected ? " gui-board-card--selected" : ""}`}
			data-board-widget={widget.id}
			data-tone={def.tone ?? "default"}
			style={{ width: rect.w, height: rect.h, transform: `translate(${rect.x}px, ${rect.y}px)` }}
			onClick={editMode ? () => onSelect(widget.id) : undefined}
		>
			<Card
				as="div"
				variant="interactive"
				padding="none"
				className="gui-board-card-inner"
				glowSize={240}
				nearDistance={120}
			>
				<div className="gui-board-card-body" style={dragging ? { pointerEvents: "none" } : undefined}>
					<WidgetFit>
						<WidgetErrorBoundary>
							<WidgetScopeContext.Provider value={{ boardId, widgetId: widget.id }}>
								<def.Component
									data={data}
									update={patch => onUpdateData(widget.id, patch)}
									sendPrompt={
										onSendPrompt ? (text, payload) => onSendPrompt(widget, text, payload) : undefined
									}
									allowRepeatSubmit
								/>
							</WidgetScopeContext.Provider>
						</WidgetErrorBoundary>
					</WidgetFit>
				</div>
				{staticSample && <SampleNote onUpgrade={() => onUpgradeSample(widget.id)} />}
				<div className="gui-board-card-resize-e" onPointerDown={e => onPointerDown(e, widget, "resize-w")} />
				<div className="gui-board-card-resize-s" onPointerDown={e => onPointerDown(e, widget, "resize-h")} />
				<div className="gui-board-card-resize" onPointerDown={e => onPointerDown(e, widget, "resize")} />
			</Card>
			<div className="gui-board-card-head">
				<button
					type="button"
					className="gui-board-card-drag-grip"
					aria-label={widget.title}
					title={widget.title}
					onPointerDown={e => onPointerDown(e, widget, "move")}
				/>
				<div className="gui-board-card-actions">
					{hasTask(widget.data) && (
						<button
							type="button"
							className={`gui-board-card-act${running ? " gui-board-card-act--running" : ""}`}
							aria-label={t("settings.widgetRun")}
							title={t("settings.widgetRun")}
							onPointerDown={e => e.stopPropagation()}
							onClick={() => onRun(widget)}
						>
							<MorphIcon
								icon={running ? LoaderCircleIconData : PlayIconData}
								size={14}
								spring="snappy"
								reducedMotion="user"
								className="h-3.5 w-3.5"
							/>
						</button>
					)}
					<button
						type="button"
						className="gui-board-card-act"
						aria-label={t("settings.widgetFocus")}
						title={t("settings.widgetFocus")}
						onPointerDown={e => e.stopPropagation()}
						onClick={() => onFocus(widget)}
					>
						<Icon name="fullscreen" className="h-3.5 w-3.5" />
					</button>
					<CardMenuButton
						onPin={() => onPin(widget)}
						onDelete={() => onDelete(widget.id)}
						onViewTask={onViewTask ? () => onViewTask(widget) : undefined}
					/>
				</div>
			</div>
			<span className="gui-board-card-size">
				{Math.round(rect.w)} × {Math.round(rect.h)}
			</span>
		</div>
	);
});

export function BoardPage({
	rpc,
	jumpId,
	onJumpConsumed,
	onChatCreate,
	cwd,
}: {
	onBack(): void;
	rpc?: BoardRpc;
	jumpId?: string | null;
	onJumpConsumed?(): void;
	onChatCreate?(text: string): void;
	cwd?: string;
}): ReactNode {
	useWidgetRegistryVersion();
	useBoardResourceBridge(rpc);
	const [boards, setBoards] = useState<BoardData[]>(() => loadBoards());
	const [boardsReady, setBoardsReady] = useState(false);
	const lastSyncedSigRef = useRef<string>("");

	useEffect(() => {
		if (!rpc || boardsReady) return;
		let alive = true;
		void rpc
			.request("board.list")
			.then(async res => {
				if (!alive) return;
				const list = (res as { boards?: BoardData[] } | null)?.boards;
				if (Array.isArray(list)) {
					if (list.length > 0) {
						const clean = ensureBuiltinSeeds(restoreBuiltinBoards(list.map(sanitizeBoard)));
						lastSyncedSigRef.current = JSON.stringify(clean);
						setBoards(clean);
						try {
							localStorage.setItem(BOARDS_KEY, JSON.stringify(clean));
						} catch {
							// ignore
						}
					} else {
						setBoards(loadBoards());
					}
				}
			})
			.catch(() => {
				// daemon down — keep localStorage boards
			})
			.finally(() => {
				if (alive) setBoardsReady(true);
			});
		return () => {
			alive = false;
		};
	}, [rpc, boardsReady]);

	const [activeId, setActiveId] = useState<string | null>(null);
	const [genOpen, setGenOpen] = useState(false);
	const [genText, setGenText] = useState("");
	const [genBusy, setGenBusy] = useState(false);
	const [genError, setGenError] = useState<string | null>(null);
	const [statusNote, setStatusNote] = useState<string | null>(null);
	const [ghost, setGhost] = useState<Ghost | null>(null);
	const [focusWidget, setFocusWidget] = useState<BoardWidget | null>(null);
	const canvasRef = useRef<HTMLDivElement | null>(null);
	const [canvasScale, setCanvasScale] = useState(1);
	const canvasScaleRef = useRef(canvasScale);
	canvasScaleRef.current = canvasScale;
	const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const ghostRef = useRef<Ghost | null>(null);
	ghostRef.current = ghost;
	const [dragRect, setDragRect] = useState<{
		id: string;
		rect: { x: number; y: number; w: number; h: number };
	} | null>(null);

	const showStatus = useCallback((text: string): void => {
		setStatusNote(text);
		if (statusTimer.current) clearTimeout(statusTimer.current);
		statusTimer.current = setTimeout(() => setStatusNote(null), 1400);
	}, []);

	const boardsRef = useRef<BoardData[]>(boards);
	boardsRef.current = boards;

	const persist = useCallback(
		(next: BoardData[], label?: string): void => {
			boardsRef.current = next;
			setBoards(next);
			try {
				localStorage.setItem(BOARDS_KEY, JSON.stringify(next));
			} catch {
				// session-only
			}
			showStatus(label ?? t("general.saved"));
		},
		[showStatus],
	);

	const active = boards.find(b => b.id === activeId) ?? null;
	const activeRef = useRef<BoardData | null>(null);
	activeRef.current = active;

	useEffect(() => {
		const el = canvasRef.current;
		if (!el) return;
		const apply = (): void => {
			const cs = getComputedStyle(el);
			const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
			const w = el.clientWidth - padX;
			if (w > 0) setCanvasScale(Math.max(0.45, Math.min(3, w / BASE_W)));
		};
		apply();
		const ro = new ResizeObserver(apply);
		ro.observe(el);
		return () => ro.disconnect();
	}, [activeId]);

	const updateBoard = useCallback(
		(id: string, patch: Partial<BoardData>): void => {
			persist(boardsRef.current.map(b => (b.id === id ? { ...b, ...patch } : b)));
		},
		[persist],
	);

	// Skip redundant board.save calls when the store matches the last daemon snapshot.
	const daemonSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		if (!rpc || !boardsReady) return;
		const sig = JSON.stringify(boards);
		if (sig === lastSyncedSigRef.current) return;
		if (daemonSaveTimer.current) clearTimeout(daemonSaveTimer.current);
		daemonSaveTimer.current = setTimeout(() => {
			void rpc
				.request("board.save", { boards })
				.then(() => {
					lastSyncedSigRef.current = sig;
				})
				.catch(() => {
					// daemon down — localStorage remains the fallback
				});
		}, 450);
		return () => {
			if (daemonSaveTimer.current) clearTimeout(daemonSaveTimer.current);
		};
	}, [boards, rpc, boardsReady]);

	// Periodic + focus refresh (skipped while window/tab is hidden).
	useEffect(() => {
		if (!rpc || !boardsReady) return;
		const refresh = (): void => {
			if (typeof document !== "undefined" && document.hidden) return;
			void rpc
				.request("board.list")
				.then(res => {
					const list = (res as { boards?: BoardData[] } | null)?.boards;
					if (!Array.isArray(list)) return;
					const merged = ensureBuiltinSeeds(mergeDaemonBoards(boardsRef.current, list.map(sanitizeBoard)));
					const sig = JSON.stringify(merged);
					if (sig === lastSyncedSigRef.current) return;
					lastSyncedSigRef.current = sig;
					setBoards(merged);
					try {
						localStorage.setItem(BOARDS_KEY, JSON.stringify(merged));
					} catch {
						// ignore
					}
				})
				.catch(() => {
					// daemon down — keep local
				});
		};
		const onFocus = (): void => refresh();
		window.addEventListener("focus", onFocus);
		const timer = window.setInterval(refresh, 15000);
		return () => {
			window.removeEventListener("focus", onFocus);
			window.clearInterval(timer);
		};
	}, [rpc, boardsReady]);

	const [editMode, setEditMode] = useState(false);
	const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
	const [leaving, setLeaving] = useState<"home" | "board" | null>(null);
	const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const viewSwap = useCallback(
		(next: () => void, from: "home" | "board"): void => {
			if (leaving === from) return;
			setFocusWidget(null);
			setEditMode(false);
			setSelectedWidgetId(null);
			setLeaving(from);
			if (leaveTimer.current) clearTimeout(leaveTimer.current);
			leaveTimer.current = setTimeout(() => {
				setLeaving(null);
				next();
			}, 150);
		},
		[leaving],
	);

	const openBoard = useCallback(
		(id: string): void => {
			tapFeedback();
			viewSwap(() => {
				setActiveId(id);
				try {
					localStorage.setItem(ACTIVE_KEY, id);
				} catch {
					// ignore
				}
			}, "home");
		},
		[viewSwap],
	);

	useEffect(() => {
		if (jumpId) {
			setActiveId(jumpId);
			setEditMode(false);
			setSelectedWidgetId(null);
			onJumpConsumed?.();
		}
	}, [jumpId, onJumpConsumed]);

	const openBoardHome = useCallback((): void => {
		viewSwap(() => {
			setActiveId(null);
			try {
				localStorage.removeItem(ACTIVE_KEY);
			} catch {
				// ignore
			}
		}, "board");
	}, [viewSwap]);

	const [runningId, setRunningId] = useState<string | null>(null);
	const [taskModalId, setTaskModalId] = useState<string | null>(null);
	const taskRunningRef = useRef<Set<string>>(new Set());

	const persistWidgetData = useCallback(
		(widgetId: string, dataPatch: Record<string, unknown>): void => {
			const board = activeRef.current;
			if (!board) return;
			const nextBoards = boardsRef.current.map(b =>
				b.id === board.id
					? {
							...b,
							widgets: b.widgets.map(x => (x.id === widgetId ? { ...x, data: { ...x.data, ...dataPatch } } : x)),
						}
					: b,
			);
			persist(nextBoards);
		},
		[persist],
	);

	const recordTaskRun = useCallback(
		(widgetId: string, result: TaskRunResult): void => {
			const w = activeRef.current?.widgets.find(x => x.id === widgetId);
			if (!w || !hasTask(w.data)) return;
			const task = w.data.task as WidgetTask;
			const next: WidgetTask = {
				...task,
				lastRunAt: Date.now(),
				runs: [{ time: runTimeString(new Date()), success: result.success }, ...task.runs].slice(0, 12),
			};
			persistWidgetData(widgetId, { ...result.data, task: next });
		},
		[persistWidgetData],
	);

	const baselineTask = useCallback(
		(widgetId: string, at: number): void => {
			const w = activeRef.current?.widgets.find(x => x.id === widgetId);
			if (!w || !hasTask(w.data)) return;
			const task = w.data.task as WidgetTask;
			persistWidgetData(widgetId, { task: { ...task, lastRunAt: at } });
		},
		[persistWidgetData],
	);

	const executeAndRecord = useCallback(
		async (widgetId: string, showSpinner: boolean): Promise<void> => {
			if (taskRunningRef.current.has(widgetId)) return;
			const w = activeRef.current?.widgets.find(x => x.id === widgetId);
			if (!w || !hasTask(w.data)) return;
			const task = w.data.task as WidgetTask;
			if (!task.enabled) return;
			if (showSpinner) setRunningId(widgetId);
			taskRunningRef.current.add(widgetId);
			try {
				recordTaskRun(widgetId, await executeWidgetTask(w.type, w.data));
			} catch (e) {
				recordTaskRun(widgetId, { data: {}, success: false, error: e instanceof Error ? e.message : String(e) });
			} finally {
				taskRunningRef.current.delete(widgetId);
				if (showSpinner) setRunningId(null);
			}
		},
		[recordTaskRun],
	);

	const runTask = useCallback(
		(w: BoardWidget): void => {
			void executeAndRecord(w.id, true);
		},
		[executeAndRecord],
	);

	const openTaskModal = useCallback((w: BoardWidget): void => {
		if (hasTask(w.data)) setTaskModalId(w.id);
	}, []);
	const taskModalWidget = taskModalId ? (active?.widgets.find(w => w.id === taskModalId) ?? null) : null;

	useEffect(() => {
		if (!activeId || !boardsReady) return;
		const tick = (): void => {
			const board = activeRef.current;
			if (!board) return;
			const now = Date.now();
			for (const w of board.widgets) {
				if (!hasTask(w.data) || taskRunningRef.current.has(w.id)) continue;
				const task = w.data.task as WidgetTask;
				if (!task.enabled) continue;
				if (task.schedule && task.schedule !== "manual" && task.lastRunAt == null) {
					baselineTask(w.id, now);
					continue;
				}
				if (!isTaskDue(task, now)) continue;
				void executeAndRecord(w.id, false);
			}
		};
		tick();
		const timer = window.setInterval(tick, 30_000);
		return () => window.clearInterval(timer);
	}, [activeId, boardsReady, baselineTask, executeAndRecord]);

	useEffect(() => {
		if (!rpc || !boardsReady || !activeId) return;
		const rpcFn = rpc;
		let alive = true;
		const refreshFx = (): void => {
			if (typeof document !== "undefined" && document.hidden) return;
			void rpcFn
				.request("widget.data", { feed: "fx-rates", base: "CNY" })
				.then(res => {
					if (!alive) return;
					const feed = res as { rates?: Record<string, number>; error?: string } | null;
					if (!feed || feed.error) return;
					const validRate = (value: unknown): value is number =>
						typeof value === "number" && Number.isFinite(value) && value > 0;
					const eur = feed.rates?.EUR;
					const usd = feed.rates?.USD;
					const jpy = feed.rates?.JPY;
					const gbp = feed.rates?.GBP;
					const hasEur = validRate(eur);
					const fxRates: Record<string, number> = {
						...(validRate(usd) ? { USD: Number((1 / usd).toFixed(4)) } : {}),
						...(hasEur ? { EUR: Number((1 / eur).toFixed(4)) } : {}),
						...(validRate(jpy) ? { JPY: Number((100 / jpy).toFixed(4)) } : {}),
						...(validRate(gbp) ? { GBP: Number((1 / gbp).toFixed(4)) } : {}),
					};
					if (Object.keys(fxRates).length === 0) return;
					const board = activeRef.current;
					if (!board) return;
					const patchById: Record<string, Record<string, unknown>> = {};
					for (const w of board.widgets) {
						if (w.type === "ticker" && hasEur) {
							patchById[w.id] = tickerFxPatch(w.data, 1 / eur);
						} else if (sampleTag(w)?.id === "fx") {
							const prevData =
								w.data.data && typeof w.data.data === "object" && !Array.isArray(w.data.data)
									? (w.data.data as Record<string, unknown>)
									: {};
							patchById[w.id] = { data: { ...prevData, fxRates } };
						}
					}
					if (Object.keys(patchById).length === 0) return;
					const nextBoards = boardsRef.current.map(b =>
						b.id !== board.id
							? b
							: {
									...b,
									widgets: b.widgets.map(w =>
										patchById[w.id] !== undefined ? { ...w, data: { ...w.data, ...patchById[w.id] } } : w,
									),
								},
					);
					setBoards(nextBoards);
					try {
						localStorage.setItem(BOARDS_KEY, JSON.stringify(nextBoards));
					} catch {
						// session-only
					}
				})
				.catch(() => {
					// daemon down or feed unreachable — keep the static default
				});
		};
		refreshFx();
		const timer = window.setInterval(refreshFx, 60_000);
		return () => {
			alive = false;
			window.clearInterval(timer);
		};
	}, [rpc, boardsReady, activeId]);

	const [focusClosing, setFocusClosing] = useState(false);
	const focusOrigin = useRef<HTMLElement | null>(null);
	const openFocus = useCallback((widget: BoardWidget): void => {
		const card =
			[...document.querySelectorAll<HTMLElement>("[data-board-widget]")].find(
				el => el.dataset.boardWidget === widget.id,
			) ?? null;
		focusOrigin.current = card;
		morphSurfaceFrom(card, boardSurfaceName(widget.id), () => setFocusWidget(widget));
	}, []);
	const focusOpen = focusWidget !== null;
	const focusEnteredCls = useTwoPhaseEnter(focusOpen);
	const focusRef = useModalFocus<HTMLDivElement>(focusOpen);
	const closeFocus = useCallback((): void => {
		if (focusClosing) return;
		morphSurfaceBack(
			document.querySelector(".gui-board-focus-card"),
			focusOrigin.current,
			boardSurfaceName(focusWidget?.id ?? ""),
			() => {
				setFocusClosing(true);
				setTimeout(() => {
					setFocusWidget(null);
					setFocusClosing(false);
				}, 150);
			},
		);
	}, [focusClosing, focusWidget?.id]);
	const focusResolved = focusWidget ? resolveBoardWidget(focusWidget) : null;
	const focusSample = focusWidget ? sampleTag(focusWidget) : null;
	const focusStaticSample = focusSample !== null && !focusSample.interactive;

	useEffect(() => {
		if (!focusOpen) return;
		const onKey = (event: KeyboardEvent): void => {
			const dialog = focusRef.current;
			if (event.key !== "Escape" || !dialog || !isTopModal(dialog)) return;
			event.preventDefault();
			event.stopPropagation();
			closeFocus();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [focusOpen, closeFocus, focusRef]);

	const organizeBoard = (id: string): void => {
		const board = boardsRef.current.find(b => b.id === id);
		if (!board || board.widgets.length === 0) return;
		if (isBoardTidy(board.widgets)) {
			showStatus(t("settings.boardAlreadyTidy"));
			return;
		}
		tapFeedback(2);
		updateBoard(id, { widgets: packBoard(board.widgets) });
	};

	const refreshBoards = (): void => {
		setBoards(loadBoards());
		setStatusNote(null);
	};

	const createBoard = useCallback(
		(title: string): void => {
			const id = nextId("b");
			persist([...boardsRef.current, { id, title, widgets: [] }]);
			openBoard(id);
		},
		[persist, openBoard],
	);

	const forkAndOpen = useCallback(
		(source: BoardData): void => {
			tapFeedback();
			const copy = forkBoard(source, `${source.title} · ${t("settings.boardMine")}`);
			persist([...boardsRef.current, copy], t("settings.boardForked"));
			openBoard(copy.id);
		},
		[persist, openBoard],
	);

	const removeBoard = useCallback(
		(id: string): void => {
			persist(boardsRef.current.filter(b => b.id !== id));
			if (activeId === id) {
				setActiveId(null);
				try {
					localStorage.removeItem(ACTIVE_KEY);
				} catch {
					// ignore
				}
			}
		},
		[activeId, persist],
	);

	useEffect(() => {
		return () => {
			if (statusTimer.current) clearTimeout(statusTimer.current);
		};
	}, []);

	/** Screen pointer -> un-snapped canvas base coordinates, corrected for scroll offset and padding. */
	const pointerToPx = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
		const el = canvasRef.current;
		if (!el) return { x: 0, y: 0 };
		const rect = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
		const padTop = Number.parseFloat(cs.paddingTop) || 0;
		const scale = canvasScaleRef.current || 1;
		return {
			x: (clientX - rect.left - padLeft + el.scrollLeft) / scale,
			y: (clientY - rect.top - padTop + el.scrollTop) / scale,
		};
	}, []);

	type ResizeMode = "resize" | "resize-w" | "resize-h";
	const dragState = useRef<{
		id: string;
		mode: "move" | ResizeMode;
		from: { x: number; y: number; w: number; h: number };
		start: { x: number; y: number };
		moved: boolean;
	} | null>(null);

	useEffect(() => {
		const onMove = (e: PointerEvent): void => {
			const s = dragState.current;
			if (!s) return;
			const p = pointerToPx(e.clientX, e.clientY);
			const rawDx = p.x - s.start.x;
			const rawDy = p.y - s.start.y;
			if (!s.moved && Math.hypot(rawDx, rawDy) < 5) return;
			if (!s.moved) {
				s.moved = true;
				setGhost({ id: s.id, rect: { ...s.from } });
			}
			const canvasEl = canvasRef.current;
			const scale = canvasScaleRef.current || 1;
			const viewH = canvasEl ? Math.floor(Math.max(canvasEl.clientHeight, canvasEl.scrollHeight) / scale) : 0;
			const maxBottom = Math.max(viewH, s.from.y + s.from.h + 240);
			const clampX = (x: number, w: number): number => Math.max(0, Math.min(x, BASE_W - w));
			const clampY = (y: number, h: number): number => Math.max(0, Math.min(y, Math.max(0, maxBottom - h)));
			const hCeil = Math.min(MAX_H, Math.max(MIN_H, maxBottom - s.from.y));

			const liveRect =
				s.mode === "move"
					? {
							x: clampX(s.from.x + rawDx, s.from.w),
							y: clampY(s.from.y + rawDy, s.from.h),
							w: s.from.w,
							h: s.from.h,
						}
					: s.mode === "resize-w"
						? {
								x: s.from.x,
								y: s.from.y,
								w: Math.max(MIN_W, Math.min(s.from.w + rawDx, BASE_W - s.from.x)),
								h: s.from.h,
							}
						: s.mode === "resize-h"
							? {
									x: s.from.x,
									y: s.from.y,
									w: s.from.w,
									h: Math.max(MIN_H, Math.min(s.from.h + rawDy, hCeil)),
								}
							: {
									x: s.from.x,
									y: s.from.y,
									w: Math.max(MIN_W, Math.min(s.from.w + rawDx, BASE_W - s.from.x)),
									h: Math.max(MIN_H, Math.min(s.from.h + rawDy, hCeil)),
								};

			const snapW = (w: number): number =>
				Math.max(MIN_W, Math.min(Math.round((w + GAP) / SNAP_W) * SNAP_W - GAP, BASE_W - s.from.x));
			const snapH = (h: number): number =>
				Math.max(MIN_H, Math.min(Math.round((h + GAP) / SNAP_H) * SNAP_H - GAP, MAX_H));
			const ghostRect =
				s.mode === "move"
					? {
							x: clampX(Math.round(liveRect.x / SNAP_W) * SNAP_W, s.from.w),
							y: clampY(Math.round(liveRect.y / SNAP_H) * SNAP_H, s.from.h),
							w: s.from.w,
							h: s.from.h,
						}
					: s.mode === "resize-w"
						? { x: s.from.x, y: s.from.y, w: snapW(liveRect.w), h: s.from.h }
						: s.mode === "resize-h"
							? { x: s.from.x, y: s.from.y, w: s.from.w, h: snapH(liveRect.h) }
							: { x: s.from.x, y: s.from.y, w: snapW(liveRect.w), h: snapH(liveRect.h) };

			setDragRect({ id: s.id, rect: liveRect });
			const prevGhost = ghostRef.current;
			if (
				!prevGhost ||
				prevGhost.id !== s.id ||
				prevGhost.rect.x !== ghostRect.x ||
				prevGhost.rect.y !== ghostRect.y ||
				prevGhost.rect.w !== ghostRect.w ||
				prevGhost.rect.h !== ghostRect.h
			) {
				setGhost({ id: s.id, rect: ghostRect });
			}
		};
		const onUp = (): void => {
			const s = dragState.current;
			if (!s) return;
			dragState.current = null;
			const g = ghostRef.current;
			setGhost(null);
			setDragRect(null);
			if (g && s.moved && activeRef.current) {
				const moved = activeRef.current.widgets.find(w => w.id === s.id);
				if (moved) {
					const rect = {
						x: Math.round(g.rect.x),
						y: Math.round(g.rect.y),
						w: Math.round(g.rect.w),
						h: Math.round(g.rect.h),
					};
					const withMoved = activeRef.current.widgets.map(w => (w.id === s.id ? { ...w, pos: rect } : w));
					const resolved = resolveCollisions(withMoved, { ...moved, pos: { ...g.rect } }, s.id);
					updateBoard(activeRef.current.id, { widgets: resolved });
				}
			}
		};
		const onBlur = (): void => {
			if (dragState.current) {
				dragState.current = null;
				setGhost(null);
				setDragRect(null);
			}
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [pointerToPx, updateBoard]);

	const onPointerDown = useCallback(
		(e: ReactPointerEvent, w: BoardWidget, mode: "move" | ResizeMode): void => {
			if (!activeRef.current) return;
			try {
				(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
			} catch {
				// capture unsupported
			}
			const startPx = pointerToPx(e.clientX, e.clientY);
			dragState.current = {
				id: w.id,
				mode,
				from: { ...w.pos },
				start: { x: startPx.x, y: startPx.y },
				moved: false,
			};
		},
		[pointerToPx],
	);

	const pinWidget = useCallback((w: BoardWidget): void => {
		tapFeedback();
		try {
			const api = (window as unknown as { electronAPI?: { pinWidget?(payload: unknown): Promise<unknown> } })
				.electronAPI;
			const resolved = resolveBoardWidget(w);
			const def = resolved?.def;
			const data = resolved?.data ?? w.data;
			const widget = def?.code
				? {
						type: def.type,
						label: def.label ?? def.type,
						...(def.description ? { description: def.description } : {}),
						fields: def.fields,
						defaults: def.defaults(),
						...(def.tone ? { tone: def.tone } : {}),
						code: def.code,
					}
				: undefined;
			void api?.pinWidget?.({
				title: w.title,
				type: def?.type ?? w.type,
				data,
				w: w.pos.w,
				h: w.pos.h,
				...(widget ? { widget } : {}),
			});
		} catch {
			// plain browser — no desktop bridge
		}
	}, []);

	const addWidget = useCallback(
		(type: string): void => {
			const cur = activeRef.current;
			if (!cur) return;
			const wgt = makeAndPlace(cur.widgets, type);
			updateBoard(cur.id, { widgets: [...cur.widgets, wgt] });
		},
		[updateBoard],
	);
	const removeWidget = useCallback(
		(id: string): void => {
			const cur = activeRef.current;
			if (!cur) return;
			updateBoard(cur.id, { widgets: cur.widgets.filter(w => w.id !== id) });
		},
		[updateBoard],
	);
	const renameWidget = useCallback(
		(id: string, title: string): void => {
			const cur = activeRef.current;
			if (!cur) return;
			updateBoard(cur.id, { widgets: cur.widgets.map(w => (w.id === id ? { ...w, title } : w)) });
		},
		[updateBoard],
	);
	const updateWidgetData = useCallback(
		(id: string, patch: Record<string, unknown>): void => {
			const cur = activeRef.current;
			if (!cur) return;
			updateBoard(cur.id, {
				widgets: cur.widgets.map(w => (w.id === id ? { ...w, data: { ...w.data, ...patch } } : w)),
			});
		},
		[updateBoard],
	);
	const upgradeSample = useCallback(
		(id: string): void => {
			const cur = activeRef.current;
			if (!cur) return;
			const widget = cur.widgets.find(w => w.id === id);
			if (!widget) return;
			const upgraded = upgradeSampleWidget(widget);
			if (!upgraded) return;
			tapFeedback();
			updateBoard(cur.id, { widgets: cur.widgets.map(w => (w.id === id ? upgraded : w)) });
			setFocusWidget(f => (f && f.id === id ? upgraded : f));
		},
		[updateBoard],
	);

	const sleep = (ms: number): Promise<void> => {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, ms);
		return promise;
	};
	const runGenerate = async (): Promise<void> => {
		const text = genText.trim();
		if (!text || !rpc || genBusy || !active) return;
		setGenBusy(true);
		setGenError(null);
		let baseline = "";
		try {
			const pre = (await rpc.request("board.list")) as { boards?: unknown[] } | null;
			if (Array.isArray(pre?.boards)) baseline = JSON.stringify(pre.boards);
		} catch {
			// ignore
		}
		try {
			const res = (await rpc.request("session.create", { cwd })) as { sessionId: string };
			const prompt = `${text}。把生成的组件加进当前看板「${active.title}」（board id: ${active.id}）：先 board get 该 id 拿到现有组件列表，在现有组件基础上追加/修改本次生成的，再用 board save 整体写回（保留现有组件，不要新建看板、不要动其他看板）。`;
			await rpc.request("session.send", {
				sessionId: res.sessionId,
				text: prompt,
				displayContext: detectClientSurface(),
			});
			const deadline = Date.now() + 180_000;
			let changed = false;
			while (Date.now() < deadline) {
				await sleep(4000);
				try {
					const res2 = (await rpc.request("board.list")) as { boards?: BoardData[] } | null;
					if (Array.isArray(res2?.boards) && JSON.stringify(res2.boards) !== baseline) {
						const clean = ensureBuiltinSeeds(restoreBuiltinBoards(res2.boards.map(sanitizeBoard)));
						lastSyncedSigRef.current = JSON.stringify(clean);
						setBoards(clean);
						try {
							localStorage.setItem(BOARDS_KEY, JSON.stringify(clean));
						} catch {
							// ignore
						}
						changed = true;
						break;
					}
				} catch {
					// keep polling
				}
			}
			if (!changed) {
				setGenError(t("settings.boardGenerateTimeout"));
			} else {
				setGenOpen(false);
				setGenText("");
			}
		} catch (err) {
			setGenError(t("settings.boardGenerateFail", { error: err instanceof Error ? err.message : String(err) }));
		} finally {
			setGenBusy(false);
		}
	};

	const liveWidgets = useMemo(() => {
		if (!active) return [];
		if (!ghost) return active.widgets;
		const moved = active.widgets.find(w => w.id === ghost.id);
		if (!moved) return active.widgets;
		return resolveCollisions(active.widgets, { ...moved, pos: ghost.rect }, ghost.id);
	}, [active, ghost]);

	const surfaceHeight = useMemo(() => {
		if (liveWidgets.length === 0) return undefined;
		return Math.max(...liveWidgets.map(w => w.pos.y + w.pos.h)) + 28;
	}, [liveWidgets]);

	if (!active) {
		const home = (
			<BoardHome
				boards={boards}
				onOpen={openBoard}
				onCreate={createBoard}
				onFork={forkAndOpen}
				onDelete={removeBoard}
				onChatCreate={text => onChatCreate?.(text)}
			/>
		);
		return (
			<div className="gui-board">
				<div className={leaving === "home" ? "gui-view-leave" : "gui-view-enter"}>{home}</div>
			</div>
		);
	}

	const boardView = (
		<div className="gui-board">
			<WorkspacePageHeader
				icon="stack"
				title={
					<span className="gui-board-title-wrap">
						<input
							className="gui-board-title"
							value={active.title}
							readOnly={active.builtin === true}
							onChange={e => updateBoard(active.id, { title: e.target.value })}
							aria-label={t("settings.boardTitle")}
						/>
						{active.builtin && <span className="gui-board-badge-ro">{t("settings.boardExample")}</span>}
						{statusNote && <span className="gui-board-saved">{statusNote}</span>}
					</span>
				}
				onBack={openBoardHome}
				actions={
					<div className="gui-board-actions">
						{active.builtin && (
							<button type="button" className="gui-btn" onClick={() => forkAndOpen(active)}>
								<Icon name="file-copy" className="h-4 w-4" />
								<span>{t("settings.boardFork")}</span>
							</button>
						)}
						{!active.builtin && (
							<button
								type="button"
								className={`gui-tool-btn${editMode ? " gui-tool-btn--active" : ""}`}
								title={t("settings.boardEdit")}
								aria-label={t("settings.boardEdit")}
								onClick={() => {
									setEditMode(v => !v);
									setSelectedWidgetId(null);
								}}
							>
								<Icon name="pencil" className="h-4 w-4" />
							</button>
						)}
						<button
							type="button"
							className="gui-tool-btn"
							onClick={() => organizeBoard(active.id)}
							title={t("settings.boardOrganize")}
							aria-label={t("settings.boardOrganize")}
						>
							<Icon name="layout-column" className="h-4 w-4" />
						</button>
						<button
							type="button"
							className="gui-tool-btn"
							onClick={refreshBoards}
							title={t("settings.boardRefresh")}
							aria-label={t("settings.boardRefresh")}
						>
							<Icon name="refresh" className="h-4 w-4" />
						</button>
						<button
							type="button"
							className={`gui-btn${genBusy ? " gui-btn--busy" : ""}`}
							disabled={active.builtin === true || genBusy}
							title={active.builtin ? t("settings.boardBuiltin") : t("settings.boardGenerate")}
							aria-label={t("settings.boardGenerate")}
							onClick={() => setGenOpen(true)}
						>
							<MorphIcon
								icon={genBusy ? LoaderCircleIconData : BotIconData}
								size={16}
								spring="snappy"
								reducedMotion="user"
								className="h-4 w-4"
							/>
							<span>{t("settings.boardGenerate")}</span>
						</button>
					</div>
				}
			/>
			<div className="gui-board-canvas" ref={canvasRef}>
				<div
					className="gui-board-surface"
					style={
						{
							width: BASE_W,
							height: surfaceHeight,
							transform: `scale(${canvasScale})`,
							"--board-scale": String(canvasScale),
						} as CSSProperties
					}
				>
					{active.widgets.length === 0 && (
						<div className="gui-board-empty">
							<div className="gui-board-empty-title">{t("settings.boardEmptyTitle")}</div>
							<div className="gui-board-empty-desc">{t("settings.boardEmptyDesc")}</div>
							<button type="button" className="gui-btn" onClick={() => setEditMode(true)}>
								<Icon name="add-circle" className="h-4 w-4" />
								{t("settings.boardAddWidget")}
							</button>
						</div>
					)}
					{ghost && (
						<div
							className="gui-board-ghost"
							style={{
								width: ghost.rect.w,
								height: ghost.rect.h,
								transform: `translate(${ghost.rect.x}px, ${ghost.rect.y}px)`,
							}}
						/>
					)}
					{liveWidgets.map(w => {
						const resolved = resolveBoardWidget(w);
						if (!resolved) return null;
						const { def, data } = resolved;
						const sample = sampleTag(w);
						const staticSample = sample !== null && !sample.interactive;
						const dimmed = ghost !== null && ghost.id !== w.id;
						const dragging = dragRect?.id === w.id;
						const rect = dragging ? dragRect.rect : w.pos;
						return (
							<BoardCanvasCard
								key={w.id}
								widget={w}
								boardId={active.id}
								def={def}
								data={data}
								staticSample={staticSample}
								dimmed={dimmed}
								dragging={dragging}
								selected={editMode && selectedWidgetId === w.id}
								editMode={editMode}
								running={runningId === w.id}
								rect={rect}
								onSelect={setSelectedWidgetId}
								onPointerDown={onPointerDown}
								onRun={runTask}
								onFocus={openFocus}
								onPin={pinWidget}
								onDelete={removeWidget}
								onViewTask={widgetHasTask(w.data) ? openTaskModal : undefined}
								onUpdateData={updateWidgetData}
								onSendPrompt={
									onChatCreate
										? (widget, text, payload) => {
												const suffix =
													payload !== undefined
														? `\n\n${typeof payload === "string" ? payload : JSON.stringify(payload)}`
														: "";
												onChatCreate(`${widget.title ? `[${widget.title}] ` : ""}${text}${suffix}`);
											}
										: undefined
								}
								onUpgradeSample={upgradeSample}
							/>
						);
					})}
				</div>
			</div>
			{genOpen && !genBusy && (
				<DialogFrame
					open
					label={t("settings.boardGenerate")}
					onClose={() => setGenOpen(false)}
					className="gui-board-gen-dialog"
				>
					<div className="gui-board-gen">
						<p className="gui-board-gen-desc">{t("settings.boardGeneratePlaceholder")}</p>
						<textarea
							className="gui-board-gen-input"
							value={genText}
							placeholder={t("settings.boardGeneratePlaceholder")}
							autoFocus
							rows={4}
							onChange={e => setGenText(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void runGenerate();
							}}
						/>
						{genError && <p className="gui-board-gen-error">{genError}</p>}
						<div className="gui-cron-form-actions">
							<button type="button" className="gui-btn" onClick={() => setGenOpen(false)}>
								{t("settings.cancel")}
							</button>
							<button
								type="button"
								className="gui-btn gui-board-gen-send"
								disabled={!genText.trim()}
								onClick={() => void runGenerate()}
							>
								<Icon name="robot" className="h-4 w-4" />
								{t("settings.boardGenerateSend")}
							</button>
						</div>
					</div>
				</DialogFrame>
			)}
			{editMode && (
				<WidgetEditor
					boards={boards}
					activeId={active.id}
					selectedId={selectedWidgetId}
					onUpdate={updateWidgetData}
					onRename={renameWidget}
					onDelete={removeWidget}
					onAdd={addWidget}
					onClose={() => {
						setEditMode(false);
						setSelectedWidgetId(null);
					}}
				/>
			)}
			{taskModalWidget && (
				<TaskModal
					task={taskModalWidget.data.task as WidgetTask}
					update={patch => updateWidgetData(taskModalWidget.id, patch)}
					onClose={() => setTaskModalId(null)}
				/>
			)}
			{focusWidget && (
				<div
					ref={focusRef}
					className={`gui-board-focus${focusEnteredCls ? " gui-board-focus--entered" : ""}${focusClosing ? " gui-board-focus--closing" : ""}`}
					role="dialog"
					aria-modal="true"
					aria-label={focusWidget.title.trim() || t("settings.widgetTitle")}
					onClick={closeFocus}
				>
					<div
						className="gui-board-focus-card"
						data-tone="default"
						style={{ ...focusCardSize(), viewTransitionName: boardSurfaceName(focusWidget.id) }}
						onClick={e => e.stopPropagation()}
					>
						<div className="gui-board-focus-head">
							<input
								className="gui-board-focus-title"
								value={focusWidget.title}
								readOnly={active.builtin === true}
								onChange={e => renameWidget(focusWidget.id, e.target.value)}
								aria-label={t("settings.widgetTitle")}
							/>
							<div className="gui-board-focus-actions">
								{hasTask(focusWidget.data) && (
									<button
										type="button"
										className={`gui-tool-btn${runningId === focusWidget.id ? " gui-tool-btn--running" : ""}`}
										title={t("settings.widgetRun")}
										aria-label={t("settings.widgetRun")}
										onClick={() => runTask(focusWidget)}
									>
										<MorphIcon
											icon={runningId === focusWidget.id ? LoaderCircleIconData : PlayIconData}
											size={14}
											spring="snappy"
											reducedMotion="user"
											className="h-3.5 w-3.5"
										/>
									</button>
								)}
								{focusStaticSample && (
									<button
										type="button"
										className="gui-tool-btn"
										title={t("settings.widgetMakeInteractiveHint")}
										aria-label={t("settings.widgetMakeInteractive")}
										onClick={() => upgradeSample(focusWidget.id)}
									>
										<Icon name="sparkling" className="h-3.5 w-3.5" />
									</button>
								)}
								<CardMenuButton
									onPin={() => pinWidget(focusWidget)}
									onDelete={() => {
										removeWidget(focusWidget.id);
										closeFocus();
									}}
									onViewTask={widgetHasTask(focusWidget.data) ? () => openTaskModal(focusWidget) : undefined}
								/>
								<button
									type="button"
									className="gui-tool-btn"
									onClick={closeFocus}
									aria-label={t("settings.close")}
								>
									<Icon name="close" className="h-4 w-4" />
								</button>
							</div>
						</div>
						<div className="gui-board-focus-body">
							{(() => {
								const Comp = focusResolved?.def.Component;
								if (!Comp) return null;
								return (
									<WidgetFit>
										<WidgetErrorBoundary>
											<Comp
												data={focusResolved?.data ?? focusWidget.data}
												update={patch => {
													updateWidgetData(focusWidget.id, patch);
													setFocusWidget(f => (f ? { ...f, data: { ...f.data, ...patch } } : f));
												}}
												sendPrompt={
													onChatCreate
														? (text, payload) => {
																const suffix =
																	payload !== undefined
																		? `\n\n${typeof payload === "string" ? payload : JSON.stringify(payload)}`
																		: "";
																onChatCreate(
																	`${focusWidget.title ? `[${focusWidget.title}] ` : ""}${text}${suffix}`,
																);
															}
														: undefined
												}
												allowRepeatSubmit
											/>
										</WidgetErrorBoundary>
									</WidgetFit>
								);
							})()}
						</div>
						{focusStaticSample && <SampleNote onUpgrade={() => upgradeSample(focusWidget.id)} />}
					</div>
				</div>
			)}
		</div>
	);

	return (
		<div className="gui-board">
			<div className={leaving === "board" ? "gui-view-leave" : "gui-view-enter"}>{boardView}</div>
		</div>
	);
}

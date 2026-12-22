import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { RpcClient } from "@musepi/client-core";
import { SlidingNumber, type TranslationKey, t } from "@musepi/client-core";
import { FILE_WORKSPACE_SURFACE } from "@musepi/client-core/src/lib/file-workspace";
import { selectLaunchablePanelTabs, selectPanelTabComponent } from "@musepi/client-core/src/lib/slot-core";
import { SlotComponentHost } from "@musepi/client-core/src/lib/slot-host-engine";
import { extTabGlyph, extTabMorphPair, surfaceMorphPair } from "@musepi/client-core/src/lib/surface-glyphs";
import {
	readHiddenSurfaces,
	readSurfaceOrder,
	SURFACES,
	type SurfaceDescriptor,
	type SurfaceProps,
	surfaceById,
	surfaceLaneHidden,
	surfaceVisible,
	writeHiddenSurfaces,
	writeSurfaceOrder,
} from "@musepi/client-core/src/lib/surfaces/registry";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { RIGHT_RAIL_SLOT } from "@musepi/client-ui-layout/client";
import { bindingKeys, Icon, type IconName, useFloatingMenu } from "@musepi/client-ui-primitives";
import { RailTooltip } from "@musepi/client-ui-primitives/src/client/RailTooltip";
import { restrictToYAxis } from "@musepi/client-ui-settings-form";
import {
	PanelRightClose as PanelRightCloseIconData,
	PanelRightOpen as PanelRightOpenIconData,
	SquareTerminal as SquareTerminalIconData,
	Terminal as TerminalIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * RightRail — the right-edge 44px icon rail, driven by the surface registry:
 * ① toolbar from the registry; ② primary-group surfaces render as icons,
 *    secondary-group surfaces fold into the "…" overflow menu (rail 过载治理);
 * ③ has-content items hidden when empty; ④ width starts from
 * defaultWidthFraction and persists. Keyboard (Mod+1..N / Mod+E / Mod+Shift+E)
 * stays in App/ChatView, not duplicated here.
 */
export function RightRail({
	rpc,
	sessionId,
	cwd,
	rightPanelOpen,
	terminalOpen,
	onToggleTerminal,
	onSelect,
	onSelectNew,
	onToggleRightPanel,
	openSurfaces,
	lane,
	extTabs = [],
}: {
	rpc: RpcClient | null;
	sessionId?: string | null;
	cwd?: string;
	rightPanelOpen: boolean;
	/** Bottom terminal dock state: the toggle lives in the right rail,
	 *  not the header. */
	terminalOpen: boolean;
	onToggleTerminal?(): void;
	onSelect(tool: string): void;
	/** Middle-click / ⌘-click on a rail item: open another instance of that
	 *  surface rather than focusing the one already open (M1.12). Optional so a
	 *  caller without a tab model still renders the rail. */
	onSelectNew?(tool: string): void;
	onToggleRightPanel?(): void;
	/** 有打开 tab 的表面（tab-primary 模型）：喂给 has-content 回退规则。 */
	openSurfaces?: ReadonlySet<string>;
	/** The open session's lane; a bot/room conversation hides the
	 *  workspace-shaped panes that would open onto nothing. */
	lane?: "workbench" | "bot";
	/** Extension panel-tab slots (panel.tab.*). Launchable items render after
	 *  the built-in surfaces; on-demand content is opened by its provider. */
	extTabs?: import("@musepi/client-core/src/lib/slot-registry").SlotComponent[];
}): ReactNode {
	// 顺序（目录级）
	const [order, setOrder] = useState<string[]>(() => readSurfaceOrder(cwd));
	// 用户隐藏的表面（目录级）：rail 不渲染，⌘ 跳转跳过；已打开的面板不强制关闭
	const [hidden, setHidden] = useState<string[]>(() => readHiddenSurfaces());
	const [overflowOpen, setOverflowOpen] = useState(false);
	// 右键隐藏菜单的锚点（复用 ContextMenu；与拖拽/序号互斥，无需额外状态机）
	const [hideMenu, setHideMenu] = useState<{ x: number; y: number; id: string } | null>(null);
	const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
	const railRef = useRef<HTMLElement | null>(null);
	// Nav-axis overflow fold (user: 更多按钮只在高度不够时显示). When every
	// surface fits the rail height, render all (incl. secondary) as icons;
	// only a rail shorter than the item stack folds secondary into the "…".
	const [railFits, setRailFits] = useState(false);
	const ctx: SurfaceProps = useMemo(
		() => ({ rpc, sessionId, cwd, openSurfaces, ...(lane ? { lane } : {}) }),
		[rpc, sessionId, cwd, openSurfaces, lane],
	);
	const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
	const hideSurface = useCallback((id: string) => {
		setHideMenu(null);
		setHidden(prev => {
			if (prev.includes(id)) return prev;
			const next = [...prev, id];
			writeHiddenSurfaces(next);
			return next;
		});
	}, []);
	const restoreSurface = useCallback((id: string) => {
		setHidden(prev => {
			if (!prev.includes(id)) return prev;
			const next = prev.filter(x => x !== id);
			writeHiddenSurfaces(next);
			return next;
		});
	}, []);

	const fileWorkspaceAvailable = selectPanelTabComponent(extTabs, FILE_WORKSPACE_SURFACE) !== undefined;
	const notesAvailable = selectPanelTabComponent(extTabs, "notes") !== undefined;
	const artifactsAvailable = selectPanelTabComponent(extTabs, "artifacts") !== undefined;
	const gitAvailable = selectPanelTabComponent(extTabs, "git") !== undefined;
	const jobsAvailable = selectPanelTabComponent(extTabs, "jobs") !== undefined;
	const reviewAvailable = selectPanelTabComponent(extTabs, "review") !== undefined;
	const trajectoryAvailable = selectPanelTabComponent(extTabs, "trajectory") !== undefined;
	// 注册表顺序 → 渲染项（过滤隐藏与 has-content 不可见；未知/扩展追加在尾）
	// tertiary surfaces are tab hosts opened by their owner (e.g. one agent's
	// session tab), never rail entries.
	const items = useMemo(() => {
		const ordered: Array<{
			id: string;
			s: import("@musepi/client-core/src/lib/surfaces/registry").SurfaceDescriptor;
		}> = [];
		for (const id of order) {
			const s = surfaceById(id);
			if (!s || s.group === "tertiary") continue;
			if (id === FILE_WORKSPACE_SURFACE && !fileWorkspaceAvailable) continue;
			if (id === "notes" && !notesAvailable) continue;
			if (id === "artifacts" && !artifactsAvailable) continue;
			if (id === "git" && !gitAvailable) continue;
			if (id === "jobs" && !jobsAvailable) continue;
			if (id === "review" && !reviewAvailable) continue;
			if (id === "trajectory" && !trajectoryAvailable) continue;
			if (hiddenSet.has(id)) continue;
			if (!surfaceVisible(s, ctx)) continue;
			ordered.push({ id, s });
		}
		for (const s of SURFACES) {
			if (s.group === "tertiary") continue;
			if (s.id === FILE_WORKSPACE_SURFACE && !fileWorkspaceAvailable) continue;
			if (s.id === "notes" && !notesAvailable) continue;
			if (s.id === "artifacts" && !artifactsAvailable) continue;
			if (s.id === "git" && !gitAvailable) continue;
			if (s.id === "jobs" && !jobsAvailable) continue;
			if (s.id === "review" && !reviewAvailable) continue;
			if (s.id === "trajectory" && !trajectoryAvailable) continue;
			if (!order.includes(s.id) && !hiddenSet.has(s.id) && surfaceVisible(s, ctx)) {
				ordered.push({ id: s.id, s });
			}
		}
		return ordered;
	}, [
		order,
		hiddenSet,
		ctx,
		fileWorkspaceAvailable,
		notesAvailable,
		artifactsAvailable,
		gitAvailable,
		jobsAvailable,
		reviewAvailable,
		trajectoryAvailable,
	]);
	const hiddenItems = useMemo(() => {
		const out: Array<{ id: string; s: SurfaceDescriptor }> = [];
		for (const id of hidden) {
			const s = surfaceById(id);
			if (
				s &&
				// A surface this lane cannot show must not be offered back here:
				// restoring it would unhide an icon that still cannot open.
				!surfaceLaneHidden(s, ctx.lane) &&
				(id !== FILE_WORKSPACE_SURFACE || fileWorkspaceAvailable) &&
				(id !== "notes" || notesAvailable) &&
				(id !== "artifacts" || artifactsAvailable) &&
				(id !== "git" || gitAvailable) &&
				(id !== "jobs" || jobsAvailable) &&
				(id !== "review" || reviewAvailable) &&
				(id !== "trajectory" || trajectoryAvailable)
			)
				out.push({ id, s });
		}
		return out;
	}, [
		hidden,
		ctx,
		fileWorkspaceAvailable,
		notesAvailable,
		artifactsAvailable,
		gitAvailable,
		jobsAvailable,
		reviewAvailable,
		trajectoryAvailable,
	]);

	// Only launchable extension tabs render as primary items after the built-ins.
	const extItems = useMemo(
		() => selectLaunchablePanelTabs(extTabs).map(item => ({ id: `ext:${item.slot}`, item })),
		[extTabs],
	);

	// primary → rail 图标；secondary → 折叠菜单
	const primaryItems = useMemo(() => items.filter(({ s }) => s.group === "primary"), [items]);
	const secondaryItems = useMemo(() => items.filter(({ s }) => s.group !== "primary"), [items]);
	// When the rail fits everything, show the whole order as icons (state
	// changes); otherwise keep the primary axis and fold secondary into "…".
	const railItems = railFits ? items : primaryItems;
	const foldedItems = railFits ? [] : secondaryItems;

	const persist = useCallback(
		(next: string[]) => {
			setOrder(next);
			writeSurfaceOrder(next, cwd);
		},
		[cwd],
	);

	// Drag reorder (openchamber ContextPanelRail parity, @dnd-kit): the
	// pointer must travel ≥8px to arm a drag, so a click never starts one;
	// touch waits 200ms/6px. The move resolves against the FULL order —
	// secondary surfaces and ones above the fold keep their relative slots.
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
	);
	const onDragEnd = (e: DragEndEvent): void => {
		const active = String(e.active.id);
		const over = e.over ? String(e.over.id) : null;
		setDragging(false);
		if (!over || active === over) return;
		const from = order.indexOf(active);
		const to = order.indexOf(over);
		if (from === -1 || to === -1) return;
		persist(arrayMove(order, from, to));
	};
	const [dragging, setDragging] = useState(false);

	// ⌘/Ctrl hold-to-reveal order numbers (openchamber
	// RAIL_NUMBER_HOLD_DELAY_MS parity): ⌘1..8 jumps the nth rail icon, but
	// the mapping is invisible. Hold the modifier half a second and the
	// digits paint on the icons; releasing, losing focus, or actually
	// pressing a digit with the modifier dismisses them until the next hold.
	const [revealNumbers, setRevealNumbers] = useState(false);
	useEffect(() => {
		const HOLD_MS = 500;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let consumed = false;
		const held = new Set<string>();
		const modHeld = (): boolean => held.has("meta") || held.has("control");
		const disarm = (): void => {
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			setRevealNumbers(false);
		};
		const update = (): void => {
			if (modHeld()) {
				if (!consumed && timer === null) timer = setTimeout(() => setRevealNumbers(true), HOLD_MS);
			} else {
				consumed = false;
				disarm();
			}
		};
		const onKeyDown = (e: KeyboardEvent): void => {
			held.add(e.key.toLowerCase());
			// A digit with the modifier IS the shortcut — consume the badges
			// for this hold (app.tsx owns the actual jump).
			if (modHeld() && e.key.length === 1 && e.key >= "0" && e.key <= "9") {
				consumed = true;
				disarm();
				return;
			}
			update();
		};
		const onKeyUp = (e: KeyboardEvent): void => {
			held.delete(e.key.toLowerCase());
			update();
		};
		const onBlur = (): void => {
			held.clear();
			consumed = false;
			disarm();
		};
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("blur", onBlur);
			if (timer !== null) clearTimeout(timer);
		};
	}, []);

	// Git changed-files badge: a live count on the git
	// rail icon. Same RPC + 15s cadence as the session info card — the panel shows the
	// same fact in words a few pixels away, so no second source of truth.
	// Paths deduped (a file can be staged AND modified again).
	const [gitChanges, setGitChanges] = useState<number | null>(null);
	useEffect(() => {
		if (!rpc || !cwd) {
			setGitChanges(null);
			return;
		}
		let cancelled = false;
		const load = (): void => {
			void rpc
				.request<{
					staged?: { path: string }[];
					unstaged?: { path: string }[];
					untracked?: { path: string }[];
					error?: string;
				}>("git.status", { cwd })
				.then(res => {
					if (cancelled) return;
					if (res?.error) {
						setGitChanges(null);
						return;
					}
					const seen = new Set<string>();
					for (const f of [...(res?.staged ?? []), ...(res?.unstaged ?? []), ...(res?.untracked ?? [])]) {
						seen.add(f.path);
					}
					setGitChanges(seen.size);
				})
				.catch(() => {});
		};
		load();
		const id = window.setInterval(load, 15_000);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, [rpc, cwd]);

	// One hover tooltip for the whole rail (a single portal, not one per
	// icon): tracks the hovered button + which surface it is.
	const [tip, setTip] = useState<{ anchor: HTMLElement; id: string } | null>(null);
	// The collapse/expand control is not a registry surface, so its hint is the
	// action label plus the LIVE binding: the panel toggle is
	// rebindable, and a hardcoded chord would lie after a change in 设置 →
	// 快捷键. The anchor is its own state because hovering it must replace — not
	// stack with — a surface tooltip.
	const [collapseAnchor, setCollapseAnchor] = useState<HTMLElement | null>(null);
	const [terminalHovered, setTerminalHovered] = useState(false);
	const [hoveredExtSlot, setHoveredExtSlot] = useState<string | null>(null);

	// Nav-axis overflow measure: enable edge feathering only while the icon
	// column actually scrolls (short windows); a permanent mask would dim
	// the first/last icons for everyone.
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [feathered, setFeathered] = useState(false);
	useEffect(() => {
		const el = scrollRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const update = (): void => setFeathered(el.scrollHeight > el.clientHeight + 1);
		update();
		const ro = new ResizeObserver(update);
		ro.observe(el);
		return () => ro.disconnect();
	}, [items.length, extItems.length, railFits]);

	// Does the whole surface stack fit the rail height? Drives the fold
	// (see railItems). Uses a per-item height so the decision never
	// oscillates from the render it controls.
	useEffect(() => {
		const el = railRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ITEM_H = 34; // 32px button + 2px column gap
		const TOP_CONTROLS_H = 82; // collapse + terminal + divider + padding
		const PAD = 12; // group vertical padding (6+6)
		const update = (): void => {
			const count = items.length + extItems.length;
			setRailFits(TOP_CONTROLS_H + PAD + count * ITEM_H <= el.clientHeight);
		};
		update();
		const ro = new ResizeObserver(update);
		ro.observe(el);
		return () => ro.disconnect();
	}, [items.length, extItems.length]);

	// 折叠菜单（"…"）：走全局唯一的浮层实现（useFloatingMenu —— portal 到
	// React root + fixed 定位 + 翻转/夹取 + 两阶段入场 + 外部点击/Esc 关闭 +
	// 单开互斥）。此前是 rail 内部 `position:absolute; right:48px` 的盒子，
	// 而 `.gui-right-rail` 是 `overflow:hidden` 的 44px 卡片：菜单被裁成不可见，
	// 点开等于什么都不发生（用户报告）。
	const overflowMenu = useFloatingMenu(overflowOpen, setOverflowOpen, {
		className: "gui-right-rail-overflow",
		anchor: overflowBtnRef.current,
		// 贴着窗口右缘的栏：flyout 向左展开，而不是向下（向下会被视口夹成一条）。
		side: "left",
		gap: 8,
	});

	return (
		<aside
			ref={railRef}
			className={`gui-right-rail${rightPanelOpen ? "" : " gui-right-rail--closed"}`}
			aria-label={t("general.rightRail")}
		>
			{/* Top utility controls: collapse/expand sits first at the top of the
			 * rail (matching the left panel's top toggle) with the terminal dock
			 * toggle directly beneath it, separated from the surface launchers. */}
			<div className="gui-right-rail-group gui-right-rail-top">
				<button
					type="button"
					className="gui-right-rail-btn gui-right-rail-collapse"
					data-collapsed={rightPanelOpen ? "false" : "true"}
					data-bot-manage-open={lane === "bot" ? "" : undefined}
					aria-label={
						lane === "bot"
							? t("agents.botManageOpen")
							: rightPanelOpen
								? t("general.collapseRightPanel")
								: t("general.expandRightPanel")
					}
					onPointerEnter={event => setCollapseAnchor(event.currentTarget)}
					onPointerLeave={event => {
						const left = event.currentTarget;
						setCollapseAnchor(current => (current === left ? null : current));
					}}
					onFocus={event => setCollapseAnchor(event.currentTarget)}
					onBlur={() => setCollapseAnchor(null)}
					onClick={() => onToggleRightPanel?.()}
				>
					<MorphIcon
						icon={rightPanelOpen ? PanelRightCloseIconData : PanelRightOpenIconData}
						size={16}
						spring="snappy"
						reducedMotion="user"
						className="h-4 w-4"
					/>
				</button>
				<button
					type="button"
					className={`gui-right-rail-btn${terminalOpen ? " gui-right-rail-btn--active" : ""}`}
					title={t("general.toggleTerminal")}
					aria-label={t("general.toggleTerminal")}
					aria-pressed={terminalOpen}
					onPointerEnter={() => setTerminalHovered(true)}
					onPointerLeave={() => setTerminalHovered(false)}
					onFocus={() => setTerminalHovered(true)}
					onBlur={() => setTerminalHovered(false)}
					onClick={() => onToggleTerminal?.()}
				>
					<MorphIcon
						icon={terminalOpen || terminalHovered ? TerminalIconData : SquareTerminalIconData}
						size={16}
						spring="snappy"
						reducedMotion="user"
						className="h-4 w-4"
						aria-hidden
					/>
				</button>
			</div>
			<div className="gui-right-rail-divider" aria-hidden="true" />
			{/* The single navigation axis (VSCode Activity-Bar unification).
			 * Scrolls when a short window cannot fit every view; edges
			 * feather only while overflowing. */}
			<div
				ref={scrollRef}
				className="gui-right-rail-group gui-right-rail-scroll"
				data-feathered={feathered ? "" : undefined}
			>
				<DndContext
					sensors={sensors}
					collisionDetection={closestCenter}
					modifiers={[restrictToYAxis]}
					onDragStart={() => setDragging(true)}
					onDragEnd={onDragEnd}
					onDragCancel={() => setDragging(false)}
				>
					<SortableContext items={railItems.map(({ id }) => id)} strategy={verticalListSortingStrategy}>
						{railItems.map(({ id, s }, index) => (
							<SortableRailItem
								key={id}
								id={id}
								s={s}
								orderNumber={index + 1}
								revealNumbers={revealNumbers}
								badgeCount={id === "git" ? gitChanges : null}
								dragging={dragging}
								onSelect={onSelect}
								onSelectNew={nextId => onSelectNew?.(nextId)}
								onHover={(anchor, hoverId) => setTip(anchor && hoverId ? { anchor, id: hoverId } : null)}
								onHideMenu={(id, x, y) => setHideMenu({ x, y, id })}
							/>
						))}
					</SortableContext>
				</DndContext>
				{extItems.map(({ id, item }) => {
					const pair = extTabMorphPair(item.slot);
					const Glyph = extTabGlyph(item.slot);
					const extKey = `${item.extensionId}:${item.slot}`;
					const isHovered = hoveredExtSlot === extKey;
					return (
						<button
							key={extKey}
							type="button"
							className="gui-right-rail-btn"
							title={item.label ?? item.slot}
							aria-label={item.label ?? item.slot}
							onPointerEnter={() => setHoveredExtSlot(extKey)}
							onPointerLeave={() => setHoveredExtSlot(curr => (curr === extKey ? null : curr))}
							onFocus={() => setHoveredExtSlot(extKey)}
							onBlur={() => setHoveredExtSlot(curr => (curr === extKey ? null : curr))}
							onClick={() => onSelect(id)}
						>
							{pair ? (
								<MorphIcon
									icon={isHovered ? pair.hover : pair.idle}
									size={16}
									spring="snappy"
									reducedMotion="user"
									className="h-4 w-4"
									aria-hidden
								/>
							) : Glyph ? (
								<Glyph className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
							) : (
								<Icon name="plug" className="h-4 w-4" />
							)}
						</button>
					);
				})}
			</div>
			{foldedItems.length > 0 || hiddenItems.length > 0 ? (
				<div className="gui-right-rail-group">
					<button
						ref={overflowBtnRef}
						type="button"
						className={`gui-right-rail-btn${overflowOpen ? " gui-right-rail-btn--active" : ""}`}
						title={t("general.moreTools")}
						aria-label={t("general.moreTools")}
						aria-haspopup="menu"
						aria-expanded={overflowOpen}
						onClick={() => setOverflowOpen(v => !v)}
					>
						<Icon name="more" className="h-4 w-4" />
					</button>
					{overflowMenu.renderMenu(
						<div
							role="menu"
							aria-orientation="vertical"
							// Esc 由 useFloatingMenu 统一处理（它同时 preventDefault 认领
							// 按键，见 docs/gui/implementation.md §Escape ownership）；
							// 这里只管方向键遍历与 Enter 激活。
							onKeyDown={e => {
								const buttons = Array.from(
									e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"),
								);
								if (buttons.length === 0) return;
								const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
								if (e.key === "ArrowDown") {
									e.preventDefault();
									buttons[(idx + 1) % buttons.length]!.focus();
								} else if (e.key === "ArrowUp") {
									e.preventDefault();
									buttons[(idx - 1 + buttons.length) % buttons.length]!.focus();
								} else if (e.key === "Enter" || e.key === " ") {
									const active = document.activeElement as HTMLButtonElement | null;
									if (active?.getAttribute("role") === "menuitem") {
										e.preventDefault();
										active.click();
									}
								}
							}}
						>
							{foldedItems.map(({ id, s }) => (
								<button
									key={id}
									type="button"
									role="menuitem"
									className="gui-right-rail-overflow-item"
									onClick={() => {
										onSelect(id);
										setOverflowOpen(false);
									}}
								>
									<Icon name={s.icon as IconName} className="h-3.5 w-3.5" />
									<span>{t(s.label as TranslationKey)}</span>
								</button>
							))}
							{hiddenItems.length > 0 && (
								<>
									<div className="gui-right-rail-overflow-label" aria-hidden="true">
										{t("general.showHiddenSurfaces")}
									</div>
									{hiddenItems.map(({ id, s }) => (
										<button
											key={id}
											type="button"
											role="menuitem"
											className="gui-right-rail-overflow-item"
											onClick={() => {
												restoreSurface(id);
												setOverflowOpen(false);
											}}
										>
											<Icon name={s.icon as IconName} className="h-3.5 w-3.5" />
											<span>{t(s.label as TranslationKey)}</span>
										</button>
									))}
								</>
							)}
						</div>,
					)}
				</div>
			) : null}
			<div className="gui-right-rail-spacer" />
			<div className="gui-right-rail-group">
				<SlotComponentHost rpc={rpc} slot={RIGHT_RAIL_SLOT} sessionId={sessionId} cwd={cwd} />
			</div>
			<RailTooltip
				anchor={collapseAnchor ?? tip?.anchor ?? null}
				label={
					collapseAnchor
						? rightPanelOpen
							? t("general.collapseRightPanel")
							: t("general.expandRightPanel")
						: tip
							? surfaceById(tip.id)?.label
							: undefined
				}
				description={collapseAnchor ? undefined : tip ? surfaceById(tip.id)?.description : undefined}
				extra={
					collapseAnchor || tip?.id !== "git" || !gitChanges
						? null
						: t("general.changedFilesWithCount", { count: gitChanges })
				}
				keys={collapseAnchor ? bindingKeys("toggle-panel") : undefined}
				suppressed={dragging}
			/>
			{hideMenu && (
				<ContextMenu
					x={hideMenu.x}
					y={hideMenu.y}
					open
					onClose={() => setHideMenu(null)}
					items={[{ label: t("general.hideSurface"), onSelect: () => hideSurface(hideMenu.id) }]}
				/>
			)}
		</aside>
	);
}

// ── Sortable rail item (openchamber ContextPanelRailItem parity) ──────────
// The whole icon button is the drag activator: it carries no nested buttons
// or inputs, and the 8px activation constraint keeps a click a click. The
// badge corner shows either the live git changed-files count or, while the
// ⌘/Ctrl modifier is held, the digit that jumps to this surface.
// Launcher semantics (dsh 0.2.0 parity, user 2026-09-29): a rail button
// OPENS its surface (open-or-focus via upsert) — it is not bound to the tab
// instance, so it carries no active emphasis: hover + tooltip + badges only.
function SortableRailItem({
	id,
	s,
	orderNumber,
	revealNumbers,
	badgeCount,
	dragging,
	onSelect,
	onSelectNew,
	onHideMenu,
	onHover,
}: {
	id: string;
	s: SurfaceDescriptor;
	orderNumber: number;
	revealNumbers: boolean;
	badgeCount: number | null;
	dragging: boolean;
	onSelect(id: string): void;
	/** Middle-click / ⌘-click: another instance rather than open-or-focus. */
	onSelectNew(id: string): void;
	/** Right-click: open the hide menu for this surface. */
	onHideMenu(id: string, x: number, y: number): void;
	onHover(anchor: HTMLElement | null, hoverId: string | null): void;
}): ReactNode {
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
	const [hovered, setHovered] = useState(false);
	const label = t(s.label as TranslationKey);
	const displayBadge = badgeCount != null && badgeCount > 0 ? (badgeCount > 99 ? "99+" : String(badgeCount)) : null;
	const badgeAria = badgeCount ? t("general.changedFilesWithCount", { count: badgeCount }) : null;
	const morphPair = surfaceMorphPair(id);
	// A launcher button opens its surface; the modifier means "another one of
	// these". Both live on one button rather than a separate affordance: the
	// modifier is how browsers open new tabs of a link, and the rail is the same
	// kind of thing.
	const openNew = (event: React.MouseEvent<HTMLButtonElement>): void => {
		if (event.button === 1 || event.metaKey || event.ctrlKey) {
			// Middle click also starts an autoscroll gesture on a draggable.
			event.preventDefault();
			onSelectNew(id);
		}
	};
	return (
		<div
			ref={setNodeRef}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			className={isDragging ? "gui-right-rail-item--dragging" : undefined}
		>
			<button
				type="button"
				{...attributes}
				{...listeners}
				className="gui-right-rail-btn"
				aria-label={badgeAria ? `${label}，${badgeAria}` : label}
				onClick={event => {
					// A modified click is the "new instance" gesture; letting it also
					// run the plain path would open one and then focus it again.
					if (event.button === 1 || event.metaKey || event.ctrlKey) {
						openNew(event);
						return;
					}
					onSelect(id);
				}}
				// Middle click does not synthesise onClick in every browser, and its
				// autoscroll default on a draggable is user-hostile either way.
				onAuxClick={openNew}
				onContextMenu={e => {
					e.preventDefault();
					onHideMenu(id, e.clientX, e.clientY);
				}}
				onMouseEnter={e => {
					setHovered(true);
					onHover(e.currentTarget, id);
				}}
				onMouseLeave={() => {
					setHovered(false);
					onHover(null, null);
				}}
				onFocus={e => {
					setHovered(true);
					onHover(e.currentTarget, id);
				}}
				onBlur={() => {
					setHovered(false);
					onHover(null, null);
				}}
			>
				{morphPair ? (
					<MorphIcon
						icon={hovered ? morphPair.hover : morphPair.idle}
						size={16}
						spring="snappy"
						reducedMotion="user"
						className="h-4 w-4"
						aria-hidden
					/>
				) : (
					<Icon name={s.icon as IconName} className="h-4 w-4" />
				)}
				{revealNumbers ? (
					<span className="gui-right-rail-badge gui-right-rail-badge--order" aria-hidden="true">
						{orderNumber}
					</span>
				) : displayBadge && badgeCount != null ? (
					<span className="gui-right-rail-badge gui-right-rail-badge--count" aria-hidden="true">
						<SlidingNumber value={badgeCount} format={n => (n > 99 ? "99+" : String(n))} />
					</span>
				) : null}
			</button>
		</div>
	);
}

import { t } from "@musepi/client-core";
import { timeFormatOptions } from "@musepi/client-core/src/lib/appearance";
import {
	buildMessageTree,
	flattenMessageTree,
	type MessageTreeNode,
	TREE_ICON,
	treeKindOf,
	treeTextOf,
	treeToolNameOf,
} from "@musepi/client-core/src/lib/message-tree";
import {
	isTrajectoryEventInRange,
	type RoundDurationMap,
	type TrajectoryEvent,
	trajectoryTurnKey,
} from "@musepi/client-core/src/lib/trajectory-data";
import { createTrajectoryDeriveCache, deriveTrajectoryTree } from "@musepi/client-core/src/lib/trajectory-derive";
import {
	durationText,
	TimelineOverview,
	type TimelineRange,
} from "@musepi/client-ui-conversation/src/client/TimelineOverview";
import { turnEndEventOf, turnUserEventOf } from "@musepi/client-ui-conversation/src/client/TurnMapCanvas";
import { Icon } from "@musepi/client-ui-primitives";
import { FadeScroll } from "@musepi/client-ui-primitives/client";
import {
	ChevronDown as ChevronDownIconData,
	ChevronRight as ChevronRightIconData,
	ChevronsUp as ChevronsUpIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

/** 令牌数紧凑化(1.2k / 45.6k / 1.8M)——与 transcript usage 行同语感。 */
function fmtTokens(n: number): string {
	return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n);
}

/** 分支树缩进硬上限(层级数):depth 只在真实分支点增长,但病态的深分支
 *  仍可能超出窄面板 — 封顶后更深的分支与父级对齐(行内已有 kind 图标区
 *  分层级关系)。 */
const TRAJ_MAX_INDENT = 6;

/** 时间轴跳转落点的顶部内缩(回合卡不贴列表上沿,避免被浮动层压住)。 */
const TURN_JUMP_INSET = 12;

/** git log --graph 同款车道 gutter 的几何上限:面板宽约 300px,车道再多
 *  就横向溢出——超过上限的车道折叠到最后一列(线条仍在,只是共列)。 */
const TRAJ_LANE_CAP = 6;
const TRAJ_LANE_W = 14;
const TRAJ_GUTTER_H = 26;

function trajLaneX(lane: number): number {
	return 8 + Math.min(lane, TRAJ_LANE_CAP) * TRAJ_LANE_W;
}

/** 树行左侧 git 式车道图:祖先车道竖线直通、父车道分叉折线汇入本节点圆点。
 *  行高可变(单行文本 26px 上下浮动),SVG 以 viewBox 固定高 + preserveAspectRatio
 *  none 拉伸——线条横向坐标不变,竖向拉伸不改变拓扑读法。 */
export function TreeGutter({
	width,
	lane,
	parentLane,
	ancestorLanes,
	hasChild,
	onPath,
	isLeaf,
}: {
	width: number;
	lane: number;
	parentLane: number | null;
	ancestorLanes: readonly number[];
	hasChild: boolean;
	onPath: boolean;
	isLeaf: boolean;
}): ReactNode {
	const ownX = trajLaneX(lane);
	const cy = TRAJ_GUTTER_H / 2;
	const fork = parentLane !== null && parentLane !== lane;
	const ownTop = parentLane !== null && !fork;
	const ownLaneCls = `traj-tree-line--${Math.min(lane, TRAJ_LANE_CAP)}`;
	return (
		<svg
			className={`traj-tree-gutter${onPath ? "" : " traj-tree-gutter--off"}`}
			width={width}
			viewBox={`0 0 ${width} ${TRAJ_GUTTER_H}`}
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			{ancestorLanes.map(l => (
				<line
					key={l}
					className={`traj-tree-line traj-tree-line--${Math.min(l, TRAJ_LANE_CAP)}`}
					x1={trajLaneX(l)}
					y1={0}
					x2={trajLaneX(l)}
					y2={TRAJ_GUTTER_H}
				/>
			))}
			{fork && parentLane !== null && (
				<path
					className={`traj-tree-line ${ownLaneCls}`}
					d={`M ${trajLaneX(parentLane)} 0 C ${trajLaneX(parentLane)} ${cy}, ${ownX} ${cy}, ${ownX} ${cy}`}
					fill="none"
				/>
			)}
			{ownTop && <line className={`traj-tree-line ${ownLaneCls}`} x1={ownX} y1={0} x2={ownX} y2={cy} />}
			{hasChild && (
				<line className={`traj-tree-line ${ownLaneCls}`} x1={ownX} y1={cy} x2={ownX} y2={TRAJ_GUTTER_H} />
			)}
			<circle
				className={`traj-tree-dot traj-tree-dot--${Math.min(lane, TRAJ_LANE_CAP)}${isLeaf ? " traj-tree-dot--leaf" : ""}`}
				cx={ownX}
				cy={cy}
				r={isLeaf ? 3.5 : 3}
			/>
		</svg>
	);
}

export interface TreeGraph {
	laneOf: Map<string, number>;
	parentOf: Map<string, MessageTreeNode | null>;
}

/** git log --graph 式车道分配:第一子继承父车道,其余子在首子整棵子树之后
 *  依次开新车道(显式栈模拟递归,深线性链不爆栈)。浮窗消息树与面板树模式
 *  共用同一份分配——两处渲染从此不可能给出不同的分叉形状。 */
export function computeTreeGraph(roots: readonly MessageTreeNode[]): TreeGraph {
	const laneOf = new Map<string, number>();
	const parentOf = new Map<string, MessageTreeNode | null>();
	const nextLane = { n: 0 };
	const stack: { children: readonly MessageTreeNode[]; i: number; lane: number; parent: MessageTreeNode }[] = [];
	const emit = (node: MessageTreeNode, inherited: number, parent: MessageTreeNode | null): void => {
		const lane = laneOf.get(node.id) ?? inherited;
		laneOf.set(node.id, lane);
		parentOf.set(node.id, parent);
		if (node.children.length > 0) stack.push({ children: node.children, i: 0, lane, parent: node });
	};
	for (const root of roots) {
		if (!laneOf.has(root.id)) {
			laneOf.set(root.id, nextLane.n++);
		}
		emit(root, laneOf.get(root.id)!, null);
	}
	while (stack.length > 0) {
		const f = stack[stack.length - 1]!;
		if (f.i >= f.children.length) {
			stack.pop();
			continue;
		}
		const i = f.i++;
		const child = f.children[i]!;
		if (i === 0) {
			emit(child, f.lane, f.parent);
		} else {
			const nl = nextLane.n++;
			laneOf.set(child.id, nl);
			emit(child, nl, f.parent);
		}
	}
	return { laneOf, parentOf };
}

export interface TreeGutterGeom {
	lane: number;
	parentLane: number | null;
	ancestorLanes: number[];
	hasChild: boolean;
}

/** 每行 gutter 几何量。ancestorLanes 只保留「在当前行之后仍有可见节点」的
 *  车道:父车道在子分支子树里只在分叉行出现折线,不应整段直通子树的每一行
 *  (那会画出一条不存在的延续线,看起来像错误的分叉)。 */
export function treeGutterGeometry(
	rows: readonly { node: MessageTreeNode }[],
	graph: TreeGraph,
): { byId: Map<string, TreeGutterGeom>; width: number } {
	const { laneOf, parentOf } = graph;
	const visibleIds = new Set(rows.map(r => r.node.id));
	const lastIdxByLane = new Map<number, number>();
	rows.forEach((r, i) => {
		lastIdxByLane.set(Math.min(laneOf.get(r.node.id) ?? 0, TRAJ_LANE_CAP), i);
	});
	const byId = new Map<string, TreeGutterGeom>();
	let maxLane = 0;
	rows.forEach(({ node }, i) => {
		const lane = laneOf.get(node.id) ?? 0;
		if (lane > maxLane) maxLane = lane;
		const parent = parentOf.get(node.id) ?? null;
		const parentVisible = parent !== null && visibleIds.has(parent.id);
		const parentLane = parentVisible ? (laneOf.get(parent!.id) ?? 0) : null;
		const parentGeom = parentVisible ? byId.get(parent!.id) : undefined;
		const ancestors = new Set<number>(parentGeom?.ancestorLanes ?? []);
		if (parentLane !== null && parentLane !== lane) ancestors.add(parentLane);
		if (parentGeom && parentGeom.lane !== lane) ancestors.add(parentGeom.lane);
		byId.set(node.id, {
			lane,
			parentLane,
			ancestorLanes: [...ancestors].filter(
				l =>
					Math.min(l, TRAJ_LANE_CAP) !== Math.min(lane, TRAJ_LANE_CAP) &&
					(lastIdxByLane.get(Math.min(l, TRAJ_LANE_CAP)) ?? -1) > i,
			),
			hasChild: node.children.some(c => visibleIds.has(c.id)),
		});
	});
	return { byId, width: 12 + (Math.min(maxLane, TRAJ_LANE_CAP) + 1) * TRAJ_LANE_W };
}

/** 单条轨迹事件行(折叠树展开后 + 无 onJumpToEntry 时的平铺回退)。
 *  点击行 = 选中进检视器;右上跳转按钮 = 跳转 transcript(事件不冒泡)。 */
function EventRow({
	ev,
	selected,
	dimmed,
	onSelect,
	onJumpToEntry,
	children,
}: {
	ev: TrajectoryEvent;
	selected: boolean;
	dimmed: boolean;
	onSelect(id: string | null): void;
	onJumpToEntry?: (entryId: string) => void;
	children?: ReactNode;
}): ReactNode {
	return (
		<div
			className="traj-row"
			data-trajectory-event={ev.id}
			role="button"
			tabIndex={0}
			aria-pressed={selected}
			onClick={() => onSelect(selected ? null : ev.id)}
			onKeyDown={e => {
				if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
				e.preventDefault();
				onSelect(selected ? null : ev.id);
			}}
		>
			<div
				className={`traj-event traj-event--${ev.kind}${selected ? " traj-event--selected" : ""}${dimmed ? " traj-event--dim" : ""}`}
			>
				<span className={`traj-tag traj-tag--${ev.kind}`}>
					{ev.kind === "tool" ? (
						<Icon name="hammer" className="h-2.5 w-2.5" />
					) : ev.kind === "system" ? (
						<Icon name="settings-3" className="h-2.5 w-2.5" />
					) : ev.kind === "advisor" ? (
						<Icon name="sparkling" className="h-2.5 w-2.5" />
					) : null}
					{ev.kind === "assistant"
						? "ASSISTANT"
						: ev.kind === "tool"
							? "TOOL"
							: ev.kind === "user"
								? "USER"
								: ev.kind === "advisor"
									? t("general.advisor").toUpperCase()
									: "SYSTEM"}
				</span>
				<div className="traj-content">
					{ev.kind === "tool" ? (
						<>
							<div className="traj-tool-name">{ev.title}</div>
							{ev.body && <pre className="traj-args">{ev.body}</pre>}
							{ev.result && (
								<pre className="traj-result">
									<span className="traj-result-arrow">→ </span>
									{ev.result}
								</pre>
							)}
						</>
					) : ev.kind === "system" ? (
						<>
							<div className="traj-text">
								{ev.title === "model_change"
									? t("settings.modelChanged")
									: ev.title === "tool_registry"
										? t("general.toolsUpdated")
										: t("settings.thinkingLevelChanged")}
							</div>
							{ev.body && <pre className="traj-args">{ev.body}</pre>}
						</>
					) : (
						<div className="traj-text">{ev.body ?? ev.title}</div>
					)}
				</div>
			</div>
			{children}
			{/* 跳转入口 = 独立箭头小按钮(不再包裹整行):整行点击 = 选中检视,
			 * 箭头点击 = 跳转 transcript。包裹式按钮此前把整行点击吞成跳转,
			 * 检视器永远点不出来的回归(2026-08-21 实测)。 */}
			{onJumpToEntry && ev.entryId ? (
				<button
					type="button"
					className="traj-event-jump"
					title={t("settings.trajectoryJump")}
					aria-label={t("settings.trajectoryJump")}
					onClick={e => {
						e.stopPropagation();
						onJumpToEntry(ev.entryId!);
					}}
				>
					<Icon name="arrow-right-s" className="traj-jump-icon" />
				</button>
			) : null}
		</div>
	);
}

/** 检视面板(DSH Trajectory 选择→检视 parity):选中记录的时刻/回合用时 +
 *  Input/Output/Thinking 明细。紧凑卡,复用 gui-ctx-stat 的数值字体。 */
function InspectorCard({
	ev,
	roundDurationMs,
	onClose,
}: {
	ev: TrajectoryEvent;
	roundDurationMs?: number;
	onClose(): void;
}): ReactNode {
	const kindLabel =
		ev.kind === "user"
			? t("settings.trajectoryUser")
			: ev.kind === "tool"
				? "TOOL"
				: ev.kind === "advisor"
					? t("general.advisor")
					: ev.kind === "system"
						? "SYSTEM"
						: "ASSISTANT";
	const timeText =
		ev.tsMs !== undefined
			? new Date(ev.tsMs).toLocaleString()
			: ev.timestamp
				? new Date(ev.timestamp).toLocaleString()
				: "—";
	const input = ev.kind === "user" ? ev.title : ev.kind === "tool" ? ev.body : "";
	const output = ev.kind === "tool" ? ev.result : ev.kind === "assistant" || ev.kind === "system" ? ev.body : "";
	// settled 回合的模型请求统计(wire AssistantMessage.usage/duration/ttft)。
	const rateText =
		ev.usage && ev.durationMs !== undefined && ev.durationMs > 100 && ev.usage.output > 0
			? `${((ev.usage.output / ev.durationMs) * 1000).toFixed(1)}/s`
			: undefined;

	return (
		<div className="traj-inspector">
			<div className="traj-inspector-head">
				<span className={`traj-tag traj-tag--${ev.kind}`}>{kindLabel}</span>
				<span className="traj-inspector-title">{ev.title}</span>
				<button
					type="button"
					className="traj-inspector-close"
					title={t("settings.trajectoryClose")}
					aria-label={t("settings.trajectoryClose")}
					onClick={onClose}
				>
					<Icon name="close" className="h-3 w-3" />
				</button>
			</div>
			<div className="traj-inspector-body">
				<div className="traj-inspector-grid">
					<div className="gui-ctx-stat">
						<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryTime")}</div>
						<div className="traj-inspector-value">{timeText}</div>
					</div>
					<div className="gui-ctx-stat">
						<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryTurns")}</div>
						<div className="traj-inspector-value">Turn {ev.pathTurnLabel ?? ev.pathTurn ?? ev.turn}</div>
					</div>
					{roundDurationMs !== undefined && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryRoundDuration")}</div>
							<div className="traj-inspector-value">{durationText(roundDurationMs)}</div>
						</div>
					)}
					{ev.tsMs !== undefined && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryClock")}</div>
							<div className="traj-inspector-value">
								{new Date(ev.tsMs).toLocaleTimeString(undefined, timeFormatOptions())}
							</div>
						</div>
					)}
					{/* settled 回合的模型请求统计(wire AssistantMessage 原样携带)。 */}
					{ev.usage && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryTokens")}</div>
							<div className="traj-inspector-value">
								{fmtTokens(ev.usage.input + ev.usage.cacheWrite)}↑ {fmtTokens(ev.usage.output)}↓
								{ev.usage.cacheRead > 0 ? ` ☍${fmtTokens(ev.usage.cacheRead)}` : ""}
							</div>
						</div>
					)}
					{ev.usage && ev.ttftMs !== undefined && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryTtft")}</div>
							<div className="traj-inspector-value">{(ev.ttftMs / 1000).toFixed(1)}s</div>
						</div>
					)}
					{ev.durationMs !== undefined && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryRequestDuration")}</div>
							<div className="traj-inspector-value">{durationText(ev.durationMs)}</div>
						</div>
					)}
					{rateText !== undefined && (
						<div className="gui-ctx-stat">
							<div className="gui-ctx-stat-v text-[11px]">{t("settings.trajectoryRate")}</div>
							<div className="traj-inspector-value">{rateText}</div>
						</div>
					)}
				</div>
				{input !== undefined && input !== "" && (
					<div className="traj-inspector-block">
						<div className="traj-inspector-block-label">{t("settings.trajectoryInput")}</div>
						<pre className="traj-inspector-pre">{input}</pre>
					</div>
				)}
				{output !== undefined && output !== "" && (
					<div className="traj-inspector-block">
						<div className="traj-inspector-block-label">{t("settings.trajectoryOutput")}</div>
						<pre className="traj-inspector-pre">{output}</pre>
					</div>
				)}
			</div>
		</div>
	);
}

/** 分支树单行(第二层):缩进层级 + kind 图标 + 预览 + 子分支角标(点击折叠)
 *  + 悬停操作(user 节点 = 重答;其他节点 = 纯切换;fork 新会话)。
 *  branchAt 语义按 kind 分派:user 消息锚触发"定位父级 + 回填草稿"的
 *  重答,assistant/工具锚 leaf 直接落到该节点(= 切换到此分支)。
 *  当前叶脉冲高亮,活动路径全亮,路径外淡显——与第一层 BranchBar
 *  同一 id 空间(view key)。 */
export function TreeNodeRow({
	node,
	depth,
	isLeaf,
	onPath,
	childCount,
	isCollapsed,
	onToggleCollapse,
	onJump,
	onBranchTo,
	onSwitchTo,
	onForkAt,
	gutter,
	branchActionLabel,
}: {
	node: MessageTreeNode;
	depth: number;
	isLeaf: boolean;
	onPath: boolean;
	childCount: number;
	isCollapsed: boolean;
	onToggleCollapse(id: string): void;
	onJump(id: string): void;
	/** git 式车道图(在行首渲染):给了 gutter 就不再用深度缩进——
	 *  车道本身表达层级,缩进只会让行首对不齐。 */
	gutter?: ReactNode;
	/** user 行动作的标签:面板树用「重答」(替换草稿),浮窗消息树用「撤回」
	 *  (守卫回填)——同一 branchAt 原语、两种意图,标签必须跟随意图走。 */
	branchActionLabel?: string;
	/** user 消息节点:branchAt 重答(定位父级 + 回填草稿)。 */
	onBranchTo?(id: string): void;
	/** 非 user 节点:branchAt 即纯切换(leaf 落到该节点,不回填草稿)。 */
	onSwitchTo?(id: string): void;
	onForkAt?(id: string): void;
}): ReactNode {
	const kind = treeKindOf(node.entry);
	return (
		<div
			className={`traj-trow${onPath ? "" : " traj-trow--off"}${isLeaf ? " traj-trow--leaf" : ""}`}
			style={gutter ? undefined : { paddingLeft: Math.min(depth, TRAJ_MAX_INDENT) * 14 }}
			data-trajectory-entry={node.id}
		>
			{gutter}
			<button
				type="button"
				className="traj-trow-main"
				onClick={() => onJump(node.id)}
				title={t("settings.trajectoryJump")}
			>
				<Icon
					name={(TREE_ICON[kind] ?? "file-list-2") as Parameters<typeof Icon>[0]["name"]}
					className={`h-3 w-3 flex-shrink-0 gui-mtree-icon gui-mtree-icon--${kind}`}
				/>
				<span className="traj-trow-text">
					{treeTextOf(node.entry) || (kind === "toolResult" ? (treeToolNameOf(node.entry) ?? "") : "")}
				</span>
			</button>
			{childCount > 1 && (
				<button
					type="button"
					className={`traj-trow-badge${isCollapsed ? " traj-trow-badge--closed" : ""}`}
					title={isCollapsed ? t("transcript.trajectoryExpandBranch") : t("transcript.trajectoryCollapseBranch")}
					aria-label={
						isCollapsed ? t("transcript.trajectoryExpandBranch") : t("transcript.trajectoryCollapseBranch")
					}
					onClick={() => onToggleCollapse(node.id)}
				>
					{childCount}
				</button>
			)}
			{(onBranchTo || onSwitchTo || onForkAt) && (
				<span className="traj-trow-actions">
					{/* branchAt 按 kind 分派:user 锚 = 重答(父级 + 草稿);
					    其他锚 = 纯切换(leaf 落节点,不回填)——与地图右键菜单
					    的「切换/重答」双操作同一语义,不再用一个「重答」按钮
					    包两种行为。 */}
					{onBranchTo && kind === "user" && (
						<button
							type="button"
							className="traj-trow-action"
							title={branchActionLabel ?? t("transcript.branchReAnswerHere")}
							aria-label={branchActionLabel ?? t("transcript.branchReAnswerHere")}
							onClick={() => onBranchTo(node.id)}
						>
							<Icon name="git-branch" className="h-3 w-3" />
						</button>
					)}
					{onSwitchTo && kind !== "user" && (
						<button
							type="button"
							className="traj-trow-action"
							title={t("transcript.mapSwitchBranch")}
							aria-label={t("transcript.mapSwitchBranch")}
							onClick={() => onSwitchTo(node.id)}
						>
							<Icon name="arrow-right-s" className="h-3 w-3" />
						</button>
					)}
					{onForkAt && (
						<button
							type="button"
							className="traj-trow-action"
							title={t("transcript.forkSessionHere")}
							aria-label={t("transcript.forkSessionHere")}
							onClick={() => onForkAt(node.id)}
						>
							<Icon name="git-fork" className="h-3 w-3" />
						</button>
					)}
				</span>
			)}
		</div>
	);
}

export function TrajectoryView({
	entries,
	fullEntries,
	/** 激活路径过滤后的条目(ChatView leaf-walk):时间线模式与统计
	 *  只呈现"当前这条分支"的轮次——回退/切分支后兄弟分支的轮属于
	 *  树视图,不属于会话在视内容。null = 拓扑不可信,回退全量(旧行为)。
	 *  分支树模式始终用全量(它本身就是分支结构视图)。 */
	pathEntries,
	fullLoading,
	fullError,
	onLoadOlderHistory,
	modelId,
	roundDurations,
	onJumpToEntry,
	leafId,
	activePathIds,
	onBranchTo,
	onSwitchTo,
	onForkAt,
}: {
	entries: readonly unknown[];
	/** 当前已累积的历史窗口；提供时覆盖 entries，并按需向前增长。 */
	fullEntries?: readonly unknown[] | null;
	/** 激活路径过滤集(见上方解构注释);null = 不过滤。 */
	pathEntries?: readonly unknown[] | null;
	/** 下一页历史正在加载。 */
	fullLoading?: boolean;
	/** 更早历史不可达或加载失败——显示降级提示与重试入口。 */
	fullError?: boolean;
	/** 挂载或重试时只请求下一页，不做全量补全。 */
	onLoadOlderHistory?: () => void;
	modelId?: string;
	/** daemon agent_end 冻结的整轮用时(Map 或持久化 [ms,ms][] 形态)。 */
	roundDurations?: RoundDurationMap;
	/** Jump the transcript to an entry id (ChatView wiring). Absent =
	 *  flat event list without jump affordances (backward compatible). */
	onJumpToEntry?: (entryId: string) => void;
	/** Layer-2 分支树模式:当前叶子(view key id;null/undefined = 尾部)。
	 *  与 activePathIds 一起驱动行高亮/淡显。 */
	leafId?: string | null;
	/** 活动路径(根→叶)上的条目 id 集;未提供 = 全部视为在路径上。 */
	activePathIds?: ReadonlySet<string>;
	/** branchAt 重答:把会话叶移到该节点并回填编辑器(TUI navigateTree parity)。
	 *  仅作用于 user 消息节点(树行按 kind 分派);非 user 节点用 onSwitchTo。 */
	onBranchTo?(id: string): void;
	/** branchAt 纯切换:leaf 落到该节点、不回填草稿。仅作用于非 user 节点
	 *  (assistant/工具锚天然落在节点本身,没有 user 锚的父级重定位语义)。 */
	onSwitchTo?(id: string): void;
	/** forkAt:从该节点分叉新会话。 */
	onForkAt?(id: string): void;
}): ReactNode {
	const [mode, setModeState] = useState<"timeline" | "tree">("timeline");
	// 挂载时先推进一页；store 在无更早历史或请求在途时直接返回。
	useEffect(() => {
		onLoadOlderHistory?.();
	}, [onLoadOlderHistory]);
	// startTransition:时间线↔分支树互切是整列表 mount(超长会话上万行),
	// 可中断渲染让切换即时响应,配合行级 content-visibility 跳过屏外布局。
	// isPending 驱动顶部细进度条——切换立即有"正在响应"的反馈,不再像卡死。
	const [modePending, startModeTransition] = useTransition();
	const setMode = (next: "timeline" | "tree"): void => {
		startModeTransition(() => setModeState(next));
	};
	// P1-11:memo 依赖每个流式帧都换引用(snapshot 每帧 spread 新数组、
	// leafWalk 沿 snap.entries 重建 → 新 Set、roundDurations 每帧新数组),
	// 全靠 deriveTrajectoryTree 内部的增量缓存消化:对象身份找公共前缀,
	// 断点续派生只重跑增量片段;零变更帧返回上次结果引用。memo 本身仍
	// 每帧重入,但热路径退化为 O(n) 指针比对(~µs 级),文本派生只落在
	// 新增条目上(契约测试 probe 计数桩钉死)。
	const deriveCacheRef = useRef(createTrajectoryDeriveCache());
	const treeInput = fullEntries ?? entries;
	// 时间线/统计跟随激活路径(回退/切分支后只呈现当前分支的轮);
	// 分支树模式保留全量——它展示的就是整棵分支结构。
	const timelineInput = pathEntries ?? treeInput;
	const { turns, stats } = useMemo(
		() => deriveTrajectoryTree(timelineInput, roundDurations, activePathIds, deriveCacheRef.current),
		[timelineInput, roundDurations, activePathIds],
	);
	// 折叠的 turn 集合。长会话(事件数 > 阈值)默认全部折叠——时间线首帧
	// 只挂轮头(164 个)而不是上万事件行,切进轨迹视图不再卡一整帧。
	// 派生默认值用 render 期调整(React 官方 derived-state 模式):数据
	// 身份变化(尾窗→全量)时重算一次;用户手动的展开/折叠不因此重置。
	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
	const collapseKeyRef = useRef<unknown>(null);
	const collapseEntries = timelineInput;
	if (collapseKeyRef.current !== collapseEntries) {
		collapseKeyRef.current = collapseEntries;
		const eventCount = turns.reduce((n, g) => n + g.events.length, 0);
		if (eventCount > 400) setCollapsed(new Set(turns.map(trajectoryTurnKey)));
	}
	// 检视器选中记录(id;null = 未选中)。close 走 inspectorClosing 播退场,
	// selectedId 只在动画结束(unmount 前的 finishClose)才清空——弹窗保持
	// 挂载到 gui-menu-out 播完(DialogFrame/Pop 的 --closing 同款模式)。
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [inspectorClosing, setInspectorClosing] = useState(false);
	// Overview 时间轴拖拽区间(聚焦模式;null = 全量)。
	const [range, setRange] = useState<TimelineRange | null>(null);
	// 文本搜索(两模式共用一个查询):时间线按组命中置灰、树模式按节点命中
	// 过滤(祖先保留)。此前面板没有任何文本搜索——定位消息只能靠浮窗树或
	// Ctrl+F,三处入口各说各话。
	const [query, setQuery] = useState("");
	// 区间跳转落点 turn(一次性脉冲高亮)。
	const [flashTurn, setFlashTurn] = useState<string | null>(null);
	// 事件列表滚动容器(区间→列表自动定位跳转)。
	const listRef = useRef<HTMLDivElement | null>(null);
	// 树模式:已折叠节点集 + 展平行(buildMessageTree 按 parentId 投影)。
	const [collapsedNodes, setCollapsedNodes] = useState<ReadonlySet<string>>(new Set());
	const treeRoots = useMemo(() => buildMessageTree(treeInput), [treeInput]);
	const treeRows = useMemo(() => {
		const rows: { node: MessageTreeNode; depth: number }[] = [];
		// Iterative pre-order: a linear session's parent→child chain is one node
		// per message (thousands deep with the full transcript paged in) — the
		// recursive walk overflowed the call stack.
		const stack: { node: MessageTreeNode; depth: number }[] = [];
		for (let i = treeRoots.length - 1; i >= 0; i--) stack.push({ node: treeRoots[i]!, depth: 0 });
		while (stack.length > 0) {
			const { node, depth } = stack.pop()!;
			rows.push({ node, depth });
			if (collapsedNodes.has(node.id)) continue;
			// Depth counts BRANCHES, not messages: a single-child chain (the
			// linear message flow) keeps its parent's depth — incrementing
			// per level made every record indent +14px until rows walked
			// off the panel edge (user: 每个记录都缩进最后都超出界面).
			// Real branch points (siblings > 1) open the next level.
			const childDepth = node.children.length > 1 ? depth + 1 : depth;
			for (let i = node.children.length - 1; i >= 0; i--) {
				stack.push({ node: node.children[i]!, depth: childDepth });
			}
		}
		return rows;
	}, [treeRoots, collapsedNodes]);
	// 树模式搜索行:忽略折叠(命中节点可能藏在折叠子树里),保留命中节点及其
	// 祖先(读得出这条消息在树里的位置)。深度与常态行同口径(分支点才加深)。
	const searchTreeRows = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return null;
		const all = flattenMessageTree(treeRoots);
		const keep = new Set<string>();
		for (let i = all.length - 1; i >= 0; i--) {
			const row = all[i]!;
			if (treeTextOf(row.node.entry).toLowerCase().includes(needle) || row.node.children.some(c => keep.has(c.id))) {
				keep.add(row.node.id);
			}
		}
		return all
			.filter(row => keep.has(row.node.id))
			.map(row => ({ node: row.node, depth: Math.min(row.depth, TRAJ_MAX_INDENT) }));
	}, [treeRoots, query]);
	// 树模式渐进挂载:首帧只挂前 300 行,哨兵(600px 预取)进视口再追加
	// 500——一万行的 DOM 构建不再全堵在切换那一帧。数据身份变化时复位。
	const [treeVisible, setTreeVisible] = useState(300);
	const treeRowsKeyRef = useRef<unknown>(null);
	if (treeRowsKeyRef.current !== treeRows) {
		treeRowsKeyRef.current = treeRows;
		if (treeVisible !== 300) setTreeVisible(300);
	}
	const visibleTreeRows = treeRows.length > treeVisible ? treeRows.slice(0, treeVisible) : treeRows;
	const treeHasMore = treeRows.length > treeVisible;
	// 搜索时渲染过滤行(全量展开命中路径),否则常态渐进挂载行。
	const renderedTreeRows = searchTreeRows ?? visibleTreeRows;
	const treeSentinelRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!treeHasMore) return;
		const el = treeSentinelRef.current;
		const scroller = listRef.current;
		if (!el || !scroller) return;
		const io = new IntersectionObserver(
			entries => {
				if (entries.some(e => e.isIntersecting)) setTreeVisible(v => v + 500);
			},
			{ root: scroller, rootMargin: "600px" },
		);
		io.observe(el);
		return () => io.disconnect();
	}, [treeHasMore, mode, treeVisible]);
	// git log --graph 式车道(分配与几何提取为共享函数,浮窗消息树复用同一份):
	// 此前算出却从未渲染——列布局被扁平缩进列表取代后 laneOf 成了死代码,
	// 分支树读起来只剩缩进。
	const treeGraph = useMemo(() => computeTreeGraph(treeRoots), [treeRoots]);
	const treeGutterById = useMemo(() => treeGutterGeometry(renderedTreeRows, treeGraph), [renderedTreeRows, treeGraph]);
	// 性能:进入树模式时默认折叠非当前路径的多子分支(懒展开——折叠节点
	// 的子行只在展开后渲染)。以 leafId 作会话标识,切会话重新播种。
	const seededCollapseFor = useRef<string | null>(null);
	useEffect(() => {
		if (mode !== "tree") return;
		const sessionKey = leafId ?? "";
		if (seededCollapseFor.current === sessionKey) return;
		seededCollapseFor.current = sessionKey;
		const ids = new Set<string>();
		// Iterative pre-order (deep linear chains overflow a recursive walk).
		const stack: MessageTreeNode[] = [];
		for (let i = treeRoots.length - 1; i >= 0; i--) stack.push(treeRoots[i]!);
		while (stack.length > 0) {
			const node = stack.pop()!;
			if (node.children.length > 1 && activePathIds && !activePathIds.has(node.id)) ids.add(node.id);
			for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
		}
		setCollapsedNodes(ids);
	}, [mode, treeRoots, activePathIds, leafId]);

	// Esc 退出检视/聚焦(Esc 优先级:先清区间,再清选中——与模态键盘契约一致)。
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			if (range) setRange(null);
			else if (selectedId) beginInspectorClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [range, selectedId]);

	const turnDurationOf = (turn: number): number | undefined => turns.find(g => g.turn === turn)?.roundDurationMs;
	const selected = selectedId !== null ? turns.flatMap(g => g.events).find(e => e.id === selectedId) : undefined;

	// 检视弹窗显隐:beginInspectorClose 只播退场,动画结束(onAnimationEnd)才
	// 真正卸载——给 gui-menu-out 留出时长,匹配 DialogFrame 的 --closing 语义。
	const beginInspectorClose = (): void => setInspectorClosing(true);
	const finishInspectorClose = (): void => {
		setInspectorClosing(false);
		setSelectedId(null);
	};
	const selectEvent = (id: string | null): void => {
		if (id === null) {
			beginInspectorClose();
			return;
		}
		setInspectorClosing(false);
		setSelectedId(id);
	};

	// Overview 区间拖拽提交后:自动定位到第一个落在区间内的 turn——展开折叠
	// 的 target(否则 in-range 事件不可见),平滑滚动到其行头并脉冲高亮一次。
	// 调度用 rAF+setTimeout 双保险:窗口被遮挡/最小化时 rAF 暂停(页面 hidden),
	// 纯 rAF 调度会让跳转永远不执行,setTimeout 兜底保证功能在后台也完成。
	const afterPaint = (fn: () => void): void => {
		let done = false;
		const run = (): void => {
			if (done) return;
			done = true;
			fn();
		};
		requestAnimationFrame(() => requestAnimationFrame(run));
		setTimeout(run, 160);
	};
	useEffect(() => {
		if (!range) return;
		// 落点 = 区间内第一条事件(不是整轮起点):框选落在轮中段时只滚到轮头
		// 会让用户在视图里找不到刚框的那段落在哪。树模式本就按事件行定位。
		let firstTurn: string | null = null;
		let firstEventId: string | null = null;
		for (const group of turns) {
			const ev = group.events.find(ev => isTrajectoryEventInRange(ev, range.startMs, range.endMs));
			if (ev) {
				firstTurn = trajectoryTurnKey(group);
				firstEventId = ev.id;
				break;
			}
		}
		if (firstTurn === null) return;
		const target = firstTurn;
		const targetEventId = firstEventId;
		setCollapsed(prev => {
			if (!prev.has(target)) return prev;
			const next = new Set(prev);
			next.delete(target);
			return next;
		});
		setFlashTurn(target);
		setTimeout(() => setFlashTurn(cur => (cur === target ? null : cur)), 900);
		// Measure AFTER React commits the expansion: `setCollapsed` above is
		// async, so measuring in this tick reads the still-collapsed layout and
		// the scroll lands short (the rows that just opened shift the target
		// down). A double rAF waits for commit + layout.
		const scrollToRow = (row: HTMLElement): void => {
			const scroller = listRef.current;
			if (!scroller) return;
			// Scroll ONLY this list: `scrollIntoView` walks every scrollable
			// ancestor, which pushed the whole panel up out of place, and the row
			// landed flush against the edge.
			const offset =
				row.getBoundingClientRect().top -
				scroller.getBoundingClientRect().top +
				scroller.scrollTop -
				TURN_JUMP_INSET;
			scroller.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
		};
		const scrollToTarget = (attempts = 0): void => {
			const scroller = listRef.current;
			if (!scroller) return;
			if (mode === "tree") {
				// 树模式行 = entry 节点(带 data-trajectory-entry;顾问 custom
				// 条目不进消息树,回退到该轮首个树内事件——两者都折叠时该轮
				// 无挂载行,继续向后找)。渐进挂载下目标行可能还没挂:补全
				// 行数后经 rAF 重试,直到行提交(万行 mount 可能超过两帧)。
				for (const group of turns) {
					if (!group.events.some(ev => isTrajectoryEventInRange(ev, range.startMs, range.endMs))) continue;
					for (const ev of group.events) {
						if (ev.entryId === undefined) continue;
						const row = scroller.querySelector<HTMLElement>(
							`[data-trajectory-entry="${CSS.escape(ev.entryId)}"]`,
						);
						if (row) {
							scrollToRow(row);
							return;
						}
					}
				}
				if (treeRows.length > treeVisible && attempts < 30) {
					setTreeVisible(treeRows.length);
					afterPaint(() => scrollToTarget(attempts + 1));
				}
				return;
			}
			// 时间线模式:优先落到区间内第一条事件行(展开其所在轮后),找不到
			// 才回退轮头行。
			const eventRow =
				targetEventId !== null
					? scroller.querySelector<HTMLElement>(`[data-trajectory-event="${CSS.escape(targetEventId)}"]`)
					: null;
			if (eventRow) {
				scrollToRow(eventRow);
				return;
			}
			const row = scroller.querySelector<HTMLElement>(`[data-trajectory-turn="${CSS.escape(target)}"]`);
			if (row) scrollToRow(row);
		};
		afterPaint(() => scrollToTarget());
	}, [range, turns, mode]);

	const toggleTurn = (turnKey: string): void => {
		setCollapsed(prev => {
			const next = new Set(prev);
			if (next.has(turnKey)) next.delete(turnKey);
			else next.add(turnKey);
			return next;
		});
	};

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			{/* Timeline | Tree 切换(第二层):同一棵 entry 树的两个投影轴。 */}
			<div className="traj-mode-row">
				<div className="traj-mode-toggle" role="tablist">
					<button
						type="button"
						role="tab"
						aria-selected={mode === "timeline"}
						className={`traj-mode-btn${mode === "timeline" ? " traj-mode-btn--on" : ""}`}
						onClick={() => setMode("timeline")}
					>
						<Icon name="history" className="h-3 w-3" />
						{t("transcript.trajectoryModeTimeline")}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "tree"}
						className={`traj-mode-btn${mode === "tree" ? " traj-mode-btn--on" : ""}`}
						onClick={() => setMode("tree")}
					>
						<Icon name="git-branch" className="h-3 w-3" />
						{t("transcript.trajectoryModeTree")}
					</button>
				</div>
				{/* 长会话默认全折叠后的一键展开/折叠。 */}
				{mode === "timeline" && turns.length > 5 && (
					<button
						type="button"
						className="traj-fold-all"
						onClick={() => setCollapsed(collapsed.size > 0 ? new Set() : new Set(turns.map(trajectoryTurnKey)))}
					>
						<MorphIcon
							icon={collapsed.size > 0 ? ChevronDownIconData : ChevronsUpIconData}
							size={12}
							spring="snappy"
							reducedMotion="user"
							className="h-3 w-3"
						/>
						{collapsed.size > 0 ? t("transcript.trajectoryExpandAll") : t("transcript.trajectoryCollapseAll")}
					</button>
				)}
				{/* 文本搜索(两模式共用):时间线按事件命中置灰、树模式按节点命中
				    过滤。此前这里没有任何搜索入口——定位消息只能靠浮窗树。 */}
				<div className="tm-search" role="search" style={{ marginLeft: "auto" }}>
					<Icon name="search" className="h-3 w-3 shrink-0 text-[var(--color-text-muted)]" />
					<input
						className="tm-search-input"
						type="text"
						placeholder={t("settings.trajectorySearchPlaceholder")}
						value={query}
						onChange={e => setQuery(e.target.value)}
					/>
				</div>
			</div>
			{/* 视图切换中:startTransition 提交前显示不确定进度细条。 */}
			{modePending && <div className="traj-switch-bar" aria-hidden />}
			{/* 顶部统计(DSH Trajectory 同款):Duration / Turns / Calls / Model */}
			<div className="grid grid-cols-2 gap-1.5 px-2.5 pb-2 pt-2">
				<div className="gui-ctx-stat">
					<div className="gui-ctx-stat-v">{durationText(stats.durationSec * 1000)}</div>
					<div className="gui-ctx-stat-l">{t("settings.trajectoryDuration")}</div>
				</div>
				<div className="gui-ctx-stat">
					<div className="gui-ctx-stat-v">{stats.turns}</div>
					<div className="gui-ctx-stat-l">{t("settings.trajectoryTurns")}</div>
				</div>
				<div className="gui-ctx-stat">
					<div className="gui-ctx-stat-v">{stats.calls}</div>
					<div className="gui-ctx-stat-l">{t("settings.trajectoryCalls")}</div>
				</div>
				<div className="gui-ctx-stat">
					<div className="gui-ctx-stat-v truncate text-[11px]">{modelId ?? "—"}</div>
					<div className="gui-ctx-stat-l">{t("settings.trajectoryModel")}</div>
				</div>
			</div>
			{/* 下一页加载中：当前窗口保持可读，新条目到位后增量合并。 */}
			{fullLoading === true && <div className="traj-loading-note">{t("transcript.turnMapLoadingHistory")}</div>}
			{/* 历史不可达或加载失败时保留当前窗口，并停止自动分页。 */}
			{fullError === true && fullLoading !== true && (
				<div className="traj-loading-note traj-error-note">{t("settings.olderHistoryUnavailable")}</div>
			)}
			{/* Overview 时间轴:拖拽区间聚焦 / 悬停时刻提示 / 单击整轮。 */}
			{turns.length > 0 && (
				<div className="px-2.5 pb-1.5">
					<TimelineOverview turns={turns} selection={range} onSelectionChange={setRange} />
				</div>
			)}
			{/* 聚焦 chip:区间激活时显示,指示当前视图窗口,✕ 清除。 */}
			{range && (
				<div className="px-2.5 pb-1.5">
					<div className="traj-focus-chip">
						<Icon name="target" className="h-3 w-3 flex-shrink-0" />
						<span className="traj-focus-time">
							{t("settings.trajectoryFocus")}{" "}
							{new Date(range.startMs).toLocaleTimeString(undefined, timeFormatOptions())} –{" "}
							{new Date(range.endMs).toLocaleTimeString(undefined, timeFormatOptions())}
						</span>
						<button
							type="button"
							className="traj-focus-clear"
							title={t("settings.trajectoryClearFilter")}
							aria-label={t("settings.trajectoryClearFilter")}
							onClick={() => {
								setRange(null);
								beginInspectorClose();
							}}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					</div>
				</div>
			)}
			{/* 检视面板 = 悬浮浮层(绝对定位覆盖,不挤占事件列表):
			 * 保持挂载到退场动画播完(inspectorClosing),进出都走 token。 */}
			{(selected || inspectorClosing) && (
				<div
					className={`traj-inspector-overlay${inspectorClosing ? " traj-inspector-overlay--closing" : ""}`}
					onAnimationEnd={() => {
						if (inspectorClosing) finishInspectorClose();
					}}
				>
					{selected && (
						<InspectorCard
							ev={selected}
							roundDurationMs={turnDurationOf(selected.turn)}
							onClose={beginInspectorClose}
						/>
					)}
				</div>
			)}
			<FadeScroll
				scrollRef={el => {
					listRef.current = el;
				}}
				className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2.5 pb-3"
			>
				{mode === "tree" ? (
					renderedTreeRows.length === 0 ? (
						<p className="px-2 py-5 text-[12px] leading-relaxed text-[var(--color-text-faint)]">
							{t("settings.trajectoryEmpty")}
						</p>
					) : (
						<div className="flex flex-col">
							{renderedTreeRows.map(row => (
								<TreeNodeRow
									key={row.node.id}
									node={row.node}
									depth={row.depth}
									isLeaf={leafId != null && row.node.id === leafId}
									onPath={!activePathIds || activePathIds.has(row.node.id)}
									gutter={(() => {
										const g = treeGutterById.byId.get(row.node.id);
										return g ? (
											<TreeGutter
												width={treeGutterById.width}
												lane={g.lane}
												parentLane={g.parentLane}
												ancestorLanes={g.ancestorLanes}
												hasChild={g.hasChild}
												onPath={!activePathIds || activePathIds.has(row.node.id)}
												isLeaf={leafId != null && row.node.id === leafId}
											/>
										) : undefined;
									})()}
									childCount={row.node.children.length}
									isCollapsed={collapsedNodes.has(row.node.id)}
									onToggleCollapse={id =>
										setCollapsedNodes(prev => {
											const next = new Set(prev);
											if (next.has(id)) next.delete(id);
											else next.add(id);
											return next;
										})
									}
									onJump={onJumpToEntry ?? (() => {})}
									onBranchTo={onBranchTo}
									onSwitchTo={onSwitchTo}
									onForkAt={onForkAt}
								/>
							))}
							{/* 渐进挂载哨兵:进入视口(预取 600px)自动追加 500 行。 */}
							{!searchTreeRows && treeHasMore && <div ref={treeSentinelRef} className="traj-tree-sentinel" />}
						</div>
					)
				) : turns.length === 0 ? (
					<p className="px-2 py-5 text-[12px] leading-relaxed text-[var(--color-text-faint)]">
						{t("settings.trajectoryEmpty")}
					</p>
				) : (
					<div className="flex flex-col">
						{turns.map(group => {
							const turnKey = trajectoryTurnKey(group);
							const isCollapsed = collapsed.has(turnKey);
							const assistant = group.events.find(ev => ev.kind === "assistant");
							const toolCount = group.events.filter(ev => ev.kind === "tool").length;
							const firstTs = group.firstTs
								? new Date(group.firstTs).toLocaleTimeString(undefined, {
										hour: "2-digit",
										minute: "2-digit",
										second: "2-digit",
									})
								: "";
							const groupDuration =
								group.roundDurationMs ??
								(group.startMs && group.endMs ? group.endMs - group.startMs : undefined);
							const inRange =
								range === null ||
								group.events.some(ev => isTrajectoryEventInRange(ev, range.startMs, range.endMs));
							// 文本搜索命中(与地图搜索同口径:事件标题+正文):未命中组置灰,
							// 命中的组在搜索中视为展开(折叠态下命中行不可见 = 搜不到)。
							const queryNeedle = query.trim().toLowerCase();
							const queryHit =
								!queryNeedle ||
								group.events.some(ev => `${ev.title} ${ev.body ?? ""}`.toLowerCase().includes(queryNeedle));
							const dimmedGroup = !inRange || !queryHit;
							// 悬停双操作锚:重答 = 轮首 user 事件;切换 = 轮末事件
							// (与分支树行/地图右键同一套 branchAt 语义分派)。
							const reanswerAnchor = onBranchTo ? turnUserEventOf(group) : undefined;
							const switchAnchor = onSwitchTo ? turnEndEventOf(group) : undefined;
							return (
								<div
									key={turnKey}
									data-trajectory-turn={turnKey}
									className={`traj-turn-group${dimmedGroup ? " traj-turn-group--dim" : ""}${flashTurn === turnKey ? " traj-turn-group--flash" : ""}`}
								>
									<div className="traj-turn-headrow">
										<button
											type="button"
											className="traj-turn-head"
											aria-expanded={!isCollapsed}
											onClick={() => toggleTurn(turnKey)}
										>
											<MorphIcon
												icon={isCollapsed ? ChevronRightIconData : ChevronDownIconData}
												size={14}
												spring="snappy"
												reducedMotion="user"
												className="h-3.5 w-3.5 shrink-0 opacity-60"
											/>
											<span className="traj-turn-tag">
												{group.turn === 0
													? t("settings.trajectorySystemEvents")
													: t("transcript.turnMapTurnLabel", {
															turn: group.displayTurnLabel ?? group.displayTurn ?? group.turn,
														})}
											</span>
											<span className="traj-turn-summary">
												{assistant ? assistant.title : `${group.events.length} events`}
											</span>
											<span className="traj-turn-meta">
												{toolCount > 0 ? `${toolCount} ${t("settings.trajectoryCalls").toLowerCase()}` : ""}
												{groupDuration !== undefined
													? `${toolCount > 0 ? " · " : ""}${durationText(groupDuration)}`
													: ""}
												{firstTs ? ` · ${firstTs}` : ""}
											</span>
										</button>
										{/* 悬停双操作(与分支树行/地图右键同一语义):重答锚轮首
										    user 事件(branchAt 父级 + 草稿回填);切换锚轮末事件
										    (leaf 落到该分支末尾)。仅列出带 entryId 锚的动作。 */}
										{(onBranchTo || onSwitchTo) && (
											<span className="traj-trow-actions traj-turn-actions">
												{onBranchTo && reanswerAnchor?.entryId && (
													<button
														type="button"
														className="traj-trow-action"
														title={t("transcript.branchReAnswerHere")}
														aria-label={t("transcript.branchReAnswerHere")}
														onClick={() => onBranchTo(reanswerAnchor.entryId!)}
													>
														<Icon name="git-branch" className="h-3 w-3" />
													</button>
												)}
												{onSwitchTo && switchAnchor?.entryId && (
													<button
														type="button"
														className="traj-trow-action"
														title={t("transcript.mapSwitchBranch")}
														aria-label={t("transcript.mapSwitchBranch")}
														onClick={() => onSwitchTo(switchAnchor.entryId!)}
													>
														<Icon name="git-merge" className="h-3 w-3" />
													</button>
												)}
											</span>
										)}
									</div>
									{(!isCollapsed || (queryNeedle !== "" && queryHit)) && (
										<div className="traj-turn-events">
											{group.events.map(ev => (
												<EventRow
													key={ev.id}
													ev={ev}
													selected={selectedId === ev.id}
													dimmed={
														(range !== null &&
															!isTrajectoryEventInRange(ev, range.startMs, range.endMs)) ||
														(queryNeedle !== "" &&
															!`${ev.title} ${ev.body ?? ""}`.toLowerCase().includes(queryNeedle))
													}
													onSelect={selectEvent}
													onJumpToEntry={onJumpToEntry}
												>
													{ev.branch && (
														<span className="traj-branch-chip">
															<Icon name="git-fork" className="h-2.5 w-2.5" />
															{t("settings.trajectoryBranch")}
														</span>
													)}
												</EventRow>
											))}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</FadeScroll>
		</div>
	);
}

/**
 * Shared branch-tree rendering primitives (extracted from the trajectory
 * panel): git-style lane gutter, lane assignment and the tree row. The
 * trajectory panel and the floating message-tree locator render the same
 * fork shape from this one implementation.
 */
import { t } from "@musepi/client-core";
import {
	type MessageTreeNode,
	TREE_ICON,
	treeKindOf,
	treeTextOf,
	treeToolNameOf,
} from "@musepi/client-core/src/lib/message-tree";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";

/** 分支树缩进硬上限(层级数):depth 只在真实分支点增长,但病态的深分支
 *  仍可能超出窄面板 — 封顶后更深的分支与父级对齐(行内已有 kind 图标区
 *  分层级关系)。 */
export const TRAJ_MAX_INDENT = 6;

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

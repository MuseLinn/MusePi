/**
 * 移动端的会话树摘要条:面包屑(根→当前叶)、历史叶上的分叉提示、撤回后的
 * 撤销行。三件事共用一条 —— 手机上分别占一行会把转录挤掉两三行。
 *
 * 条本身在滚动容器之外(见 app.tsx 的 TranscriptPane),滚到任何位置都还
 * 知道"我在树的哪里",所以它不能依赖 `.tr-root` 的排版。
 *
 * 面包屑是否出现由 `shouldShowTreeNav` 决定:线性会话里它就是转录本身,
 * 列在顶上只是把同样的文字重排一遍。
 */
import { ChevronRight, GitFork, Undo2, X } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { shouldShowTreeNav, type TreeOutline } from "./tree-outline.js";

/** 面包屑最多显示的段数;更深的链只留最近的几段。 */
const MAX_CRUMBS = 5;

/**
 * 哪些 kind 值得当一段面包屑。
 *
 * 会话链里每一轮模型切换、思考档位变化、压缩都会留下一条簿记条目,它们
 * 不是对话内容,也不能作为"跳到这个节点"的落点。之前路径原样列出全部条目,
 * 于是深会话的面包屑末尾永远是
 * `compaction > model_change > thinking_level_change` —— 用户看到的第一反应
 * 是"这一行是什么东西",因为它报的全是内部事件名。
 *
 * 只保留真正可读、可跳的对话节点。`isBranchFormingEntry` 已经用同一套判断
 * 决定谁算分叉(见 transcript-content),这里沿用它的语义,避免两处各有一份
 * "什么算对话节点"的定义。
 */
const MESSAGE_KINDS = new Set(["user", "assistant", "toolResult", "bashExecution"]);

function isConversationCrumb(kind: string): boolean {
	return MESSAGE_KINDS.has(kind);
}

export interface TreeOutlineUndo {
	/** 撤回目标的消息文本(空串时只显示"已回退")。 */
	label: string;
	onUndo(): void;
	onDismiss(): void;
}

export function TreeOutlineNav({
	outline,
	undo = null,
	onJump,
}: {
	outline: TreeOutline;
	undo?: TreeOutlineUndo | null;
	onJump(entryId: string): void;
}): ReactNode {
	const showCrumbs = shouldShowTreeNav(outline);
	if (!showCrumbs && undo === null && !outline.leafIsHistorical) return null;
	// 簿记条目(模型切换、思考档位、压缩)不是对话节点,列出来只是把内部事件名
	// 摊在用户面前。当前叶若是簿记条目也一并去掉——它本来就不是可停留的点。
	const conversation = outline.path.filter(node => isConversationCrumb(node.kind));
	const source = conversation.length > 0 ? conversation : outline.path.slice(-1);
	const path = source;
	const capped = path.length > MAX_CRUMBS ? path.slice(-MAX_CRUMBS) : path;
	return (
		<div className="tr-tree-outline">
			{undo !== null && (
				<div className="tr-tree-outline-undo" role="region" aria-label={t("general.jumpedBack")}>
					<Undo2 size={13} className="tr-tree-outline-undo-icon" aria-hidden />
					<span className="tr-tree-outline-undo-text" title={undo.label}>
						{undo.label ? `${t("general.jumpedBack2")}: ${undo.label}` : t("general.jumpedBack")}
					</span>
					<button type="button" className="tr-tree-outline-undo-action" onClick={undo.onUndo}>
						{t("general.undo")}
					</button>
					<button
						type="button"
						className="tr-tree-outline-close"
						title={t("settings.dismiss")}
						aria-label={t("settings.dismiss")}
						onClick={undo.onDismiss}
					>
						<X size={12} aria-hidden />
					</button>
				</div>
			)}
			{outline.leafIsHistorical && (
				<div className="tr-tree-outline-hint" role="note">
					<GitFork size={12} aria-hidden />
					<span>
						{t("transcript.willForkNewBranchWithLabel", {
							label: outline.leafLabel || t("transcript.thisNode"),
						})}
					</span>
				</div>
			)}
			{showCrumbs && (
				<nav className="tr-tree-outline-crumbs" aria-label={t("transcript.sessionPath")}>
					{/* 说明这一行是什么。没有它,一排胶囊只是几个陌生的词;有了它,
					 * 同一排读作"我在会话树的哪条分支上"。图标是装饰性的,可访问名
					 * 由 nav 的 aria-label 提供。 */}
					<GitFork size={12} className="tr-tree-outline-lead" aria-hidden />
					{(outline.path.length > MAX_CRUMBS || !outline.complete) && (
						<span className="tr-tree-outline-more" aria-hidden>
							…
						</span>
					)}
					{capped.map((node, i) => (
						<span key={node.id} className="tr-tree-outline-crumb">
							{i > 0 && <ChevronRight size={11} className="tr-tree-outline-sep" aria-hidden />}
							<button
								type="button"
								className={`tr-tree-outline-seg tr-tree-outline-seg--${node.kind}`}
								title={node.label}
								aria-current={i === capped.length - 1 ? "location" : undefined}
								onClick={() => onJump(node.id)}
							>
								{node.label || "…"}
							</button>
						</span>
					))}
				</nav>
			)}
		</div>
	);
}

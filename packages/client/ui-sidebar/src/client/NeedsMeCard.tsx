import { t } from "@musepi/client-core";
import { haptic } from "@musepi/client-core/src/lib/haptic";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import type { ReactNode } from "react";
import type { NeedsMeAsk } from "./needs-me-card";

/**
 * 悬浮卡的「需要你」区块：这个会话欠用户的每一条,逐条列全。
 *
 * 分成四段是对的:概要说明"它在干什么",这一块说明"它要你做什么",下面
 * 的快捷回复让用户不回会话也能答。扫一眼就能决定要不要切过去,这是整张
 * 卡存在的理由。
 *
 * 交互纪律(与 `ApprovalCard` 同源,不另立一套):
 * - 批准是主色,拒绝是危险色的描边——两个决定都看得见,不靠"次要按钮"
 *   藏起否定。
 * - 提交中禁用,终态就地变成状态文字,不弹 toast:卡还开着,结果就在原地。
 * - 提问与表单不给按钮。回答它们要结构化载荷(逐题结果 / 字段表),那不是
 *   一个输入框能表达的东西,所以只说明"打开会话回答"。这一条与 KiroCrew
 *   一致,也是它 `answer_in_session` 那句文案的由来。
 */

export type AskOutcome = "pending" | "approved" | "denied" | "failed" | "gone" | "elsewhere" | "expired";

const PILL: Record<"approval" | "question", string> = {
	approval: "gui-needs-pill gui-needs-pill--approval",
	question: "gui-needs-pill gui-needs-pill--question",
};

function KindPill({ kind }: { kind: "approval" | "question" }): ReactNode {
	return (
		<span className={PILL[kind]}>
			{kind === "approval" ? t("general.needsMeKindApproval") : t("general.needsMeKindQuestion")}
		</span>
	);
}

function OutcomeNote({ outcome }: { outcome: AskOutcome }): ReactNode {
	if (outcome === "pending") return null;
	if (outcome === "approved")
		return <span className="gui-needs-result gui-needs-result--ok">{t("general.needsMeApproved")}</span>;
	if (outcome === "denied")
		return <span className="gui-needs-result gui-needs-result--danger">{t("general.needsMeDenied")}</span>;
	if (outcome === "elsewhere") return <span className="gui-needs-result">{t("general.needsMeElsewhere")}</span>;
	if (outcome === "expired") return <span className="gui-needs-result">{t("general.needsMeExpired")}</span>;
	if (outcome === "gone") return <span className="gui-needs-result">{t("general.needsMeGone")}</span>;
	return <span className="gui-needs-result gui-needs-result--danger">{t("general.needsMeDecideFailed")}</span>;
}

function ApprovalAsk({
	ask,
	outcome,
	onDecide,
}: {
	ask: Extract<NeedsMeAsk, { kind: "approval" }>;
	outcome: AskOutcome;
	onDecide(ask: Extract<NeedsMeAsk, { kind: "approval" }>, approve: boolean): void;
}): ReactNode {
	const settled = outcome !== "pending";
	return (
		<li className="gui-needs-ask" data-kind="approval">
			<div className="gui-needs-ask-head">
				<KindPill kind="approval" />
				<span className="gui-needs-ask-tool">{ask.tool}</span>
			</div>
			{ask.reason && <div className="gui-needs-ask-reason">{ask.reason}</div>}
			<pre className="gui-needs-ask-detail">{ask.details ?? t("general.needsMeNoArguments")}</pre>
			<div className="gui-needs-ask-actions">
				{settled ? (
					<OutcomeNote outcome={outcome} />
				) : (
					<>
						<button
							type="button"
							className="gui-btn gui-btn-stop gui-needs-btn"
							onClick={() => {
								sfxFor("approval-deny");
								haptic(2);
								onDecide(ask, false);
							}}
						>
							{t("settings.deny")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-approve gui-needs-btn"
							onClick={() => {
								sfxFor("approval-ok");
								haptic(1);
								onDecide(ask, true);
							}}
						>
							{t("settings.approve")}
						</button>
					</>
				)}
			</div>
		</li>
	);
}

function QuestionAsk({ ask }: { ask: Extract<NeedsMeAsk, { kind: "question" }> }): ReactNode {
	return (
		<li className="gui-needs-ask" data-kind="question">
			<div className="gui-needs-ask-head">
				<KindPill kind="question" />
			</div>
			<div className="gui-needs-ask-reason">{ask.title}</div>
			{ask.options.length > 0 && (
				<ul className="gui-needs-ask-options">
					{ask.options.map(option => (
						<li key={option}>{option}</li>
					))}
				</ul>
			)}
			<div className="gui-needs-ask-hint">{t("general.needsMeAnswerInSession")}</div>
		</li>
	);
}

export function NeedsMeSection({
	asks,
	outcomes,
	onDecide,
}: {
	asks: readonly NeedsMeAsk[];
	outcomes: ReadonlyMap<string, AskOutcome>;
	onDecide(ask: Extract<NeedsMeAsk, { kind: "approval" }>, approve: boolean): void;
}): ReactNode {
	if (asks.length === 0) return null;
	return (
		<section className="gui-needs-section">
			<div className="gui-needs-label">{t("general.needsMeTitle")}</div>
			<ul className="gui-needs-asks">
				{asks.map(ask =>
					ask.kind === "approval" ? (
						<ApprovalAsk
							key={ask.requestId}
							ask={ask}
							outcome={outcomes.get(ask.requestId) ?? "pending"}
							onDecide={onDecide}
						/>
					) : (
						<QuestionAsk key={ask.requestId} ask={ask} />
					),
				)}
			</ul>
		</section>
	);
}

/**
 * 概要在这一版来自最后一条助手回复,不是意图摘要——数据侧的取舍见
 * `needs-me-card.ts` 的 `recapSentence`。这一行在"还没有概要"时也占位:
 * 快照回来时卡片高度才不会跳。
 */
export function NeedsMeRecap({ recap }: { recap: string | null }): ReactNode {
	return (
		<section className="gui-needs-section">
			<div className="gui-needs-label">{t("general.needsMeRecap")}</div>
			<p className={`gui-needs-recap${recap ? "" : " gui-needs-recap--none"}`}>
				{recap ?? t("general.needsMeRecapNone")}
			</p>
		</section>
	);
}

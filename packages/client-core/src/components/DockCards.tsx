import { type AskAnswer, AskCard, type AskRequest } from "@musepi/client-core/src/components/AskCard";
import { DockFold } from "@musepi/client-core/src/components/DockFold";
import type { ApprovalRequest } from "@musepi/client-core/src/lib/approval-request";
import type { ReactNode } from "react";
import { ApprovalCard } from "./ApprovalCard";
import { type SecretAnswer, SecretCard, type SecretRequest } from "./SecretCard";

/**
 * One waiting card in a composer dock.
 *
 * The dock can hold several cards at once, so each card carries its own fold
 * state: an unanswered card that the person is not acting on stays folded to a
 * one-line header rather than covering the transcript. Pending cards start
 * open, and folding is only the person's choice — the card itself never hides
 * the controls while expanded. `DockFold` owns that state and the queue badge;
 * these wrappers only bind it to each card kind, so the main composer dock and
 * the side-session dock cannot drift into two fold rules.
 *
 * The badge counts within the card's own kind: approvals among approvals,
 * secrets among secrets, asks among asks.
 */
export function DockedApprovalCard({
	approval,
	index,
	count,
	onDecide,
	onAllowForSession,
	onAlwaysAllow,
}: {
	approval: ApprovalRequest;
	index: number;
	count: number;
	onDecide(requestId: string, approved: boolean, note?: string): void;
	onAllowForSession?(requestId: string, tool: string, note?: string): void;
	onAlwaysAllow?(requestId: string): void;
}): ReactNode {
	return (
		<DockFold index={index} count={count}>
			{fold => (
				<ApprovalCard
					requestId={approval.requestId}
					tool={approval.tool}
					prompt={approval.prompt}
					alwaysAllow={approval.alwaysAllow}
					review={approval.review}
					runOrigin={approval.origin}
					expiresAt={approval.expiresAt}
					onceOnly={approval.onceOnly}
					onDecide={onDecide}
					onAllowForSession={onAllowForSession}
					onAlwaysAllow={onAlwaysAllow}
					{...fold}
				/>
			)}
		</DockFold>
	);
}

export function DockedAskCard({
	ask,
	index,
	count,
	onAnswer,
}: {
	ask: AskRequest;
	index: number;
	count: number;
	onAnswer(answer: AskAnswer): void;
}): ReactNode {
	return (
		<DockFold index={index} count={count}>
			{fold => <AskCard ask={ask} onAnswer={onAnswer} {...fold} />}
		</DockFold>
	);
}

export function DockedSecretCard({
	request,
	index,
	count,
	onAnswer,
	onOpenVault,
	onSettled,
}: {
	request: SecretRequest;
	index: number;
	count: number;
	onAnswer(answer: SecretAnswer): Promise<void>;
	onOpenVault?(): void;
	onSettled?(requestId: string): void;
}): ReactNode {
	return (
		<DockFold index={index} count={count}>
			{fold => (
				<SecretCard
					request={request}
					onAnswer={onAnswer}
					onOpenVault={onOpenVault}
					onSettled={onSettled}
					{...fold}
				/>
			)}
		</DockFold>
	);
}

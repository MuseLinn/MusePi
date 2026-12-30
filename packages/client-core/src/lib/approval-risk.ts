import type { ApprovalRequest } from "./client";

/**
 * Determine whether a tool approval requires deliberate hold-to-confirm.
 *
 * Strictly trusts the daemon's authoritative `review` metadata instead of
 * guessing risk from command strings on the client.
 */
export function isHighRiskApproval(
	approval: Pick<ApprovalRequest, "review"> | ApprovalRequest | null | undefined,
): boolean {
	const review = approval?.review;
	if (!review) return false;
	return review.riskLevel === "high" || review.riskLevel === "critical" || review.decision === "reject";
}

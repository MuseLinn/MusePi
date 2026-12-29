import { t } from "@musepi/client-core";
import { ChevronRight, GitFork } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Layer-1 session-tree navigation chrome (chat ↔ canvas unification):
 * the composer-adjacent breadcrumb + historical-node send hint.
 *
 * Breadcrumb: root → current-leaf path summary; every segment jumps the
 * transcript to that message (onJump). When the active leaf is a
 * historical node (has children), a hint above the composer states that
 * sending now forks a new branch ("将从「X」创建新分支").
 */
export interface BreadcrumbSegment {
	id: string;
	label: string;
	kind: "user" | "assistant" | "toolResult";
}

/** Strip raw inline markdown delimiters from tree/fork labels so chrome stays crisp. */
function cleanLabel(raw: string): string {
	return raw
		.replace(/^\s*(?:#{1,6}|>+)\s+/gm, "")
		.replace(/\*\*|__|~~|`/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export function SessionTreeNav({
	segments,
	activeLeafIsHistorical,
	activeLeafLabel,
	onJump,
}: {
	/** Root → leaf path, oldest first. Empty = nothing to show. */
	segments: BreadcrumbSegment[];
	/** True when the current leaf already has children — sending forks. */
	activeLeafIsHistorical: boolean;
	/** Label of the active leaf (for the fork hint). */
	activeLeafLabel: string;
	onJump(entryId: string): void;
}): ReactNode {
	if (segments.length === 0) return null;
	// Cap the breadcrumb at 3 segments with an ellipsis so it stays calm and readable.
	const capped = segments.length > 3 ? segments.slice(-3) : segments;
	const cleanActiveLabel = cleanLabel(activeLeafLabel);
	return (
		<div className="tr-tree-nav" data-testid="session-tree-nav">
			{activeLeafIsHistorical && (
				<div className="tr-tree-nav-hint" role="status">
					<GitFork size={12} />
					<span>
						{t("transcript.willForkNewBranchWithLabel", {
							label: cleanActiveLabel || t("transcript.thisNode"),
						})}
					</span>
				</div>
			)}
			<div className="tr-tree-nav-breadcrumb" aria-label={t("transcript.sessionPath")}>
				{segments.length > 3 && (
					<span className="tr-tree-nav-more" aria-hidden>
						…
					</span>
				)}
				{capped.map((seg, i) => {
					const label = cleanLabel(seg.label);
					return (
						<span key={seg.id} className="tr-tree-nav-crumb">
							{i > 0 && <ChevronRight size={11} className="tr-tree-nav-sep" aria-hidden />}
							<button
								type="button"
								className={`tr-tree-nav-seg tr-tree-nav-seg--${seg.kind}`}
								title={label || seg.label}
								onClick={() => onJump(seg.id)}
							>
								{label || "…"}
							</button>
						</span>
					);
				})}
			</div>
		</div>
	);
}

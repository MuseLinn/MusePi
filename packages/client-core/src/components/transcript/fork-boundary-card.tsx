import type { ForkBoundaryData } from "@musepi/pi-wire";
import { ArrowUpRight, ChevronDown, GitFork } from "lucide-react";
import { type ReactNode, useState } from "react";
import { t } from "../../i18n/index.js";

export interface ForkBoundaryCardProps {
	data: ForkBoundaryData;
	/** Optional live-resolved parent title when the recorded snapshot lacked one. */
	fallbackParentLabel?: string | null;
	/** Navigate back to the source session when clicked. */
	onOpenParentSession?(id: string): void;
	/** True when synthesized from `header.parentSession` on a legacy fork lacking a boundary entry. */
	legacy?: boolean;
}

function sourceLabel(source: ForkBoundaryData["source"]): string {
	switch (source) {
		case "btw":
			return t("transcript.forkSourceBtw");
		case "message":
			return t("transcript.forkSourceMessage");
		default:
			return t("transcript.forkSourceSession");
	}
}

/**
 * Collapsible boundary card rendered where a forked session diverges from its
 * parent (and synthesized once at the top for legacy forks carrying only
 * `header.parentSession`). Collapsed by default to keep transcript flow quiet.
 */
export function ForkBoundaryCard({
	data,
	fallbackParentLabel,
	onOpenParentSession,
	legacy = false,
}: ForkBoundaryCardProps): ReactNode {
	const [open, setOpen] = useState(false);
	const title = t("transcript.conversationForked");
	const parentName = data.parentTitle || fallbackParentLabel || null;
	const hasWorktree = data.workspaceMode === "worktree" || Boolean(data.worktreePath);

	return (
		<div
			className={`tr-fork-boundary${open ? " tr-fork-boundary--open" : ""}`}
			data-fork-boundary=""
			data-fork-source={data.source}
			role="region"
			aria-label={title}
		>
			<button
				type="button"
				className="tr-fork-boundary-toggle"
				aria-expanded={open}
				onClick={() => setOpen(prev => !prev)}
			>
				<GitFork size={13} className="tr-fork-boundary-icon" aria-hidden="true" />
				<span className="tr-fork-boundary-title">{title}</span>
				<ChevronDown size={13} className="tr-fork-boundary-chevron" aria-hidden="true" />
			</button>
			<div className="tr-fork-boundary-collapse" aria-hidden={!open}>
				<div className="tr-fork-boundary-body">
					<p className="tr-fork-boundary-row">
						<span>{t("transcript.forkBranchedFrom")}</span>
						{onOpenParentSession ? (
							<button
								type="button"
								className="tr-fork-boundary-parent-btn"
								title={t("transcript.forkOpenParent")}
								onClick={() => onOpenParentSession(data.parentSessionId)}
							>
								{parentName && <span className="tr-fork-boundary-parent-name">{parentName}</span>}
								<code className="tr-fork-boundary-id">{data.parentSessionId}</code>
								<ArrowUpRight size={11} aria-hidden="true" />
							</button>
						) : (
							<>
								{parentName && <span className="tr-fork-boundary-parent-name">{parentName}</span>}
								<code className="tr-fork-boundary-id">{data.parentSessionId}</code>
							</>
						)}
						{!legacy && <span className="tr-fork-boundary-meta">· {sourceLabel(data.source)}</span>}
					</p>
					{legacy && <p className="tr-fork-boundary-note">{t("transcript.forkLegacySummary")}</p>}
					{hasWorktree && (
						<p className="tr-fork-boundary-row">
							<span>{t("transcript.forkWorkspaceWorktree")}</span>
							{data.worktreeBranch && (
								<span className="tr-fork-boundary-meta">
									{t("transcript.forkWorktreeBranch")}:{" "}
									<code className="tr-fork-boundary-id">{data.worktreeBranch}</code>
								</span>
							)}
							{data.worktreePath && <code className="tr-fork-boundary-path">{data.worktreePath}</code>}
						</p>
					)}
				</div>
			</div>
		</div>
	);
}

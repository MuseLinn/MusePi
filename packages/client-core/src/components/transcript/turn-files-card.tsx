/**
 * Turn "本轮修改文件" card: the files a turn wrote, with per-file line counts
 * and a cap on how many rows stay visible.
 *
 * The card is not a diff viewer — a file whose tool result carried no diff
 * (a plain write) says so instead of pretending the change has no lines.
 */
import { ChevronDown, ChevronRight, CircleX, FileDiff, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { memo, useState } from "react";
import { t } from "../../i18n/index.js";
import { canOpenReviewFromChat, openReviewFromChat } from "./canvas-jump.js";
import { openFileInPanel } from "./FileCards";
import { fileBaseName, type TurnFileChange, turnFileTotals } from "./turn-files.js";

/** Rows shown before "还有 N 个文件". */
export const TURN_FILES_VISIBLE = 5;

export const TurnFilesCard = memo(function TurnFilesCard({
	files,
	pending = false,
	onOpenFile,
}: {
	files: readonly TurnFileChange[];
	/** The turn's changes are still being collected — render the loading line. */
	pending?: boolean;
	/** Open a file in the right panel. Absent → the shared preview request,
	 *  which reports failure by itself when no host can answer. */
	onOpenFile?: (path: string) => Promise<unknown> | void;
}): ReactNode {
	const failedCount = files.filter(file => file.failed === true).length;
	const [expanded, setExpanded] = useState(failedCount > 0);
	const [showAll, setShowAll] = useState(false);
	if (files.length === 0 && !pending) return null;
	const totals = turnFileTotals(files);
	const shown = !expanded ? [] : showAll ? files : files.slice(0, TURN_FILES_VISIBLE);
	const hidden = expanded ? files.length - shown.length : 0;
	const open = onOpenFile ?? openFileInPanel;
	// Row click opens the turn review when the host has one (dsh
	// changes-review parity); hosts without the surface keep the file-open
	// row. There is no per-row button (#W380): the whole row is the target,
	// and a wall of small outlined buttons read as noise beside it.
	const canReview = canOpenReviewFromChat();
	const openRow = (path: string): void => {
		if (canReview) openReviewFromChat(path);
		else void open(path);
	};
	const firstReviewable = files.find(file => file.failed !== true)?.path;
	const title =
		files.length === 1
			? t("transcript.turnFilesTitleOne", { count: "1" })
			: t("transcript.turnFilesTitleWithCount", { count: String(files.length) });
	return (
		<div className="tr-turn-files" data-expanded={expanded ? "true" : "false"}>
			{files.length > 0 && (
				<div className="tr-turn-files-head">
					<button
						type="button"
						className="tr-turn-files-toggle"
						aria-expanded={expanded}
						onClick={() => setExpanded(prev => !prev)}
					>
						<FileDiff size={12} className="tr-turn-files-icon" aria-hidden="true" />
						<span className="tr-turn-files-title">{title}</span>
						{totals.added > 0 && <span className="tr-turn-files-add">+{totals.added}</span>}
						{totals.removed > 0 && <span className="tr-turn-files-remove">−{totals.removed}</span>}
						{failedCount > 0 && (
							<span className="tr-turn-files-failed">
								{t("transcript.turnFilesFailedWithCount", { count: String(failedCount) })}
							</span>
						)}
						{expanded ? (
							<ChevronDown size={13} className="tr-turn-files-chevron" aria-hidden="true" />
						) : (
							<ChevronRight size={13} className="tr-turn-files-chevron" aria-hidden="true" />
						)}
					</button>
					{canReview && firstReviewable !== undefined && (
						<button
							type="button"
							className="tr-turn-files-review"
							onClick={() => openReviewFromChat(firstReviewable)}
						>
							{t("transcript.turnFilesReview")}
						</button>
					)}
				</div>
			)}
			{shown.map(file => {
				const base = fileBaseName(file.path);
				const dir = file.path.slice(0, Math.max(0, file.path.length - base.length));
				if (file.failed === true) {
					return (
						<div className="tr-turn-file tr-turn-file--failed" key={file.path} title={file.path}>
							<CircleX size={12} className="tr-turn-file-failed-icon" aria-hidden="true" />
							<span className="tr-turn-file-name">{base}</span>
							{dir ? <span className="tr-turn-file-path">{dir}</span> : null}
							<span className="tr-turn-file-failed-label">{t("transcript.turnFilesFailed")}</span>
						</div>
					);
				}
				return (
					<div className="tr-turn-file" key={file.path}>
						{/* The row body is the open target (whole-row hit area). */}
						<button
							type="button"
							className="tr-turn-file-main"
							title={file.path}
							onClick={() => openRow(file.path)}
						>
							<FileText size={12} className="tr-turn-file-icon" aria-hidden="true" />
							<span className="tr-turn-file-name">{base}</span>
							{dir ? <span className="tr-turn-file-path">{dir}</span> : null}
							{file.hasDiff ? (
								<span className="tr-turn-file-stats">
									<span className="tr-turn-files-add">+{file.added}</span>
									<span className="tr-turn-files-remove">−{file.removed}</span>
								</span>
							) : (
								<span className="tr-turn-file-nodiff">{t("transcript.turnFilesNoDiffShort")}</span>
							)}
						</button>
					</div>
				);
			})}
			{hidden > 0 && (
				<button type="button" className="tr-turn-files-more" onClick={() => setShowAll(true)}>
					{hidden === 1
						? t("transcript.turnFilesMoreOne")
						: t("transcript.turnFilesMoreWithCount", { count: String(hidden) })}
				</button>
			)}
			{expanded && showAll && files.length > TURN_FILES_VISIBLE && (
				<button type="button" className="tr-turn-files-more" onClick={() => setShowAll(false)}>
					{t("transcript.turnFilesShowLess")}
				</button>
			)}
			{pending && (
				<div className="tr-turn-files-pending" role="status">
					<span className="tr-working-spin" aria-hidden="true" />
					{t("transcript.turnFilesRebuilding")}
				</div>
			)}
		</div>
	);
});

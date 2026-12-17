import { t } from "@musepi/client-core";
import type { IconName } from "@musepi/client-ui-primitives";
import { Icon } from "@musepi/client-ui-primitives";
import type { LibraryItem } from "@musepi/library";
import type { ReactNode } from "react";
import "../library.css";
import {
	libraryCategoryLabelKey,
	libraryFileExt,
	libraryFormatBytes,
	libraryItemIcon,
	libraryItemTime,
	libraryOwnerColor,
	libraryOwnerInitial,
	libraryOwnerLabel,
	libraryTimeAgo,
} from "./library-meta";

/**
 * One catalogue row in the library list — shared by the global Library page
 * (W476) and the bot library panel / all-bots dialog (W477).
 *
 * Restraint: the visible title never repeats in a `title` attribute; badges
 * carry state (version, installed, desktop, memory, invalid manifest, skill
 * approval) and the meta line carries owner · recency · size. The whole card
 * is the hit target; the selected state is a tinted face plus an accent bar,
 * readable without hovering.
 */
export function LibraryItemCard({
	item,
	selected,
	onSelect,
	installed = false,
	desktop = false,
	showOwner = true,
}: {
	item: LibraryItem;
	selected?: boolean;
	onSelect(item: LibraryItem): void;
	/** The app is installed on this computer (desktop bridge state). */
	installed?: boolean;
	/** The app currently has a desktop entry. */
	desktop?: boolean;
	/** Bot panels hide the owner chip when the whole list is already scoped to one bot. */
	showOwner?: boolean;
}): ReactNode {
	const icon: IconName = libraryItemIcon(item);
	const owner = showOwner ? libraryOwnerLabel(item) : "";
	const ownerColor = owner ? libraryOwnerColor(item) : undefined;
	const ago = libraryTimeAgo(libraryItemTime(item));
	const isApp = item.kind === "app";
	const invalid = (item.errors?.length ?? 0) > 0;
	const version = (item.app?.openRev ?? item.app?.rev ?? 0) + 1;
	const tileTone = isApp ? "app" : item.category;
	const cardClass = `gui-lib-card${isApp ? " gui-lib-card--app" : ""}${invalid ? " gui-lib-card--invalid" : ""}`;
	const ext = item.kind === "file" ? libraryFileExt(item) : "";

	return (
		<button
			type="button"
			className={cardClass}
			aria-current={selected ? "true" : undefined}
			data-library-id={item.id}
			data-library-kind={item.kind}
			data-library-category={item.category}
			onClick={() => onSelect(item)}
		>
			<span className={`gui-lib-tile gui-lib-tile--${tileTone}`} aria-hidden="true">
				<Icon name={icon} />
			</span>
			<span className="gui-lib-card-main">
				<span className="gui-lib-card-title-row">
					<span className="gui-lib-card-title">{item.title}</span>
					<span className="gui-lib-card-badges">
						{isApp && (
							<span className="gui-lib-pill gui-lib-pill--accent">
								{t("tools.libraryVersionShort", { n: version })}
							</span>
						)}
						{isApp && installed && (
							<span className="gui-lib-pill gui-lib-pill--ok">{t("tools.libraryBadgeInstalled")}</span>
						)}
						{isApp && desktop && (
							<span className="gui-lib-pill gui-lib-pill--desktop">{t("tools.libraryBadgeDesktop")}</span>
						)}
						{invalid && (
							<span className="gui-lib-pill gui-lib-pill--danger">{t("tools.libraryBadgeInvalid")}</span>
						)}
						{item.kind === "artifact" && !invalid && item.artifact?.kind && (
							<span className="gui-lib-pill">{item.artifact.kind}</span>
						)}
						{item.kind === "file" && item.file?.scope === "memory" && (
							<span className="gui-lib-pill gui-lib-pill--accent">{t("tools.libraryBadgeMemory")}</span>
						)}
						{item.kind === "file" && ext && !invalid && (
							<span className="gui-lib-pill gui-lib-pill--muted">{ext}</span>
						)}
						{item.kind === "skill" && (
							<span
								className={`gui-lib-pill ${item.skill?.state === "approved" ? "gui-lib-pill--ok" : "gui-lib-pill--warn"}`}
							>
								{item.skill?.state === "approved"
									? t("tools.librarySkillApproved")
									: t("tools.librarySkillPending")}
							</span>
						)}
					</span>
				</span>
				{item.description && <span className="gui-lib-card-desc">{item.description}</span>}
				<span className="gui-lib-card-meta">
					{owner && (
						<>
							<span
								className="gui-lib-owner-dot"
								aria-hidden="true"
								style={ownerColor ? { background: ownerColor } : undefined}
							>
								{libraryOwnerInitial(item)}
							</span>
							<span className="gui-lib-card-meta-text">{owner}</span>
							{(ago || item.kind === "board" || item.file?.size !== undefined) && (
								<span className="gui-lib-meta-dot" aria-hidden="true">
									·
								</span>
							)}
						</>
					)}
					{ago && <span className="gui-lib-card-meta-time">{ago}</span>}
					{item.kind === "board" && item.board && (
						<>
							{(owner || ago) && (
								<span className="gui-lib-meta-dot" aria-hidden="true">
									·
								</span>
							)}
							<span className="gui-lib-card-meta-text">
								{t("tools.libraryBoardCards", { count: item.board.widgetCount })}
							</span>
						</>
					)}
					{item.kind === "file" && item.file?.size !== undefined && (
						<>
							{(owner || ago) && (
								<span className="gui-lib-meta-dot" aria-hidden="true">
									·
								</span>
							)}
							<span className="gui-lib-card-meta-text">{libraryFormatBytes(item.file.size)}</span>
						</>
					)}
					{item.kind === "artifact" && !owner && !ago && item.artifact?.renderer && (
						<span className="gui-lib-card-meta-text">{item.artifact.renderer}</span>
					)}
				</span>
			</span>
		</button>
	);
}

/** Small visible label for one item's category, used in compact host headers (W477). */
export function libraryItemCategoryLabel(item: Pick<LibraryItem, "category">): string {
	return t(libraryCategoryLabelKey(item.category));
}

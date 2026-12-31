import { t } from "@musepi/client-locale/client";
import { Card, MenuPopup } from "@musepi/client-ui-primitives";
import { Check, Download, Eye, MoreVertical, Plus, RefreshCw, Star, Trash2 } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { MarketplaceEntryIcon } from "./MarketplaceEntryIcon";
import { hasDesignSystemContent, type MarketplaceCardAction, type MarketplaceCardEntry } from "./types";
import "./marketplace-visual.css";

/**
 * Single marketplace plugin card rendered on the shared `<Card>` surface
 * (`.gui-pcard.gui-plugin-card`) so Plugin Management, service entries, and
 * Marketplace packages share identical geometry, elevation, and pointer glow.
 *
 * Uninstalled entries expose a trailing `+` install action; installed entries
 * stay in place with a status chip and a `⋮` overflow menu matching the
 * unified plugin model.
 */

export interface MarketplaceCardProps {
	entry: MarketplaceCardEntry;
	/** Fires when the user clicks the card body or an action menu item. */
	onAction?(action: MarketplaceCardAction): void;
	/** Subset of actions to render; defaults to all of them. */
	actions?: ReadonlyArray<"install" | "remove" | "upgrade" | "open">;
	className?: string;
	/** Position within the grid; drives the entrance stagger delay. */
	index?: number;
}

const DEFAULT_ACTIONS: ReadonlyArray<"install" | "remove" | "upgrade" | "open"> = [
	"install",
	"remove",
	"upgrade",
	"open",
];

function shortNumber(n: number): string {
	if (n < 1000) return String(n);
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

export function MarketplaceCard({
	entry,
	onAction,
	actions = DEFAULT_ACTIONS,
	className,
	index = 0,
}: MarketplaceCardProps): ReactNode {
	const [menuOpen, setMenuOpen] = useState(false);
	const menuAnchorRef = useRef<HTMLButtonElement | null>(null);

	const isInstalled = entry.installed === true;
	const isBusy = entry.busy === true;
	const hasUpdate = isInstalled && entry.updateAvailable === true;
	const classes = [
		"gui-plugin-card",
		"mp-card",
		isInstalled ? "mp-card--installed" : "",
		hasUpdate ? "mp-card--update" : "",
		className ?? "",
	]
		.filter(Boolean)
		.join(" ");

	const fire = (kind: MarketplaceCardAction["kind"]) => (): void => {
		if (isBusy) return;
		setMenuOpen(false);
		onAction?.({ kind, entry });
	};

	const installable = !isInstalled && actions.includes("install");
	const upgradable = hasUpdate && actions.includes("upgrade");
	const removable = isInstalled && actions.includes("remove");
	const openable = actions.includes("open");
	const hasMenu = isInstalled && (openable || upgradable || removable);

	const versionLabel = hasUpdate
		? `v${entry.installedVersion ?? "?"} → v${entry.latestVersion ?? entry.version ?? "?"}`
		: isInstalled
			? undefined
			: entry.version !== undefined && entry.version.length > 0
				? `v${entry.version}`
				: undefined;

	return (
		<Card
			as="article"
			variant="interactive"
			padding="sm"
			className={classes}
			data-marketplace={entry.marketplace ?? ""}
			data-marketplace-card={entry.name}
			data-busy={isBusy ? "true" : "false"}
			role={openable ? "button" : undefined}
			tabIndex={openable ? 0 : undefined}
			aria-label={openable ? `${entry.name} details` : undefined}
			style={{ ["--mp-i" as string]: String(index) }}
			onClick={event => {
				if (!openable || isBusy) return;
				const target = event.target as HTMLElement | null;
				// Portaled menus (MenuPopup) bubble synthetic React clicks to the
				// card even though their DOM node lives on document.body.
				if (target && !event.currentTarget.contains(target)) return;
				if (target?.closest(".gui-plugin-card-actions")) return;
				fire("open")();
			}}
			onKeyDown={event => {
				if (!openable || isBusy) return;
				if (event.target !== event.currentTarget) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					fire("open")();
				}
			}}
		>
			<span className="gui-plugin-card-icon" aria-hidden="true">
				<MarketplaceEntryIcon entry={entry} size={20} strokeWidth={1.75} />
			</span>
			<div className="gui-plugin-card-content">
				<div className="gui-plugin-card-name mp-card-head">
					<span className="mp-card-name" title={entry.name}>
						{entry.name}
					</span>
					{versionLabel !== undefined && <span className="mp-card-version">{versionLabel}</span>}
				</div>
				{entry.description !== undefined && entry.description.length > 0 && (
					<div className="gui-plugin-card-desc">{entry.description}</div>
				)}
				<div className="gui-plugin-card-foot mp-card-meta">
					{isInstalled && (
						<span className="mp-card-badge">
							<Check size={10} strokeWidth={2.5} aria-hidden="true" />
							{entry.installedVersion !== undefined && entry.installedVersion.length > 0
								? t("peer.pluginInstalledVersionBadge", { version: entry.installedVersion })
								: t("peer.pluginInstalledBadge")}
						</span>
					)}
					{hasUpdate && (
						<span className="mp-card-badge mp-card-badge--update">
							<RefreshCw
								size={10}
								strokeWidth={2.4}
								className={isBusy ? "mp-spin" : undefined}
								aria-hidden="true"
							/>
							{isBusy ? t("peer.pluginUpgrading") : t("peer.pluginUpdateBadge")}
						</span>
					)}
					{entry.category?.toLowerCase() === "curated" && (
						<span className="mp-card-badge mp-card-badge--curated">
							<Check size={10} strokeWidth={2.5} aria-hidden="true" />
							{t("peer.mpBadgeCurated")}
						</span>
					)}
					{entry.reviewed === false && (
						<span className="mp-card-badge mp-card-badge--unreviewed">{t("peer.mpBadgeUnreviewed")}</span>
					)}
					{hasDesignSystemContent(entry) && (
						<span className="mp-card-badge mp-card-badge--ds">{t("peer.mpBadgeDesignSystem")}</span>
					)}
					{entry.author !== undefined && entry.author.length > 0 && (
						<span className="mp-card-meta-item">{t("peer.pluginAuthorBy", { author: entry.author })}</span>
					)}
					{typeof entry.stars === "number" && entry.reviewed === false && (
						<span className="mp-card-meta-item">
							<Star size={11} strokeWidth={1.9} aria-hidden="true" />
							{shortNumber(entry.stars)}
						</span>
					)}
					{typeof entry.installs === "number" && (
						<span className="mp-card-meta-item">
							<Download size={11} strokeWidth={1.9} aria-hidden="true" />
							{shortNumber(entry.installs)}
						</span>
					)}
					{entry.category !== undefined &&
						entry.category.length > 0 &&
						entry.category.toLowerCase() !== "curated" && <span className="mp-card-chip">{entry.category}</span>}
					{entry.license !== undefined && entry.license.length > 0 && (
						<span className="mp-card-chip">{entry.license}</span>
					)}
				</div>
			</div>
			<div className="gui-plugin-card-actions mp-card-actions">
				{installable && (
					<button
						type="button"
						className="mp-icon-btn mp-btn mp-btn--accent"
						onClick={fire("install")}
						disabled={isBusy}
						aria-label={isBusy ? t("peer.pluginInstalling") : t("peer.pluginInstall")}
						title={isBusy ? t("peer.pluginInstalling") : t("peer.pluginInstall")}
					>
						{isBusy ? (
							<RefreshCw size={14} strokeWidth={2.2} className="mp-spin" aria-hidden="true" />
						) : (
							<Plus size={15} strokeWidth={2.1} aria-hidden="true" />
						)}
					</button>
				)}
				{upgradable && (
					<button
						type="button"
						className="mp-icon-btn mp-btn mp-btn--accent"
						onClick={fire("upgrade")}
						disabled={isBusy}
						aria-label={isBusy ? t("peer.pluginUpgrading") : t("peer.pluginUpgrade")}
						title={isBusy ? t("peer.pluginUpgrading") : t("peer.pluginUpgrade")}
					>
						<RefreshCw
							size={13}
							strokeWidth={2.2}
							className={isBusy ? "mp-spin" : undefined}
							aria-hidden="true"
						/>
					</button>
				)}
				{hasMenu && (
					<>
						<button
							ref={menuAnchorRef}
							type="button"
							className="mp-icon-btn mp-btn mp-btn--ghost"
							aria-label={t("marketplace.pluginMoreActions")}
							title={t("marketplace.pluginMoreActions")}
							aria-haspopup="menu"
							aria-expanded={menuOpen}
							disabled={isBusy}
							onClick={() => setMenuOpen(open => !open)}
						>
							<MoreVertical size={15} strokeWidth={1.9} aria-hidden="true" />
						</button>
						<MenuPopup
							open={menuOpen}
							anchor={menuAnchorRef.current}
							onOpenChange={setMenuOpen}
							align="right"
							flipMode="overflow"
							className="gui-context-menu mp-card-menu"
						>
							{openable && (
								<button type="button" role="menuitem" className="gui-context-item" onClick={fire("open")}>
									<Eye size={13} strokeWidth={1.8} aria-hidden="true" />
									<span>{t("peer.pluginDetails")}</span>
								</button>
							)}
							{upgradable && (
								<button type="button" role="menuitem" className="gui-context-item" onClick={fire("upgrade")}>
									<RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
									<span>{t("peer.pluginUpgrade")}</span>
								</button>
							)}
							{removable && (
								<button
									type="button"
									role="menuitem"
									className="gui-context-item mp-menu-item--danger"
									onClick={fire("remove")}
								>
									<Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
									<span>{t("peer.pluginRemove")}</span>
								</button>
							)}
						</MenuPopup>
					</>
				)}
			</div>
		</Card>
	);
}

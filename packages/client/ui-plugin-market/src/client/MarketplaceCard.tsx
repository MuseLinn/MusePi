import { t } from "@musepi/client-locale/client";
import { attachMagneticSheen } from "@musepi/client-motion";
import { Check, Download, RefreshCw, Star } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { MarketplaceEntryIcon } from "./MarketplaceEntryIcon";
import { hasDesignSystemContent, type MarketplaceCardAction, type MarketplaceCardEntry } from "./types";
import "./marketplace-visual.css";

/**
 * Single plugin card used by the marketplace grid. Pure presentational
 * component — no data fetching, no install calls. Parents pass `installed`,
 * `installedVersion`, `updateAvailable` and `busy` flags so the card renders
 * the right affordance without knowing the install pipeline.
 *
 * Visual design follows the host palette (--bg-raised surface, --accent
 * border on hover, --fg-muted metadata, --font-mono for the version
 * stamp). No raw colors — everything routes through design tokens so the
 * dark/light theme switches cleanly.
 */

export interface MarketplaceCardProps {
	entry: MarketplaceCardEntry;
	/** Fires when the user clicks the card body / "Details" affordance. */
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
	const cardRef = useRef<HTMLElement | null>(null);
	useEffect(() => {
		const el = cardRef.current;
		if (!el) return;
		return attachMagneticSheen(el, { strengthPx: 3 });
	}, []);

	const isInstalled = entry.installed === true;
	const isBusy = entry.busy === true;
	const hasUpdate = isInstalled && entry.updateAvailable === true;
	const classes = [
		"mp-card",
		isInstalled ? "mp-card--installed" : "",
		hasUpdate ? "mp-card--update" : "",
		className ?? "",
	]
		.filter(Boolean)
		.join(" ");

	const fire = (kind: MarketplaceCardAction["kind"]) => (): void => {
		if (isBusy) return;
		onAction?.({ kind, entry });
	};

	const installable = !isInstalled && actions.includes("install");
	const upgradable = hasUpdate && actions.includes("upgrade");
	const removable = isInstalled && actions.includes("remove");
	const openable = actions.includes("open");

	// One version stamp per card: an update reads as "installed → catalog",
	// an up-to-date install keeps the version in its badge, and an
	// uninstalled entry shows what installing would deliver.
	const versionLabel = hasUpdate
		? `v${entry.installedVersion ?? "?"} → v${entry.latestVersion ?? entry.version ?? "?"}`
		: isInstalled
			? undefined
			: entry.version !== undefined && entry.version.length > 0
				? `v${entry.version}`
				: undefined;

	return (
		<article
			ref={cardRef}
			className={classes}
			data-marketplace={entry.marketplace ?? ""}
			data-marketplace-card={entry.name}
			data-busy={isBusy ? "true" : "false"}
			style={{ ["--mp-i" as string]: String(index) }}
		>
			<button
				type="button"
				className="mp-card-face"
				onClick={fire("open")}
				disabled={isBusy}
				aria-label={`${entry.name} details`}
			>
				<span className="mp-card-icon" aria-hidden="true">
					<MarketplaceEntryIcon entry={entry} size={18} strokeWidth={1.75} />
				</span>
				<span className="mp-card-body">
					<span className="mp-card-head">
						<span className="mp-card-name">{entry.name}</span>
						{versionLabel !== undefined && <span className="mp-card-version">{versionLabel}</span>}
					</span>
					{entry.description !== undefined && entry.description.length > 0 && (
						<span className="mp-card-desc">{entry.description}</span>
					)}
					<span className="mp-card-meta">
						{isInstalled && (
							<span className="mp-card-badge">
								<Check size={11} strokeWidth={2.5} aria-hidden="true" />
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
						{/* 精选：本项目审阅过的目录条目（category=curated）。 */}
						{entry.category?.toLowerCase() === "curated" && (
							<span className="mp-card-badge mp-card-badge--curated">
								<Check size={11} strokeWidth={2.5} aria-hidden="true" />
								{t("peer.mpBadgeCurated")}
							</span>
						)}
						{/* 未审核：按 GitHub topic 发现的插件。topic 是作者自己的声明，
						 *  没有人读过代码，所以这张卡片必须把这一点说在明处。 */}
						{entry.reviewed === false && (
							<span className="mp-card-badge mp-card-badge--unreviewed">{t("peer.mpBadgeUnreviewed")}</span>
						)}
						{/* 设计体系内容标识（M3.7d）：catalog 声明 category/tags =
						 *  design-system 的包在能力中心市场 tab 带徽章，可发现。 */}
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
						{/* `curated` is a standing, not a subject: it already reads as a
						 *  badge above, so repeating it as a chip says the same thing twice. */}
						{entry.category !== undefined &&
							entry.category.length > 0 &&
							entry.category.toLowerCase() !== "curated" && (
								<span className="mp-card-chip">{entry.category}</span>
							)}
						{entry.license !== undefined && entry.license.length > 0 && (
							<span className="mp-card-chip">{entry.license}</span>
						)}
					</span>
				</span>
			</button>
			<footer className="mp-card-actions">
				{openable && (
					<button type="button" className="mp-btn mp-btn--ghost" onClick={fire("open")} disabled={isBusy}>
						{t("peer.pluginDetails")}
					</button>
				)}
				{installable && (
					<button type="button" className="mp-btn mp-btn--accent" onClick={fire("install")} disabled={isBusy}>
						{isBusy ? t("peer.pluginInstalling") : t("peer.pluginInstall")}
					</button>
				)}
				{upgradable && (
					<button type="button" className="mp-btn mp-btn--accent" onClick={fire("upgrade")} disabled={isBusy}>
						<RefreshCw
							size={11}
							strokeWidth={2.3}
							className={isBusy ? "mp-spin" : undefined}
							aria-hidden="true"
						/>
						{isBusy ? t("peer.pluginUpgrading") : t("peer.pluginUpgrade")}
					</button>
				)}
				{removable && (
					<button type="button" className="mp-btn mp-btn--warn" onClick={fire("remove")} disabled={isBusy}>
						{isBusy ? t("peer.pluginRemoving") : t("peer.pluginRemove")}
					</button>
				)}
			</footer>
		</article>
	);
}

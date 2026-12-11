import { t } from "@musepi/client-locale/client";
import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import type { ResolvedCollection } from "./collections";
import type { MarketplaceCardAction, MarketplaceCardEntry } from "./types";
import { resolveCardIcon } from "./types";
import "./marketplace-collections.css";

/**
 * The curated layer above the catalog: one hero card for the flagship set, one
 * card per remaining set, and a compact sheet listing a set's members.
 *
 * A collection is a promise about a WORKFLOW, not a bundle of files, so the
 * card shows what the set is FOR (title + one line + member count) and the sheet
 * shows what is still missing from it. It is fed resolved collections only:
 * `resolveCollections` has already dropped members this build cannot install,
 * which is why every row in the sheet can be acted on.
 *
 * Layout: the hero is NOT the first track of a shared grid. A full-width first
 * item in an `auto-fit` grid still resolves the row to its minimum track count,
 * so the remaining cards occupied a fraction of the page and the block read as
 * broken rather than as a hierarchy. Hero on its own, the rest in one row.
 *
 * Install-all exists because installing the members one at a time is exactly
 * the busywork a collection removes — but it routes through the same per-plugin
 * `onAction` the grid uses, so nothing bypasses the host's install path or its
 * confirmations.
 */

export interface MarketplaceCollectionsProps {
	collections: readonly ResolvedCollection[];
	onAction?(action: MarketplaceCardAction): Promise<void> | void;
	/** Fires when the reader wants the full entry for one collection's app. */
	onOpenEntry?(entry: MarketplaceCardEntry): void;
}

function memberSummary(collection: ResolvedCollection): { installed: number; total: number } {
	const total = collection.entries.length;
	const installed = collection.entries.filter(entry => entry.installed === true).length;
	return { installed, total };
}

export function MarketplaceCollections({ collections, onAction, onOpenEntry }: MarketplaceCollectionsProps): ReactNode {
	const [openId, setOpenId] = useState<string | null>(null);
	const [installing, setInstalling] = useState(false);
	if (collections.length === 0) return null;
	const open = collections.find(item => item.collection.id === openId) ?? null;

	const installAll = async (collection: ResolvedCollection): Promise<void> => {
		if (!onAction || installing) return;
		setInstalling(true);
		try {
			for (const entry of collection.entries) {
				if (entry.installed === true) continue;
				await onAction({ kind: "install", entry });
			}
		} finally {
			setInstalling(false);
		}
	};

	const card = (item: ResolvedCollection, hero: boolean): ReactNode => {
		const { installed, total } = memberSummary(item);
		const complete = installed === total;
		return (
			<button
				key={item.collection.id}
				type="button"
				className={hero ? "mpc-card mpc-card--hero" : "mpc-card"}
				data-installed={complete ? "true" : "false"}
				onClick={() => setOpenId(item.collection.id)}
				aria-label={`${item.collection.title} — ${t("marketplace.collectionOpen")}`}
			>
				<span className="mpc-card-art" aria-hidden="true">
					{item.entries.slice(0, hero ? 3 : 2).map((entry, i) => {
						const Icon = resolveCardIcon(entry);
						return (
							<span className="mpc-card-art-icon" key={entry.name}>
								<Icon
									size={hero ? 20 : 16}
									strokeWidth={1.7}
									style={{ "--mpc-i": String(i) } as CSSProperties}
								/>
							</span>
						);
					})}
				</span>
				<span className="mpc-card-body">
					<span className="mpc-eyebrow">{t("marketplace.collectionEyebrow")}</span>
					<span className="mpc-card-title">{item.collection.title}</span>
					{item.collection.blurb !== undefined && <span className="mpc-card-blurb">{item.collection.blurb}</span>}
					<span className="mpc-card-meta">
						<span>{t("marketplace.collectionMembers", { count: String(total) })}</span>
						<span className="mpc-card-meta-sep" aria-hidden="true">
							·
						</span>
						<span className={complete ? "mpc-card-state mpc-card-state--done" : "mpc-card-state"}>
							{t("marketplace.collectionInstalled", { count: String(installed), total: String(total) })}
						</span>
					</span>
				</span>
			</button>
		);
	};

	const [heroItem, ...rest] = collections;

	return (
		<section className="mpc-section" aria-label={t("marketplace.collections")}>
			<header className="mpc-head">
				<span className="mpc-title">{t("marketplace.collections")}</span>
				<span className="mpc-hint">{t("marketplace.collectionsHint")}</span>
			</header>
			{heroItem !== undefined && card(heroItem, true)}
			{rest.length > 0 && <div className="mpc-row">{rest.map(item => card(item, false))}</div>}

			{open !== null && (
				<div className="mpc-sheet-layer" role="presentation" onClick={() => setOpenId(null)}>
					<div
						className="mpc-sheet"
						role="dialog"
						aria-modal="true"
						aria-label={open.collection.title}
						onClick={event => event.stopPropagation()}
					>
						<header className="mpc-sheet-head">
							<div className="mpc-sheet-copy">
								<span className="mpc-eyebrow">{t("marketplace.collectionEyebrow")}</span>
								<h2 className="mpc-sheet-title">{open.collection.title}</h2>
								{open.collection.blurb !== undefined && (
									<p className="mpc-sheet-blurb">{open.collection.blurb}</p>
								)}
							</div>
							<button
								type="button"
								className="mpc-sheet-close"
								onClick={() => setOpenId(null)}
								aria-label={t("settings.close")}
							>
								×
							</button>
						</header>
						<ul className="mpc-sheet-list">
							{open.entries.map(entry => {
								const Icon = resolveCardIcon(entry);
								const isInstalled = entry.installed === true;
								// A bundled member ships with the app: there is no
								// marketplace detail to open and nothing to install,
								// so its row is a label, not a button that goes nowhere.
								const face = (
									<>
										<span className="mpc-sheet-icon" aria-hidden="true">
											<Icon size={18} strokeWidth={1.6} />
										</span>
										<span className="mpc-sheet-text">
											<span className="mpc-sheet-name">{entry.name}</span>
											{entry.description !== undefined && (
												<span className="mpc-sheet-desc">{entry.description}</span>
											)}
										</span>
									</>
								);
								return (
									<li className="mpc-sheet-row" key={entry.name}>
										{entry.bundled === true ? (
											<span className="mpc-sheet-open">{face}</span>
										) : (
											<button
												type="button"
												className="mpc-sheet-open"
												onClick={() => {
													setOpenId(null);
													onOpenEntry?.(entry);
												}}
											>
												{face}
											</button>
										)}
										{isInstalled ? (
											<span className="mpc-sheet-installed">{t("peer.pluginInstalledBadge")}</span>
										) : (
											<button
												type="button"
												className="mpc-sheet-install"
												disabled={entry.busy === true || installing}
												onClick={() => void onAction?.({ kind: "install", entry })}
											>
												{t("peer.pluginInstall")}
											</button>
										)}
									</li>
								);
							})}
						</ul>
						<footer className="mpc-sheet-foot">
							<button
								type="button"
								className="mpc-sheet-install-all"
								disabled={installing || open.entries.every(entry => entry.installed === true)}
								onClick={() => void installAll(open)}
							>
								{installing ? t("marketplace.collectionInstalling") : t("marketplace.collectionInstallAll")}
							</button>
						</footer>
					</div>
				</div>
			)}
		</section>
	);
}

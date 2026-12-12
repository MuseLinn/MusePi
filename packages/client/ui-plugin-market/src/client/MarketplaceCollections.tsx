import { t } from "@musepi/client-locale/client";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-motion/client";
import type { CSSProperties, ReactNode } from "react";
import { useRef, useState } from "react";
import type { ResolvedCollection } from "./collections";
import { MarketplaceEntryIcon } from "./MarketplaceEntryIcon";
import type { MarketplaceCardAction, MarketplaceCardEntry } from "./types";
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
 * Cover: a banner across the top of each card, built from the members' own
 * marks (overlapping tiles over a per-collection wash — a collection has no
 * shipped illustration, and a placeholder image would promise art that does
 * not exist). The sheet reuses the same cover as its header banner, and
 * opening/closing morphs the WHOLE sheet from the card as one shared element
 * (View Transitions, the same contract the plugin detail dialog uses): the
 * cover sits at the top of both surfaces, so the card reads as growing into
 * the sheet rather than being replaced by it. Naming only the cover would
 * detach it mid-flight — the banner would fly while the sheet body popped in
 * already at its final place.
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

/** Deterministic wash hue per collection, so each cover reads as its own set. */
function hueOf(id: string): number {
	let hash = 0;
	for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
	return Math.abs(hash) % 360;
}

type CoverVariant = "card" | "hero" | "sheet";

/**
 * The collection cover: member marks fanned across a tinted banner. The same
 * recipe fronts the card and the sheet header; the morph names the whole
 * surfaces (card ↔ sheet), and the cover riding at the top of both snapshots
 * is what makes the growth read continuously.
 */
function CollectionCover({ item, variant }: { item: ResolvedCollection; variant: CoverVariant }): ReactNode {
	const shown = item.entries.slice(0, variant === "sheet" ? 6 : variant === "card" ? 3 : 4);
	const extra = item.entries.length - shown.length;
	const iconSize = variant === "card" ? 22 : 26;
	const style = { "--mpc-hue": String(hueOf(item.collection.id)) } as CSSProperties;
	const first = shown[0];
	return (
		<span className={`mpc-cover mpc-cover--${variant}`} style={style} aria-hidden="true">
			<span className="mpc-cover-icons">
				{shown.map(entry => (
					<span className="mpc-cover-icon" key={entry.name}>
						<MarketplaceEntryIcon entry={entry} size={iconSize} strokeWidth={1.7} />
					</span>
				))}
				{extra > 0 && <span className="mpc-cover-icon mpc-cover-more">+{extra}</span>}
			</span>
			{/* The first member's mark, oversized at low opacity on the right:
			 * the banner's empty side gets the set's own art instead of a
			 * stock illustration the collection never shipped. */}
			{first !== undefined && (
				<span className="mpc-cover-watermark">
					<MarketplaceEntryIcon entry={first} size={variant === "card" ? 92 : 118} strokeWidth={1.1} />
				</span>
			)}
		</span>
	);
}

/**
 * The sheet morphs from the card as one shared surface through the common
 * helpers in `@musepi/client-motion` — the same contract every dialog morph
 * uses (origin named before the transition, destination carrying the name in
 * the new snapshot via its CSS class, so each snapshot holds exactly one
 * name). This package previously hand-rolled that contract locally because
 * the helpers lived above it in client-core; the motion package below both
 * layers removed the reason. One guard stays local: a morph in flight makes
 * the next open/close swap instantly instead of nesting View Transitions,
 * which can skip the first update callback and strand the sheet state.
 */
const SHEET_VT_NAME = "marketplace-collection";

export function MarketplaceCollections({ collections, onAction, onOpenEntry }: MarketplaceCollectionsProps): ReactNode {
	const [openId, setOpenId] = useState<string | null>(null);
	const [installing, setInstalling] = useState(false);
	const sheetTransitionBusy = useRef(false);
	if (collections.length === 0) return null;
	const open = collections.find(item => item.collection.id === openId) ?? null;

	const trackTransition = (transition: { finished: Promise<void> } | undefined): void => {
		if (!transition) return;
		sheetTransitionBusy.current = true;
		void transition.finished.finally(() => {
			sheetTransitionBusy.current = false;
		});
	};

	const openCollection = (id: string, surface: HTMLElement | null): void => {
		if (surface === null || sheetTransitionBusy.current) {
			setOpenId(id);
			return;
		}
		trackTransition(morphSurfaceFrom(surface, SHEET_VT_NAME, () => setOpenId(id), { extraClass: "mpc-vt" }));
	};

	const closeCollection = (animate: boolean): void => {
		if (!animate || open === null || sheetTransitionBusy.current) {
			setOpenId(null);
			return;
		}
		const id = open.collection.id;
		const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id;
		const destination = document.querySelector<HTMLElement>(`[data-mpc-collection="${escaped}"]`);
		if (destination === null) {
			setOpenId(null);
			return;
		}
		const sheet = document.querySelector<HTMLElement>(".mpc-sheet");
		trackTransition(
			morphSurfaceBack(sheet, destination, SHEET_VT_NAME, () => setOpenId(null), { extraClass: "mpc-vt" }),
		);
	};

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
				data-mpc-collection={item.collection.id}
				data-installed={complete ? "true" : "false"}
				onClick={event => {
					openCollection(item.collection.id, event.currentTarget);
				}}
				aria-label={`${item.collection.title} — ${t("marketplace.collectionOpen")}`}
			>
				<CollectionCover item={item} variant={hero ? "hero" : "card"} />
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
				<div className="mpc-sheet-layer" role="presentation" onClick={() => closeCollection(true)}>
					<div
						className="mpc-sheet"
						role="dialog"
						aria-modal="true"
						aria-label={open.collection.title}
						onClick={event => event.stopPropagation()}
					>
						<div className="mpc-sheet-cover-wrap">
							<CollectionCover item={open} variant="sheet" />
							<button
								type="button"
								className="mpc-sheet-close"
								onClick={() => closeCollection(true)}
								aria-label={t("settings.close")}
							>
								×
							</button>
						</div>
						<header className="mpc-sheet-head">
							<div className="mpc-sheet-copy">
								<span className="mpc-eyebrow">{t("marketplace.collectionEyebrow")}</span>
								<h2 className="mpc-sheet-title">{open.collection.title}</h2>
								{open.collection.blurb !== undefined && (
									<p className="mpc-sheet-blurb">{open.collection.blurb}</p>
								)}
							</div>
						</header>
						<ul className="mpc-sheet-list">
							{open.entries.map(entry => {
								const isInstalled = entry.installed === true;
								// A bundled member ships with the app: there is no
								// marketplace detail to open and nothing to install,
								// so its row is a label, not a button that goes nowhere.
								const face = (
									<>
										<span className="mpc-sheet-icon" aria-hidden="true">
											<MarketplaceEntryIcon entry={entry} size={18} strokeWidth={1.6} />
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
													// No cover morph here: the host opens the
													// plugin detail with its own shared-element
													// transition, and two View Transitions in one
													// click would cancel each other.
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

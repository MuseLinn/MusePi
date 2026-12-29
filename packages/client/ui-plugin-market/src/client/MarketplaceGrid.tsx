import { t } from "@musepi/client-locale/client";
import { ScrollFloatingHeader, SearchField, useScrollShadow } from "@musepi/client-ui-primitives/client";
import { PackageOpen, RefreshCw, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MarketplaceCollection as MarketCollection, resolveCollections } from "./collections";
import { MarketplaceCard } from "./MarketplaceCard";
import { MarketplaceCollections } from "./MarketplaceCollections";
import { loadMarketplaceViewPreferences, saveMarketplaceViewPreferences } from "./marketplace-preferences";
import type { MarketplaceCardAction, MarketplaceCardEntry, MarketplaceSource } from "./types";
import "./marketplace.css";
import "./marketplace-visual.css";

/**
 * Marketplace grid container — fetches the plugin catalog via
 * `client.rpc("marketplace.list", ...)` (when {@link client} is provided),
 * groups entries by marketplace, and lets the user filter by category or
 * free text. Falls back to the supplied {@link entries} when no client is
 * available, which keeps storybook / unit tests straightforward.
 *
 * With a client the grid splits into three segments — installed / catalog /
 * custom sources — so update badges, the catalog browser, and source
 * management (add/remove/refresh `marketplace.sources.*`) each get one
 * place. Without a client the grid degrades to the flat catalog listing.
 *
 * State: segment, filter input, optional category chip selection, refresh
 * button. Busy state per card lives on the entry itself (`entry.busy`) so
 * the grid doesn't have to track a parallel map.
 */

type MarketplaceSegment = "installed" | "catalog" | "sources";

export interface MarketplaceGridProps {
	/** Pre-loaded entries; used when `client` is null. */
	entries?: readonly MarketplaceCardEntry[];
	/** Optional RPC client. When set, the grid fetches on mount and refresh. */
	client?: {
		rpc<T>(method: string, params?: unknown): Promise<T>;
	} | null;
	/** Fires for install/remove/upgrade/open actions; routing back to the host. */
	onAction?(action: MarketplaceCardAction): Promise<void> | void;
	/** Optional host hook for the bulk upgrade button, receiving the update
	 *  count so the host can confirm it. Without it the grid calls
	 *  `marketplace.upgrade` directly. */
	onUpgradeAll?(count: number): Promise<void> | void;
	/** Curated sets shown above the catalog; resolved against what loaded. */
	collections?: readonly MarketCollection[];
	/**
	 * Additional entries collections may resolve against, without joining the
	 * catalog listing (segments, counts and cards). The desktop host passes
	 * its bundled plugin inventory here so curated sets can be composed of
	 * first-party plugins that ship with the app: they are already installed,
	 * so a collection sheet shows them present instead of offering an install
	 * the market cannot perform. Catalog entries win name collisions.
	 */
	collectionEntries?: readonly MarketplaceCardEntry[];
	/** Optional placeholder when no client is wired (testing/storybook). */
	loading?: boolean;
}

interface GroupedSection {
	marketplace: string;
	entries: MarketplaceCardEntry[];
}

function groupByMarketplace(entries: readonly MarketplaceCardEntry[]): GroupedSection[] {
	const map = new Map<string, MarketplaceCardEntry[]>();
	for (const entry of entries) {
		const key = entry.marketplace ?? "default";
		const bucket = map.get(key);
		if (bucket !== undefined) bucket.push(entry);
		else map.set(key, [entry]);
	}
	return Array.from(map.entries()).map(([marketplace, items]) => ({ marketplace, entries: items }));
}

function extractCategories(entries: readonly MarketplaceCardEntry[]): string[] {
	const seen = new Set<string>();
	for (const entry of entries) {
		if (entry.category !== undefined && entry.category.length > 0) seen.add(entry.category.toLowerCase());
		for (const tag of entry.tags ?? []) seen.add(tag.toLowerCase());
	}
	return Array.from(seen).sort();
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export function MarketplaceGrid({
	entries: initialEntries,
	client,
	onAction,
	onUpgradeAll,
	loading,
	collections,
	collectionEntries,
}: MarketplaceGridProps): ReactNode {
	const [entries, setEntries] = useState<readonly MarketplaceCardEntry[]>(initialEntries ?? []);
	const [fetchError, setFetchError] = useState<string | null>(null);
	const [fetching, setFetching] = useState(false);
	const [initialPreferences] = useState(loadMarketplaceViewPreferences);
	const [segment, setSegment] = useState<MarketplaceSegment>(initialPreferences.segment);
	const [filter, setFilter] = useState(initialPreferences.filter);
	const [category, setCategory] = useState<string | null>(initialPreferences.category);
	const [sources, setSources] = useState<readonly MarketplaceSource[] | null>(null);
	const [sourcesError, setSourcesError] = useState<string | null>(null);
	const [sourceInput, setSourceInput] = useState("");
	const [sourceBusy, setSourceBusy] = useState(false);
	const [upgradingAll, setUpgradingAll] = useState(false);
	const [discovered, setDiscovered] = useState<readonly MarketplaceCardEntry[]>([]);
	const [discoverFailures, setDiscoverFailures] = useState<readonly string[]>([]);

	useEffect(() => {
		saveMarketplaceViewPreferences({ segment, filter, category });
	}, [segment, filter, category]);

	// Controlled mode: when the host supplies entries without a client
	// (storybook / tests / pre-fetched data), mirror prop changes into state
	// so refreshes and busy flags driven by the host actually render.
	useEffect(() => {
		if (client == null && initialEntries !== undefined) setEntries(initialEntries);
	}, [client, initialEntries]);

	const refresh = useCallback(async (): Promise<void> => {
		if (client == null) return;
		setFetching(true);
		setFetchError(null);
		try {
			const res = await client.rpc<{ entries: MarketplaceCardEntry[] }>("marketplace.list");
			setEntries(res.entries);
		} catch (err) {
			setFetchError(errorMessage(err));
		} finally {
			setFetching(false);
		}
	}, [client]);

	// Fetch the catalog on mount (and whenever the client identity changes)
	// so the grid is self-sufficient whenever an RPC client is wired.
	useEffect(() => {
		if (client == null) return;
		let alive = true;
		void (async () => {
			setFetching(true);
			setFetchError(null);
			try {
				const res = await client.rpc<{ entries: MarketplaceCardEntry[] }>("marketplace.list");
				if (alive) setEntries(res.entries);
			} catch (err) {
				if (alive) setFetchError(errorMessage(err));
			} finally {
				if (alive) setFetching(false);
			}
		})();
		return () => {
			alive = false;
		};
	}, [client]);

	/**
	 * Plugins found by GitHub topic. They are not part of any catalog this
	 * project curates, so they load separately and render in their own section
	 * with an unreviewed badge: one failed search must not empty the catalog.
	 */
	const loadDiscovered = useCallback(async (): Promise<void> => {
		if (client == null) return;
		try {
			const res = await client.rpc<{
				plugins?: Array<{
					repo: string;
					name: string;
					description?: string;
					version?: string;
					icon?: string;
					homepage?: string;
					license?: string;
					stars?: number;
					reviewed?: boolean;
				}>;
				failures?: string[];
			}>("marketplace.topic");
			const plugins = res?.plugins ?? [];
			setDiscovered(
				plugins.map(p => ({
					name: p.name,
					version: p.version,
					description: p.description,
					homepage: p.homepage,
					repository: `https://github.com/${p.repo}`,
					license: p.license,
					icon: p.icon,
					repo: p.repo,
					stars: p.stars ?? 0,
					reviewed: false,
					// The repo is what it installs by; the grid labels the source
					// with it so two forks of one package stay apart.
					marketplace: "github-topic",
					tags: ["unreviewed"],
				})),
			);
			setDiscoverFailures(res?.failures ?? []);
		} catch (err) {
			setDiscoverFailures([errorMessage(err)]);
		}
	}, [client]);

	const loadSources = useCallback(async (): Promise<void> => {
		if (client == null) return;
		try {
			const res = await client.rpc<{ sources: MarketplaceSource[] }>("marketplace.sources.list");
			setSources(res.sources ?? []);
			setSourcesError(null);
		} catch (err) {
			setSourcesError(errorMessage(err));
		}
	}, [client]);

	// Sources are only fetched when their segment opens: the catalog tab
	// must not pay for a registry read it never renders.
	useEffect(() => {
		if (client == null || segment !== "sources") return;
		void loadSources();
	}, [client, segment, loadSources]);

	// Discovery runs with the catalog segment: it is an addition to the market,
	// not a second place to look for plugins.
	useEffect(() => {
		if (client == null || segment !== "catalog") return;
		void loadDiscovered();
	}, [client, segment, loadDiscovered]);

	const runSourceMutation = async (mutation: () => Promise<void>): Promise<void> => {
		setSourceBusy(true);
		setSourcesError(null);
		try {
			await mutation();
			await loadSources();
			// The catalog changed (added/refreshed/removed source): re-pull the
			// entry list so the catalog segment matches the new registry.
			await refresh();
		} catch (err) {
			setSourcesError(errorMessage(err));
		} finally {
			setSourceBusy(false);
		}
	};

	const addSource = (): Promise<void> => {
		const source = sourceInput.trim();
		if (client == null || source.length === 0) return Promise.resolve();
		return runSourceMutation(async () => {
			await client.rpc("marketplace.sources.add", { source });
			setSourceInput("");
		});
	};

	const removeSource = (name: string): Promise<void> => {
		if (client == null) return Promise.resolve();
		return runSourceMutation(async () => {
			await client.rpc("marketplace.sources.remove", { name });
		});
	};

	const refreshSource = async (name?: string): Promise<void> => {
		if (client == null) return;
		setSourceBusy(true);
		setSourcesError(null);
		try {
			// The refresh response already carries the refreshed source list, so
			// no second sources.list round-trip is needed. Failures are applied
			// after the catalog refresh so the message is not cleared by it.
			const res = await client.rpc<{ sources: MarketplaceSource[]; failures: string[] }>(
				"marketplace.sources.refresh",
				name === undefined ? {} : { name },
			);
			setSources(res.sources ?? []);
			await refresh();
			if ((res.failures ?? []).length > 0) setSourcesError(res.failures.join("\n"));
		} catch (err) {
			setSourcesError(errorMessage(err));
		} finally {
			setSourceBusy(false);
		}
	};

	const upgradeAll = async (): Promise<void> => {
		setUpgradingAll(true);
		setFetchError(null);
		try {
			if (onUpgradeAll) await onUpgradeAll(updateCount);
			else if (client != null) await client.rpc("marketplace.upgrade", { all: true });
			if (client != null) await refresh();
		} catch (err) {
			setFetchError(errorMessage(err));
		} finally {
			setUpgradingAll(false);
		}
	};

	// Card actions run with a busy flag on the affected entry; on success the
	// grid re-pulls the catalog (when a client is wired) so installed state
	// flips without the host having to thread a refresh back in.
	const runAction = async (action: MarketplaceCardAction): Promise<void> => {
		const key = `${action.entry.marketplace ?? "default"}/${action.entry.name}`;
		const markBusy = (busy: boolean): void => {
			setEntries(prev => prev.map(e => (`${e.marketplace ?? "default"}/${e.name}` === key ? { ...e, busy } : e)));
		};
		markBusy(true);
		try {
			await onAction?.(action);
			if (client != null) await refresh();
			else markBusy(false);
		} catch (err) {
			setFetchError(errorMessage(err));
			markBusy(false);
		}
	};

	const installedCount = useMemo(() => entries.filter(e => e.installed === true).length, [entries]);
	const updateCount = useMemo(
		() => entries.filter(e => e.installed === true && e.updateAvailable === true).length,
		[entries],
	);

	// Discovered plugins join the catalog list, never the installed one: they
	// are candidates, and their `reviewed: false` is what tells the reader so.
	const catalogEntries = useMemo(
		() => [...entries, ...discovered.filter(d => !entries.some(e => e.repo === d.repo))],
		[entries, discovered],
	);
	const scopedEntries = useMemo(
		() => (segment === "installed" ? entries.filter(e => e.installed === true) : catalogEntries),
		[entries, segment, catalogEntries],
	);

	const filtered = useMemo(() => {
		const q = filter.trim().toLowerCase();
		return scopedEntries.filter(entry => {
			if (category !== null) {
				const cats = [entry.category ?? "", ...(entry.tags ?? [])].map(s => s.toLowerCase());
				if (!cats.includes(category)) return false;
			}
			if (q.length === 0) return true;
			const haystack =
				`${entry.name} ${entry.description ?? ""} ${entry.author ?? ""} ${(entry.tags ?? []).join(" ")}`.toLowerCase();
			return haystack.includes(q);
		});
	}, [scopedEntries, filter, category]);

	const grouped = useMemo(() => groupByMarketplace(filtered), [filtered]);
	const allCategories = useMemo(() => extractCategories(scopedEntries), [scopedEntries]);
	const hasFilter = filter.trim().length > 0 || category !== null;
	const clearFilters = (): void => {
		setFilter("");
		setCategory(null);
	};
	// 纵向边缘羽化:卡片网格长列表溢出时上下羽化。
	const shellRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(shellRef);

	// Skeleton only on the initial catalog load — a refresh over existing
	// entries keeps the cards in place (the toolbar spinner carries the
	// feedback) so installing doesn't flash the whole grid away.
	const showLoading = loading === true || (client !== undefined && fetching);
	const initialLoad = loading === true || (client !== undefined && fetching && entries.length === 0);
	const showSegments = client != null;
	const showCatalogControls = segment !== "sources";
	const sourcesLoading = sources === null && sourcesError === null;
	// Collections resolve against everything the market can talk about: the
	// loaded catalog (including topic-discovered plugins), plus the host's
	// bundled inventory. Bundled entries come first so a catalog entry wins a
	// name collision — its install/update state is the actionable one.
	const resolvedCollections = useMemo(
		() => resolveCollections(collections ?? [], [...(collectionEntries ?? []), ...catalogEntries]),
		[collections, collectionEntries, catalogEntries],
	);

	return (
		<div ref={shellRef} className="mp-grid-shell" aria-busy={showLoading ? "true" : "false"}>
			{resolvedCollections.length > 0 && segment !== "sources" && !hasFilter ? (
				<MarketplaceCollections
					collections={resolvedCollections}
					onAction={runAction}
					onOpenEntry={(entry, originEl, onTransitionUpdate) =>
						onAction?.({ kind: "open", entry, originEl, onTransitionUpdate })
					}
				/>
			) : null}
			{/* The row is layout, not a surface. `gui-liquid-glass` carries the whole
			 * material — tint, lit bands, hairlines, inner spill and lift — so
			 * applying it here made the search field, the buttons and the empty
			 * space between them one pane, and the redrawn border sat above rows it
			 * did not belong to. Each control owns its own surface; the toolbar only
			 * places them. */}
			<ScrollFloatingHeader>
				<header className="mp-grid-toolbar">
					{showCatalogControls && (
						<SearchField
							className="mp-search-field"
							inputClassName="mp-search"
							value={filter}
							onChange={setFilter}
							placeholder={t("peer.pluginSearchPlaceholder")}
							ariaLabel={t("peer.pluginSearchLabel")}
						/>
					)}
					{showCatalogControls ? (
						<>
							{showSegments && updateCount > 0 && (
								<button
									type="button"
									className="mp-btn mp-btn--accent"
									onClick={() => void upgradeAll()}
									disabled={showLoading || upgradingAll}
								>
									<RefreshCw
										size={12}
										strokeWidth={2.2}
										className={upgradingAll ? "mp-spin" : undefined}
										aria-hidden="true"
									/>
									{upgradingAll ? t("peer.pluginUpgrading") : t("peer.pluginUpgradeAll")}
								</button>
							)}
							<button
								type="button"
								className="mp-btn mp-btn--ghost"
								onClick={() => void refresh()}
								disabled={!client || showLoading}
								data-loading={showLoading ? "true" : "false"}
							>
								{showLoading ? t("peer.pluginRefreshing") : t("peer.pluginRefresh")}
							</button>
						</>
					) : (
						<button
							type="button"
							className="mp-btn mp-btn--ghost"
							onClick={() => void refreshSource()}
							disabled={sourceBusy}
						>
							<RefreshCw size={12} strokeWidth={2} aria-hidden="true" />
							{t("peer.pluginRefresh")}
						</button>
					)}
				</header>
			</ScrollFloatingHeader>

			{showSegments && (
				<div className="mp-segments" role="tablist" aria-label={t("peer.marketplaceSegmentsLabel")}>
					{(
						[
							["installed", t("peer.marketplaceSegmentInstalled"), installedCount],
							["catalog", t("peer.marketplaceSegmentCatalog"), entries.length],
							["sources", t("peer.marketplaceSegmentSources"), sources?.length ?? null],
						] as const
					).map(([id, label, count]) => (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={segment === id}
							className={`mp-segment${segment === id ? " mp-segment--active" : ""}`}
							onClick={() => setSegment(id)}
						>
							{label}
							{count !== null && <span className="mp-segment-count">{count}</span>}
						</button>
					))}
				</div>
			)}

			{showCatalogControls && allCategories.length > 0 && (
				<div className="mp-filter-bar" role="group" aria-label={t("peer.filterCategory")}>
					<button
						type="button"
						className={`mp-chip ${category === null ? "mp-chip--active" : ""}`}
						onClick={() => setCategory(null)}
					>
						{t("peer.allCategories")}
					</button>
					{allCategories.map(c => (
						<button
							key={c}
							type="button"
							className={`mp-chip ${category === c ? "mp-chip--active" : ""}`}
							onClick={() => setCategory(category === c ? null : c)}
						>
							{c}
						</button>
					))}
				</div>
			)}

			{showCatalogControls && fetchError !== null && (
				<p className="mp-error">
					{/* An unknown method is not a failure of the catalog: a peer on a
					 * remote link speaks a whitelisted RPC, and the marketplace is a
					 * daemon-side service a peer cannot reach. Measured on a phone,
					 * that surfaced as "unknown rpc method" — a raw transport string
					 * on a screen with nothing the person could do about it. The
					 * explanation replaces it; any other error keeps its detail. */}
					{/unknown rpc method/i.test(fetchError)
						? t("peer.marketplaceHostOnly")
						: `Failed to load plugins: ${fetchError}`}
				</p>
			)}

			{segment === "sources" ? (
				<section className="mp-sources" aria-label={t("peer.marketplaceSegmentSources")}>
					<form
						className="mp-source-add"
						onSubmit={e => {
							e.preventDefault();
							void addSource();
						}}
					>
						<input
							type="text"
							className="mp-source-input"
							placeholder={t("peer.marketplaceSourcePlaceholder")}
							value={sourceInput}
							onChange={e => setSourceInput(e.target.value)}
							aria-label={t("peer.marketplaceSourcePlaceholder")}
							disabled={sourceBusy}
						/>
						<button
							type="submit"
							className="mp-btn mp-btn--accent"
							disabled={sourceBusy || sourceInput.trim().length === 0}
						>
							{t("peer.marketplaceSourceAdd")}
						</button>
					</form>
					{sourcesError !== null && <p className="mp-error">{sourcesError}</p>}
					{sourcesLoading && <div className="mp-skeleton-line" aria-hidden="true" />}
					{!sourcesLoading && sources !== null && sources.length === 0 && (
						<div className="mp-empty" role="status">
							<span className="mp-empty-mark" aria-hidden="true">
								<PackageOpen size={18} strokeWidth={1.6} />
							</span>
							<p className="mp-empty-title">{t("peer.marketplaceSourcesEmpty")}</p>
						</div>
					)}
					{sources !== null && sources.length > 0 && (
						<ul className="mp-source-list">
							{sources.map(source => (
								<li key={source.name} className="mp-source-row">
									<span className="mp-source-body">
										<span className="mp-source-head">
											<span className="mp-source-name">{source.name}</span>
											<span className="mp-card-chip">{source.sourceType}</span>
										</span>
										<span className="mp-source-uri" title={source.sourceUri}>
											{source.sourceUri}
										</span>
									</span>
									<button
										type="button"
										className="mp-btn mp-btn--ghost"
										disabled={sourceBusy}
										onClick={() => void refreshSource(source.name)}
									>
										{t("peer.pluginRefresh")}
									</button>
									<button
										type="button"
										className="mp-btn mp-btn--warn"
										disabled={sourceBusy}
										onClick={() => void removeSource(source.name)}
									>
										{t("peer.pluginRemove")}
									</button>
								</li>
							))}
						</ul>
					)}
				</section>
			) : (
				<>
					{initialLoad && (
						<div className="mp-skeleton-grid" aria-hidden="true">
							{[0, 1, 2, 3, 4, 5].map(i => (
								<div key={i} className="mp-skeleton-card">
									<div className="mp-skeleton-line mp-skeleton-line--title" />
									<div className="mp-skeleton-line" />
									<div className="mp-skeleton-line mp-skeleton-line--meta" />
									<div className="mp-skeleton-line mp-skeleton-line--actions" />
								</div>
							))}
						</div>
					)}

					{!showLoading && fetchError === null && grouped.length === 0 && (
						<div className="mp-empty" role="status">
							<span className="mp-empty-mark" aria-hidden="true">
								{hasFilter ? (
									<SearchX size={18} strokeWidth={1.6} />
								) : (
									<PackageOpen size={18} strokeWidth={1.6} />
								)}
							</span>
							<p className="mp-empty-title">
								{hasFilter
									? t("peer.pluginEmptyTitle")
									: segment === "installed"
										? t("peer.marketplaceNoInstalled")
										: t("peer.noPluginsYet")}
							</p>
							{hasFilter && (
								<button type="button" className="mp-btn mp-btn--ghost" onClick={clearFilters}>
									{t("peer.pluginEmptyClear")}
								</button>
							)}
						</div>
					)}

					{!initialLoad &&
						grouped.map(section => (
							<section key={section.marketplace} className="mp-section">
								{grouped.length > 1 && <h2 className="mp-section-title">{section.marketplace}</h2>}
								<div className="mp-grid">
									{section.entries.map((entry, i) => (
										<MarketplaceCard
											key={`${section.marketplace}/${entry.name}`}
											entry={entry}
											index={i}
											onAction={a => {
												void runAction(a);
											}}
										/>
									))}
								</div>
							</section>
						))}
				</>
			)}
		</div>
	);
}

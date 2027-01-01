import { t } from "@musepi/client-locale/client";
import { MenuPopup, ScrollFloatingHeader, SearchField, useScrollShadow } from "@musepi/client-ui-primitives/client";
import { ArrowLeft, Check, PackageOpen, RefreshCw, SearchX, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MarketplaceCollection as MarketCollection, resolveCollections } from "./collections";
import { loadMarketplaceViewPreferences, saveMarketplaceViewPreferences } from "./marketplace-preferences";
import { MarketplaceCard } from "./MarketplaceCard";
import { MarketplaceCollections } from "./MarketplaceCollections";
import type { MarketplaceCardAction, MarketplaceCardEntry, MarketplaceSource } from "./types";
import "./marketplace.css";
import "./marketplace-visual.css";

/**
 * Unified marketplace grid container:
 *   1. Sticky toolbar: search field + category filter dropdown popover +
 *      custom sources toggle + refresh (+ bulk upgrade when updates exist).
 *   2. Featured collections banner (below toolbar, hidden while filtering).
 *   3. Grouped 2-column `<Card>` sections for plugin packages (with installed
 *      items remaining in place showing `已安装` + `⋮` menu).
 *   4. Optional host-provided `extraSections` (e.g. unified service/MCP catalog
 *      entries filtered by the exact same query and category).
 */

export interface MarketplaceCategoryOption {
	id: string;
	label: string;
}

export interface MarketplaceGridProps {
	/** Pre-loaded entries; used when `client` is null. */
	entries?: readonly MarketplaceCardEntry[];
	/** Optional RPC client. When set, the grid fetches on mount and refresh. */
	client?: {
		rpc<T>(method: string, params?: unknown): Promise<T>;
	} | null;
	/** Fires for install/remove/upgrade/open actions; routing back to the host. */
	onAction?(action: MarketplaceCardAction): Promise<void> | void;
	/** Optional host hook for the bulk upgrade button, receiving the update count. */
	onUpgradeAll?(count: number): Promise<void> | void;
	/** Curated sets shown below the toolbar; resolved against what loaded. */
	collections?: readonly MarketCollection[];
	/** Bundled first-party inventory used only to resolve collection members. */
	collectionEntries?: readonly MarketplaceCardEntry[];
	/** Optional placeholder when no client is wired (testing/storybook). */
	loading?: boolean;
	/** Optional controlled search query so sibling catalog sections share one bar. */
	searchQuery?: string;
	onSearchQueryChange?(value: string): void;
	/** Optional controlled category filter id (`null` = all categories). */
	selectedCategory?: string | null;
	onCategoryChange?(category: string | null): void;
	/** Additional category options merged into the filter dropdown. */
	extraCategories?: readonly MarketplaceCategoryOption[];
	/** Optional sibling catalog sections rendered under the same toolbar & grid rhythm. */
	extraSections?: ReactNode;
	/** True when `extraSections` currently renders at least one matching entry. */
	extraHasMatches?: boolean;
	/** Optional hook called alongside marketplace refresh. */
	onRefreshExtra?(): void;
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
	searchQuery,
	onSearchQueryChange,
	selectedCategory,
	onCategoryChange,
	extraCategories,
	extraSections,
	extraHasMatches = false,
	onRefreshExtra,
}: MarketplaceGridProps): ReactNode {
	const [entries, setEntries] = useState<readonly MarketplaceCardEntry[]>(initialEntries ?? []);
	const [fetchError, setFetchError] = useState<string | null>(null);
	const [fetching, setFetching] = useState(false);
	const [initialPreferences] = useState(loadMarketplaceViewPreferences);
	const [sourcesOpen, setSourcesOpen] = useState(initialPreferences.segment === "sources" && client != null);
	const [internalFilter, setInternalFilter] = useState(initialPreferences.filter);
	const [internalCategory, setInternalCategory] = useState<string | null>(initialPreferences.category);
	const [filterMenuOpen, setFilterMenuOpen] = useState(false);
	const filterBtnRef = useRef<HTMLButtonElement | null>(null);
	const [sources, setSources] = useState<readonly MarketplaceSource[] | null>(null);
	const [sourcesError, setSourcesError] = useState<string | null>(null);
	const [sourceInput, setSourceInput] = useState("");
	const [sourceBusy, setSourceBusy] = useState(false);
	const [upgradingAll, setUpgradingAll] = useState(false);
	const [discovered, setDiscovered] = useState<readonly MarketplaceCardEntry[]>([]);
	const [, setDiscoverFailures] = useState<readonly string[]>([]);

	const filter = searchQuery ?? internalFilter;
	const setFilter = (next: string): void => {
		if (onSearchQueryChange) onSearchQueryChange(next);
		else setInternalFilter(next);
	};
	const category = selectedCategory !== undefined ? selectedCategory : internalCategory;
	const setCategory = (next: string | null): void => {
		if (onCategoryChange) onCategoryChange(next);
		else setInternalCategory(next);
	};

	useEffect(() => {
		saveMarketplaceViewPreferences({
			segment: sourcesOpen ? "sources" : "catalog",
			filter,
			category,
		});
	}, [sourcesOpen, filter, category]);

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

	useEffect(() => {
		if (client == null || !sourcesOpen) return;
		void loadSources();
	}, [client, sourcesOpen, loadSources]);

	useEffect(() => {
		if (client == null || sourcesOpen) return;
		void loadDiscovered();
	}, [client, sourcesOpen, loadDiscovered]);

	const runSourceMutation = async (mutation: () => Promise<void>): Promise<void> => {
		setSourceBusy(true);
		setSourcesError(null);
		try {
			await mutation();
			await loadSources();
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

	const updateCount = useMemo(
		() => entries.filter(e => e.installed === true && e.updateAvailable === true).length,
		[entries],
	);

	// Discovered plugins stay in the catalog feed with `reviewed: false`.
	const catalogEntries = useMemo(() => {
		const entryRepos = new Set(entries.map(e => e.repo));
		return [...entries, ...discovered.filter(d => !entryRepos.has(d.repo))];
	}, [entries, discovered]);

	const filtered = useMemo(() => {
		const q = filter.trim().toLowerCase();
		return catalogEntries.filter(entry => {
			if (category !== null) {
				if (category === "packages") {
					// Explicit "插件包" bucket includes every marketplace package.
				} else {
					const cats = [entry.category ?? "", ...(entry.tags ?? [])].map(s => s.toLowerCase());
					if (!cats.includes(category.toLowerCase())) return false;
				}
			}
			if (q.length === 0) return true;
			const haystack =
				`${entry.name} ${entry.description ?? ""} ${entry.author ?? ""} ${(entry.tags ?? []).join(" ")}`.toLowerCase();
			return haystack.includes(q);
		});
	}, [catalogEntries, filter, category]);

	const grouped = useMemo(() => groupByMarketplace(filtered), [filtered]);
	const categoryOptions = useMemo<MarketplaceCategoryOption[]>(() => {
		const out: MarketplaceCategoryOption[] = [];
		const seen = new Set<string>();
		const push = (id: string, label: string): void => {
			const key = id.toLowerCase();
			if (seen.has(key)) return;
			seen.add(key);
			out.push({ id, label });
		};
		if (extraCategories && catalogEntries.length > 0) {
			push("packages", t("marketplace.packagesSectionTitle"));
		}
		for (const item of extraCategories ?? []) push(item.id, item.label);
		for (const id of extractCategories(catalogEntries)) push(id, id);
		return out;
	}, [extraCategories, catalogEntries]);

	const hasFilter = filter.trim().length > 0 || category !== null;
	const clearFilters = (): void => {
		setFilter("");
		setCategory(null);
	};
	const activeCategoryLabel =
		category === null ? null : (categoryOptions.find(opt => opt.id === category)?.label ?? category);

	const shellRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(shellRef);

	const showLoading = loading === true || (client !== undefined && fetching);
	const initialLoad = loading === true || (client !== undefined && fetching && entries.length === 0);
	const showSourcesButton = client != null;
	const sourcesLoading = sources === null && sourcesError === null;
	const resolvedCollections = useMemo(
		() => resolveCollections(collections ?? [], [...(collectionEntries ?? []), ...catalogEntries]),
		[collections, collectionEntries, catalogEntries],
	);

	return (
		<div ref={shellRef} className="mp-grid-shell" aria-busy={showLoading ? "true" : "false"}>
			<ScrollFloatingHeader>
				<header className="mp-grid-toolbar">
					{sourcesOpen ? (
						<>
							<button
								type="button"
								className="mp-btn mp-btn--ghost mp-back-btn"
								onClick={() => setSourcesOpen(false)}
							>
								<ArrowLeft size={13} strokeWidth={2} aria-hidden="true" />
								{t("marketplace.sourcesBack")}
							</button>
							<button
								type="button"
								className="mp-btn mp-btn--ghost"
								onClick={() => void refreshSource()}
								disabled={sourceBusy}
							>
								<RefreshCw size={12} strokeWidth={2} aria-hidden="true" />
								{t("peer.pluginRefresh")}
							</button>
						</>
					) : (
						<>
							<SearchField
								className="mp-search-field"
								inputClassName="mp-search"
								value={filter}
								onChange={setFilter}
								placeholder={t("peer.pluginSearchPlaceholder")}
								ariaLabel={t("peer.pluginSearchLabel")}
							/>
							{categoryOptions.length > 0 && (
								<>
									<button
										ref={filterBtnRef}
										type="button"
										data-mp-category-trigger=""
										className={`mp-btn mp-btn--ghost mp-filter-trigger${category !== null ? " mp-filter-trigger--active" : ""}`}
										aria-label={t("peer.filterCategory")}
										aria-haspopup="menu"
										aria-expanded={filterMenuOpen}
										title={activeCategoryLabel ?? t("peer.filterCategory")}
										onClick={() => setFilterMenuOpen(open => !open)}
									>
										<SlidersHorizontal size={14} strokeWidth={1.9} aria-hidden="true" />
										{activeCategoryLabel !== null && (
											<span className="mp-filter-label">{activeCategoryLabel}</span>
										)}
									</button>
									<MenuPopup
										open={filterMenuOpen}
										anchor={filterBtnRef.current}
										onOpenChange={setFilterMenuOpen}
										align="right"
										flipMode="overflow"
										className="gui-context-menu mp-filter-menu"
									>
										<div className="mp-filter-menu-title">{t("marketplace.filterCategoryTitle")}</div>
										<button
											type="button"
											role="menuitemradio"
											aria-checked={category === null}
											className="gui-context-item mp-filter-menu-item"
											onClick={() => {
												setCategory(null);
												setFilterMenuOpen(false);
											}}
										>
											<span className="flex-1 truncate text-left">{t("peer.allCategories")}</span>
											{category === null && <Check size={13} strokeWidth={2.2} aria-hidden="true" />}
										</button>
										{categoryOptions.map(opt => {
											const active = category === opt.id;
											return (
												<button
													key={opt.id}
													type="button"
													role="menuitemradio"
													aria-checked={active}
													className="gui-context-item mp-filter-menu-item"
													onClick={() => {
														setCategory(active ? null : opt.id);
														setFilterMenuOpen(false);
													}}
												>
													<span className="flex-1 truncate text-left">{opt.label}</span>
													{active && <Check size={13} strokeWidth={2.2} aria-hidden="true" />}
												</button>
											);
										})}
									</MenuPopup>
								</>
							)}
							{showSourcesButton && updateCount > 0 && (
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
							{showSourcesButton && (
								<button type="button" className="mp-btn mp-btn--ghost" onClick={() => setSourcesOpen(true)}>
									{t("marketplace.sourcesToggle")}
								</button>
							)}
							<button
								type="button"
								className="mp-btn mp-btn--ghost"
								onClick={() => {
									void refresh();
									onRefreshExtra?.();
								}}
								disabled={!client || showLoading}
								data-loading={showLoading ? "true" : "false"}
							>
								{showLoading ? t("peer.pluginRefreshing") : t("peer.pluginRefresh")}
							</button>
						</>
					)}
				</header>
			</ScrollFloatingHeader>

			{sourcesOpen ? (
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
					{resolvedCollections.length > 0 && !hasFilter ? (
						<MarketplaceCollections
							collections={resolvedCollections}
							onAction={runAction}
							onOpenEntry={(entry, originEl, onTransitionUpdate) =>
								onAction?.({ kind: "open", entry, originEl, onTransitionUpdate })
							}
						/>
					) : null}

					{fetchError !== null && (
						<p className="mp-error">
							{/unknown rpc method/i.test(fetchError)
								? t("peer.marketplaceHostOnly")
								: `Failed to load plugins: ${fetchError}`}
						</p>
					)}

					{initialLoad && (
						<div className="mp-skeleton-grid" aria-hidden="true">
							{[0, 1, 2, 3, 4, 5].map(i => (
								<div key={i} className="mp-skeleton-card">
									<div className="mp-skeleton-line mp-skeleton-line--title" />
									<div className="mp-skeleton-line" />
									<div className="mp-skeleton-line mp-skeleton-line--meta" />
								</div>
							))}
						</div>
					)}

					{!showLoading && fetchError === null && grouped.length === 0 && !extraHasMatches && (
						<div className="mp-empty" role="status">
							<span className="mp-empty-mark" aria-hidden="true">
								{hasFilter ? (
									<SearchX size={18} strokeWidth={1.6} />
								) : (
									<PackageOpen size={18} strokeWidth={1.6} />
								)}
							</span>
							<p className="mp-empty-title">{hasFilter ? t("peer.pluginEmptyTitle") : t("peer.noPluginsYet")}</p>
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
								{(grouped.length > 1 || extraSections !== undefined) && (
									<h2 className="mp-section-title">
										{grouped.length > 1 ? section.marketplace : t("marketplace.packagesSectionTitle")}
									</h2>
								)}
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

					{!initialLoad && extraSections}
				</>
			)}
		</div>
	);
}

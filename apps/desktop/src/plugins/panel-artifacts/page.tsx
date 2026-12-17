/**
 * LibraryPage — the left-rail 资料库 (Library) destination.
 *
 * One catalogue over apps, boards, workbench artifacts, workspace/memory
 * files and bot skills (the `library.*` RPCs, `@musepi/library` types).
 * Layout: category rail (search + grouped nav with counts) · card list ·
 * shared `LibraryDetail` viewer. The viewer chrome, cards and pills come
 * from `@musepi/client-ui-agents` so the bot panel and the all-bots dialog
 * reuse the same pieces; this file owns only the page's data loading and
 * three-column orchestration.
 *
 * Navigation seams stay compatible with the previous artifacts page:
 *   - `jumpDir` (right panel's browse-all) selects the artifact/app whose
 *     source dir matches, then `onJumpConsumed`.
 *   - `jumpId` (chat library card / `musepi-open-library` / `musepi-open-app`)
 *     selects the exact item id; a `board:` id opens the board destination
 *     directly. `onJumpIdConsumed` fires once the list has loaded.
 *   - `board:` cards open the board viewer; its 打开看板 action dispatches
 *     `musepi-open-board`.
 */
import type { RpcClient } from "@musepi/client-core";
import { SearchField, t } from "@musepi/client-core";
import {
	emptyLibraryCounts,
	LIBRARY_CATEGORY_GROUPS,
	LIBRARY_CATEGORY_META,
	LibraryDetail,
	LibraryItemCard,
	libraryList,
	normalizeLibraryCounts,
	useAppInstallController,
} from "@musepi/client-ui-agents/src/client/library/index";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { Icon } from "@musepi/client-ui-primitives";
import type { LibraryCategory, LibraryItem, LibraryListResult } from "@musepi/library";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactsPageNavigation, SlotComponentProps } from "../../lib/slot-host";

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	return error == null ? "" : String(error);
}

function dispatchOpenBoard(item: LibraryItem): void {
	const boardId = item.board?.boardId ?? item.id.replace(/^board:/, "");
	window.dispatchEvent(new CustomEvent("musepi-open-board", { detail: { id: boardId, title: item.title } }));
}

const EMPTY_LIST: LibraryListResult = { items: [], counts: emptyLibraryCounts() };

export function LibraryPage({
	rpc,
	cwd,
	jumpDir,
	onJumpConsumed,
	jumpId,
	onJumpIdConsumed,
}: {
	rpc: RpcClient | null;
	cwd?: string;
	onBack(): void;
	/** Artifact dir to preselect when the list lands (right panel browse-all). */
	jumpDir?: string | null;
	onJumpConsumed?(): void;
	/** Exact item id to select (chat library card / app deep link). */
	jumpId?: string | null;
	onJumpIdConsumed?(): void;
}): ReactNode {
	const [category, setCategory] = useState<LibraryCategory>("all");
	const [query, setQuery] = useState("");
	const [serverQuery, setServerQuery] = useState("");
	const [data, setData] = useState<LibraryListResult | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
	const seqRef = useRef(0);
	const install = useAppInstallController();

	// Debounce the query before hitting `library.list`; the input stays instant.
	useEffect(() => {
		const next = query.trim();
		if (next === serverQuery) return;
		const timer = setTimeout(() => setServerQuery(next), 160);
		return () => clearTimeout(timer);
	}, [query, serverQuery]);

	const load = useCallback(
		async (listQuery: string): Promise<LibraryListResult | null> => {
			const seq = ++seqRef.current;
			if (!rpc) {
				const empty = EMPTY_LIST;
				setData(empty);
				setError(null);
				setLoading(false);
				return empty;
			}
			setLoading(true);
			try {
				const result = await libraryList(rpc, {
					...(cwd ? { cwd } : {}),
					...(listQuery ? { query: listQuery } : {}),
				});
				if (seq !== seqRef.current) return null;
				const next: LibraryListResult = {
					items: result?.items ?? [],
					counts: normalizeLibraryCounts(result?.counts),
				};
				setData(next);
				setError(null);
				setLoading(false);
				return next;
			} catch (err) {
				if (seq !== seqRef.current) return null;
				setError(errorText(err));
				setLoading(false);
				return null;
			}
		},
		[rpc, cwd],
	);

	useEffect(() => {
		void load(serverQuery);
	}, [load, serverQuery]);

	const reload = useCallback(async (): Promise<void> => {
		await load(serverQuery);
	}, [load, serverQuery]);

	const items = data?.items ?? [];
	const counts = data?.counts ?? emptyLibraryCounts();
	const visible = useMemo(
		() => (category === "all" ? items : items.filter(item => item.category === category)),
		[items, category],
	);
	const selectedItem = useMemo(
		() => (selectedId ? (items.find(item => item.id === selectedId) ?? null) : null),
		[items, selectedId],
	);
	const linkedAppFor = useCallback(
		(item: LibraryItem): LibraryItem | null => {
			if (item.kind !== "artifact" || !item.artifact) return null;
			const { cwd: artifactCwd, dir } = item.artifact;
			return (
				items.find(
					candidate =>
						candidate.kind === "app" &&
						candidate.artifact?.cwd === artifactCwd &&
						candidate.artifact?.dir === dir,
				) ?? null
			);
		},
		[items],
	);

	// Consume navigation jumps once the catalogue arrives.
	useEffect(() => {
		if (!data) return;
		if (jumpId) {
			const hit = items.find(item => item.id === jumpId);
			onJumpIdConsumed?.();
			if (hit) {
				if (jumpId.startsWith("board:")) {
					dispatchOpenBoard(hit);
					return;
				}
				setCategory(prev => (prev === "all" || prev === hit.category ? prev : "all"));
				setSelectedId(hit.id);
				setNotice(null);
			}
			return;
		}
		if (jumpDir) {
			const hit =
				items.find(item => item.kind === "artifact" && item.artifact?.dir === jumpDir) ??
				items.find(item => item.kind === "app" && item.artifact?.dir === jumpDir);
			onJumpConsumed?.();
			if (hit) {
				setCategory(prev => (prev === "all" || prev === hit.category ? prev : "all"));
				setSelectedId(hit.id);
				setNotice(null);
			}
		}
		// `items`/`data` are derived from the same fetch; the effect re-runs on each reload.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [data, jumpId, jumpDir]);

	const selectItem = (item: LibraryItem): void => {
		setSelectedId(item.id);
		setNotice(null);
	};

	const openApp = useCallback((appId: string): void => {
		setSelectedId(`app:${appId}`);
		setCategory(prev => (prev === "all" || prev === "app" ? prev : "app"));
	}, []);

	const categoryMeta = LIBRARY_CATEGORY_META[category] ?? LIBRARY_CATEGORY_META.all;
	const searching = serverQuery !== "" || query.trim() !== "";
	const isEmpty = items.length === 0 && !searching;
	const listTitle = searching ? t("tools.librarySearchResults") : t(categoryMeta.labelKey);
	const showSkeleton = data === null && loading;

	const noticeNode = notice && (
		<div
			className={`gui-lib-toast gui-lib-toast--${notice.tone}`}
			role={notice.tone === "err" ? "alert" : "status"}
			data-library-notice={notice.tone}
		>
			<span className="gui-lib-toast-text">{notice.text}</span>
			<button
				type="button"
				className="gui-lib-toast-close"
				aria-label={t("settings.close")}
				onClick={() => setNotice(null)}
			>
				<Icon name="close" aria-hidden="true" />
			</button>
		</div>
	);

	return (
		<div className="gui-lib-page" data-library-page="" data-library-loading={loading ? "true" : "false"}>
			<WorkspacePageHeader
				icon="stack"
				title={t("tools.library")}
				description={t("tools.libraryDescription")}
				meta={
					data && !error ? (
						<span className="gui-lib-total" data-library-total="">
							{counts.all ?? items.length}
						</span>
					) : undefined
				}
				actions={
					<button
						type="button"
						className="gui-btn gui-btn-icon"
						title={t("settings.refresh")}
						aria-label={t("settings.refresh")}
						onClick={() => void reload()}
					>
						<RefreshCw size={14} className={loading ? "gui-lib-spin" : undefined} />
					</button>
				}
			/>
			<div className="gui-lib-body" data-library-body="">
				<aside className="gui-lib-side">
					<div className="gui-lib-search">
						<SearchField
							size="compact"
							value={query}
							onChange={setQuery}
							placeholder={t("tools.librarySearchPlaceholder")}
							ariaLabel={t("tools.librarySearchPlaceholder")}
						/>
					</div>
					<nav className="gui-lib-nav" aria-label={t("tools.library")}>
						{LIBRARY_CATEGORY_GROUPS.map(group => (
							<div className="gui-lib-nav-group" key={group.id}>
								<div className="gui-lib-nav-heading">{t(group.labelKey)}</div>
								{group.items.map(def => (
									<button
										key={def.id}
										type="button"
										className="gui-lib-nav-item"
										aria-current={category === def.id ? "page" : undefined}
										data-library-category-button={def.id}
										onClick={() => setCategory(def.id)}
									>
										<Icon name={def.icon} className="gui-lib-nav-icon" aria-hidden="true" />
										<span className="gui-lib-nav-label">{t(def.labelKey)}</span>
										{data && !error ? (
											<span className="gui-lib-nav-count" data-library-count={def.id}>
												{counts[def.id] ?? 0}
											</span>
										) : null}
									</button>
								))}
							</div>
						))}
					</nav>
				</aside>
				<div className="gui-lib-main">
					{error ? (
						<div className="gui-lib-state gui-lib-state--full">
							<span className="gui-lib-state-icon" aria-hidden="true">
								<Icon name="error-warning" />
							</span>
							<p className="gui-lib-state-title">{t("tools.libraryLoadError")}</p>
							<p className="gui-lib-state-error">{error}</p>
							<button type="button" className="gui-lib-act" onClick={() => void reload()}>
								{t("tools.libraryRetry")}
							</button>
						</div>
					) : showSkeleton ? (
						<div className="gui-lib-skeletons" aria-label={t("settings.loading")}>
							{[0, 1, 2, 3, 4].map(i => (
								<div className="gui-lib-skeleton-card" key={i}>
									<span className="gui-lib-skeleton-tile" />
									<span className="gui-lib-skeleton-bars">
										<span className="gui-lib-skeleton-bar" />
										<span className="gui-lib-skeleton-bar gui-lib-skeleton-bar--short" />
									</span>
								</div>
							))}
						</div>
					) : isEmpty ? (
						<div className="gui-lib-state gui-lib-state--full" data-library-empty="">
							<span className="gui-lib-state-icon" aria-hidden="true">
								<Icon name="archive-stack" />
							</span>
							<p className="gui-lib-state-title">{t("tools.libraryEmpty")}</p>
							<p className="gui-lib-state-hint">{t("tools.libraryEmptyHint")}</p>
						</div>
					) : (
						<>
							<section className="gui-lib-list" aria-label={listTitle}>
								<header className="gui-lib-list-head">
									<h2 className="gui-lib-list-title">{listTitle}</h2>
									<span className="gui-lib-list-count" data-library-visible-count="">
										{visible.length}
									</span>
								</header>
								{visible.length === 0 ? (
									<div className="gui-lib-state gui-lib-state--list" data-library-no-results="">
										<span className="gui-lib-state-icon" aria-hidden="true">
											<Icon name={searching ? "menu-search" : "archive-stack"} />
										</span>
										<p className="gui-lib-state-title">
											{searching ? t("tools.libraryNoResults") : t("tools.libraryCategoryEmpty")}
										</p>
										<p className="gui-lib-state-hint">
											{searching ? t("tools.libraryNoResultsHint") : t("tools.libraryCategoryEmptyHint")}
										</p>
										{query.trim() !== "" && (
											<button type="button" className="gui-lib-act" onClick={() => setQuery("")}>
												{t("tools.libraryClearSearch")}
											</button>
										)}
									</div>
								) : (
									<div className="gui-lib-cards">
										{visible.map(item => (
											<LibraryItemCard
												key={item.id}
												item={item}
												selected={selectedItem?.id === item.id}
												onSelect={selectItem}
												installed={
													item.kind === "app" &&
													install.installed.has(item.app?.appId ?? item.id.replace(/^app:/, ""))
												}
												desktop={
													item.kind === "app" &&
													install.desktop.has(item.app?.appId ?? item.id.replace(/^app:/, ""))
												}
											/>
										))}
									</div>
								)}
							</section>
							<section className="gui-lib-detail-pane" aria-label={t("tools.librarySelectHint")}>
								{noticeNode}
								{selectedItem && rpc ? (
									<LibraryDetail
										key={selectedItem.id}
										rpc={rpc}
										item={selectedItem}
										linkedApp={linkedAppFor(selectedItem)}
										install={install}
										onChanged={reload}
										onRemoved={id => setSelectedId(prev => (prev === id ? null : prev))}
										onOpenApp={openApp}
										onNotice={(tone, text) => setNotice({ tone, text })}
									/>
								) : (
									<div className="gui-lib-state gui-lib-state--viewer">
										<span className="gui-lib-state-icon" aria-hidden="true">
											<Icon name="stack" />
										</span>
										<p className="gui-lib-state-title">{t("tools.librarySelectHint")}</p>
									</div>
								)}
							</section>
						</>
					)}
				</div>
			</div>
		</div>
	);
}

/** Backwards-compatible name for callers that still import `ArtifactsPage`. */
export const ArtifactsPage = LibraryPage;

/** Slot adapter: the keyed main artifacts destination → LibraryPage with the
 *  shell's page navigation (preselected artifact dir / exact item id). */
export default function ArtifactsPageSlot({ rpc, cwd, page }: SlotComponentProps): ReactNode {
	const nav = page as ArtifactsPageNavigation | undefined;
	return (
		<LibraryPage
			rpc={rpc ?? null}
			cwd={cwd}
			onBack={nav?.onBack ?? (() => {})}
			jumpDir={nav?.jumpDir ?? null}
			onJumpConsumed={nav?.onJumpConsumed}
			jumpId={nav?.jumpId ?? null}
			onJumpIdConsumed={nav?.onJumpIdConsumed}
		/>
	);
}

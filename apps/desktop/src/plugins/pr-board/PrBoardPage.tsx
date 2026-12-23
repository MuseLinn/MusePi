/**
 * PrBoardPage — the main-view surface for the PR/issue center (sidebar
 * 「问题与拉取请求」entry). A full page over the chat column: page header
 * with the back-to-workspace action, then the shared PrCenter body. The
 * app keeps the chat surface mounted underneath (display:none), so
 * leaving the page restores the session view without a re-mount.
 *
 * Project semantics: the board keeps its OWN selection — the one it was
 * left on (persisted under `musepi-prboard-project`), falling back to the
 * app's current workspace and then the first known project. The picker
 * itself lives at the top of the board's filter rail (the reference
 * board's repo switcher sits in its rail, not the page header); switching
 * it changes the board's project only, never the workspace the rest of
 * the app shows. With no known project at all the body is a one-line
 * hint, never a spinner — there is no request in flight to wait for.
 *
 * Selection model (one value space, shared with the rail picker):
 * "__all__" (the cross-repo aggregate), a repo slug (`repo:<slug>` when
 * persisted), or a local directory. Sources, unioned by slug:
 * - local projects from the daemon workspace registry (`workspace.list`
 *   via client-core `listProjects`, each row carrying its origin slug as
 *   `gitRemote`), with the legacy localStorage list as the pre-connect
 *   fallback;
 * - remote repositories from `github.repoList` (`gh repo list`).
 * A slug with a local checkout resolves to that directory (gh runs there);
 * a remote-only slug runs slug-addressed. Directories with no parseable
 * origin stay selectable in the picker's fallback group.
 */

import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { directoriesEqual, listProjects } from "@musepi/client-core/src/lib/workspace-projects";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { type SeasonId, useSeasonalTouches } from "@musepi/client-ui-primitives/client";
import { Flower2, Leaf, Snowflake, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ALL_REPOS_SELECTION, PrCenter, type PrCenterTab, type RepoPickerModel } from "./pr-center";

const PR_CENTER_TAB_KEY = "musepi-gui-prcenter-tab";

const SEASON_META: Record<
	SeasonId,
	{
		icon: typeof Snowflake;
		labelKey: "general.seasonWinter" | "general.seasonSpring" | "general.seasonSummer" | "general.seasonAutumn";
	}
> = {
	winter: { icon: Snowflake, labelKey: "general.seasonWinter" },
	spring: { icon: Flower2, labelKey: "general.seasonSpring" },
	summer: { icon: Sun, labelKey: "general.seasonSummer" },
	autumn: { icon: Leaf, labelKey: "general.seasonAutumn" },
};

/** The board's own memory: which selection it was last left on. */
const BOARD_PROJECT_KEY = "musepi-prboard-project";
/** Persisted form of the aggregate selection (the picker value itself). */
const ALL_VALUE = ALL_REPOS_SELECTION;

interface LocalProject {
	dir: string;
	slug: string | null;
}

/** Known-workspace list (same source the welcome chips and sidebar read —
 *  seeded from session cwds and explicit picks). Pre-connect fallback only;
 *  the daemon registry replaces it once `workspace.list` answers. */
function knownProjects(): string[] {
	try {
		const raw = localStorage.getItem("musepi-gui-projects");
		const list = raw ? (JSON.parse(raw) as unknown) : [];
		return Array.isArray(list) ? list.filter((d): d is string => typeof d === "string") : [];
	} catch {
		return [];
	}
}

function readBoardPick(): string | null {
	try {
		return localStorage.getItem(BOARD_PROJECT_KEY);
	} catch {
		return null;
	}
}

/** Normalize any selection spelling (persisted dir / `repo:<slug>` / slug /
 *  "__all__") against the currently known options; null when unresolvable. */
function normalizeSelection(
	value: string | null,
	locals: LocalProject[],
	repos: { slug: string; dir?: string }[],
): string | null {
	if (!value) return null;
	if (value === ALL_VALUE) return repos.length > 0 ? ALL_VALUE : null;
	const slug = value.startsWith("repo:") ? value.slice("repo:".length) : value;
	const local = locals.find(project => directoriesEqual(project.dir, value));
	if (local) return local.slug ?? local.dir;
	if (repos.some(repo => repo.slug === slug)) return slug;
	return null;
}

/** The resolution chain: the board's own last pick while it still resolves,
 *  else the app's current workspace, else the first local project, else the
 *  first repo. */
function resolveSelection(
	picked: string | null,
	locals: LocalProject[],
	repos: { slug: string; dir?: string }[],
): string | null {
	const saved = normalizeSelection(picked, locals, repos);
	if (saved) return saved;
	try {
		const current = normalizeSelection(localStorage.getItem("musepi-gui-project"), locals, repos);
		if (current) return current;
	} catch {
		// storage unavailable
	}
	const firstLocal = locals[0];
	if (firstLocal) return firstLocal.slug ?? firstLocal.dir;
	return repos[0]?.slug ?? null;
}

export function PrBoardPage({ rpc }: { rpc: RpcClient | null; onBack(): void }): ReactNode {
	const seasonal = useSeasonalTouches();
	const seasonBadge = seasonal.enabled ? SEASON_META[seasonal.activeSeason] : null;
	const SeasonIcon = seasonBadge?.icon ?? null;
	const [tab, setTab] = useState<PrCenterTab>(() => {
		try {
			return localStorage.getItem(PR_CENTER_TAB_KEY) === "issues" ? "issues" : "prs";
		} catch {
			return "prs";
		}
	});
	const pickTab = (next: PrCenterTab): void => {
		setTab(next);
		try {
			localStorage.setItem(PR_CENTER_TAB_KEY, next);
		} catch {
			// convenience only
		}
	};
	const [locals, setLocals] = useState<LocalProject[]>(() => knownProjects().map(dir => ({ dir, slug: null })));
	const [remoteSlugs, setRemoteSlugs] = useState<string[]>([]);
	const [picked, setPicked] = useState<string | null>(() => readBoardPick());

	useEffect(() => {
		if (!rpc) return;
		let cancelled = false;
		void listProjects(rpc)
			.then(rows => {
				if (cancelled || rows.length === 0) return;
				const next: LocalProject[] = [];
				const seen = (dir: string): boolean => next.some(project => directoriesEqual(project.dir, dir));
				for (const row of rows) {
					if (row.root && !seen(row.root)) next.push({ dir: row.root, slug: row.gitRemote ?? null });
					for (const dir of row.additionalDirs ?? []) {
						if (!seen(dir)) next.push({ dir, slug: null });
					}
				}
				if (next.length > 0) setLocals(next);
			})
			.catch(() => undefined);
		void rpc
			.request<{ repos?: { slug: string }[] }>("github.repoList", {})
			.then(res => {
				if (cancelled) return;
				const slugs = (res?.repos ?? []).map(repo => repo.slug).filter(slug => slug !== "");
				if (slugs.length > 0) setRemoteSlugs(slugs);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [rpc]);

	// Remote group: `gh repo list` order first, then local-only slugs; a slug
	// with a local checkout carries its dir so gh runs in the checkout.
	const repos: { slug: string; dir?: string }[] = [];
	const localDirBySlug = new Map<string, string>();
	for (const project of locals) {
		if (project.slug && !localDirBySlug.has(project.slug)) localDirBySlug.set(project.slug, project.dir);
	}
	for (const slug of remoteSlugs) {
		if (!repos.some(repo => repo.slug === slug)) repos.push({ slug, dir: localDirBySlug.get(slug) });
	}
	for (const [slug, dir] of localDirBySlug) {
		if (!repos.some(repo => repo.slug === slug)) repos.push({ slug, dir });
	}
	const localDirs = locals.filter(project => !project.slug).map(project => project.dir);
	const selection = resolveSelection(picked, locals, repos);

	const switchSelection = (value: string): void => {
		// Board-local memory only — the app-wide workspace stays untouched:
		// switching the board never moves the rest of the app.
		setPicked(value);
		const isDir = locals.some(project => project.dir === value);
		const persisted = value === ALL_VALUE ? ALL_VALUE : isDir ? value : `repo:${value}`;
		try {
			localStorage.setItem(BOARD_PROJECT_KEY, persisted);
		} catch {
			// storage unavailable — the pick still lasts for this mount
		}
	};

	const picker: RepoPickerModel | null =
		selection !== null ? { selection, repos, locals: localDirs, onSwitch: switchSelection } : null;

	// Resolve the selection into PrCenter's routing: a local checkout keeps
	// the dir as cwd; a remote-only slug addresses by slug (storage base =
	// slug); the aggregate fans out over every repo slug.
	const selectedRepo = selection !== null ? repos.find(repo => repo.slug === selection) : undefined;
	const centerCwd = selection === ALL_VALUE ? ALL_VALUE : (selectedRepo?.dir ?? selection ?? "");
	const centerRepoSlug = selectedRepo ? selectedRepo.slug : null;
	const aggregateRepos = selection === ALL_VALUE ? repos.map(repo => repo.slug) : null;

	return (
		<div
			className="gui-prboard-shell flex h-full min-h-0 flex-col"
			data-season={seasonal.enabled ? seasonal.activeSeason : undefined}
		>
			<WorkspacePageHeader
				icon="git-pull-request"
				title={t("pr board")}
				meta={
					seasonBadge && SeasonIcon ? (
						<span
							className="gui-prboard-season-icon"
							title={t(seasonBadge.labelKey)}
							aria-label={t(seasonBadge.labelKey)}
						>
							<SeasonIcon className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
						</span>
					) : undefined
				}
				actions={
					<Segmented
						ariaLabel={t("settings.pullRequests")}
						value={tab}
						onChange={pickTab}
						options={[
							{ value: "prs", label: t("pull requests") },
							{ value: "issues", label: t("issues") },
						]}
					/>
				}
			/>
			<div
				className="gui-prboard-body min-h-0 flex-1"
				data-season={seasonal.enabled ? seasonal.activeSeason : undefined}
			>
				{rpc && selection !== null ? (
					<PrCenter
						rpc={rpc}
						cwd={centerCwd}
						repoSlug={centerRepoSlug}
						aggregateRepos={aggregateRepos}
						picker={picker}
						tab={tab}
						onTabChange={pickTab}
						hideToolbar
					/>
				) : (
					<div className="gui-prboard-empty">
						<p className="text-[12.5px] leading-relaxed text-[var(--color-text-faint)]">
							{t("general.prBoardEmptyNoProjects")}
						</p>
					</div>
				)}
			</div>
		</div>
	);
}

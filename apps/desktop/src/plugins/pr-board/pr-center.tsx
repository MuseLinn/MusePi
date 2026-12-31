/**
 * PrCenter — the PR/issue center shared by the main-view board page. Two
 * subtabs over one three-column workspace: a filter rail (repo picker at
 * its top, then sort, the single state control, people scopes and, for
 * PRs, label chips), a card list (its own search field at the top, bulk
 * close, the create form behind its toggle), and a detail pane (large
 * title, byline + status, actions up top, manual AI summary, body,
 * reviews/comments, and a metadata rail for AI review, reviewers/
 * assignees/labels/milestone/branch/changes/dates). Refresh lives in the
 * footbar beside the count and last-load time. Scope, sort, label,
 * selection, issue filters, the create-form draft and comment drafts all
 * persist per repo (see the storage helpers below). AI summary/review are
 * manual-only: opening a detail never spends a token. All gh calls go
 * through the daemon with the machine's own credentials (gh CLI); a
 * missing or unauthenticated gh surfaces a readable error instead of a
 * blank pane.
 */

import type { RpcClient } from "@musepi/client-core";
import {
	getLocaleSnapshot,
	Markdown,
	relTime,
	SearchField,
	Segmented,
	t,
	type TranslationKey,
} from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { copyToClipboard, openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import {
	branchToTitle,
	countLabels,
	type PrSort,
	prVisualState,
	rollupCheckCounts,
	sortPrs,
	stripHtmlComments,
} from "@musepi/client-core/src/lib/pr-status";
import { useListWindow } from "@musepi/client-core/src/lib/use-list-window";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { createFileQuoteContext } from "@musepi/client-core/src/messages/display-context";
import {
	Button,
	Checkbox,
	DialogFrame,
	Disclosure,
	FoldRegion,
	GuiSelect,
	HeightMorph,
	Icon,
	InspectorCard,
	Reveal,
	SplitterGrip,
	StackedMeter,
	useFloatingMenu,
} from "@musepi/client-ui-primitives";
import { FadeScroll, MenuPopup } from "@musepi/client-ui-primitives/client";
import { dispatchSettingsChanged, onSettingsChanged } from "@musepi/client-ui-settings-form";
import {
	ChevronDown as ChevronDownIconData,
	ChevronRight as ChevronRightIconData,
	Copy as CopyIconData,
	GitBranch as GitBranchIconData,
	GitPullRequest as GitPullRequestIconData,
	MessageSquarePlus as MessageSquarePlusIconData,
	Sparkles as SparklesIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type {
	CSSProperties,
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
	ReactNode,
} from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import {
	buildPrStackMap,
	clampPrListWidth,
	type CommentAudienceFilter,
	computeMergeReadiness,
	formatPrsAsMarkdown,
	isItemUnread,
	matchesAudience,
	parseSavedViews,
	parseSeenMap,
	PR_LIST_DEFAULT_WIDTH,
	rangeKeysBetween,
	type SavedPrView,
} from "./pr-board-helpers";

const PR_CACHE_TTL_MS = 30 * 60_000;
const PR_CACHE_PREFIX = "musepi-pr-swr-v1:";

interface PrListSnapshot {
	at: number;
	data: {
		pr: GhPr | null;
		prs: GhPr[];
		branch: string | null;
		ahead: number;
		branches: string[];
	};
	viewer: string | null;
	repoNotes: { slug: string; error: string }[];
	aggregateTruncated: boolean;
}

interface IssueListSnapshot {
	at: number;
	issues: GhIssue[];
	repoNotes: { slug: string; error: string }[];
	aggregateTruncated: boolean;
}

const PR_LIST_CACHE = new Map<string, PrListSnapshot>();
const ISSUE_LIST_CACHE = new Map<string, IssueListSnapshot>();
const PR_DETAIL_CACHE = new Map<string, { at: number; detail: GhPrDetail | null }>();

function readSwrCache<T extends { at: number }>(mem: Map<string, T>, key: string, persist = true): T | null {
	const hit = mem.get(key);
	if (hit && Date.now() - hit.at < PR_CACHE_TTL_MS) return hit;
	if (!persist) return null;
	try {
		const raw = localStorage.getItem(`${PR_CACHE_PREFIX}${key}`);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as T;
		if (parsed && typeof parsed.at === "number" && Date.now() - parsed.at < PR_CACHE_TTL_MS) {
			mem.set(key, parsed);
			return parsed;
		}
	} catch {
		// storage unavailable or malformed
	}
	return null;
}

function writeSwrCache<T extends { at: number }>(mem: Map<string, T>, key: string, value: T, persist = true): void {
	mem.set(key, value);
	if (!persist) return;
	try {
		const serialized = JSON.stringify(value);
		if (serialized.length <= 160_000) {
			localStorage.setItem(`${PR_CACHE_PREFIX}${key}`, serialized);
		}
	} catch {
		// quota exceeded — keep memory cache only
	}
}

/** Clear in-memory PR board SWR caches (used by tests). */
export function clearPrBoardCaches(): void {
	PR_LIST_CACHE.clear();
	ISSUE_LIST_CACHE.clear();
	PR_DETAIL_CACHE.clear();
}

function WindowedRows<T>({
	items,
	rowH,
	children,
}: {
	items: readonly T[];
	rowH: number;
	children: (item: T) => ReactNode;
}): ReactNode {
	const anchorRef = useRef<HTMLDivElement | null>(null);
	const win = useListWindow(anchorRef, items.length, rowH);
	return (
		<div ref={anchorRef} className="gui-pr-window">
			{win.padTop > 0 && <div aria-hidden style={{ height: win.padTop }} />}
			{items.slice(win.start, win.end).map(children)}
			{win.padBottom > 0 && <div aria-hidden style={{ height: win.padBottom }} />}
		</div>
	);
}

function trackPrRowPointer(event: ReactPointerEvent<HTMLElement>): void {
	const rect = event.currentTarget.getBoundingClientRect();
	event.currentTarget.style.setProperty("--pr-row-x", `${event.clientX - rect.left}px`);
	event.currentTarget.style.setProperty("--pr-row-y", `${event.clientY - rect.top}px`);
}

const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const MUSEPI_BOT_LOGIN = "musepibot[bot]";
/** Real GitHub App avatar for `musepibot[bot]` (https://github.com/apps/musepibot). */
const MUSEPI_BOT_AVATAR_URL = "https://avatars.githubusercontent.com/in/6286636?v=4";

function githubAvatarUrl(login?: string, explicitUrl?: string | null): string | null {
	if (explicitUrl && /^https:\/\/avatars\.githubusercontent\.com\//.test(explicitUrl)) {
		return explicitUrl;
	}
	if (isMusepiBotLogin(login)) return MUSEPI_BOT_AVATAR_URL;
	const raw = (login ?? "").trim();
	if (!raw || raw.endsWith("[bot]") || !GITHUB_LOGIN_RE.test(raw)) return null;
	return `https://github.com/${raw}.png?size=64`;
}

/** Real GitHub avatar (including `musepibot[bot]` GitHub App icon) with offline/error fallback. */
function PrAvatar({
	login,
	avatarUrl,
	size = "md",
}: {
	login?: string;
	avatarUrl?: string | null;
	size?: "sm" | "md";
}): ReactNode {
	const [failed, setFailed] = useState(false);
	const isBot = isMusepiBotLogin(login);
	const url = !failed ? githubAvatarUrl(login, avatarUrl) : null;
	const cls = size === "sm" ? "gui-pr-avatar gui-pr-avatar--sm" : "gui-pr-avatar";
	if (url) {
		return (
			<img
				src={url}
				alt=""
				aria-hidden="true"
				loading="lazy"
				referrerPolicy="no-referrer"
				title={isBot ? MUSEPI_BOT_LOGIN : login}
				className={`${cls} gui-pr-avatar--img${isBot ? " gui-pr-avatar--bot-img" : ""}`}
				onError={() => setFailed(true)}
			/>
		);
	}
	if (isBot) {
		return (
			<span className={`${cls} gui-pr-avatar--bot`} aria-hidden="true" title={MUSEPI_BOT_LOGIN}>
				π
			</span>
		);
	}
	return (
		<span className={cls} aria-hidden="true">
			{(login ?? "?").slice(0, 1).toUpperCase()}
		</span>
	);
}

function isMusepiBotLogin(login?: string): boolean {
	const normalized = (login ?? "").trim().toLowerCase();
	return normalized === MUSEPI_BOT_LOGIN || normalized === "musepibot";
}

function isMusepiMentioned(comments?: unknown[]): boolean {
	if (!Array.isArray(comments)) return false;
	return comments.some(item => {
		const body = typeof item === "object" && item !== null ? (item as { body?: unknown }).body : undefined;
		return typeof body === "string" && /(?:^|\s)[@/]?musepi\b/i.test(body);
	});
}

function isMusepiPr(pr: GhPr): boolean {
	return isMusepiBotLogin(pr.author?.login) || isMusepiMentioned(pr.comments);
}

function isMusepiIssue(issue: GhIssue): boolean {
	return isMusepiBotLogin(issue.author?.login) || isMusepiMentioned(issue.comments);
}

function musepiPrBadgeState(pr: GhPr): "running" | "passed" | "review" | null {
	const checks = Array.isArray(pr.statusCheckRollup)
		? (pr.statusCheckRollup as Array<{ name?: unknown; state?: unknown; status?: unknown; conclusion?: unknown }>)
		: [];
	const musepiChecks = checks.filter(check => /musepi/i.test(String(check.name ?? "")));
	if (musepiChecks.some(c => /IN_PROGRESS|QUEUED|PENDING|WAITING/i.test(String(c.status ?? c.state ?? "")))) {
		return "running";
	}
	if (musepiChecks.some(c => /SUCCESS/i.test(String(c.conclusion ?? c.state ?? "")))) {
		return isMusepiBotLogin(pr.author?.login) && pr.state === "OPEN" ? "review" : "passed";
	}
	if (isMusepiBotLogin(pr.author?.login)) {
		return pr.state === "OPEN" ? "review" : "passed";
	}
	if (isMusepiMentioned(pr.comments)) return "review";
	return null;
}

function MusepiDispatchBar({
	rpc,
	cwd,
	repoSlug,
	onDispatch,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug: string | null | undefined;
	onDispatch(body: string): Promise<boolean>;
}): ReactNode {
	const [busyPreset, setBusyPreset] = useState<string | null>(null);
	const [setupPrompt, setSetupPrompt] = useState<{
		secretName: string;
		missingSecret: boolean;
		localSecretAvailable: boolean;
		defaultBranchProtected: boolean | null;
	} | null>(null);
	const [dispatchNote, setDispatchNote] = useState<string | null>(null);

	const presets = [
		{
			id: "investigate",
			label: t("general.prMusepiPresetInvestigate"),
			prompt: t("general.prMusepiPresetInvestigatePrompt"),
		},
		{ id: "fix", label: t("general.prMusepiPresetFix"), prompt: t("general.prMusepiPresetFixPrompt") },
		{ id: "review", label: t("general.prMusepiPresetReview"), prompt: t("general.prMusepiPresetReviewPrompt") },
	];

	const handlePreset = async (id: string, prompt: string): Promise<void> => {
		if (busyPreset) return;
		setBusyPreset(id);
		setDispatchNote(null);
		try {
			const hasLocalCheckout = Boolean(cwd && cwd !== ALL_REPOS_SELECTION && cwd !== repoSlug);
			const runnerParams: Record<string, unknown> = {
				...(hasLocalCheckout ? { cwd } : {}),
				...(repoSlug ? { repo: repoSlug } : {}),
			};
			const status = await rpc
				.request<{
					workflowExists?: boolean;
					secretConfigured?: boolean | null;
					secretName?: string;
					localSecretAvailable?: boolean;
					defaultBranchProtected?: boolean | null;
				}>("github.runnerStatus", runnerParams)
				.catch(() => null);
			if (status && (!status.workflowExists || status.secretConfigured === false)) {
				setSetupPrompt({
					secretName: status.secretName ?? "OPENCODE_API_KEY",
					missingSecret: Boolean(status.workflowExists && status.secretConfigured === false),
					localSecretAvailable: Boolean(status.localSecretAvailable),
					defaultBranchProtected: status.defaultBranchProtected ?? null,
				});
				return;
			}
			setSetupPrompt(null);
			const ok = await onDispatch(prompt);
			if (ok) setDispatchNote(t("general.prMusepiDispatchSent"));
		} finally {
			setBusyPreset(null);
		}
	};

	return (
		<div className="space-y-2 py-2">
			<div className="flex flex-wrap items-center gap-1.5">
				<span
					className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-text-muted)]"
					title={t("general.prMusepiQuickBarHint")}
				>
					<Icon name="sparkling" className="h-3 w-3 text-[var(--accent)]" />
					<span>{t("general.prMusepiQuickBar")}</span>
				</span>
				{presets.map(preset => (
					<button
						key={preset.id}
						type="button"
						className="border border-[var(--border)] bg-[color-mix(in_oklab,var(--fg)_4%,transparent)] px-2 py-0.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
						style={{ borderRadius: "var(--radius-full, var(--radius-md))" }}
						disabled={busyPreset !== null}
						onClick={() => void handlePreset(preset.id, preset.prompt)}
					>
						{busyPreset === preset.id ? t("settings.loading") : preset.label}
					</button>
				))}
				{dispatchNote && (
					<span className="text-[11px] text-[var(--success,#16a34a)]" role="status">
						{dispatchNote}
					</span>
				)}
			</div>
			<Reveal open={setupPrompt !== null}>
				{setupPrompt && (
					<div
						className="gui-edge-glow space-y-2 border border-[color-mix(in_oklab,var(--accent)_35%,var(--border))] bg-[color-mix(in_oklab,var(--accent)_7%,transparent)] p-3 text-xs"
						style={{ borderRadius: "var(--radius-md)" }}
					>
						<div className="font-medium text-[var(--fg)]">{t("general.prMusepiSetupTitle")}</div>
						<div className="text-[var(--fg-muted)]">
							{setupPrompt.missingSecret
								? t("general.prMusepiSetupMissingSecret", { secret: setupPrompt.secretName })
								: t("general.prMusepiSetupDesc")}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<FeedbackActionButton
								idleLabel={t("general.prMusepiSetupAction")}
								successLabel={t("general.prMusepiSetupDone")}
								idleIcon={GitPullRequestIconData}
								className="gui-btn gui-btn-primary"
								onAction={async () => {
									const hasLocalCheckout = Boolean(cwd && cwd !== ALL_REPOS_SELECTION && cwd !== repoSlug);
									const res = await rpc.request<{ ok?: boolean; error?: string; prUrl?: string }>(
										"github.runnerSetup",
										{
											...(hasLocalCheckout ? { cwd } : {}),
											...(repoSlug ? { repo: repoSlug } : {}),
											deliveryMode:
												setupPrompt.defaultBranchProtected === false ? "write-only" : "branch-pr",
											syncLocalSecret: setupPrompt.localSecretAvailable,
										},
									);
									if (!res?.ok) return { ok: false, message: res?.error };
									if (res.prUrl) void openExternalUrl(res.prUrl);
									setSetupPrompt(null);
									return { ok: true };
								}}
							/>
							<button
								type="button"
								className="gui-btn"
								onClick={() => dispatchDeepLink("app://settings/project#github")}
							>
								{t("general.prMusepiSetupOpenProject")}
							</button>
						</div>
					</div>
				)}
			</Reveal>
		</div>
	);
}

/**
 * Board memory. Everything a reader sets while scanning — scope, sort,
 * label filter, the selected item, issue filters, the create-form draft
 * and comment drafts — survives leaving the page, switching subtabs and
 * restarting the app. Keys are per-repo (the board's project) except the
 * reader-global sort/query. Comment and create drafts live only in this
 * machine's localStorage, like the tab choice always has; nothing leaves
 * the client until the user submits.
 */
function readStorage(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// storage unavailable — the state still lasts for this mount
	}
}

function removeStorage(key: string): void {
	try {
		localStorage.removeItem(key);
	} catch {
		// storage unavailable
	}
}

const repoKey = (cwd: string, suffix: string): string => `musepi-gui-prcenter-${suffix}:${cwd}`;

/** Selection value for the all-repositories aggregate pseudo-option. */
export const ALL_REPOS_SELECTION = "__all__";

/**
 * The board's repo picker model, assembled by the page: every selectable
 * target in one value space — `__all__` (cross-repo aggregate), a repo slug
 * (remote, with its local checkout dir when one exists), or a local
 * directory with no parseable origin.
 */
export interface RepoPickerModel {
	selection: string;
	repos: { slug: string; dir?: string }[];
	locals: string[];
	onSwitch(value: string): void;
}

/**
 * The board's repo switcher, at the top of the filter rail (the reference
 * board's rail carries its repo card the same way). The face shows the
 * all-repositories label, the repo slug, or the directory basename with a
 * folder icon — the fallback state reads apart from a real remote. The
 * menu groups mirror the model: 全部仓库 pseudo-option, 仓库 (remote slugs),
 * 本地 (origin-less directories). Hidden when the host supplied no model
 * (tests, embeds).
 */
function PrRepoPicker({ picker }: { picker?: RepoPickerModel | null }): ReactNode {
	const hasPicker = picker !== null && picker !== undefined && (picker.repos.length > 0 || picker.locals.length > 0);
	const [open, setOpen] = useState(false);
	const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	/** Set when the close should hand focus back to the trigger (selection or
	 *  Escape); an outside click leaves focus where the person put it. */
	const refocusOnCloseRef = useRef(false);
	const openFocusRef = useRef<"active" | "first" | "last">("active");
	const menuId = useId();
	const triggerCallbackRef = useCallback((element: HTMLButtonElement | null) => {
		triggerRef.current = element;
		setAnchor(element);
	}, []);
	const closeMenu = useCallback((refocus: boolean): void => {
		if (refocus) {
			refocusOnCloseRef.current = false;
			triggerRef.current?.focus();
		}
		setOpen(false);
	}, []);
	const handleOpenChange = useCallback((next: boolean): void => {
		if (next) {
			setOpen(true);
			return;
		}
		setOpen(false);
		if (refocusOnCloseRef.current) {
			refocusOnCloseRef.current = false;
			triggerRef.current?.focus();
		}
	}, []);
	// In the narrow board the picker sits inside the list popup's own
	// floating menu; opening it must not close that parent through the global
	// menu mutex (which would unmount this picker and its portal).
	const nested = anchor !== null && anchor.closest(".gui-menu-popup") !== null;
	const menuApi = useFloatingMenu(open, handleOpenChange, {
		className: "gui-pr-repo-picker-menu",
		align: "left",
		anchor,
		flipMode: "overflow",
		nested,
		// The hook clamps the popup; the list below is the only scroller (same
		// contract as the shared floating pickers).
		scroll: "inner",
	});

	useEffect(() => {
		if (!hasPicker && open) setOpen(false);
	}, [hasPicker, open]);

	// Opening moves focus into the menu: the checked item, else the first (or
	// the last when ArrowUp opened it from the trigger).
	useEffect(() => {
		if (!open) return;
		const timer = setTimeout(() => {
			const list = listRef.current;
			if (!list) return;
			const items = [...list.querySelectorAll<HTMLElement>(".gui-pr-repo-picker-item:not(:disabled)")];
			if (items.length === 0) return;
			const active = items.find(item => item.getAttribute("aria-checked") === "true");
			const target =
				openFocusRef.current === "last"
					? items[items.length - 1]
					: openFocusRef.current === "first"
						? items[0]
						: (active ?? items[0]);
			target?.focus();
		}, 0);
		return () => clearTimeout(timer);
	}, [open]);

	if (!picker || !hasPicker) return null;
	const basename = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
	const selectedRepo = picker.repos.find(r => r.slug === picker.selection);
	const isAll = picker.selection === ALL_REPOS_SELECTION;
	const faceLabel = isAll ? t("pr all repositories") : (selectedRepo?.slug ?? basename(picker.selection));
	const faceTitle = selectedRepo?.dir ?? picker.selection;

	const pick = (value: string): void => {
		refocusOnCloseRef.current = true;
		picker.onSwitch(value);
		handleOpenChange(false);
	};

	const focusItem = (items: readonly HTMLElement[], index: number): void => {
		if (items.length === 0) return;
		items[((index % items.length) + items.length) % items.length]?.focus();
	};

	const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			openFocusRef.current = event.key === "ArrowUp" ? "last" : "active";
			setOpen(true);
		} else if (event.key === "Escape" && open) {
			event.preventDefault();
			event.stopPropagation();
			closeMenu(true);
		}
	};

	const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		const list = listRef.current;
		if (!list) return;
		const items = [...list.querySelectorAll<HTMLElement>(".gui-pr-repo-picker-item:not(:disabled)")];
		const current =
			event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(".gui-pr-repo-picker-item") : null;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const at = current ? items.indexOf(current) : -1;
			if (at < 0) focusItem(items, event.key === "ArrowDown" ? 0 : items.length - 1);
			else focusItem(items, at + (event.key === "ArrowDown" ? 1 : -1));
		} else if (event.key === "Home") {
			event.preventDefault();
			focusItem(items, 0);
		} else if (event.key === "End") {
			event.preventDefault();
			focusItem(items, items.length - 1);
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeMenu(true);
		} else if (event.key === "Tab") {
			closeMenu(false);
		}
	};

	const renderItem = (options: {
		key: string;
		value: string;
		icon: "github-fill" | "folder";
		label: string;
		title: string;
		active: boolean;
	}): ReactNode => (
		<button
			key={options.key}
			type="button"
			role="menuitemradio"
			aria-checked={options.active}
			className={`gui-pr-repo-picker-item${options.active ? " gui-pr-repo-picker-item--active" : ""}`}
			title={options.title}
			onClick={() => pick(options.value)}
		>
			<span className="gui-pr-repo-picker-icon" aria-hidden="true">
				<Icon name={options.icon} className="h-3.5 w-3.5" />
			</span>
			<span className="gui-pr-repo-picker-label">{options.label}</span>
			<span className="gui-pr-repo-picker-check" aria-hidden="true">
				{options.active ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
			</span>
		</button>
	);

	const menu = menuApi.renderMenu(
		<div
			ref={listRef}
			id={menuId}
			className="gui-pr-repo-picker-list"
			role="menu"
			aria-label={t("general.tagWorkspace")}
			onKeyDown={onMenuKeyDown}
		>
			{picker.repos.length > 0 ? (
				<>
					{renderItem({
						key: "__all__",
						value: ALL_REPOS_SELECTION,
						icon: "github-fill",
						label: `${t("pr all repositories")} · ${picker.repos.length}`,
						title: t("pr all repositories"),
						active: isAll,
					})}
					<div className="gui-pr-repo-picker-sep" role="separator" />
					<div className="gui-pr-repo-picker-group" role="presentation">
						{t("pr repositories")}
					</div>
					{picker.repos.map(repo =>
						renderItem({
							key: repo.slug,
							value: repo.slug,
							icon: "github-fill",
							label: repo.slug,
							title: repo.dir ?? repo.slug,
							active: repo.slug === picker.selection,
						}),
					)}
				</>
			) : null}
			{picker.locals.length > 0 ? (
				<>
					{picker.repos.length > 0 ? <div className="gui-pr-repo-picker-sep" role="separator" /> : null}
					<div className="gui-pr-repo-picker-group" role="presentation">
						{t("pr local projects")}
					</div>
					{picker.locals.map(dir =>
						renderItem({
							key: dir,
							value: dir,
							icon: "folder",
							label: basename(dir),
							title: dir,
							active: dir === picker.selection,
						}),
					)}
				</>
			) : null}
		</div>,
	);

	return (
		<div className="gui-pr-repo-picker">
			<button
				ref={triggerCallbackRef}
				type="button"
				className="gui-pr-repo-picker-trigger"
				title={faceTitle}
				aria-label={t("general.tagWorkspace")}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				onClick={() => {
					openFocusRef.current = "active";
					if (open) closeMenu(false);
					else setOpen(true);
				}}
				onKeyDown={onTriggerKeyDown}
			>
				<Icon name={isAll || selectedRepo ? "github-fill" : "folder"} className="h-3.5 w-3.5 flex-none" />
				<span className="gui-pr-repo-picker-face-label">{faceLabel}</span>
				<Icon
					name="arrow-down-s"
					className={`gui-pr-repo-picker-caret h-3.5 w-3.5 flex-none${open ? " gui-pr-repo-picker-caret--open" : ""}`}
				/>
			</button>
			{menu}
		</div>
	);
}

/** gh routing params: a slug targets that repo wherever it lives (remote-only
 *  repos have no local cwd to resolve from); otherwise the local cwd decides.
 *  `cwd` here is the board's storage base — in slug modes it may be a slug or
 *  the aggregate sentinel, never a directory the daemon should spawn in. */
function ghParams(
	cwd: string,
	repoSlug: string | null | undefined,
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return repoSlug ? { ...extra, repo: repoSlug } : { ...extra, cwd };
}

/** All-repositories aggregate bounds: repos fanned out per load, and merged
 *  rows kept (newest first) before the "还有更多" note takes over. */
const AGGREGATE_REPO_CAP = 20;
const AGGREGATE_ITEM_CAP = 500;
/** In-flight gh calls during the aggregate fan-out: one slow repo must not
 *  serialize the merge, twenty repos must not stampede gh at once. */
const AGGREGATE_CONCURRENCY = 4;

async function mapAggregate<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const index = next++;
			results[index] = await run(items[index] as T);
		}
	};
	await Promise.all(Array.from({ length: Math.min(AGGREGATE_CONCURRENCY, items.length) }, worker));
	return results;
}

/** gh PR shape shared by the list and the current-branch card (the daemon
 *  passes gh's --json fields through; the check rollup stays opaque until
 *  rollupCheckState folds it). */
interface GhPr {
	number: number;
	title: string;
	author: { login: string };
	isDraft: boolean;
	state: string;
	headRefName: string;
	baseRefName: string;
	url: string;
	comments?: unknown[];
	statusCheckRollup?: unknown;
	mergeable?: boolean;
	mergeStateStatus?: string;
	reviewDecision?: string;
	/** Diff size. `gh` reports these per PR; they drive the row's change bar and
	 *  the "+A −D" counts. Absent on a PR whose head could not be diffed. */
	additions?: number;
	deletions?: number;
	changedFiles?: number;
	/** Assignment and triage, used by the detail's people rows. */
	reviewRequests?: { login?: string; slug?: string; name?: string }[];
	assignees?: { login: string }[];
	labels?: { name: string; color?: string }[];
	/** Row scan line and list ordering; the daemon requests both fields. */
	createdAt?: string;
	updatedAt?: string;
	/** Set client-side in the all-repositories aggregate: which repo this row
	 *  came from (numbers collide across repos, so selection keys on it). */
	repoSlug?: string;
}

/** Diff size for a PR row: a five-cell bar plus the `+A −D` counts.
 *
 * `gh` reports the counts per PR; a PR whose head could not be diffed has
 * neither, and then this renders NOTHING rather than a zero bar — an empty
 * "0" would claim the PR changes no files.
 *
 * The bar is proportion-only: with 12 additions and 1 deletion the split is
 * 92/8, so at least one cell is always reserved for the minority side once it
 * exists, or a small deletion would round away and the row would read as an
 * all-additions change. */
function PrDiffStat({ pr, showFiles }: { pr: GhPr; showFiles?: boolean }): ReactNode {
	const add = pr.additions ?? 0;
	const del = pr.deletions ?? 0;
	const total = add + del;
	if (total <= 0) return null;
	const CELLS = 5;
	// Floor one cell for each side that exists, then split the rest by share.
	const both = add > 0 && del > 0;
	const addCells = both ? Math.max(1, Math.min(CELLS - 1, Math.round((add / total) * CELLS))) : add > 0 ? CELLS : 0;
	const delCells = both ? CELLS - addCells : del > 0 ? CELLS : 0;
	const label = `${t("pr additions")} ${add}, ${t("pr deletions")} ${del}`;
	return (
		<span className="gui-pr-diff" role="img" aria-label={label} title={label}>
			<span className="gui-pr-diff-bar" aria-hidden="true">
				{Array.from({ length: CELLS }, (_, index) => (
					<span
						key={index}
						className={`gui-pr-diff-cell${index < addCells ? " gui-pr-diff-cell--add" : index < addCells + delCells ? " gui-pr-diff-cell--del" : ""}`}
					/>
				))}
			</span>
			<span className="gui-pr-diff-add">+{add}</span>
			<span className="gui-pr-diff-del">−{del}</span>
			{showFiles && pr.changedFiles !== undefined ? (
				<span className="gui-pr-diff-files">{t("general.changesFileCount", { count: pr.changedFiles })}</span>
			) : null}
		</span>
	);
}

/** One CI check as `gh pr checks --json` reports it. */
interface GhCheck {
	name?: string;
	state?: string;
	/** gh's own classification: pass / fail / pending / skipping / cancel. The
	 *  detail list groups by this rather than re-deriving it from `state`, so a
	 *  new gh state string cannot silently land in the wrong bucket. */
	bucket?: string;
	link?: string;
	description?: string;
	startedAt?: string;
	completedAt?: string;
}

const KNOWN_REVIEW_AGENTS = new Set([
	"musepibot",
	"copilot-pull-request-reviewer",
	"chatgpt-codex-connector",
	"coderabbitai",
]);

/** Pure helper: returns true for automated review bots/agents. */
export function isReviewAgentLogin(login: string | undefined): boolean {
	if (!login) return false;
	const lower = login.trim().toLowerCase();
	return lower.endsWith("[bot]") || KNOWN_REVIEW_AGENTS.has(lower);
}

/** Pure helper: returns true for test/spec file paths collapsed by default in reviews. */
export function isTestFilePath(filePath: string | undefined): boolean {
	if (!filePath) return false;
	const normalized = filePath.trim().replaceAll("\\", "/");
	if (!normalized) return false;
	return (
		/(?:^|\/)(?:__tests__|tests?|spec)\//i.test(normalized) ||
		/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized) ||
		/(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.py|[^/]+_test\.go)$/i.test(normalized)
	);
}

/** Pure helper: computes elapsed duration label from check timestamps. */
export function formatElapsedDuration(
	checks: ReadonlyArray<{ startedAt?: string; completedAt?: string }>,
	nowMs = Date.now(),
): string | null {
	let minStart = Number.POSITIVE_INFINITY;
	let maxEnd = 0;
	let anyPending = false;
	for (const c of checks) {
		const s = c.startedAt ? Date.parse(c.startedAt) : Number.NaN;
		if (Number.isFinite(s) && s > 0) minStart = Math.min(minStart, s);
		const e = c.completedAt ? Date.parse(c.completedAt) : Number.NaN;
		if (Number.isFinite(e) && e > 0 && !c.completedAt?.startsWith("0001-01-01")) {
			maxEnd = Math.max(maxEnd, e);
		} else if (Number.isFinite(s) && s > 0) {
			anyPending = true;
		}
	}
	if (!Number.isFinite(minStart)) return null;
	const end = anyPending ? Math.max(nowMs, maxEnd) : maxEnd;
	if (!end || end < minStart) return null;
	const totalSec = Math.max(1, Math.floor((end - minStart) / 1000));
	const h = Math.floor(totalSec / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	const sec = totalSec % 60;
	const pad = (n: number): string => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** Bucket → the dot/label pair this shell already uses for check state.
 *  Exported so the probe renders what the list renders: a copy of this map in
 *  the scenario would keep passing while the real one drifted. */
export function checkBucketClass(bucket: string | undefined): "success" | "failure" | "pending" | "none" {
	if (bucket === "pass") return "success";
	if (bucket === "fail" || bucket === "cancel") return "failure";
	if (bucket === "pending") return "pending";
	return "none";
}

/** Expanded-list order: what blocks the merge first. Stable within a
 *  bucket, so gh's own ordering survives inside each group. */
function bucketRank(bucket: string | undefined): number {
	switch (checkBucketClass(bucket)) {
		case "failure":
			return 0;
		case "pending":
			return 1;
		case "success":
			return 2;
		default:
			return 3;
	}
}

/**
 * The PR's CI, itemised. The row's single light answers "is it green"; this
 * answers "which job", which is the question that actually blocks a merge. A
 * failing check links to its run so the log is one click away instead of a
 * trip through the browser.
 *
 * Collapsed by default and mounted on demand: a PR routinely carries 20+
 * checks, and building that list inside a detail pane every time a row is
 * selected is work the reader did not ask for.
 */
function PrChecksList({
	rpc,
	cwd,
	repoSlug,
	number,
	rollup,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug?: string | null;
	number: number;
	/** The detail payload's rollup — tallied for the toggle line's summary
	 *  counts, so the collapsed state already answers "how many of each"
	 *  without a second request. */
	rollup?: unknown;
}): ReactNode {
	const [checks, setChecks] = useState<GhCheck[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const load = useCallback((): void => {
		if (loading) return;
		setLoading(true);
		void rpc
			.request<{ checks?: GhCheck[]; error?: string }>("github.prChecks", ghParams(cwd, repoSlug, { number }))
			.then(res => {
				setError(res.error ?? null);
				setChecks(res.checks ?? []);
			})
			.catch(() => setError(t("general.requestFailed")))
			.finally(() => setLoading(false));
	}, [rpc, cwd, number, loading]);
	const total = checks?.length ?? 0;
	const failing = (checks ?? []).filter(c => checkBucketClass(c.bucket) === "failure").length;
	const passing = (checks ?? []).filter(c => checkBucketClass(c.bucket) === "success").length;
	const pending = (checks ?? []).filter(c => checkBucketClass(c.bucket) === "pending").length;
	// Summary counts come from the rollup the detail payload already
	// carries; after the first fetch the per-check list is the source.
	const summary = rollupCheckCounts(rollup);
	const shownTotal = checks !== null ? total : summary.total;
	const shownFailing = checks !== null ? failing : summary.failure;
	const shownPassing = checks !== null ? passing : summary.success;
	const shownPending = checks !== null ? pending : summary.pending;
	const elapsed =
		checks !== null
			? formatElapsedDuration(checks)
			: Array.isArray(rollup)
				? formatElapsedDuration(rollup as Array<{ startedAt?: string; completedAt?: string }>)
				: null;
	const checksBodyId = useId();
	return (
		<div className="gui-pr-checks">
			<button
				type="button"
				className="gui-pr-checks-toggle"
				aria-expanded={open}
				aria-controls={checksBodyId}
				onClick={() => {
					if (!open && checks === null) load();
					setOpen(v => !v);
				}}
			>
				<MorphIcon
					icon={open ? ChevronDownIconData : ChevronRightIconData}
					size={12}
					spring="snappy"
					reducedMotion="user"
				/>
				<span>{t("pr checks")}</span>
				{shownTotal > 0 && (
					<>
						<span className="gui-pr-checks-count">
							{t("general.prChecksSummary", { done: shownPassing + shownFailing, total: shownTotal })}
						</span>
						<span className="gui-pr-checks-meter">
							<StackedMeter
								size="sm"
								max={shownTotal}
								segments={[
									{ key: "pass", label: t("pr checks passing"), value: shownPassing, tone: "success" },
									{ key: "fail", label: t("pr checks failing"), value: shownFailing, tone: "hot" },
									{ key: "pending", label: t("pr checks pending"), value: shownPending, tone: "warn" },
								]}
							/>
						</span>
					</>
				)}
				{shownFailing > 0 && (
					<span className="gui-pr-checks-failing">{t("pr checks failing count", { count: shownFailing })}</span>
				)}
				{elapsed && (
					<span className="gui-pr-checks-elapsed">{t("general.prChecksElapsed", { duration: elapsed })}</span>
				)}
			</button>
			<FoldRegion open={open} id={checksBodyId}>
				<div className="gui-pr-checks-body">
					{loading && <div className="gui-pr-checks-empty">{t("pr checks loading")}</div>}
					{!loading && error ? <div className="gui-pr-checks-empty">{error}</div> : null}
					{!loading && !error && total === 0 ? (
						<div className="gui-pr-checks-empty">{t("pr no checks")}</div>
					) : null}
					{!loading && !error && failing > 0 && (
						<div className="gui-pr-checks-toolbar">
							<FeedbackActionButton
								idleLabel={t("pr checks copy failed")}
								idleIcon={CopyIconData}
								variant="ghost"
								size="xs"
								onAction={async () => {
									const failedLines = (checks ?? [])
										.filter(c => checkBucketClass(c.bucket) === "failure")
										.map(c =>
											c.link
												? `- ${c.name ?? c.state ?? "check"}: ${c.link}`
												: `- ${c.name ?? c.state ?? "check"}`,
										);
									await copyToClipboard(failedLines.join("\n"));
									return { ok: true };
								}}
							/>
						</div>
					)}
					{[...(checks ?? [])]
						.sort((a, b) => bucketRank(a.bucket) - bucketRank(b.bucket))
						.map((check, index) => {
							const bucket = checkBucketClass(check.bucket);
							const row = (
								<>
									<span className={`gui-pr-check-dot gui-pr-check-dot--${bucket}`} aria-hidden="true" />
									<span className="min-w-0 flex-1 truncate">{check.name ?? check.state ?? "—"}</span>
									{check.link ? (
										<Icon name="external-link" className="h-3 w-3 flex-shrink-0 opacity-60" />
									) : null}
								</>
							);
							return check.link ? (
								<button
									key={`${check.name ?? index}-${index}`}
									type="button"
									className="gui-side-panel-row gui-pr-checks-row"
									title={check.description || check.name}
									onClick={() => void openExternalUrl(check.link as string)}
								>
									{row}
								</button>
							) : (
								<div
									key={`${check.name ?? index}-${index}`}
									className="gui-pr-checks-row gui-pr-checks-row--static"
									title={check.description || check.name}
								>
									{row}
								</div>
							);
						})}
				</div>
			</FoldRegion>
		</div>
	);
}

/** Merge/review side of the card: conflicts first, then mergeability, then
 *  the review verdict — one line, skipping whatever gh didn't report. */
function PrMergeLine({ pr }: { pr: GhPr }): ReactNode {
	const reviewKey =
		pr.reviewDecision === "APPROVED"
			? "pr review approved"
			: pr.reviewDecision === "CHANGES_REQUESTED"
				? "pr review changes"
				: pr.reviewDecision === "REVIEW_REQUIRED"
					? "pr review required"
					: null;
	if (pr.mergeStateStatus === "DIRTY" || pr.mergeStateStatus === "CONFLICTING") {
		return <span className="gui-pr-merge gui-pr-merge--conflict">{t("pr has conflicts")}</span>;
	}
	return (
		<>
			{pr.mergeable === true && <span className="gui-pr-merge gui-pr-merge--ok">{t("pr mergeable")}</span>}
			{reviewKey && <span className="gui-pr-review">{t(reviewKey as TranslationKey)}</span>}
		</>
	);
}

/** gh comment/review author + body + time (both fold to this for display). */
interface GhComment {
	author: { login: string };
	body: string;
	createdAt?: string;
}

interface GhReview extends GhComment {
	state: string;
	submittedAt?: string;
	url?: string;
}

interface GhPrReviewComment extends GhComment {
	id: number;
	path: string;
	line: number | null;
	originalLine: number | null;
	startLine: number | null;
	originalStartLine: number | null;
	side: "LEFT" | "RIGHT" | null;
	startSide: "LEFT" | "RIGHT" | null;
	diffHunk: string;
	inReplyToId: number | null;
	url: string;
	outdated: boolean;
}

/** Full PR detail from `github.prView` — everything the list row doesn't carry. */
interface GhPrDetail extends GhPr {
	body: string;
	labels: { name: string; color: string }[];
	reviewers: { login: string }[];
	assignees: { login: string }[];
	comments: GhComment[];
	reviews?: GhReview[];
	reviewComments?: GhPrReviewComment[];
	reviewCommentsError?: string;
	createdAt?: string;
	updatedAt?: string;
	closedAt?: string | null;
	/** The daemon requests `milestone`; null/absent renders as the rail's none row. */
	milestone?: { title: string } | null;
}

function reviewStateLabel(state: string): string {
	switch (state) {
		case "APPROVED":
			return t("pr review state approved");
		case "CHANGES_REQUESTED":
			return t("pr review state changes requested");
		case "COMMENTED":
			return t("pr review state commented");
		case "DISMISSED":
			return t("pr review state dismissed");
		case "PENDING":
			return t("pr review state pending");
		default:
			return state;
	}
}

function ReviewList({
	reviews,
	audience = "all",
	onAddToChat,
}: {
	reviews: GhReview[];
	audience?: CommentAudienceFilter;
	onAddToChat?: (quote: { author: string; body: string }) => void;
}): ReactNode {
	const visible = reviews.filter(r => matchesAudience(r.author?.login, audience, isReviewAgentLogin));
	if (visible.length === 0) return null;
	return (
		<div className="gui-pr-detail-section gui-pr-reviews">
			<span className="gui-pr-detail-label">{t("pr reviews {count}", { count: visible.length })}</span>
			{visible.map((review, index) => (
				<article
					key={`${review.author?.login ?? "review"}-${review.submittedAt ?? index}`}
					className="gui-pr-comment"
				>
					<span className="gui-pr-comment-meta">
						<PrAvatar login={review.author?.login} size="sm" />
						<strong>{review.author?.login}</strong>
						<span>{reviewStateLabel(review.state)}</span>
						{(review.submittedAt ?? review.createdAt) && (
							<time>{new Date(review.submittedAt ?? review.createdAt!).toLocaleString()}</time>
						)}
						{onAddToChat && review.body.trim() && (
							<button
								type="button"
								className="gui-pr-add-chat-btn"
								onClick={() => onAddToChat({ author: review.author?.login ?? "reviewer", body: review.body })}
							>
								<Icon name="chat-new" className="h-3 w-3" />
								<span>{t("general.prAddToChat")}</span>
							</button>
						)}
					</span>
					{review.body.trim() && (
						<div className="gui-pr-comment-body">
							<Markdown text={stripHtmlComments(review.body)} allowHtml />
						</div>
					)}
				</article>
			))}
		</div>
	);
}

/** A reply normally names the thread root. Follow the parent chain anyway so
 * an orphaned or nested reply remains visible instead of disappearing. */
function groupReviewThreads(comments: GhPrReviewComment[]): Array<{
	root: GhPrReviewComment;
	replies: GhPrReviewComment[];
}> {
	const byId = new Map(comments.map(comment => [comment.id, comment]));
	const threads = new Map<number, { root: GhPrReviewComment; replies: GhPrReviewComment[] }>();
	for (const comment of comments) {
		let root = comment;
		const seen = new Set<number>();
		while (root.inReplyToId !== null && !seen.has(root.id)) {
			seen.add(root.id);
			const parent = byId.get(root.inReplyToId);
			if (!parent) break;
			root = parent;
		}
		const thread = threads.get(root.id) ?? { root, replies: [] };
		if (comment.id !== root.id) thread.replies.push(comment);
		threads.set(root.id, thread);
	}
	return [...threads.values()];
}

function workspaceReviewPath(path: string): string | null {
	const normalized = path.trim().replaceAll("\\", "/");
	if (!normalized || normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return null;
	if (normalized.split("/").some(segment => segment === "" || segment === "..")) return null;
	return normalized;
}

function ReviewCommentBody({ comment }: { comment: GhPrReviewComment }): ReactNode {
	return (
		<>
			<span className="gui-pr-comment-meta">
				<strong>{comment.author.login}</strong>
				{comment.createdAt && <time>{new Date(comment.createdAt).toLocaleString()}</time>}
			</span>
			<div className="gui-pr-comment-body">
				<Markdown text={stripHtmlComments(comment.body)} allowHtml />
			</div>
		</>
	);
}

function ReviewCommentList({
	number,
	comments,
	error,
	collapseTestFiles = true,
	onAddToChat,
}: {
	number: number;
	comments: GhPrReviewComment[];
	error?: string;
	collapseTestFiles?: boolean;
	onAddToChat?: (quote: { author: string; body: string; path?: string }) => void;
}): ReactNode {
	const [testsExpanded, setTestsExpanded] = useState(false);
	if (comments.length === 0 && !error) return null;
	const threads = groupReviewThreads(comments);
	const regularThreads = collapseTestFiles ? threads.filter(th => !isTestFilePath(th.root.path)) : threads;
	const testThreads = collapseTestFiles ? threads.filter(th => isTestFilePath(th.root.path)) : [];
	const quote = (comment: GhPrReviewComment): void => {
		const path = workspaceReviewPath(comment.path);
		if (!path) return;
		const displayContext = createFileQuoteContext({
			path,
			quote: comment.diffHunk,
			language: "diff",
			comment: `PR #${number} review by @${comment.author.login}:\n${comment.body}`,
		});
		window.dispatchEvent(new CustomEvent("musepi-gui-quote-append", { detail: { text: "", displayContext } }));
	};
	const renderThread = ({ root, replies }: { root: GhPrReviewComment; replies: GhPrReviewComment[] }) => {
		const path = workspaceReviewPath(root.path);
		const canOpen = path !== null && root.side === "RIGHT" && root.line !== null && !root.outdated;
		return (
			<article key={root.id} className="gui-pr-review-thread">
				<div className="gui-pr-review-location">
					<span className="gui-pr-review-path">
						{root.path}
						{root.line !== null ? `:${root.line}` : ""}
					</span>
					{root.outdated && <span className="gui-pr-review-outdated">{t("pr review outdated")}</span>}
				</div>
				<ReviewCommentBody comment={root} />
				<div className="gui-pr-review-actions">
					<button
						type="button"
						className="gui-pane-action gui-pr-review-open"
						disabled={!canOpen}
						title={canOpen ? t("pr open code at line") : t("pr review line unavailable")}
						onClick={() => {
							if (!canOpen || !path || root.line === null) return;
							void openFileInPanel(path, { line: root.line, column: 1, pin: true });
						}}
					>
						<Icon name="code" className="h-3.5 w-3.5" />
						<span>{t("pr open code")}</span>
					</button>
					<button
						type="button"
						className="gui-pane-action gui-pr-review-quote"
						disabled={!path}
						onClick={() => quote(root)}
					>
						<Icon name="chat-1" className="h-3.5 w-3.5" />
						<span>{t("pr quote review")}</span>
					</button>
					{onAddToChat && (
						<button
							type="button"
							className="gui-pane-action gui-pr-add-chat-btn"
							onClick={() => onAddToChat({ author: root.author.login, body: root.body, path: root.path })}
						>
							<Icon name="chat-new" className="h-3.5 w-3.5" />
							<span>{t("general.prAddToChat")}</span>
						</button>
					)}
					{root.url && (
						<button type="button" className="gui-pane-action" onClick={() => void openExternalUrl(root.url)}>
							<Icon name="external-link" className="h-3.5 w-3.5" />
							<span>{t("open in browser")}</span>
						</button>
					)}
				</div>
				{root.diffHunk && (
					<Disclosure className="gui-pr-review-diff" summary={t("pr review diff")}>
						<pre>{root.diffHunk}</pre>
					</Disclosure>
				)}
				{replies.map(reply => (
					<div key={reply.id} className="gui-pr-comment gui-pr-review-reply">
						<ReviewCommentBody comment={reply} />
					</div>
				))}
			</article>
		);
	};
	return (
		<div className="gui-pr-detail-section gui-pr-review-discussions">
			<span className="gui-pr-detail-label">{t("pr review discussions {count}", { count: threads.length })}</span>
			{error && (
				<p className="gui-pr-review-error" role="status">
					{t("pr review comments unavailable")}: {error}
				</p>
			)}
			{regularThreads.map(renderThread)}
			{testThreads.length > 0 && (
				<div className="gui-pr-test-collapse">
					<button
						type="button"
						className="gui-pr-checks-toggle"
						aria-expanded={testsExpanded}
						onClick={() => setTestsExpanded(v => !v)}
					>
						<MorphIcon
							icon={testsExpanded ? ChevronDownIconData : ChevronRightIconData}
							size={12}
							spring="snappy"
							reducedMotion="user"
						/>
						<span>{t("general.prTestFilesCollapsed", { count: testThreads.length })}</span>
					</button>
					<Reveal open={testsExpanded}>
						<div className="mt-2 flex flex-col gap-2">{testThreads.map(renderThread)}</div>
					</Reveal>
				</div>
			)}
		</div>
	);
}

/** Comment list shared by the PR and issue detail panes. */
function CommentList({
	comments,
	audience = "all",
	onAddToChat,
}: {
	comments: GhComment[];
	audience?: CommentAudienceFilter;
	onAddToChat?: (quote: { author: string; body: string }) => void;
}): ReactNode {
	const visible = comments.filter(c => matchesAudience(c.author?.login, audience, isReviewAgentLogin));
	return (
		<div className="gui-pr-detail-section">
			<span className="gui-pr-detail-label">{t("pr comments {count}", { count: visible.length })}</span>
			{visible.length === 0 && <p className="gui-pr-comments-empty">{t("pr no comments")}</p>}
			{visible.slice(0, 20).map((c, i) => (
				<article key={`${c.author?.login ?? "comment"}-${i}`} className="gui-pr-comment">
					<span className="gui-pr-comment-meta">
						<PrAvatar login={c.author?.login} size="sm" />
						<strong>{c.author?.login}</strong>
						{c.createdAt && <span>{new Date(c.createdAt).toLocaleString()}</span>}
						{onAddToChat && c.body.trim() && (
							<button
								type="button"
								className="gui-pr-add-chat-btn"
								onClick={() => onAddToChat({ author: c.author?.login ?? "commenter", body: c.body })}
							>
								<Icon name="chat-new" className="h-3 w-3" />
								<span>{t("general.prAddToChat")}</span>
							</button>
						)}
					</span>
					<div className="gui-pr-comment-body">
						<Markdown text={stripHtmlComments(c.body)} allowHtml />
					</div>
				</article>
			))}
		</div>
	);
}

function CommentComposer({
	busy,
	onSubmit,
	storageKey,
}: {
	busy: boolean;
	onSubmit(body: string): Promise<boolean>;
	/** Per-item draft memory: restored on mount, written on every edit,
	 *  removed only after a successful post — a failed post keeps the
	 *  text, and switching items keeps each item's own draft. */
	storageKey?: string;
}): ReactNode {
	const [draft, setDraft] = useState(() => (storageKey ? (readStorage(storageKey) ?? "") : ""));
	const changeDraft = (next: string): void => {
		setDraft(next);
		if (storageKey) writeStorage(storageKey, next);
	};
	const submit = async (): Promise<void> => {
		const body = draft.trim();
		if (!body || busy) return;
		if (await onSubmit(body)) {
			setDraft("");
			if (storageKey) removeStorage(storageKey);
		}
	};
	return (
		<form
			className="gui-pr-comment-composer"
			onSubmit={event => {
				event.preventDefault();
				void submit();
			}}
		>
			<label>
				<span className="gui-pr-detail-label">{t("pr add comment")}</span>
				<textarea
					value={draft}
					onChange={event => changeDraft(event.target.value)}
					onKeyDown={event => {
						if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey) || event.nativeEvent.isComposing)
							return;
						event.preventDefault();
						void submit();
					}}
					placeholder={t("pr comment placeholder")}
					rows={4}
					disabled={busy}
				/>
			</label>
			<button type="submit" className="gui-btn gui-pr-comment-submit" disabled={busy || !draft.trim()}>
				{busy ? (
					<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
				) : (
					<Icon name="chat-1" className="h-3.5 w-3.5" />
				)}
				<span>{t("pr comment submit")}</span>
			</button>
		</form>
	);
}

function ReviewComposer({
	busy,
	onSubmit,
	storageKey,
}: {
	busy: boolean;
	onSubmit(event: "approve" | "request-changes", body: string): Promise<boolean>;
	/** Same per-item draft contract as the comment composer. */
	storageKey?: string;
}): ReactNode {
	const [draft, setDraft] = useState(() => (storageKey ? (readStorage(storageKey) ?? "") : ""));
	const changeDraft = (next: string): void => {
		setDraft(next);
		if (storageKey) writeStorage(storageKey, next);
	};
	const submit = async (event: "approve" | "request-changes"): Promise<void> => {
		if (busy || (event === "request-changes" && !draft.trim())) return;
		if (await onSubmit(event, draft.trim())) {
			setDraft("");
			if (storageKey) removeStorage(storageKey);
		}
	};
	return (
		<div className="gui-pr-comment-composer gui-pr-review-composer">
			<label>
				<span className="gui-pr-detail-label">{t("pr submit review")}</span>
				<textarea
					value={draft}
					onChange={event => changeDraft(event.target.value)}
					placeholder={t("pr review body placeholder")}
					rows={3}
					disabled={busy}
				/>
			</label>
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className="gui-btn gui-pr-review-approve"
					disabled={busy}
					onClick={() => void submit("approve")}
				>
					{t("pr review approve")}
				</button>
				<button
					type="button"
					className="gui-btn gui-pr-review-request-changes"
					disabled={busy || !draft.trim()}
					onClick={() => void submit("request-changes")}
				>
					{t("pr review request changes")}
				</button>
			</div>
		</div>
	);
}

/** Comma-separated input → trimmed non-empty tokens (label/reviewer adds). */
function splitCsv(raw: string): string[] {
	return raw
		.split(",")
		.map(s => s.trim())
		.filter(s => s !== "");
}

interface SummaryModelInfo {
	override: string;
	roles: string[];
	resolvedRoles: Record<string, { id: string; name?: string; provider: string } | null>;
	models: Array<{ id: string; provider?: string; name?: string }>;
}

const SUMMARY_MODEL_SETTING_KEY = "session.summary.model";

function formatShortModelRef(ref: string): string {
	const slash = ref.indexOf("/");
	return slash >= 0 ? ref.slice(slash + 1) : ref;
}

function formatRoleSummaryChip(
	roleId: "smol" | "tiny",
	model: { provider: string; id: string },
): { label: string; title: string; fullRef: string } {
	const fullRef = `${model.provider}/${model.id}`;
	return {
		label: `@${roleId} · ${model.id}`,
		title: `@${roleId} → ${fullRef} (${t("pr ai summary model follow")})`,
		fullRef,
	};
}

function resolveSummaryModelBadge(info: SummaryModelInfo | null): {
	label: string;
	title: string;
	fullRef: string | null;
} {
	if (!info) return { label: t("pr ai summary model auto"), title: t("pr ai summary model follow"), fullRef: null };
	const override = info.override.trim();
	if (override.startsWith("@")) {
		const roleId = override.slice(1);
		const resolved = info.resolvedRoles[roleId];
		const fullRef = resolved ? `${resolved.provider}/${resolved.id}` : null;
		return {
			label: resolved ? `@${roleId} · ${resolved.id}` : `@${roleId}`,
			title: fullRef ? `${override} → ${fullRef}` : override,
			fullRef,
		};
	}
	if (override) {
		return {
			label: formatShortModelRef(override),
			title: `${t("pr ai summary model custom")}: ${override}`,
			fullRef: override,
		};
	}
	const smol = info.resolvedRoles.smol;
	if (smol) return formatRoleSummaryChip("smol", smol);
	const tiny = info.resolvedRoles.tiny;
	if (tiny) return formatRoleSummaryChip("tiny", tiny);
	const first = info.models[0];
	if (first) {
		const fullRef = first.provider ? `${first.provider}/${first.id}` : first.id;
		return {
			label: `${t("pr ai summary model auto")} · ${first.id}`,
			title: `${t("pr ai summary model follow")} → ${fullRef}`,
			fullRef,
		};
	}
	return {
		label: t("pr ai summary model unset"),
		title: t("pr ai summary model settings"),
		fullRef: null,
	};
}

/**
 * Manual AI summary card: mounting renders the model/role pill and generate
 * button — no summary RPC, no token. Clicking calls `github.summary` once; the
 * result is cached per repo+item stamped with the item's updatedAt, so
 * revisiting the detail is free and a stale summary never poses as current.
 *
 * The model/role pill exposes the exact `session.summary.model` → `@smol` →
 * `@tiny` → fallback chain inline, lets users switch models/roles in place,
 * or jump straight to the matching Settings page.
 */
function AiSummaryCard({
	rpc,
	cwd,
	repoSlug,
	kind,
	number,
	stamp,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug?: string | null;
	kind: "pr" | "issue";
	number: number;
	stamp: string;
}): ReactNode {
	const storageKey = repoKey(cwd, `${kind}-ai-summary-${number}`);
	const [text, setText] = useState<string | null>(() => {
		try {
			const raw = readStorage(storageKey);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as { stamp?: unknown; text?: unknown };
			return parsed.stamp === stamp && typeof parsed.text === "string" && parsed.text ? parsed.text : null;
		} catch {
			return null;
		}
	});
	const [cachedModel, setCachedModel] = useState<string | null>(() => {
		try {
			const raw = readStorage(storageKey);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as { stamp?: unknown; model?: unknown };
			return parsed.stamp === stamp && typeof parsed.model === "string" && parsed.model ? parsed.model : null;
		} catch {
			return null;
		}
	});
	const activeLocale = getLocaleSnapshot();
	const [cachedLocale, setCachedLocale] = useState<string | null>(() => {
		try {
			const raw = readStorage(storageKey);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as { stamp?: unknown; locale?: unknown };
			return parsed.stamp === stamp && typeof parsed.locale === "string" && parsed.locale ? parsed.locale : null;
		} catch {
			return null;
		}
	});
	const [usedModel, setUsedModel] = useState<string | null>(null);
	const [fallbackFrom, setFallbackFrom] = useState<string[]>([]);
	const [triedModels, setTriedModels] = useState<string[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [modelInfo, setModelInfo] = useState<SummaryModelInfo | null>(null);
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pickerError, setPickerError] = useState<string | null>(null);
	const [pickerAnchor, setPickerAnchor] = useState<HTMLButtonElement | null>(null);
	const pickerMenu = useFloatingMenu(pickerOpen, setPickerOpen, {
		className: "gui-pr-ai-model-menu",
		align: "right",
		anchor: pickerAnchor,
		flipMode: "overflow",
	});

	const loadModelInfo = useCallback((): (() => void) => {
		let alive = true;
		void Promise.all([
			rpc
				.request<Record<string, unknown> | null>("settings.get", {
					keys: [SUMMARY_MODEL_SETTING_KEY, "knownRoleIds", "resolvedRoleModels"],
				})
				.catch(() => null),
			rpc.request<Array<{ id: string; provider?: string; name?: string }>>("models.listAvailable").catch(() => []),
		]).then(([settingsRes, modelList]) => {
			if (!alive || !settingsRes) return;
			const rawOverride = settingsRes[SUMMARY_MODEL_SETTING_KEY];
			const override = typeof rawOverride === "string" ? rawOverride : "";
			const known = settingsRes.knownRoleIds;
			const roles = Array.isArray(known) ? known.filter((r): r is string => typeof r === "string") : [];
			const resolvedRaw = settingsRes.resolvedRoleModels;
			const resolvedRoles =
				resolvedRaw && typeof resolvedRaw === "object"
					? (resolvedRaw as Record<string, { id: string; name?: string; provider: string } | null>)
					: {};
			setModelInfo({
				override,
				roles,
				resolvedRoles,
				models: Array.isArray(modelList) ? modelList : [],
			});
		});
		return () => {
			alive = false;
		};
	}, [rpc]);

	useEffect(() => {
		const cleanup = loadModelInfo();
		const off = onSettingsChanged(({ key }) => {
			if (key === SUMMARY_MODEL_SETTING_KEY || key === "modelRoles" || key === "cycleOrder") {
				loadModelInfo();
			}
		});
		return () => {
			cleanup();
			off();
		};
	}, [loadModelInfo]);

	const selectSummaryModel = (next: string): void => {
		setPickerError(null);
		const prev = modelInfo;
		if (prev) setModelInfo({ ...prev, override: next });
		setPickerOpen(false);
		void rpc
			.request("settings.set", { key: SUMMARY_MODEL_SETTING_KEY, value: next })
			.then(() => {
				dispatchSettingsChanged(SUMMARY_MODEL_SETTING_KEY);
				loadModelInfo();
			})
			.catch(err => {
				if (prev) setModelInfo(prev);
				setPickerError(err instanceof Error ? err.message : String(err));
			});
	};

	const generate = (localeOverride?: string): void => {
		if (loading) return;
		const reqLocale = (localeOverride ?? activeLocale).trim();
		setLoading(true);
		setError(null);
		setFallbackFrom([]);
		setTriedModels([]);
		void rpc
			.request<{
				summary?: string;
				error?: string;
				model?: string;
				locale?: string;
				fallbackFrom?: string[];
				triedModels?: string[];
			}>("github.summary", ghParams(cwd, repoSlug, { kind, number, ...(reqLocale ? { locale: reqLocale } : {}) }))
			.then(res => {
				if (res?.model) setUsedModel(res.model);
				if (Array.isArray(res?.fallbackFrom)) setFallbackFrom(res.fallbackFrom);
				if (Array.isArray(res?.triedModels)) setTriedModels(res.triedModels);
				if (res?.summary) {
					const storedLocale = res.locale ?? (reqLocale || null);
					setText(res.summary);
					if (res.model) setCachedModel(res.model);
					setCachedLocale(storedLocale);
					writeStorage(
						storageKey,
						JSON.stringify({ stamp, text: res.summary, model: res.model ?? null, locale: storedLocale }),
					);
				} else {
					setError(res?.error ?? t("general.requestFailed"));
				}
			})
			.catch(() => setError(t("general.requestFailed")))
			.finally(() => setLoading(false));
	};

	const badge = resolveSummaryModelBadge(modelInfo);
	const currentOverride = modelInfo?.override.trim() ?? "";
	const bodyState = text !== null ? "summary" : error ? "error" : loading ? "loading" : "idle";
	const errorModelRef = usedModel ?? badge.fullRef;

	const modelMenu = pickerMenu.renderMenu(
		<div className="gui-pr-ai-model-list" role="menu" aria-label={t("pr ai summary model switch")}>
			<button
				type="button"
				role="menuitemradio"
				aria-checked={currentOverride === ""}
				className={`gui-pr-repo-picker-item${currentOverride === "" ? " gui-pr-repo-picker-item--active" : ""}`}
				onClick={() => selectSummaryModel("")}
			>
				<span className="gui-pr-repo-picker-icon" aria-hidden="true">
					<Icon name="sparkling" className="h-3.5 w-3.5" />
				</span>
				<span className="gui-pr-repo-picker-label">{t("pr ai summary model follow")}</span>
				<span className="gui-pr-repo-picker-check" aria-hidden="true">
					{currentOverride === "" ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
				</span>
			</button>
			{modelInfo && modelInfo.roles.length > 0 && (
				<>
					<div className="gui-pr-repo-picker-sep" role="separator" />
					<div className="gui-pr-repo-picker-group" role="presentation">
						{t("pr ai summary role group")}
					</div>
					{modelInfo.roles.map(roleId => {
						const ref = `@${roleId}`;
						const resolved = modelInfo.resolvedRoles[roleId];
						const active = currentOverride === ref;
						return (
							<button
								key={ref}
								type="button"
								role="menuitemradio"
								aria-checked={active}
								className={`gui-pr-repo-picker-item${active ? " gui-pr-repo-picker-item--active" : ""}`}
								title={resolved ? `${ref} → ${resolved.provider}/${resolved.id}` : ref}
								onClick={() => selectSummaryModel(ref)}
							>
								<span className="gui-pr-repo-picker-label">{ref}</span>
								{resolved && <span className="gui-pr-ai-model-sub truncate">{resolved.id}</span>}
								<span className="gui-pr-repo-picker-check" aria-hidden="true">
									{active ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
								</span>
							</button>
						);
					})}
				</>
			)}
			{modelInfo && modelInfo.models.length > 0 && (
				<>
					<div className="gui-pr-repo-picker-sep" role="separator" />
					<div className="gui-pr-repo-picker-group" role="presentation">
						{t("pr ai summary models group")}
					</div>
					{modelInfo.models.map(m => {
						const ref = m.provider ? `${m.provider}/${m.id}` : m.id;
						const active = currentOverride === ref;
						return (
							<button
								key={ref}
								type="button"
								role="menuitemradio"
								aria-checked={active}
								className={`gui-pr-repo-picker-item${active ? " gui-pr-repo-picker-item--active" : ""}`}
								title={ref}
								onClick={() => selectSummaryModel(ref)}
							>
								<span className="gui-pr-repo-picker-label">{ref}</span>
								<span className="gui-pr-repo-picker-check" aria-hidden="true">
									{active ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
								</span>
							</button>
						);
					})}
				</>
			)}
			<div className="gui-pr-repo-picker-sep" role="separator" />
			<button
				type="button"
				role="menuitem"
				className="gui-pr-repo-picker-item"
				onClick={() => {
					setPickerOpen(false);
					dispatchDeepLink("app://settings/subagents");
				}}
			>
				<span className="gui-pr-repo-picker-icon" aria-hidden="true">
					<Icon name="settings-3" className="h-3.5 w-3.5" />
				</span>
				<span className="gui-pr-repo-picker-label">{t("pr ai summary model settings")}</span>
				<Icon name="external-link" className="h-3 w-3 flex-none opacity-60" />
			</button>
			<button
				type="button"
				role="menuitem"
				className="gui-pr-repo-picker-item"
				onClick={() => {
					setPickerOpen(false);
					dispatchDeepLink("app://settings/model");
				}}
			>
				<span className="gui-pr-repo-picker-icon" aria-hidden="true">
					<Icon name="ai-agent" className="h-3.5 w-3.5" />
				</span>
				<span className="gui-pr-repo-picker-label">{t("pr ai summary role settings")}</span>
				<Icon name="external-link" className="h-3 w-3 flex-none opacity-60" />
			</button>
		</div>,
	);

	return (
		<InspectorCard
			className="gui-pr-ai-summary"
			icon={<Icon name="ai-generate-2" className="h-3.5 w-3.5 flex-none text-[var(--color-accent)]" />}
			title={<span className="gui-pr-ai-summary-title">{t("pr ai summary")}</span>}
			meta={
				<div className="gui-pr-ai-summary-meta">
					<button
						ref={setPickerAnchor}
						type="button"
						className="gui-pr-ai-model-chip"
						aria-label={t("pr ai summary model switch")}
						aria-haspopup="menu"
						aria-expanded={pickerOpen}
						title={`${badge.title} — ${t("pr ai summary model switch")}`}
						onClick={() => setPickerOpen(v => !v)}
					>
						<span className="truncate">{badge.label}</span>
						<Icon name="arrow-down-s" className="h-3 w-3 flex-none opacity-70" />
					</button>
					{text !== null && !loading && (
						<Button
							variant="ghost"
							size="icon"
							className="gui-pr-ai-regenerate"
							aria-label={t("pr ai summary regenerate")}
							title={t("pr ai summary regenerate")}
							onClick={() => generate()}
						>
							<Icon name="refresh" className="h-3.5 w-3.5" />
						</Button>
					)}
				</div>
			}
		>
			<HeightMorph morphKey={`${bodyState}:${error ?? ""}:${text?.length ?? 0}`}>
				{text !== null ? (
					<div className="gui-pr-ai-summary-body">
						<Markdown text={text} />
						{fallbackFrom.length > 0 && usedModel && (
							<div className="gui-pr-ai-cached-model">
								<span>
									{t("pr ai summary fallback used", {
										model: formatShortModelRef(usedModel),
										from: fallbackFrom.map(formatShortModelRef).join(" → "),
									})}
								</span>
							</div>
						)}
						{fallbackFrom.length === 0 && cachedModel && badge.fullRef && cachedModel !== badge.fullRef && (
							<div className="gui-pr-ai-cached-model">
								<span>{t("pr ai summary model changed", { model: formatShortModelRef(cachedModel) })}</span>
							</div>
						)}
						{cachedLocale !== null &&
							activeLocale &&
							cachedLocale.toLowerCase() !== activeLocale.toLowerCase() &&
							!loading && (
								<div className="gui-pr-ai-cached-model">
									<Button variant="ghost" size="xs" onClick={() => generate(activeLocale)}>
										{t("pr ai summary translate")}
									</Button>
								</div>
							)}
					</div>
				) : (
					<div className="gui-pr-ai-summary-idle">
						<Button
							variant="secondary"
							size="sm"
							disabled={loading}
							aria-label={t("pr ai summary generate")}
							leadingIcon={
								loading ? (
									<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
								) : (
									<Icon name="ai-generate-2" className="h-3.5 w-3.5" />
								)
							}
							onClick={() => generate()}
						>
							{loading ? t("settings.loading") : t("pr ai summary action")}
						</Button>
						{error && (
							<Button variant="ghost" size="xs" onClick={() => setPickerOpen(true)}>
								{t("pr ai summary model switch")}
							</Button>
						)}
					</div>
				)}
				{error && (
					<div className="gui-pr-error gui-pr-ai-error">
						{triedModels.length > 1 ? (
							<div className="gui-pr-ai-error-model">
								{t("pr ai summary tried models", {
									models: triedModels.map(formatShortModelRef).join(" → "),
								})}
							</div>
						) : (
							errorModelRef && (
								<div className="gui-pr-ai-error-model">
									{t("pr ai summary failed with model", { model: errorModelRef })}
								</div>
							)
						)}
						<div>{error}</div>
					</div>
				)}
				{pickerError && <div className="gui-pr-error">{pickerError}</div>}
			</HeightMorph>
			{modelMenu}
		</InspectorCard>
	);
}

/** Opens a fresh local session pre-loaded with PR review instructions (never pollutes the current chat). */
function startNewPrReviewSession(detail: GhPrDetail, cwd: string): void {
	const diffStat =
		detail.additions !== undefined && detail.deletions !== undefined
			? ` (+${detail.additions} −${detail.deletions}${detail.changedFiles !== undefined ? `, ${detail.changedFiles} files` : ""})`
			: "";
	const reviewInstructions =
		`Please review GitHub PR #${detail.number} “${detail.title}” (${detail.url})${diffStat}, ` +
		`${detail.headRefName} → ${detail.baseRefName}.\n\n` +
		`Use gh pr diff ${detail.number} to read the full diff. Check correctness, regression risk and test gaps; ` +
		`report findings first, and publish with gh pr review only when the verdict is clear.`;
	window.dispatchEvent(
		new CustomEvent("musepi-open-worktree-session", {
			detail: {
				cwd: cwd || undefined,
				keepProject: true,
				number: detail.number,
				title: detail.title,
				url: detail.url,
				headRefName: detail.headRefName,
				promptText: reviewInstructions,
			},
		}),
	);
}

/** Collapsible bottom-docked review chat drawer anchored inside a PR detail view. */
function ReviewChatDock({
	targetLabel,
	quotes,
	onRemoveQuote,
	open,
	onToggle,
	onSend,
}: {
	targetLabel: string;
	quotes: ReadonlyArray<{ author: string; body: string; path?: string }>;
	onRemoveQuote(index: number): void;
	open: boolean;
	onToggle(): void;
	onSend(draft: string): void;
}): ReactNode {
	const [draft, setDraft] = useState("");
	const submit = (): void => {
		if (!draft.trim() && quotes.length === 0) return;
		onSend(draft.trim());
		setDraft("");
	};
	return (
		<div className="gui-pr-review-dock gui-edge-glow" data-pr-review-dock>
			<button
				type="button"
				className="gui-pr-review-dock-head"
				aria-expanded={open}
				aria-label={open ? t("general.prReviewDockCollapse") : t("general.prReviewDockExpand")}
				onClick={onToggle}
			>
				<MorphIcon
					icon={open ? ChevronDownIconData : ChevronRightIconData}
					size={14}
					spring="snappy"
					reducedMotion="user"
				/>
				<span>{t("general.prReviewDockTitle", { target: targetLabel })}</span>
				{quotes.length > 0 && <span className="gui-pr-agent-count">{quotes.length}</span>}
			</button>
			<Reveal open={open}>
				<div className="gui-pr-review-dock-body">
					{quotes.length > 0 && (
						<div className="gui-pr-review-dock-quotes">
							{quotes.map((q, idx) => (
								<div key={`${q.author}-${idx}`} className="flex items-center gap-1">
									<span className="gui-pr-review-dock-quote min-w-0 flex-1">
										@{q.author}
										{q.path ? ` (${q.path})` : ""}: {q.body.replace(/\s+/g, " ").slice(0, 120)}
									</span>
									<button
										type="button"
										className="gui-chip-x"
										aria-label={t("general.remove")}
										onClick={() => onRemoveQuote(idx)}
									>
										×
									</button>
								</div>
							))}
						</div>
					)}
					<div className="flex items-center gap-2">
						<input
							type="text"
							className="gui-input min-w-0 flex-1 text-xs"
							value={draft}
							placeholder={t("general.prReviewDockPlaceholder")}
							onChange={e => setDraft(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									submit();
								}
							}}
						/>
						<button type="button" className="gui-btn gui-btn-primary text-xs" onClick={submit}>
							<MorphIcon icon={MessageSquarePlusIconData} size={13} spring="snappy" reducedMotion="user" />
							<span>{t("general.prReviewDockNewChat")}</span>
						</button>
					</div>
				</div>
			</Reveal>
		</div>
	);
}

/** Reusable liquid-glass confirmation modal for irreversible/state-changing PR/Issue actions. */
function PrActionConfirmDialog({
	open,
	title,
	description,
	confirmLabel,
	destructive = false,
	busy = false,
	onConfirm,
	onClose,
}: {
	open: boolean;
	title: string;
	description: string;
	confirmLabel: string;
	destructive?: boolean;
	busy?: boolean;
	onConfirm(): void;
	onClose(): void;
}): ReactNode {
	return (
		<DialogFrame open={open} label={title} onClose={onClose} className="gui-pr-confirm-dialog">
			<div className="gui-pr-confirm-body">
				<h3 className="gui-pr-confirm-title">{title}</h3>
				<p className="gui-pr-confirm-desc">{description}</p>
				<div className="gui-pr-confirm-actions">
					<Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
						{t("pr save view cancel")}
					</Button>
					<Button variant={destructive ? "danger" : "primary"} size="sm" disabled={busy} onClick={onConfirm}>
						{confirmLabel}
					</Button>
				</div>
			</div>
		</DialogFrame>
	);
}

/** PR detail preview: fetched per selected list row; hosts the actions the
 *  list doesn't have — merge (method picker + two-step confirm), close/reopen,
 *  label/reviewer adds. `onChanged` refreshes the parent list after a mutation. */
function PrDetail({
	rpc,
	cwd,
	repoSlug,
	number,
	onChanged,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug?: string | null;
	number: number;
	onChanged(): void;
}): ReactNode {
	const detailCacheKey = `${repoSlug ?? cwd}#${number}`;
	const [detail, setDetail] = useState<GhPrDetail | null | undefined>(() => {
		const hit = readSwrCache(PR_DETAIL_CACHE, detailCacheKey, false);
		return hit ? hit.detail : undefined;
	});
	const [error, setError] = useState<string | null>(null);
	const [method, setMethod] = useState<"merge" | "squash" | "rebase">("squash");
	const [confirmAction, setConfirmAction] = useState<"merge" | "close" | null>(null);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [labelInput, setLabelInput] = useState("");
	const [reviewerInput, setReviewerInput] = useState("");
	const [collapseTestFiles, setCollapseTestFiles] = useState(true);
	const [dockOpen, setDockOpen] = useState(false);
	const [dockQuotes, setDockQuotes] = useState<Array<{ author: string; body: string; path?: string }>>([]);
	const [audience, setAudience] = useState<CommentAudienceFilter>("all");
	const requestSeq = useRef(0);
	const mounted = useRef(true);
	useEffect(() => {
		let alive = true;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: ["codeReview.collapseTestFiles"] })
			.then(values => {
				if (alive && typeof values?.["codeReview.collapseTestFiles"] === "boolean") {
					setCollapseTestFiles(values["codeReview.collapseTestFiles"]);
				}
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);
	const addToChat = useCallback((quote: { author: string; body: string; path?: string }): void => {
		setDockQuotes(prev => [...prev, quote]);
		setDockOpen(true);
	}, []);
	useEffect(() => {
		return () => {
			mounted.current = false;
			requestSeq.current++;
		};
	}, []);
	const load = useCallback((): void => {
		if (!mounted.current) return;
		const seq = ++requestSeq.current;
		const hit = readSwrCache(PR_DETAIL_CACHE, detailCacheKey, false);
		if (!hit) setDetail(undefined);
		setError(null);
		void rpc
			.request<{ pr?: GhPrDetail | null; error?: string }>("github.prView", ghParams(cwd, repoSlug, { number }))
			.then(res => {
				if (seq !== requestSeq.current) return;
				if (res?.error) {
					if (!hit) setError(res.error);
				} else {
					const next = res?.pr ?? null;
					writeSwrCache(PR_DETAIL_CACHE, detailCacheKey, { at: Date.now(), detail: next }, false);
					setDetail(next);
				}
			})
			.catch(() => {
				if (seq === requestSeq.current && !hit) setError(t("general.requestFailed"));
			});
	}, [rpc, cwd, repoSlug, number, detailCacheKey]);
	useEffect(load, [load]);
	const act = useCallback(
		async (call: () => Promise<{ ok?: boolean; error?: string } | null>): Promise<void> => {
			if (busy) return;
			setBusy(true);
			setActionError(null);
			try {
				const res = await call();
				if (res?.ok) {
					onChanged();
					load();
				} else {
					setActionError(res?.error ?? t("general.requestFailed"));
				}
			} finally {
				setBusy(false);
				setConfirmAction(null);
			}
		},
		[busy, onChanged, load],
	);
	const addLabels = (): void => {
		const labels = splitCsv(labelInput);
		if (labels.length === 0) return;
		setLabelInput("");
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>("github.prEdit", ghParams(cwd, repoSlug, { number, addLabels }))
				.catch(() => null),
		);
	};
	const addReviewers = (): void => {
		const reviewers = splitCsv(reviewerInput);
		if (reviewers.length === 0) return;
		setReviewerInput("");
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>(
					"github.prEdit",
					ghParams(cwd, repoSlug, { number, addReviewers }),
				)
				.catch(() => null),
		);
	};
	const removeLabel = (name: string): void => {
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>(
					"github.prEdit",
					ghParams(cwd, repoSlug, { number, removeLabels: [name] }),
				)
				.catch(() => null),
		);
	};
	const removeReviewer = (login: string): void => {
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>(
					"github.prEdit",
					ghParams(cwd, repoSlug, { number, removeReviewers: [login] }),
				)
				.catch(() => null),
		);
	};
	const postComment = async (body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.prComment", ghParams(cwd, repoSlug, { number, body }))
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	const postReview = async (event: "approve" | "request-changes", body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>(
					"github.prReview",
					ghParams(cwd, repoSlug, { number, event, body }),
				)
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	if (error) return <div className="gui-pr-detail gui-pr-error">{error}</div>;
	if (detail === undefined)
		return (
			<div className="gui-pr-detail" aria-busy="true">
				{[0, 1, 2].map(i => (
					<div key={i} className="gui-skeleton-row" />
				))}
			</div>
		);
	if (detail === null) return null;
	const open = detail.state === "OPEN";
	const methodOptions: { value: "merge" | "squash" | "rebase"; label: string }[] = [
		{ value: "merge", label: t("pr merge method merge") },
		{ value: "squash", label: t("pr merge method squash") },
		{ value: "rebase", label: t("pr merge method rebase") },
	];
	const statusText = detail.isDraft
		? t("pr scope draft")
		: detail.state === "MERGED"
			? t("state merged")
			: detail.state === "CLOSED"
				? t("state closed")
				: t("state open");
	const readiness = computeMergeReadiness(detail);
	const hasBotActivity =
		(detail.reviews ?? []).some(r => isReviewAgentLogin(r.author?.login)) ||
		detail.comments.some(c => isReviewAgentLogin(c.author?.login));
	const hasHumanActivity =
		(detail.reviews ?? []).some(r => !isReviewAgentLogin(r.author?.login)) ||
		detail.comments.some(c => !isReviewAgentLogin(c.author?.login));
	const showAudienceFilter = hasBotActivity && hasHumanActivity;
	const createdMs = detail.createdAt ? Date.parse(detail.createdAt) : Number.NaN;
	return (
		<div className="gui-pr-detail">
			<div className="gui-pr-detail-head">
				<div className="gui-pr-detail-title">
					<span className="gui-pr-detail-number">#{detail.number}</span> {detail.title}
				</div>
				<div className="gui-pr-detail-byline">
					<span className={`gui-changes-badge gui-pr-badge--${prVisualState(detail)}`}>{statusText}</span>
					{detail.state === "OPEN" && !detail.isDraft && (
						<span className={`gui-pr-readiness gui-pr-readiness--${readiness.tone}`}>
							{t(readiness.labelKey)}
						</span>
					)}
					<PrAvatar login={detail.author?.login} size="sm" />
					<strong>{detail.author?.login}</strong>
					{Number.isFinite(createdMs) && <span>{relTime(createdMs)}</span>}
				</div>
				<div className="gui-pr-detail-actions">
					{Boolean(cwd && cwd !== ALL_REPOS_SELECTION && cwd !== repoSlug) && (
						<FeedbackActionButton
							idleLabel={t("general.prCheckoutWorktree")}
							loadingLabel={t("settings.loading")}
							successLabel={t("general.prCheckoutWorktreeDone")}
							errorLabel={t("general.prCheckoutWorktreeFailed")}
							idleIcon={GitBranchIconData}
							className="gui-btn gui-btn-primary"
							onAction={async () => {
								const res = await rpc.request<{
									ok?: boolean;
									error?: string;
									worktreePath?: string;
									branch?: string;
									number?: number;
									title?: string;
									url?: string;
									headRefName?: string;
								}>("github.prCheckoutWorktree", {
									cwd,
									...(repoSlug ? { repo: repoSlug } : {}),
									number: detail.number,
								});
								if (!res?.ok || !res.worktreePath) {
									const msg = res?.error ?? t("general.prCheckoutWorktreeFailed");
									setActionError(msg);
									return { ok: false, message: msg };
								}
								window.dispatchEvent(
									new CustomEvent("musepi-open-worktree-session", {
										detail: {
											cwd: res.worktreePath,
											branch: res.branch,
											number: res.number ?? detail.number,
											title: res.title ?? detail.title,
											url: res.url ?? detail.url,
											headRefName: res.headRefName ?? detail.headRefName,
										},
									}),
								);
								return { ok: true };
							}}
						/>
					)}
					{open && !detail.isDraft && (
						<span className="gui-pr-merge-row">
							<GuiSelect<"merge" | "squash" | "rebase">
								value={method}
								onChange={setMethod}
								ariaLabel={t("pr merge")}
								options={methodOptions}
							/>
							<button
								type="button"
								className="gui-pane-action !w-auto px-2"
								disabled={busy}
								onClick={() => setConfirmAction("merge")}
							>
								{busy ? (
									<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
								) : (
									<Icon name="git-pull-request" className="h-3.5 w-3.5" />
								)}
								<span>{t("pr merge")}</span>
							</button>
						</span>
					)}
					{/* A merged PR cannot be reopened on GitHub — offering the
					    button only produced a gh error. Merged keeps just the
					    outward actions (browser/copy); closed-unmerged reopens. */}
					{detail.state !== "MERGED" && (
						<button
							type="button"
							className="gui-pane-action !w-auto px-2"
							disabled={busy}
							onClick={() => {
								if (open) {
									setConfirmAction("close");
									return;
								}
								void act(() =>
									rpc
										.request<{ ok?: boolean; error?: string }>(
											"github.prState",
											ghParams(cwd, repoSlug, { number, state: "open" }),
										)
										.catch(() => null),
								);
							}}
						>
							<span>{open ? t("pr close") : t("pr reopen")}</span>
						</button>
					)}
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						onClick={() => void openExternalUrl(detail.url)}
					>
						<Icon name="external-link" className="h-3.5 w-3.5" />
						<span>{t("open in browser")}</span>
					</button>
					<FeedbackActionButton
						idleLabel={t("copy link")}
						idleIcon={CopyIconData}
						variant="secondary"
						size="sm"
						onAction={async () => {
							await copyToClipboard(detail.url);
							return { ok: true };
						}}
					/>
				</div>
				{actionError && <div className="gui-pr-error">{actionError}</div>}
			</div>
			<PrActionConfirmDialog
				open={confirmAction !== null}
				title={
					confirmAction === "merge"
						? t("pr confirm merge title", { number: detail.number })
						: t("pr confirm close title", { number: detail.number })
				}
				description={
					confirmAction === "merge"
						? t("pr confirm merge desc", {
								title: detail.title,
								method: methodOptions.find(o => o.value === method)?.label ?? method,
							})
						: t("pr confirm close desc", { title: detail.title })
				}
				confirmLabel={confirmAction === "merge" ? t("pr confirm merge action") : t("pr confirm close action")}
				destructive={confirmAction === "close"}
				busy={busy}
				onClose={() => setConfirmAction(null)}
				onConfirm={() => {
					if (confirmAction === "merge") {
						void act(() =>
							rpc
								.request<{ ok?: boolean; error?: string }>(
									"github.prMerge",
									ghParams(cwd, repoSlug, { number, method }),
								)
								.catch(() => null),
						);
					} else {
						void act(() =>
							rpc
								.request<{ ok?: boolean; error?: string }>(
									"github.prState",
									ghParams(cwd, repoSlug, { number, state: "closed" }),
								)
								.catch(() => null),
						);
					}
				}}
			/>
			<div className="gui-pr-detail-grid">
				<div className="gui-pr-detail-main">
					<AiSummaryCard
						rpc={rpc}
						cwd={cwd}
						repoSlug={repoSlug}
						kind="pr"
						number={detail.number}
						stamp={detail.updatedAt ?? detail.createdAt ?? ""}
					/>
					<PrChecksList
						rpc={rpc}
						cwd={cwd}
						repoSlug={repoSlug}
						number={detail.number}
						rollup={detail.statusCheckRollup}
					/>
					<section className="gui-pr-body-card gui-edge-glow">
						<div className="gui-pr-body-head">
							<PrAvatar login={detail.author?.login} />
							<strong>{detail.author?.login}</strong>
							{Number.isFinite(createdMs) && <span>{relTime(createdMs)}</span>}
						</div>
						<div className="gui-pr-detail-body">
							<Markdown text={stripHtmlComments(detail.body?.trim() || t("pr no description"))} allowHtml />
						</div>
					</section>
					{showAudienceFilter && (
						<div className="gui-pr-audience-bar">
							<Segmented
								ariaLabel={t("pr comments filter all")}
								value={audience}
								onChange={next => setAudience(next as CommentAudienceFilter)}
								options={[
									{ value: "all", label: t("pr comments filter all") },
									{ value: "human", label: t("pr comments filter human") },
									{ value: "bot", label: t("pr comments filter bot") },
								]}
							/>
						</div>
					)}
					<ReviewList reviews={detail.reviews ?? []} audience={audience} onAddToChat={addToChat} />
					<ReviewCommentList
						number={detail.number}
						comments={detail.reviewComments ?? []}
						error={detail.reviewCommentsError}
						collapseTestFiles={collapseTestFiles}
						onAddToChat={addToChat}
					/>
					<CommentList comments={detail.comments} audience={audience} onAddToChat={addToChat} />
					{open && !detail.isDraft && (
						<ReviewComposer busy={busy} onSubmit={postReview} storageKey={repoKey(cwd, `pr-review-${number}`)} />
					)}
					<MusepiDispatchBar rpc={rpc} cwd={cwd} repoSlug={repoSlug} onDispatch={postComment} />
					<CommentComposer busy={busy} onSubmit={postComment} storageKey={repoKey(cwd, `pr-comment-${number}`)} />
					<ReviewChatDock
						targetLabel={`${repoSlug ?? ""} #${detail.number}`.trim()}
						quotes={dockQuotes}
						onRemoveQuote={idx => setDockQuotes(prev => prev.filter((_, i) => i !== idx))}
						open={dockOpen}
						onToggle={() => setDockOpen(v => !v)}
						onSend={draft => {
							const quoteBlock = dockQuotes
								.map(q => `> @${q.author}${q.path ? ` (${q.path})` : ""}: ${q.body.trim()}`)
								.join("\n\n");
							const reviewPrompt = [
								`Reviewing PR #${detail.number} "${detail.title}" (${detail.url}):`,
								quoteBlock,
								draft,
							]
								.filter(Boolean)
								.join("\n\n");
							window.dispatchEvent(
								new CustomEvent("musepi-open-worktree-session", {
									detail: {
										cwd: cwd || undefined,
										keepProject: true,
										number: detail.number,
										title: detail.title,
										url: detail.url,
										headRefName: detail.headRefName,
										promptText: reviewPrompt,
									},
								}),
							);
							setDockQuotes([]);
							setDockOpen(false);
						}}
					/>
				</div>
				<aside className="gui-pr-meta-rail">
					<MetaSection title={t("pr ai review")}>
						<div className="flex flex-col gap-1.5">
							<button
								type="button"
								className="gui-btn gui-edge-glow flex w-full items-center justify-start gap-1.5 px-2.5 text-[12px]"
								onClick={() => startNewPrReviewSession(detail, cwd)}
							>
								<Icon name="chat-new" className="h-3.5 w-3.5 flex-none" />
								<span className="truncate">{t("general.prReviewNewSession")}</span>
							</button>
							<FeedbackActionButton
								idleLabel={t("general.prReviewAssignBot")}
								successLabel={t("general.prReviewAssigned")}
								idleIcon={SparklesIconData}
								idleNode={<PrAvatar login="musepibot[bot]" size="sm" />}
								className="gui-btn gui-edge-glow flex w-full items-center justify-start gap-1.5 px-2.5 text-[12px]"
								onAction={async () => {
									const hasLocalCheckout = Boolean(cwd && cwd !== ALL_REPOS_SELECTION && cwd !== repoSlug);
									const status = await rpc
										.request<{ status?: string; error?: string }>("github.runnerStatus", {
											...(hasLocalCheckout ? { cwd } : {}),
											...(repoSlug ? { repo: repoSlug } : {}),
										})
										.catch(() => null);
									if (status && (status.status === "not-configured" || status.status === "missing-secret")) {
										dispatchDeepLink("app://settings/project#github");
										return { ok: false, message: t("general.prMusepiSetupTitle") };
									}
									const ok = await postComment(t("general.prMusepiPresetReviewPrompt"));
									return ok ? { ok: true } : { ok: false };
								}}
							/>
						</div>
					</MetaSection>
					{(() => {
						const agentCounts = new Map<string, number>();
						for (const r of detail.reviewers) {
							if (isReviewAgentLogin(r.login)) agentCounts.set(r.login, agentCounts.get(r.login) ?? 0);
						}
						for (const rv of detail.reviews ?? []) {
							const login = rv.author?.login;
							if (login && isReviewAgentLogin(login)) agentCounts.set(login, (agentCounts.get(login) ?? 0) + 1);
						}
						for (const rc of detail.reviewComments ?? []) {
							const login = rc.author?.login;
							if (login && isReviewAgentLogin(login)) agentCounts.set(login, (agentCounts.get(login) ?? 0) + 1);
						}
						for (const cm of detail.comments ?? []) {
							const login = cm.author?.login;
							if (login && isReviewAgentLogin(login)) agentCounts.set(login, (agentCounts.get(login) ?? 0) + 1);
						}
						const humanReviewers = detail.reviewers.filter(r => !isReviewAgentLogin(r.login));
						const agents = [...agentCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
						return (
							<>
								{agents.length > 0 && (
									<MetaSection title={t("general.prReviewAgents")}>
										<div className="flex flex-col gap-1">
											{agents.map(([login, count]) => (
												<div key={login} className="gui-pr-agent-row">
													<PrAvatar login={login} size="sm" />
													<span className="min-w-0 flex-1 truncate">{login}</span>
													<span className="gui-pr-agent-count">{count}</span>
												</div>
											))}
										</div>
									</MetaSection>
								)}
								<MetaSection title={t("pr reviewers")}>
									{humanReviewers.length > 0 ? (
										<div className="flex flex-wrap gap-1">
											{humanReviewers.map(r => (
												<span key={r.login} className="gui-issue-label">
													{r.login}
													{open && (
														<button
															type="button"
															className="gui-chip-x"
															title={`${t("general.remove")} ${r.login}`}
															aria-label={`${t("general.remove")} ${r.login}`}
															onClick={() => removeReviewer(r.login)}
														>
															×
														</button>
													)}
												</span>
											))}
										</div>
									) : (
										<span className="gui-pr-rail-none">{t("pr meta none")}</span>
									)}
									{open && (
										<input
											className="gui-pr-add-input"
											value={reviewerInput}
											onChange={e => setReviewerInput(e.target.value)}
											onKeyDown={e => {
												if (e.key === "Enter") addReviewers();
											}}
											placeholder={t("pr add reviewers placeholder")}
											aria-label={t("pr add reviewers placeholder")}
										/>
									)}
								</MetaSection>
							</>
						);
					})()}
					<MetaSection title={t("pr assignees")}>
						{detail.assignees.length > 0 ? (
							<span className="gui-pr-rail-value">{detail.assignees.map(a => a.login).join(", ")}</span>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
					</MetaSection>
					<MetaSection title={t("pr labels")}>
						{detail.labels.length > 0 ? (
							<div className="flex flex-wrap gap-1">
								{detail.labels.map(label => (
									<span
										key={label.name}
										className="gui-issue-label"
										style={{
											background: `#${label.color}22`,
											color: `#${label.color}`,
											borderColor: `#${label.color}44`,
										}}
									>
										{label.name}
										{open && (
											<button
												type="button"
												className="gui-chip-x"
												title={`${t("general.remove")} ${label.name}`}
												aria-label={`${t("general.remove")} ${label.name}`}
												onClick={() => removeLabel(label.name)}
											>
												×
											</button>
										)}
									</span>
								))}
							</div>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
						{open && (
							<input
								className="gui-pr-add-input"
								value={labelInput}
								onChange={e => setLabelInput(e.target.value)}
								onKeyDown={e => {
									if (e.key === "Enter") addLabels();
								}}
								placeholder={t("pr add labels placeholder")}
								aria-label={t("pr add labels placeholder")}
							/>
						)}
					</MetaSection>
					<MetaSection title={t("pr milestone")}>
						{detail.milestone?.title ? (
							<span className="gui-pr-rail-value">{detail.milestone.title}</span>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
					</MetaSection>
					<MetaSection title={t("pr meta branch")}>
						<span className="gui-pr-rail-branch" title={`${detail.headRefName} → ${detail.baseRefName}`}>
							{detail.headRefName} → {detail.baseRefName}
						</span>
					</MetaSection>
					<MetaSection title={t("pr changes")}>
						<div className="gui-pr-rail-changes">
							<PrDiffStat pr={detail} showFiles />
							<PrMergeLine pr={detail} />
						</div>
					</MetaSection>
					<MetaSection title={t("pr meta dates")}>
						<div className="gui-pr-rail-dates">
							{detail.createdAt && (
								<span>
									<span className="gui-pr-rail-none">{t("created at")}</span>
									<span title={new Date(detail.createdAt).toLocaleString()}>
										{new Date(detail.createdAt).toLocaleDateString()}
									</span>
								</span>
							)}
							{detail.updatedAt && (
								<span>
									<span className="gui-pr-rail-none">{t("pr updated at")}</span>
									<span title={new Date(detail.updatedAt).toLocaleString()}>
										{new Date(detail.updatedAt).toLocaleDateString()}
									</span>
								</span>
							)}
							{detail.closedAt && (
								<span>
									<span className="gui-pr-rail-none">{t("pr closed at")}</span>
									<span title={new Date(detail.closedAt).toLocaleString()}>
										{new Date(detail.closedAt).toLocaleDateString()}
									</span>
								</span>
							)}
						</div>
					</MetaSection>
				</aside>
			</div>
		</div>
	);
}

/** One metadata-rail section (reviewers / labels / branch / dates…): the
 *  scope heading's recipe, reused so the rail reads as part of the same
 *  filter vocabulary instead of inventing a second heading style. */
function MetaSection({ title, children }: { title: string; children: ReactNode }): ReactNode {
	return (
		<section className="gui-pr-rail-section">
			<div className="gui-pr-scope-heading">{title}</div>
			{children}
		</section>
	);
}

/** Create-as-draft preference (last choice wins, ready by default). */
const CREATE_AS_DRAFT_KEY = "musepi-gui-pr-draft";
function readCreateAsDraft(): boolean {
	try {
		return localStorage.getItem(CREATE_AS_DRAFT_KEY) === "1";
	} catch {
		return false;
	}
}

/** Prefer main → master → first branch for the create form's base. */
function pickDefaultBase(branches: string[]): string {
	if (branches.includes("main")) return "main";
	if (branches.includes("master")) return "master";
	return branches[0] ?? "";
}

/** Create form for a branch that has no PR yet: title (derived from the
 *  branch name, editable), body, base branch, remembered draft switch.
 *  Push first, then create — a PR for an unpushed branch fails anyway. */
interface CreateDraft {
	title: string;
	body: string;
	base: string;
}

function readCreateDraft(storageKey: string): CreateDraft | null {
	try {
		const raw = readStorage(storageKey);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<CreateDraft>;
		return {
			title: typeof parsed.title === "string" ? parsed.title : "",
			body: typeof parsed.body === "string" ? parsed.body : "",
			base: typeof parsed.base === "string" ? parsed.base : "",
		};
	} catch {
		return null;
	}
}

function PrCreateForm({
	rpc,
	cwd,
	branch,
	ahead,
	branches,
	onCreated,
	storageKey,
}: {
	rpc: RpcClient;
	cwd: string;
	branch: string | null;
	ahead: number;
	branches: string[];
	onCreated(url: string): void;
	/** Per-repo draft memory: title/body/base survive leaving the list
	 *  (tab switch, page close, restart) and are removed only after a
	 *  successful create. Seeded once from the saved draft or the branch
	 *  defaults — later branch reloads never clobber typed text. */
	storageKey?: string;
}): ReactNode {
	const [saved] = useState(() => (storageKey ? readCreateDraft(storageKey) : null));
	const [title, setTitle] = useState(() => saved?.title || (branch ? branchToTitle(branch) : ""));
	const [body, setBody] = useState(() => saved?.body ?? "");
	const [base, setBase] = useState(() => saved?.base || pickDefaultBase(branches));
	const persist = (next: CreateDraft): void => {
		if (storageKey) writeStorage(storageKey, JSON.stringify(next));
	};
	const changeTitle = (next: string): void => {
		setTitle(next);
		persist({ title: next, body, base });
	};
	const changeBody = (next: string): void => {
		setBody(next);
		persist({ title, body: next, base });
	};
	const changeBase = (next: string): void => {
		setBase(next);
		persist({ title, body, base: next });
	};
	const [draft, setDraft] = useState<boolean>(readCreateAsDraft);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const create = async (): Promise<void> => {
		if (!title.trim() || busy) return;
		setBusy(true);
		setError(null);
		try {
			const push = await rpc.request<{ ok?: boolean; error?: string }>("git.push", { cwd }).catch(() => null);
			if (push && push.ok === false) {
				setError(push.error ?? "git push failed");
				return;
			}
			const res = await rpc
				.request<{ url?: string; error?: string }>("github.prCreate", {
					cwd,
					title: title.trim(),
					body,
					base,
					draft,
				})
				.catch(() => null);
			if (res?.url) {
				if (storageKey) removeStorage(storageKey);
				onCreated(res.url);
			} else setError(res?.error ?? "gh pr create failed");
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="gui-pr-create">
			<div className="gui-pr-create-hint">
				{t("no pr for branch")}
				{ahead > 0 && (
					<span className="gui-pr-ahead">
						{t("pr ahead count", {
							count: ahead,
						})}
					</span>
				)}
			</div>
			<input
				className="gui-input w-full"
				value={title}
				onChange={e => changeTitle(e.target.value)}
				placeholder={t("pr title placeholder")}
				aria-label={t("pr title placeholder")}
			/>
			<div className="gui-pr-create-row">
				<GuiSelect
					className="gui-pr-base"
					value={base}
					onChange={changeBase}
					ariaLabel={t("pr base branch")}
					options={branches.map(b => ({ value: b, label: b }))}
				/>
				<Checkbox
					className="gui-pr-draft"
					checked={draft}
					label={t("create as draft")}
					onChange={next => {
						setDraft(next);
						try {
							localStorage.setItem(CREATE_AS_DRAFT_KEY, next ? "1" : "0");
						} catch {
							// convenience only
						}
					}}
				/>
			</div>
			<textarea
				className="gui-input gui-pr-body w-full"
				value={body}
				onChange={e => changeBody(e.target.value)}
				placeholder={t("pr description")}
				aria-label={t("pr description")}
				rows={4}
			/>
			{error && <div className="gui-pr-error">{error}</div>}
			<Button
				variant="primary"
				size="sm"
				disabled={busy || !title.trim()}
				leadingIcon={
					busy ? (
						<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
					) : (
						<Icon name="git-pull-request" className="h-3.5 w-3.5" />
					)
				}
				onClick={() => void create()}
			>
				{t("push and create")}
			</Button>
		</div>
	);
}

/** PR tab: the repo's PR list (one `all` fetch, scope-filtered
 *  client-side), the current branch's PR marked in its row, and the
 *  create form behind its toggle when the branch has none. All gh calls
 *  go through the daemon with the machine's own credentials. */

/** One row of the scope tree: label, the selection it drives, and — for
 *  filter rows — the count behind it. Sort rows pass no count (there is
 *  nothing to count) and show a check instead, so the two row kinds read
 *  differently at a glance. */
function ScopeRow({
	label,
	count,
	active,
	onSelect,
}: {
	label: string;
	count?: number;
	active: boolean;
	onSelect(): void;
}): ReactNode {
	return (
		<button
			type="button"
			className={`gui-side-panel-row${active ? " gui-side-panel-row--active" : ""}`}
			aria-pressed={active}
			data-thumb-active={active ? "" : undefined}
			onClick={onSelect}
		>
			<span className="gui-pr-scope-label">{label}</span>
			{count !== undefined ? (
				<span className="gui-pr-scope-count">{count}</span>
			) : active ? (
				<Icon name="check" className="h-3.5 w-3.5 flex-none" />
			) : null}
		</button>
	);
}

/**
 * One independently-selected rail group with its own traveling thumb
 * (shared mechanism: lib/use-sliding-thumb.ts). The PR rail selects in
 * three groups at once — sort, state, people — so each group owns one
 * thumb; switching within a group slides only that group's wash.
 */
function ThumbGroup({
	activeKey,
	label,
	children,
}: {
	activeKey: string | null;
	label: string;
	children: ReactNode;
}): ReactNode {
	const thumb = useSlidingThumb(activeKey);
	return (
		<div className="gui-pr-thumb-group" role="group" aria-label={label} ref={thumb.setRoot} onScroll={thumb.onScroll}>
			{children}
			<span className="gui-slide-thumb" ref={thumb.thumbRef} aria-hidden="true" />
		</div>
	);
}

/**
 * The scope a row belongs to, derived from data the list already carries, never
 * from a second request: `mine` and `reviewing` read `author` and
 * `reviewRequests`, `assigned` reads `assignees`, and the state rows read
 * `state`/`isDraft`. Deriving them here keeps the counts honest — each number is
 * the size of the list you would get by clicking it, not a server estimate that
 * can disagree with the filter.
 */
type PrScope = "all" | "open" | "merged" | "closed" | "draft" | "mine" | "assigned" | "reviewing" | "musepi";

const PR_SCOPE_ORDER: { scope: PrScope; labelKey: string }[] = [
	{ scope: "open", labelKey: "state open" },
	{ scope: "draft", labelKey: "pr scope draft" },
	{ scope: "merged", labelKey: "state merged" },
	{ scope: "closed", labelKey: "state closed" },
	{ scope: "mine", labelKey: "pr scope mine" },
	{ scope: "assigned", labelKey: "pr scope assigned" },
	{ scope: "reviewing", labelKey: "pr scope reviewing" },
	{ scope: "musepi", labelKey: "general.prScopeMusepi" },
];

/** Does `pr` belong to `scope`? `all` is the escape hatch; the rest are exact. */
function inScope(pr: GhPr, scope: PrScope, viewer: string | null): boolean {
	switch (scope) {
		case "all":
			return true;
		case "open":
			return pr.state === "OPEN" && !pr.isDraft;
		case "draft":
			return pr.state === "OPEN" && pr.isDraft;
		case "merged":
			return pr.state === "MERGED";
		case "closed":
			return pr.state === "CLOSED";
		case "mine":
			return viewer !== null && pr.author?.login === viewer;
		case "assigned":
			return (pr.assignees ?? []).some(a => a.login === viewer);
		case "reviewing":
			return (pr.reviewRequests ?? []).some(r => r.login === viewer || r.slug !== undefined);
		case "musepi":
			return isMusepiPr(pr);
	}
}

function useNarrowPrPane(): { narrow: boolean; paneRef: (element: HTMLDivElement | null) => void } {
	const [element, setElement] = useState<HTMLDivElement | null>(null);
	const [narrow, setNarrow] = useState(false);
	useEffect(() => {
		if (!element) return;
		const update = (width: number): void => {
			if (width > 0) setNarrow(width < 960);
		};
		const observer = new ResizeObserver(entries => {
			const entry = entries[0];
			if (entry) update(entry.contentRect.width);
		});
		observer.observe(element);
		update(element.clientWidth);
		return () => observer.disconnect();
	}, [element]);
	return { narrow, paneRef: setElement };
}

function PrWorkspace({
	narrow,
	itemLabel,
	scopeTree,
	notice,
	list,
	listOverlay,
	detail,
	listWidth,
	onListWidthChange,
}: {
	narrow: boolean;
	itemLabel: string;
	/** The rail (repo picker, sort, filters). Inline on wide boards; in the
	 *  narrow layout it rides inside the list popup, so no control loses
	 *  its reachable path when the columns collapse. */
	scopeTree?: ReactNode;
	notice?: ReactNode;
	list: ReactNode;
	/** Floating overlay anchored to the list column without shifting rows. */
	listOverlay?: ReactNode;
	detail: ReactNode;
	/** Persisted list column width on wide layouts (px). */
	listWidth?: number;
	onListWidthChange?: (next: number) => void;
}): ReactNode {
	const [listOpen, setListOpen] = useState(false);
	const listButtonRef = useRef<HTMLButtonElement | null>(null);
	const [resizing, setResizing] = useState(false);
	useEffect(() => setListOpen(false), [narrow]);
	const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
		if (!onListWidthChange || listWidth === undefined) return;
		event.preventDefault();
		const startX = event.clientX;
		const startWidth = listWidth;
		setResizing(true);
		const onMove = (moveEvent: PointerEvent): void => {
			onListWidthChange(clampPrListWidth(startWidth + (moveEvent.clientX - startX)));
		};
		const onUp = (): void => {
			setResizing(false);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	};
	const workspaceStyle =
		!narrow && listWidth !== undefined && scopeTree
			? ({
					gridTemplateColumns: `208px ${listWidth}px 10px minmax(0, 1fr)`,
				} as CSSProperties)
			: undefined;
	return (
		<>
			{/* The filter row exists only for the narrow list toggle now —
			    sort/refresh/filters all live in their permanent homes (rail,
			    list column, footbar), so wide boards carry no empty row. */}
			{narrow && (
				<div className="gui-pr-filter-row">
					<button
						ref={listButtonRef}
						type="button"
						className="gui-pr-list-toggle"
						aria-expanded={listOpen}
						aria-label={itemLabel}
						onClick={() => setListOpen(open => !open)}
					>
						<Icon name="list-check-2" className="h-3.5 w-3.5" />
						<span>{itemLabel}</span>
						<Icon name="arrow-down-s" className="h-3.5 w-3.5" />
					</button>
				</div>
			)}
			{notice}
			<div
				className={`gui-pr-workspace${narrow ? " gui-pr-workspace--narrow" : ""}${scopeTree ? " gui-pr-workspace--scope" : ""}${!narrow && listWidth !== undefined && scopeTree ? " gui-pr-workspace--resizable" : ""}`}
				style={workspaceStyle}
			>
				{!narrow && scopeTree ? <FadeScroll className="gui-pr-scope-tree">{scopeTree}</FadeScroll> : null}
				{!narrow && (
					<div className="gui-pr-list-shell">
						<FadeScroll className="gui-pr-list">{list}</FadeScroll>
						{listOverlay}
					</div>
				)}
				{!narrow && scopeTree && onListWidthChange ? (
					<div
						className="gui-pr-resize-band"
						role="separator"
						aria-orientation="vertical"
						aria-label={t("pr resize list")}
						data-resizing={resizing ? "true" : undefined}
						onPointerDown={startResize}
						onDoubleClick={() => onListWidthChange(PR_LIST_DEFAULT_WIDTH)}
					>
						<SplitterGrip orientation="vertical" />
					</div>
				) : null}
				<FadeScroll className="gui-pr-detail-pane">{detail}</FadeScroll>
				{narrow && (
					<MenuPopup
						open={listOpen}
						className="gui-pr-list-popup"
						anchor={listButtonRef.current}
						onOpenChange={setListOpen}
					>
						<FadeScroll
							className="gui-pr-list"
							onClick={event => {
								if ((event.target as HTMLElement).closest(".gui-pr-list-row")) setListOpen(false);
							}}
						>
							{/* Narrow keeps the rail reachable inside the popup:
							    sort, filters and the repo picker would otherwise
							    have no path at this width. */}
							{scopeTree}
							{list}
						</FadeScroll>
					</MenuPopup>
				)}
			</div>
		</>
	);
}

const LIST_FOCUS_REFRESH_MS = 60_000;

/** Initial load plus focus recovery for long-lived board panes. The request
 * sequence inside each loader still prevents an older response from winning. */
function useFocusRefreshedLoad(load: () => void): () => void {
	const lastRequestedAt = useRef(0);
	const request = useCallback((): void => {
		lastRequestedAt.current = Date.now();
		load();
	}, [load]);
	useEffect(request, [request]);
	useEffect(() => {
		const onFocus = (): void => {
			if (Date.now() - lastRequestedAt.current >= LIST_FOCUS_REFRESH_MS) request();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [request]);
	return request;
}

/** Row scan line for CI: per-bucket counts (`✓18 ✗2`) instead of one
 *  folded dot, so "how green is it" reads without opening the detail.
 *  Only nonzero buckets render; an unchecked PR shows nothing. */
function PrRowChecks({ rollup }: { rollup: unknown }): ReactNode {
	const counts = rollupCheckCounts(rollup);
	if (counts.total === 0) return null;
	const parts: { key: string; icon: ReactNode; count: number; label: string }[] = [];
	if (counts.success > 0)
		parts.push({
			key: "success",
			icon: <Icon name="check" className="h-3 w-3" />,
			count: counts.success,
			label: t("pr checks passing"),
		});
	if (counts.failure > 0)
		parts.push({
			key: "failure",
			icon: <Icon name="close" className="h-3 w-3" />,
			count: counts.failure,
			label: t("pr checks failing"),
		});
	if (counts.pending > 0)
		parts.push({
			key: "pending",
			icon: <span className="gui-pr-check-dot gui-pr-check-dot--pending" aria-hidden="true" />,
			count: counts.pending,
			label: t("pr checks pending"),
		});
	return (
		<span
			className="gui-pr-row-checks"
			role="img"
			aria-label={parts.map(p => `${p.label} ${p.count}`).join(", ")}
			title={parts.map(p => `${p.label} ${p.count}`).join(", ")}
		>
			{parts.map(p => (
				<span key={p.key} className={`gui-pr-row-checks-${p.key}`}>
					{p.icon}
					{p.count}
				</span>
			))}
		</span>
	);
}

function PrPane({
	rpc,
	cwd,
	repoSlug,
	aggregateRepos,
	picker,
	query,
	onQueryChange,
}: {
	rpc: RpcClient;
	/** Storage base (local dir, repo slug, or the aggregate sentinel). */
	cwd: string;
	/** Single-repo remote mode: every gh call targets this slug. */
	repoSlug?: string | null;
	/** All-repositories mode: slugs to fan out over (already capped by the page). */
	aggregateRepos?: string[] | null;
	picker?: RepoPickerModel | null;
	query: string;
	onQueryChange(next: string): void;
}): ReactNode {
	const prCacheKey = aggregateRepos
		? `agg:${aggregateRepos.slice(0, AGGREGATE_REPO_CAP).join(",")}`
		: `repo:${repoSlug ?? cwd}`;
	const initialPrCache = readSwrCache(PR_LIST_CACHE, prCacheKey);
	const [data, setData] = useState<{
		pr: GhPr | null;
		prs: GhPr[];
		branch: string | null;
		ahead: number;
		branches: string[];
	} | null>(() => initialPrCache?.data ?? null);
	const [error, setError] = useState<string | null>(null);
	const [selectedKey, setSelectedKey] = useState<string | null>(null);
	/** Aggregate mode only: per-repo load failures + cap note, shown above the
	 *  list so one bad repo never blanks or blocks the merged rows. */
	const [repoNotes, setRepoNotes] = useState<{ slug: string; error: string }[]>(() => initialPrCache?.repoNotes ?? []);
	const [aggregateTruncated, setAggregateTruncated] = useState(() => initialPrCache?.aggregateTruncated ?? false);
	const [loading, setLoading] = useState(false);
	const [loadedAt, setLoadedAt] = useState<number | null>(() => initialPrCache?.at ?? null);
	/** The authenticated GitHub login, or null when gh cannot say who it is. */
	const [viewer, setViewer] = useState<string | null>(() => initialPrCache?.viewer ?? null);
	const listRequestSeq = useRef(0);
	const { narrow, paneRef } = useNarrowPrPane();
	const load = useCallback((): void => {
		const seq = ++listRequestSeq.current;
		setLoading(true);
		const applyViewer = (authRes: { login?: string; authenticated?: boolean } | null): void => {
			// The viewer names "mine" / "assigned" / "reviewing". Without a login
			// those three scopes are empty rather than guessed: matching nothing is
			// honest, while matching everyone would silently widen the filter.
			setViewer(authRes?.authenticated && authRes.login ? authRes.login : null);
		};
		if (aggregateRepos) {
			// All-repositories: fan out one `all` fetch per repo (capped), merge
			// newest-first, and keep per-repo failures as list-area notes.
			const slugs = aggregateRepos.slice(0, AGGREGATE_REPO_CAP);
			void Promise.all([
				mapAggregate(slugs, async slug => {
					try {
						const res = await rpc.request<{ prs?: GhPr[]; error?: string }>("github.prs", {
							repo: slug,
							state: "all",
						});
						return { slug, res };
					} catch {
						return { slug, res: null };
					}
				}),
				rpc.request<{ login?: string; authenticated?: boolean }>("github.authStatus", {}).catch(() => null),
			]).then(([results, authRes]) => {
				if (seq !== listRequestSeq.current) return;
				const notes: { slug: string; error: string }[] = [];
				const merged: GhPr[] = [];
				for (const { slug, res } of results) {
					if (res === null || res.error) {
						notes.push({ slug, error: res?.error ?? t("general.requestFailed") });
						continue;
					}
					for (const item of res.prs ?? []) merged.push({ ...item, repoSlug: slug });
				}
				merged.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
				const nextData = {
					pr: null,
					prs: merged.slice(0, AGGREGATE_ITEM_CAP),
					branch: null,
					ahead: 0,
					branches: [],
				};
				const nextViewer = authRes?.authenticated && authRes.login ? authRes.login : null;
				const nextAt = Date.now();
				setRepoNotes(notes);
				setAggregateTruncated(merged.length > AGGREGATE_ITEM_CAP);
				setError(null);
				setData(nextData);
				applyViewer(authRes);
				setLoadedAt(nextAt);
				setLoading(false);
				writeSwrCache(PR_LIST_CACHE, prCacheKey, {
					at: nextAt,
					data: nextData,
					viewer: nextViewer,
					repoNotes: notes,
					aggregateTruncated: merged.length > AGGREGATE_ITEM_CAP,
				});
			});
			return;
		}
		const local = !repoSlug;
		void Promise.all([
			local
				? rpc.request<{ pr?: GhPr | null; error?: string }>("github.prStatus", { cwd }).catch(() => null)
				: Promise.resolve(null),
			// One `all` fetch feeds every scope: the rail is the single
			// state control, so counts and rows can never disagree the
			// way the old segmented + tree pair did.
			rpc
				.request<{ prs?: GhPr[]; error?: string }>("github.prs", ghParams(cwd, repoSlug, { state: "all" }))
				.catch(() => null),
			local
				? rpc
						.request<{ branch?: string | null; ahead?: number; error?: string }>("git.status", { cwd })
						.catch(() => null)
				: Promise.resolve(null),
			local
				? rpc.request<{ branches?: string[]; error?: string }>("git.branches", { cwd }).catch(() => null)
				: Promise.resolve(null),
			rpc.request<{ login?: string; authenticated?: boolean }>("github.authStatus", {}).catch(() => null),
		]).then(([statusRes, listRes, gitRes, branchesRes, authRes]) => {
			if (seq !== listRequestSeq.current) return;
			// A null slot means the RPC itself failed at the transport/daemon
			// layer — without this the pane silently renders "no PR → create
			// form" while gh is actually broken or unreachable. In slug mode
			// the local slots are skipped by design, not failures.
			setError(
				listRes === null || (local && statusRes === null)
					? t("general.requestFailed")
					: (statusRes?.error ?? listRes.error ?? null),
			);
			const nextData = {
				pr: statusRes?.pr === undefined ? null : statusRes.pr,
				prs: listRes?.prs ?? [],
				branch: gitRes?.branch ?? null,
				ahead: gitRes?.ahead ?? 0,
				branches: branchesRes?.branches ?? [],
			};
			const nextViewer = authRes?.authenticated && authRes.login ? authRes.login : null;
			const nextAt = Date.now();
			const nextError =
				listRes === null || (local && statusRes === null)
					? t("general.requestFailed")
					: (statusRes?.error ?? listRes.error ?? null);
			setRepoNotes([]);
			setAggregateTruncated(false);
			setData(nextData);
			applyViewer(authRes);
			setLoadedAt(nextAt);
			setLoading(false);
			if (!nextError) {
				writeSwrCache(PR_LIST_CACHE, prCacheKey, {
					at: nextAt,
					data: nextData,
					viewer: nextViewer,
					repoNotes: [],
					aggregateTruncated: false,
				});
			}
		});
	}, [rpc, cwd, repoSlug, aggregateRepos, prCacheKey]);
	const refresh = useFocusRefreshedLoad(load);
	const pr = data?.pr ?? null;
	/** The scope tree is the ONE state filter: it narrows the single
	 *  `all` fetch client-side, so its counts are the sizes of the lists
	 *  behind them. (The former top segmented control duplicated this
	 *  dimension with server-side counts that could disagree with the
	 *  tree.) A zero scope still lists its 0 — hiding it would make the
	 *  tree change shape as data arrives. Persisted per repo. */
	const [scope, setScopeState] = useState<PrScope>(() => {
		const saved = readStorage(repoKey(cwd, "pr-scope"));
		return saved === "all" ||
			saved === "draft" ||
			saved === "merged" ||
			saved === "closed" ||
			saved === "mine" ||
			saved === "assigned" ||
			saved === "reviewing" ||
			saved === "musepi"
			? saved
			: "open";
	});
	const setScope = (next: PrScope): void => {
		setScopeState(next);
		writeStorage(repoKey(cwd, "pr-scope"), next);
	};
	/** Reader-global ordering, persisted across repos. */
	const [sort, setSortState] = useState<PrSort>(() => {
		const saved = readStorage("musepi-gui-prcenter-sort");
		return saved === "created" || saved === "number" ? saved : "updated";
	});
	const setSort = (next: PrSort): void => {
		setSortState(next);
		writeStorage("musepi-gui-prcenter-sort", next);
	};
	/** Label chip filter (one label at a time), persisted per repo. */
	const [labelFilter, setLabelFilter] = useState<string | null>(() => readStorage(repoKey(cwd, "pr-label")));
	const pickLabel = (name: string | null): void => {
		setLabelFilter(name);
		if (name) writeStorage(repoKey(cwd, "pr-label"), name);
		else removeStorage(repoKey(cwd, "pr-label"));
	};
	/** Create-form disclosure: the form used to sit permanently above the
	 *  list, eating the scanning space it shares with the rows. Collapsed
	 *  behind its toggle; the open choice persists per repo. */
	const [createOpen, setCreateOpen] = useState(() => readStorage(repoKey(cwd, "pr-create-open")) === "1");
	const toggleCreate = (): void => {
		setCreateOpen(open => {
			writeStorage(repoKey(cwd, "pr-create-open"), open ? "0" : "1");
			return !open;
		});
	};
	/** Bulk selection. A Set of selection keys (`<repo>#<number>` — numbers
	 *  collide across repos in the aggregate), mirrored from the rows the
	 *  reader can currently see — selecting rows and then narrowing the scope
	 *  keeps the selection intact but the ACTION only ever targets visible
	 *  rows, so a hidden leftover can never be closed by a bulk move nobody
	 *  saw. */
	const [selected, setSelected] = useState<Set<string>>(() => new Set());
	const [bulkBusy, setBulkBusy] = useState(false);
	const [bulkConfirm, setBulkConfirm] = useState<"closed" | "open" | null>(null);
	const [bulkLabelOpen, setBulkLabelOpen] = useState(false);
	const [bulkLabelAnchor, setBulkLabelAnchor] = useState<HTMLButtonElement | null>(null);
	const [bulkAddLabels, setBulkAddLabels] = useState("");
	const [bulkRemoveLabels, setBulkRemoveLabels] = useState("");
	const [bulkReviewerOpen, setBulkReviewerOpen] = useState(false);
	const [bulkReviewerAnchor, setBulkReviewerAnchor] = useState<HTMLButtonElement | null>(null);
	const [bulkAddReviewers, setBulkAddReviewers] = useState("");
	const lastCheckedKeyRef = useRef<string | null>(null);
	const [seenMap, setSeenMap] = useState<Record<string, string>>(() =>
		parseSeenMap(readStorage(repoKey(cwd, "pr-seen"))),
	);
	const [savedViews, setSavedViews] = useState<SavedPrView[]>(() =>
		parseSavedViews(readStorage(repoKey(cwd, "pr-views"))),
	);
	const [saveViewOpen, setSaveViewOpen] = useState(false);
	const [saveViewName, setSaveViewName] = useState("");
	const [listWidth, setListWidth] = useState<number>(() =>
		clampPrListWidth(Number(readStorage("musepi-gui-prcenter-list-w") ?? PR_LIST_DEFAULT_WIDTH)),
	);
	const handleListWidthChange = useCallback((next: number): void => {
		const clamped = clampPrListWidth(next);
		setListWidth(clamped);
		writeStorage("musepi-gui-prcenter-list-w", String(clamped));
	}, []);
	const bulkLabelMenu = useFloatingMenu(bulkLabelOpen, setBulkLabelOpen, {
		className: "gui-pr-bulk-popover",
		align: "left",
		side: "top",
		anchor: bulkLabelAnchor,
		flipMode: "overflow",
	});
	const bulkReviewerMenu = useFloatingMenu(bulkReviewerOpen, setBulkReviewerOpen, {
		className: "gui-pr-bulk-popover",
		align: "left",
		side: "top",
		anchor: bulkReviewerAnchor,
		flipMode: "overflow",
	});
	// 搜索词过滤（编号/标题）；链接形态不改列表，交给「打开链接」行。
	// The label chip narrows on top of the scope, then the reader's sort
	// orders what remains — filter first, order last, so "selected" and
	// "first visible" mean the same list the rows render.
	const filteredPrs = sortPrs(
		(data?.prs ?? [])
			.filter(p2 => matchesQuery(query, p2.number, p2.title))
			.filter(p2 => inScope(p2, scope, viewer))
			.filter(p2 => labelFilter === null || (p2.labels ?? []).some(l => l.name === labelFilter)),
		sort,
	);
	// Selection identity is `<repo>#<number>` — PR numbers collide across
	// repos in the aggregate, so neither the detail pick nor the bulk set can
	// key on the bare number there.
	const keyOf = (item: GhPr): string => `${item.repoSlug ?? repoSlug ?? cwd}#${item.number}`;
	const stackMap = buildPrStackMap(data?.prs ?? [], keyOf);
	// Selection memory, derived (not an effect): current pick wins, then
	// this repo's persisted pick, then the current branch's PR, then the
	// first visible row. The pool is the FILTERED list — the old effect
	// matched the query-only list, so the detail could show a PR the
	// scope hid. A legacy bare-number save still resolves inside this base.
	const savedRaw = readStorage(repoKey(cwd, "pr-selected")) ?? "";
	const savedKey = savedRaw.includes("#") ? savedRaw : savedRaw ? `${cwd}#${savedRaw}` : null;
	const activeItem =
		(selectedKey !== null ? filteredPrs.find(item => keyOf(item) === selectedKey) : undefined) ??
		(savedKey !== null ? filteredPrs.find(item => keyOf(item) === savedKey) : undefined) ??
		(pr !== null ? filteredPrs.find(item => item.number === pr.number && !item.repoSlug) : undefined) ??
		filteredPrs[0] ??
		null;
	const activeKey = activeItem ? keyOf(activeItem) : null;
	const activePr = activeItem?.number ?? null;
	const markSeen = useCallback(
		(item: GhPr): void => {
			const stamp = item.updatedAt ?? item.createdAt;
			if (!stamp) return;
			const key = `${item.repoSlug ?? repoSlug ?? cwd}#${item.number}`;
			setSeenMap(prev => {
				if (prev[key] === stamp) return prev;
				const next = { ...prev, [key]: stamp };
				writeStorage(repoKey(cwd, "pr-seen"), JSON.stringify(next));
				return next;
			});
		},
		[cwd, repoSlug],
	);
	const pickPr = (item: GhPr): void => {
		const key = keyOf(item);
		setSelectedKey(key);
		writeStorage(repoKey(cwd, "pr-selected"), key);
		markSeen(item);
	};
	const jumpToPrKey = (targetKey: string): void => {
		const target = (data?.prs ?? []).find(item => keyOf(item) === targetKey);
		if (!target) return;
		if (!filteredPrs.some(item => keyOf(item) === targetKey)) {
			setScope("all");
			pickLabel(null);
			onQueryChange("");
		}
		pickPr(target);
	};
	const linkQuery = isLinkQuery(query);
	const allPrs = data?.prs ?? [];
	const unreadCount = filteredPrs.filter(item =>
		isItemUnread(seenMap, keyOf(item), item.updatedAt ?? item.createdAt),
	).length;
	const markAllRead = (): void => {
		const next = { ...seenMap };
		for (const item of filteredPrs) {
			const stamp = item.updatedAt ?? item.createdAt;
			if (stamp) next[keyOf(item)] = stamp;
		}
		setSeenMap(next);
		writeStorage(repoKey(cwd, "pr-seen"), JSON.stringify(next));
	};
	const saveCurrentView = (): void => {
		const name = saveViewName.trim();
		if (!name) return;
		const nextView: SavedPrView = {
			id: `v-${Date.now()}`,
			name,
			scope,
			sort,
			labelFilter,
			query,
		};
		const next = [...savedViews, nextView];
		setSavedViews(next);
		writeStorage(repoKey(cwd, "pr-views"), JSON.stringify(next));
		setSaveViewName("");
		setSaveViewOpen(false);
	};
	const applySavedView = (view: SavedPrView): void => {
		setScope(view.scope as PrScope);
		setSort(view.sort);
		pickLabel(view.labelFilter);
		onQueryChange(view.query);
	};
	const deleteSavedView = (id: string): void => {
		const next = savedViews.filter(v => v.id !== id);
		setSavedViews(next);
		writeStorage(repoKey(cwd, "pr-views"), JSON.stringify(next));
	};
	const selectedVisible = filteredPrs.filter(p2 => selected.has(keyOf(p2)));
	const toggleSelected = (key: string, shiftKey = false): void => {
		setSelected(current => {
			const next = new Set(current);
			if (shiftKey && lastCheckedKeyRef.current) {
				const keys = rangeKeysBetween(filteredPrs, keyOf, lastCheckedKeyRef.current, key);
				for (const k of keys) next.add(k);
			} else if (next.has(key)) {
				next.delete(key);
			} else {
				next.add(key);
			}
			return next;
		});
		lastCheckedKeyRef.current = key;
	};
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target as HTMLElement | null;
			const tag = target?.tagName?.toLowerCase();
			if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
			if (event.key === "Escape" && selected.size > 0 && !bulkLabelOpen && !bulkReviewerOpen) {
				setSelected(new Set());
				return;
			}
			if (event.key === "r") {
				refresh();
				return;
			}
			if (event.key === "x" && activeKey) {
				event.preventDefault();
				toggleSelected(activeKey, event.shiftKey);
				return;
			}
			if (event.key === "j" || event.key === "ArrowDown" || event.key === "k" || event.key === "ArrowUp") {
				if (filteredPrs.length === 0) return;
				const idx = activeKey ? filteredPrs.findIndex(item => keyOf(item) === activeKey) : -1;
				const delta = event.key === "j" || event.key === "ArrowDown" ? 1 : -1;
				const nextIdx = Math.max(0, Math.min(filteredPrs.length - 1, idx < 0 ? 0 : idx + delta));
				const nextItem = filteredPrs[nextIdx];
				if (nextItem) {
					event.preventDefault();
					pickPr(nextItem);
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	});
	/** Bulk state updates apply optimistically so the UI responds instantly;
	 *  only failed rows roll back to their prior state while successful rows
	 *  stay updated. */
	const closeableSelected = selectedVisible.filter(p2 => p2.state === "OPEN");
	const reopenableSelected = selectedVisible.filter(p2 => p2.state === "CLOSED");
	const mergedSelectedCount = selectedVisible.filter(p2 => p2.state === "MERGED").length;
	const isMixedSelection = selectedVisible.length > 0 && closeableSelected.length !== selectedVisible.length;
	const breakdownParts: string[] = [];
	if (isMixedSelection) {
		if (closeableSelected.length > 0) {
			breakdownParts.push(t("pr bulk open count", { count: closeableSelected.length }));
		}
		if (reopenableSelected.length > 0) {
			breakdownParts.push(t("pr bulk closed count", { count: reopenableSelected.length }));
		}
		if (mergedSelectedCount > 0) {
			breakdownParts.push(t("pr bulk merged count", { count: mergedSelectedCount }));
		}
	}
	const allVisibleSelected = filteredPrs.length > 0 && filteredPrs.every(p2 => selected.has(keyOf(p2)));
	const selectAllVisible = (): void => {
		setSelected(current => {
			const next = new Set(current);
			for (const p2 of filteredPrs) next.add(keyOf(p2));
			return next;
		});
	};
	const runBulkState = async (items: GhPr[], state: "closed" | "open"): Promise<void> => {
		if (bulkBusy || items.length === 0) return;
		setBulkBusy(true);
		const targetState = state === "open" ? "OPEN" : "CLOSED";
		const prevStateByKey = new Map(items.map(item => [keyOf(item), item.state]));
		setData(prev =>
			prev
				? {
						...prev,
						prs: prev.prs.map(row => (prevStateByKey.has(keyOf(row)) ? { ...row, state: targetState } : row)),
					}
				: prev,
		);
		const results = await Promise.all(
			items.map(async item => {
				const res = await rpc
					.request<{ ok?: boolean; error?: string }>(
						"github.prState",
						ghParams(cwd, item.repoSlug ?? repoSlug, { number: item.number, state }),
					)
					.catch(() => ({ error: "request failed" }));
				return { key: keyOf(item), error: res.error };
			}),
		);
		const failedKeys = new Set(results.filter(r => r.error !== undefined).map(r => r.key));
		if (failedKeys.size > 0) {
			setData(prev =>
				prev
					? {
							...prev,
							prs: prev.prs.map(row =>
								failedKeys.has(keyOf(row))
									? { ...row, state: prevStateByKey.get(keyOf(row)) ?? row.state }
									: row,
							),
						}
					: prev,
			);
			setError(t("pr bulk partial failure", { failed: failedKeys.size, total: results.length }));
		}
		setBulkBusy(false);
		setSelected(new Set());
		refresh();
	};
	const runBulkEdit = async (patch: {
		addLabels?: string[];
		removeLabels?: string[];
		addReviewers?: string[];
	}): Promise<void> => {
		const target = selectedVisible.filter(item => item.state === "OPEN");
		if (bulkBusy || target.length === 0) return;
		setBulkBusy(true);
		const results = await Promise.all(
			target.map(item =>
				rpc
					.request<{ ok?: boolean; error?: string }>(
						"github.prEdit",
						ghParams(cwd, item.repoSlug ?? repoSlug, { number: item.number, ...patch }),
					)
					.catch(() => ({ error: "request failed" })),
			),
		);
		const failed = results.filter(r => r.error !== undefined).length;
		setBulkBusy(false);
		setBulkLabelOpen(false);
		setBulkReviewerOpen(false);
		setBulkAddLabels("");
		setBulkRemoveLabels("");
		setBulkAddReviewers("");
		refresh();
		if (failed > 0) setError(t("pr bulk partial failure", { failed, total: results.length }));
	};
	const bulkLabelPopover = bulkLabelMenu.renderMenu(
		<form
			className="gui-pr-bulk-form"
			onSubmit={e => {
				e.preventDefault();
				const addLabels = splitCsv(bulkAddLabels);
				const removeLabels = splitCsv(bulkRemoveLabels);
				if (addLabels.length + removeLabels.length === 0) return;
				void runBulkEdit({ addLabels, removeLabels });
			}}
		>
			<input
				className="gui-pr-add-input"
				value={bulkAddLabels}
				onChange={e => setBulkAddLabels(e.target.value)}
				placeholder={t("pr bulk add labels placeholder")}
				aria-label={t("pr bulk add labels placeholder")}
			/>
			<input
				className="gui-pr-add-input"
				value={bulkRemoveLabels}
				onChange={e => setBulkRemoveLabels(e.target.value)}
				placeholder={t("pr bulk remove labels placeholder")}
				aria-label={t("pr bulk remove labels placeholder")}
			/>
			<Button type="submit" variant="primary" size="xs" disabled={bulkBusy}>
				{t("pr bulk apply")}
			</Button>
		</form>,
	);
	const bulkReviewerPopover = bulkReviewerMenu.renderMenu(
		<form
			className="gui-pr-bulk-form"
			onSubmit={e => {
				e.preventDefault();
				const addReviewers = splitCsv(bulkAddReviewers);
				if (addReviewers.length === 0) return;
				void runBulkEdit({ addReviewers });
			}}
		>
			<input
				className="gui-pr-add-input"
				value={bulkAddReviewers}
				onChange={e => setBulkAddReviewers(e.target.value)}
				placeholder={t("pr bulk add reviewers placeholder")}
				aria-label={t("pr bulk add reviewers placeholder")}
			/>
			<Button type="submit" variant="primary" size="xs" disabled={bulkBusy}>
				{t("pr bulk apply")}
			</Button>
		</form>,
	);
	const bulkDock = (
		<div
			className={`gui-pr-bulk-wrap${selectedVisible.length > 0 ? " gui-pr-bulk-wrap--open" : ""}`}
			aria-hidden={selectedVisible.length === 0}
			inert={selectedVisible.length === 0}
		>
			<div className="gui-pr-bulk gui-liquid-glass gui-pane-thick" role="group" aria-label={t("pr bulk actions")}>
				<div className="gui-pr-bulk-head">
					<span className="gui-pr-bulk-count">
						<span>{t("pr bulk selected", { count: selectedVisible.length })}</span>
						{breakdownParts.length > 0 && (
							<span className="gui-pr-bulk-breakdown"> · {breakdownParts.join(" · ")}</span>
						)}
					</span>
					<div className="gui-pr-bulk-head-actions">
						{!allVisibleSelected && filteredPrs.length > 1 && (
							<Button variant="ghost" size="xs" onClick={selectAllVisible}>
								{t("pr bulk select all")}
							</Button>
						)}
						<Button variant="ghost" size="xs" onClick={() => setSelected(new Set())}>
							{t("pr bulk clear")}
						</Button>
					</div>
				</div>
				<div className="gui-pr-bulk-actions">
					{closeableSelected.length > 0 && (
						<>
							<Button
								ref={setBulkLabelAnchor}
								variant="ghost"
								size="xs"
								disabled={bulkBusy}
								aria-expanded={bulkLabelOpen}
								onClick={() => setBulkLabelOpen(v => !v)}
							>
								{t("pr bulk labels")}
							</Button>
							<Button
								ref={setBulkReviewerAnchor}
								variant="ghost"
								size="xs"
								disabled={bulkBusy}
								aria-expanded={bulkReviewerOpen}
								onClick={() => setBulkReviewerOpen(v => !v)}
							>
								{t("pr bulk reviewers")}
							</Button>
							<Button
								variant="danger"
								size="xs"
								disabled={bulkBusy}
								leadingIcon={<Icon name="close" className="h-3 w-3" />}
								onClick={() => setBulkConfirm("closed")}
							>
								{t("pr bulk close count", { count: closeableSelected.length })}
							</Button>
						</>
					)}
					{reopenableSelected.length > 0 && (
						<Button
							variant="secondary"
							size="xs"
							disabled={bulkBusy}
							leadingIcon={<Icon name="refresh" className="h-3 w-3" />}
							onClick={() => setBulkConfirm("open")}
						>
							{t("pr bulk reopen count", { count: reopenableSelected.length })}
						</Button>
					)}
					{closeableSelected.length === 0 && reopenableSelected.length === 0 && (
						<span className="gui-pr-bulk-hint">{t("pr bulk merged hint")}</span>
					)}
					<FeedbackActionButton
						idleLabel={t("pr bulk copy links short")}
						title={t("pr bulk copy links")}
						idleIcon={CopyIconData}
						variant="ghost"
						size="xs"
						onAction={async () => {
							await copyToClipboard(selectedVisible.map(item => item.url).join("\n"));
							return { ok: true };
						}}
					/>
					<FeedbackActionButton
						idleLabel={t("pr bulk copy md short")}
						title={t("pr bulk copy md")}
						idleIcon={CopyIconData}
						variant="ghost"
						size="xs"
						onAction={async () => {
							await copyToClipboard(formatPrsAsMarkdown(selectedVisible));
							return { ok: true };
						}}
					/>
				</div>
			</div>
			{bulkLabelPopover}
			{bulkReviewerPopover}
			<PrActionConfirmDialog
				open={bulkConfirm !== null}
				title={
					bulkConfirm === "closed"
						? t("pr confirm bulk close title", { count: closeableSelected.length })
						: t("pr confirm bulk reopen title", { count: reopenableSelected.length })
				}
				description={t("pr confirm bulk list desc", {
					items: (() => {
						const list = bulkConfirm === "closed" ? closeableSelected : reopenableSelected;
						const shown = list.slice(0, 6).map(item => `#${item.number}`);
						return list.length > 6 ? `${shown.join("、")} +${list.length - 6}` : shown.join("、");
					})(),
				})}
				confirmLabel={bulkConfirm === "closed" ? t("pr confirm close action") : t("pr confirm reopen action")}
				destructive={bulkConfirm === "closed"}
				busy={bulkBusy}
				onClose={() => setBulkConfirm(null)}
				onConfirm={() => {
					const action = bulkConfirm;
					setBulkConfirm(null);
					if (action === "closed") void runBulkState(closeableSelected, "closed");
					else if (action === "open") void runBulkState(reopenableSelected, "open");
				}}
			/>
		</div>
	);
	// Counts come from the SAME predicates the rows use, so a number and the
	// list behind it can never disagree.
	const scopeCount = (target: PrScope): number => allPrs.filter(p2 => inScope(p2, target, viewer)).length;
	const labelTallies = countLabels(allPrs);
	const scopeTree = (
		<div className="gui-pr-scope" role="group" aria-label={t("pr scope filter")}>
			<PrRepoPicker picker={picker} />
			<div className="gui-pr-saved-views">
				<div className="gui-pr-saved-views-head">
					<span className="gui-pr-scope-heading">{t("pr saved views")}</span>
					<button
						type="button"
						className="gui-pr-save-view-btn"
						title={t("pr save view")}
						aria-label={t("pr save view")}
						onClick={() => setSaveViewOpen(v => !v)}
					>
						<Icon name="add" className="h-3 w-3" />
					</button>
				</div>
				<Reveal open={saveViewOpen}>
					<form
						className="gui-pr-save-view-form"
						onSubmit={e => {
							e.preventDefault();
							saveCurrentView();
						}}
					>
						<input
							className="gui-pr-add-input gui-pr-save-view-input"
							value={saveViewName}
							onChange={e => setSaveViewName(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Escape") {
									e.stopPropagation();
									setSaveViewName("");
									setSaveViewOpen(false);
								}
							}}
							placeholder={t("pr save view placeholder")}
							aria-label={t("pr save view placeholder")}
						/>
						<Button
							type="submit"
							variant="primary"
							size="icon"
							className="gui-pr-save-view-icon-btn"
							disabled={!saveViewName.trim()}
							aria-label={t("pr save view action")}
							title={t("pr save view action")}
						>
							<Icon name="check" className="h-3.5 w-3.5" />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="gui-pr-save-view-icon-btn"
							aria-label={t("pr save view cancel")}
							title={t("pr save view cancel")}
							onClick={() => {
								setSaveViewName("");
								setSaveViewOpen(false);
							}}
						>
							<Icon name="close" className="h-3.5 w-3.5" />
						</Button>
					</form>
				</Reveal>
				{savedViews.map(view => (
					<div key={view.id} className="gui-pr-saved-view-row">
						<button
							type="button"
							className="gui-side-panel-row gui-pr-saved-view-btn"
							onClick={() => applySavedView(view)}
							title={`${view.name} (${view.scope}, ${view.sort})`}
						>
							<span className="gui-pr-scope-label">{view.name}</span>
						</button>
						<button
							type="button"
							className="gui-pr-saved-view-del"
							aria-label={`${t("pr delete view")} ${view.name}`}
							title={t("pr delete view")}
							onClick={() => deleteSavedView(view.id)}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					</div>
				))}
			</div>
			<div className="gui-pr-scope-heading">{t("pr sort")}</div>
			<ThumbGroup activeKey={sort} label={t("pr sort")}>
				{(
					[
						{ value: "updated", labelKey: "pr sort updated" },
						{ value: "created", labelKey: "pr sort created" },
						{ value: "number", labelKey: "pr sort number" },
					] as const
				).map(option => (
					<ScopeRow
						key={option.value}
						label={t(option.labelKey)}
						active={sort === option.value}
						onSelect={() => setSort(option.value)}
					/>
				))}
			</ThumbGroup>
			<div className="gui-pr-scope-heading">{t("pr scope state")}</div>
			<ThumbGroup activeKey={scope} label={t("pr scope state")}>
				{PR_SCOPE_ORDER.slice(0, 4).map(entry => (
					<ScopeRow
						key={entry.scope}
						label={t(entry.labelKey as TranslationKey)}
						count={scopeCount(entry.scope)}
						active={scope === entry.scope}
						onSelect={() => setScope(entry.scope)}
					/>
				))}
				<ScopeRow
					label={t("state all")}
					count={allPrs.length}
					active={scope === "all"}
					onSelect={() => setScope("all")}
				/>
			</ThumbGroup>
			<div className="gui-pr-scope-heading">{t("pr scope people")}</div>
			<ThumbGroup activeKey={scope} label={t("pr scope people")}>
				{PR_SCOPE_ORDER.slice(4).map(entry => (
					<ScopeRow
						key={entry.scope}
						label={t(entry.labelKey as TranslationKey)}
						count={scopeCount(entry.scope)}
						active={scope === entry.scope}
						onSelect={() => setScope(entry.scope)}
					/>
				))}
			</ThumbGroup>
			{labelTallies.length > 0 && (
				<>
					<div className="gui-pr-scope-heading">{t("pr labels")}</div>
					<div className="gui-pr-label-chips">
						{labelTallies.map(tally => (
							<button
								key={tally.name}
								type="button"
								className={`gui-pr-label-chip${labelFilter === tally.name ? " gui-pr-label-chip--active" : ""}`}
								aria-pressed={labelFilter === tally.name}
								title={tally.name}
								onClick={() => pickLabel(labelFilter === tally.name ? null : tally.name)}
								style={
									tally.color
										? {
												background: `#${tally.color}22`,
												color: `#${tally.color}`,
												borderColor: `#${tally.color}55`,
											}
										: undefined
								}
							>
								<span className="gui-pr-label-chip-count">{tally.count}</span>
								<span className="gui-pr-label-chip-name">{tally.name}</span>
							</button>
						))}
					</div>
				</>
			)}
		</div>
	);
	return (
		<div ref={paneRef} className="gui-pr-pane">
			<PrWorkspace
				narrow={narrow}
				scopeTree={scopeTree}
				notice={error ? <div className="gui-pr-load-state gui-pr-error">{error}</div> : undefined}
				itemLabel={activePr === null ? t("pr select detail") : `#${activePr}`}
				listOverlay={bulkDock}
				listWidth={listWidth}
				onListWidthChange={handleListWidthChange}
				list={
					data ? (
						<>
							<div className="gui-pr-search-row">
								<SearchField
									className="gui-pr-search"
									value={query}
									onChange={onQueryChange}
									placeholder={t("general.prSearchPlaceholder")}
								/>
							</div>
							{/* Aggregate failure trace: per-repo failures and the cap note sit
							    above the rows; the merged list itself stays usable. */}
							{aggregateRepos && (repoNotes.length > 0 || aggregateTruncated) && (
								<div className="gui-pr-aggregate-notes" role="status">
									{repoNotes.map(note => (
										<div key={note.slug} className="gui-pr-aggregate-note">
											{t("pr aggregate repo failed")} {note.slug}: {note.error}
										</div>
									))}
									{aggregateTruncated && (
										<div className="gui-pr-aggregate-note">
											{t("pr aggregate truncated", { count: AGGREGATE_ITEM_CAP })}
										</div>
									)}
								</div>
							)}
							{!pr && !repoSlug && !aggregateRepos && (
								<>
									<button
										type="button"
										className="gui-pr-create-toggle gui-edge-glow"
										aria-expanded={createOpen}
										onClick={toggleCreate}
									>
										<Icon name="git-pull-request" className="h-3.5 w-3.5 flex-shrink-0" />
										<span className="min-w-0 flex-1 truncate text-left">{t("pr new")}</span>
										<span className="gui-pr-create-hint">
											{t("no pr for branch")}
											{data.ahead > 0 && <> · {t("pr ahead count", { count: data.ahead })}</>}
										</span>
										<MorphIcon
											icon={createOpen ? ChevronDownIconData : ChevronRightIconData}
											size={14}
											spring="snappy"
											reducedMotion="user"
											className="h-3.5 w-3.5 flex-shrink-0"
										/>
									</button>
									<Reveal open={createOpen}>
										<PrCreateForm
											rpc={rpc}
											cwd={cwd}
											branch={data.branch}
											ahead={data.ahead}
											branches={data.branches.filter(b => b !== data.branch)}
											storageKey={repoKey(cwd, "pr-create-draft")}
											onCreated={url => {
												refresh();
												void openExternalUrl(url);
											}}
										/>
									</Reveal>
								</>
							)}
							{linkQuery && (
								<div className="m-1.5">
									<button
										type="button"
										className="gui-changes-row"
										onClick={() => void openExternalUrl(query.trim())}
									>
										<Icon name="external-link" className="h-3.5 w-3.5 flex-shrink-0" />
										<span className="min-w-0 flex-1 truncate text-left">{t("general.prOpenLink")}</span>
										<span className="flex-shrink-0 text-[10.5px] text-[var(--color-text-faint)]">
											{query.trim()}
										</span>
									</button>
								</div>
							)}
							{filteredPrs.length === 0 && (
								<div className="gui-pr-load-state">{t("general.noOpenPullRequests")}</div>
							)}
							<WindowedRows items={filteredPrs} rowH={78}>
								{pr => (
									<div
										key={keyOf(pr)}
										className={`gui-changes-row gui-pr-list-row${activeKey === keyOf(pr) ? " gui-changes-row--active" : ""}${selected.has(keyOf(pr)) ? " gui-pr-list-row--checked" : ""}`}
										onPointerMove={trackPrRowPointer}
									>
										<span
											className="gui-pr-row-check-host"
											onClick={event => {
												event.stopPropagation();
												toggleSelected(keyOf(pr), event.shiftKey);
											}}
										>
											<Checkbox
												checked={selected.has(keyOf(pr))}
												onChange={() => {
													// Handled by host wrapper so Shift+Click range selection works cleanly.
												}}
												ariaLabel={t("pr bulk select row", { number: pr.number })}
												className="gui-pr-row-check"
												stopPropagation={false}
											/>
										</span>
										<button
											type="button"
											className="gui-pr-list-copy gui-pr-list-copy-btn"
											onClick={() => pickPr(pr)}
										>
											<span className="gui-pr-row-head">
												{isItemUnread(seenMap, keyOf(pr), pr.updatedAt ?? pr.createdAt) && (
													<span
														className="gui-pr-unread-dot"
														aria-label={t("pr unread")}
														title={t("pr unread")}
													/>
												)}
												<span className={`gui-changes-badge gui-pr-badge--${prVisualState(pr)}`}>
													{pr.isDraft
														? "D"
														: pr.state === "MERGED"
															? "M"
															: pr.state === "CLOSED"
																? "X"
																: "O"}
												</span>
												<span className="gui-pr-row-number">#{pr.number}</span>
												<PrAvatar login={pr.author?.login} size="sm" />
												<span className="gui-pr-row-author">{pr.author?.login}</span>
												{pr.number === data.pr?.number && (
													<span className="gui-pr-current-branch">{t("pr current branch")}</span>
												)}
												{(() => {
													const badge = musepiPrBadgeState(pr);
													if (!badge) return null;
													const stateLabel =
														badge === "running"
															? t("general.prMusepiRunning")
															: badge === "passed"
																? t("general.prMusepiPassed")
																: t("general.prMusepiReview");
													return (
														<span
															className="inline-flex shrink-0 items-center gap-1 border border-[color-mix(in_oklab,var(--accent)_35%,transparent)] bg-[color-mix(in_oklab,var(--accent)_10%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]"
															style={{ borderRadius: "var(--radius-full, var(--radius-md))" }}
														>
															<span>{t("general.prMusepiBadge")}</span>
															<span className="opacity-75">· {stateLabel}</span>
														</span>
													);
												})()}
												<span className="gui-pr-row-time">
													{relTime(Date.parse(pr.updatedAt ?? pr.createdAt ?? ""))}
												</span>
											</span>
											<span className="gui-pr-list-title" title={pr.title}>
												{pr.title}
											</span>
											<span className="gui-pr-list-meta">
												{pr.repoSlug && (
													<span className="gui-pr-row-repo" title={pr.repoSlug}>
														{pr.repoSlug}
													</span>
												)}
												{(() => {
													const stackParent = stackMap.get(keyOf(pr));
													if (!stackParent) return null;
													return (
														<span
															className="gui-pr-stack-chip"
															title={stackParent.title}
															onClick={event => {
																event.stopPropagation();
																jumpToPrKey(stackParent.key);
															}}
														>
															{t("pr stack parent", { number: stackParent.number })}
														</span>
													);
												})()}
												<PrDiffStat pr={pr} showFiles />
												<PrRowChecks rollup={pr.statusCheckRollup} />
												{(pr.comments?.length ?? 0) > 0 && (
													<span className="flex flex-shrink-0 items-center gap-1">
														<Icon name="chat-1" className="h-3 w-3" />
														{pr.comments?.length ?? 0}
													</span>
												)}
												{(pr.labels ?? []).slice(0, 2).map(label => (
													<span
														key={label.name}
														className="gui-issue-label"
														style={
															label.color
																? {
																		background: `#${label.color}22`,
																		color: `#${label.color}`,
																		borderColor: `#${label.color}44`,
																	}
																: undefined
														}
													>
														{label.name}
													</span>
												))}
												<span
													className="gui-pr-list-branches"
													title={`${pr.headRefName} → ${pr.baseRefName}`}
												>
													{pr.headRefName} → {pr.baseRefName}
												</span>
											</span>
										</button>
									</div>
								)}
							</WindowedRows>
						</>
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
				detail={
					data ? (
						activeItem !== null ? (
							<PrDetail
								key={activeKey}
								rpc={rpc}
								cwd={cwd}
								repoSlug={activeItem.repoSlug ?? repoSlug}
								number={activeItem.number}
								onChanged={refresh}
							/>
						) : (
							<div className="gui-pr-detail-empty">{t("pr select detail")}</div>
						)
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
			/>
			<div className="gui-pr-footbar">
				<span className="gui-pr-footbar-left">
					<span>
						{filteredPrs.length} {t("pull requests")}
					</span>
					{unreadCount > 0 && (
						<button type="button" className="gui-pr-mark-read-btn" onClick={markAllRead}>
							{t("pr mark all read")} ({unreadCount})
						</button>
					)}
					<span className="gui-pr-kbd-hint">{t("pr keyboard hint")}</span>
				</span>
				<span className="gui-pr-footbar-right">
					<span>
						{t("pr updated at")} {loadedAt !== null ? new Date(loadedAt).toLocaleTimeString() : "—"}
					</span>
					<button
						type="button"
						className="gui-pr-footbar-refresh"
						disabled={loading}
						aria-label={t("settings.refresh")}
						title={t("settings.refresh")}
						onClick={refresh}
					>
						<Icon name="refresh" className={`h-3.5 w-3.5${loading ? " animate-spin" : ""}`} />
					</button>
				</span>
			</div>
		</div>
	);
}

/** Issue row from the daemon github.issues RPC (gh --json passthrough). */
interface GhIssue {
	number: number;
	title: string;
	state: string;
	author: { login: string };
	labels: { name: string; color: string }[];
	updatedAt: string;
	url: string;
	comments: unknown[];
	/** Aggregate-mode source repo (see GhPr.repoSlug). */
	repoSlug?: string;
}

/** Full issue detail from `github.issueView`. */
interface GhIssueDetail extends GhIssue {
	body: string;
	assignees: { login: string }[];
	comments: GhComment[];
	createdAt?: string;
	closedAt?: string | null;
	milestone?: { title: string } | null;
}

/** Issue detail preview: body, labels, assignees, comments, close/reopen. */
function IssueDetail({
	rpc,
	cwd,
	repoSlug,
	number,
	onChanged,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug?: string | null;
	number: number;
	onChanged(): void;
}): ReactNode {
	const [detail, setDetail] = useState<GhIssueDetail | null | undefined>(undefined);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmClose, setConfirmClose] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const requestSeq = useRef(0);
	const mounted = useRef(true);
	useEffect(() => {
		return () => {
			mounted.current = false;
			requestSeq.current++;
		};
	}, []);
	const load = useCallback((): void => {
		if (!mounted.current) return;
		const seq = ++requestSeq.current;
		setDetail(undefined);
		setError(null);
		void rpc
			.request<{ issue?: GhIssueDetail | null; error?: string }>(
				"github.issueView",
				ghParams(cwd, repoSlug, { number }),
			)
			.then(res => {
				if (seq !== requestSeq.current) return;
				if (res?.error) setError(res.error);
				else setDetail(res?.issue ?? null);
			})
			.catch(() => {
				if (seq === requestSeq.current) setError(t("general.requestFailed"));
			});
	}, [rpc, cwd, number]);
	useEffect(load, [load]);
	const toggleState = async (): Promise<void> => {
		if (busy || !detail) return;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>(
					"github.issueState",
					ghParams(cwd, repoSlug, { number, state: isOpenState(detail.state) ? "closed" : "open" }),
				)
				.catch(() => null);
			if (res?.ok) {
				onChanged();
				load();
			} else {
				setActionError(res?.error ?? t("general.requestFailed"));
			}
		} finally {
			setBusy(false);
		}
	};
	const postComment = async (body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.issueComment", ghParams(cwd, repoSlug, { number, body }))
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	if (error) return <div className="gui-pr-detail gui-pr-error">{error}</div>;
	if (detail === undefined)
		return (
			<div className="gui-pr-detail" aria-busy="true">
				{[0, 1, 2].map(i => (
					<div key={i} className="gui-skeleton-row" />
				))}
			</div>
		);
	if (detail === null) return null;
	const open = isOpenState(detail.state);
	const createdMs = detail.createdAt ? Date.parse(detail.createdAt) : Number.NaN;
	return (
		<div className="gui-pr-detail">
			<div className="gui-pr-detail-head">
				<div className="gui-pr-detail-title">
					<span className="gui-pr-detail-number">#{detail.number}</span> {detail.title}
				</div>
				<div className="gui-pr-detail-byline">
					<span className={`gui-changes-badge ${open ? "gui-pr-badge--open" : "gui-pr-badge--closed"}`}>
						{open ? t("state open") : t("state closed")}
					</span>
					<PrAvatar login={detail.author?.login} size="sm" />
					<strong>{detail.author?.login}</strong>
					{Number.isFinite(createdMs) && <span>{relTime(createdMs)}</span>}
				</div>
				<div className="gui-pr-detail-actions">
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						disabled={busy}
						onClick={() => {
							if (open) {
								setConfirmClose(true);
								return;
							}
							void toggleState();
						}}
					>
						<span>{open ? t("pr close") : t("pr reopen")}</span>
					</button>
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						onClick={() => void openExternalUrl(detail.url)}
					>
						<Icon name="external-link" className="h-3.5 w-3.5" />
						<span>{t("open in browser")}</span>
					</button>
					<FeedbackActionButton
						idleLabel={t("copy link")}
						idleIcon={CopyIconData}
						variant="secondary"
						size="sm"
						onAction={async () => {
							await copyToClipboard(detail.url);
							return { ok: true };
						}}
					/>
				</div>
				{actionError && <div className="gui-pr-error">{actionError}</div>}
			</div>
			<PrActionConfirmDialog
				open={confirmClose}
				title={t("pr confirm issue close title", { number: detail.number })}
				description={t("pr confirm issue close desc", { title: detail.title })}
				confirmLabel={t("pr confirm close action")}
				destructive
				busy={busy}
				onClose={() => setConfirmClose(false)}
				onConfirm={() => {
					setConfirmClose(false);
					void toggleState();
				}}
			/>
			<div className="gui-pr-detail-grid">
				<div className="gui-pr-detail-main">
					<AiSummaryCard
						rpc={rpc}
						cwd={cwd}
						repoSlug={repoSlug}
						kind="issue"
						number={detail.number}
						stamp={detail.updatedAt ?? detail.createdAt ?? ""}
					/>
					<section className="gui-pr-body-card gui-edge-glow">
						<div className="gui-pr-body-head">
							<PrAvatar login={detail.author?.login} />
							<strong>{detail.author?.login}</strong>
							{Number.isFinite(createdMs) && <span>{relTime(createdMs)}</span>}
						</div>
						<div className="gui-pr-detail-body">
							<Markdown text={stripHtmlComments(detail.body?.trim() || t("pr no description"))} allowHtml />
						</div>
					</section>
					<CommentList comments={detail.comments} />
					<MusepiDispatchBar rpc={rpc} cwd={cwd} repoSlug={repoSlug} onDispatch={postComment} />
					<CommentComposer
						busy={busy}
						onSubmit={postComment}
						storageKey={repoKey(cwd, `issue-comment-${number}`)}
					/>
				</div>
				<aside className="gui-pr-meta-rail">
					<MetaSection title={t("pr assignees")}>
						{detail.assignees.length > 0 ? (
							<span className="gui-pr-rail-value">{detail.assignees.map(a => a.login).join(", ")}</span>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
					</MetaSection>
					<MetaSection title={t("pr labels")}>
						{detail.labels.length > 0 ? (
							<div className="flex flex-wrap gap-1">
								{detail.labels.map(label => (
									<span
										key={label.name}
										className="gui-issue-label"
										style={{
											background: `#${label.color}22`,
											color: `#${label.color}`,
											borderColor: `#${label.color}44`,
										}}
									>
										{label.name}
									</span>
								))}
							</div>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
					</MetaSection>
					<MetaSection title={t("pr milestone")}>
						{detail.milestone?.title ? (
							<span className="gui-pr-rail-value">{detail.milestone.title}</span>
						) : (
							<span className="gui-pr-rail-none">{t("pr meta none")}</span>
						)}
					</MetaSection>
					<MetaSection title={t("pr meta dates")}>
						<div className="gui-pr-rail-dates">
							{detail.createdAt && (
								<span>
									<span className="gui-pr-rail-none">{t("created at")}</span>
									<span title={new Date(detail.createdAt).toLocaleString()}>
										{new Date(detail.createdAt).toLocaleDateString()}
									</span>
								</span>
							)}
							{detail.updatedAt && (
								<span>
									<span className="gui-pr-rail-none">{t("pr updated at")}</span>
									<span title={new Date(detail.updatedAt).toLocaleString()}>
										{new Date(detail.updatedAt).toLocaleDateString()}
									</span>
								</span>
							)}
							{detail.closedAt && (
								<span>
									<span className="gui-pr-rail-none">{t("pr closed at")}</span>
									<span title={new Date(detail.closedAt).toLocaleString()}>
										{new Date(detail.closedAt).toLocaleDateString()}
									</span>
								</span>
							)}
						</div>
					</MetaSection>
				</aside>
			</div>
		</div>
	);
}

/** Issues subtab: state filter + the repo's issue list (gh CLI via the
 *  daemon, same credentials as the PR tab). */
function IssuesPane({
	rpc,
	cwd,
	repoSlug,
	aggregateRepos,
	picker,
	query,
	onQueryChange,
}: {
	rpc: RpcClient;
	cwd: string;
	repoSlug?: string | null;
	aggregateRepos?: string[] | null;
	picker?: RepoPickerModel | null;
	query: string;
	onQueryChange(next: string): void;
}): ReactNode {
	// Filters and selection persist per repo, same contract as the PR pane.
	const [state, setState] = useState<"open" | "closed" | "all" | "musepi">(() => {
		const saved = readStorage(repoKey(cwd, "issue-state"));
		return saved === "closed" || saved === "all" || saved === "musepi" ? saved : "open";
	});
	const pickState = (next: "open" | "closed" | "all" | "musepi"): void => {
		setState(next);
		writeStorage(repoKey(cwd, "issue-state"), next);
	};
	const [labelFilter, setLabelFilter] = useState(() => readStorage(repoKey(cwd, "issue-label")) ?? "");
	const pickLabelFilter = (next: string): void => {
		setLabelFilter(next);
		writeStorage(repoKey(cwd, "issue-label"), next);
	};
	const [authorFilter, setAuthorFilter] = useState(() => readStorage(repoKey(cwd, "issue-author")) ?? "");
	const pickAuthorFilter = (next: string): void => {
		setAuthorFilter(next);
		writeStorage(repoKey(cwd, "issue-author"), next);
	};
	const issueCacheKey = aggregateRepos
		? `agg:${aggregateRepos.slice(0, AGGREGATE_REPO_CAP).join(",")}:${labelFilter}:${authorFilter}`
		: `repo:${repoSlug ?? cwd}:${labelFilter}:${authorFilter}`;
	const initialIssueCache = readSwrCache(ISSUE_LIST_CACHE, issueCacheKey);
	const [issues, setIssues] = useState<GhIssue[] | null>(() => initialIssueCache?.issues ?? null);
	const [error, setError] = useState<string | null>(null);
	const [repoNotes, setRepoNotes] = useState<{ slug: string; error: string }[]>(
		() => initialIssueCache?.repoNotes ?? [],
	);
	const [aggregateTruncated, setAggregateTruncated] = useState(() => initialIssueCache?.aggregateTruncated ?? false);
	const [loading, setLoading] = useState(false);
	const [loadedAt, setLoadedAt] = useState<number | null>(() => initialIssueCache?.at ?? null);
	const [selectedKey, setSelectedKey] = useState<string | null>(null);
	const listRequestSeq = useRef(0);
	const { narrow, paneRef } = useNarrowPrPane();
	const load = useCallback((): void => {
		const seq = ++listRequestSeq.current;
		setLoading(true);
		const filterParams = {
			state: "all",
			label: labelFilter.trim() || undefined,
			author: authorFilter.trim() || undefined,
		};
		if (aggregateRepos) {
			// All-repositories: fan out per repo (capped), merge newest-first,
			// per-repo failures become list-area notes (same contract as PRs).
			const slugs = aggregateRepos.slice(0, AGGREGATE_REPO_CAP);
			void mapAggregate(slugs, async slug => {
				try {
					const res = await rpc.request<{ issues?: GhIssue[]; error?: string }>("github.issues", {
						repo: slug,
						...filterParams,
					});
					return { slug, res };
				} catch {
					return { slug, res: null };
				}
			}).then(results => {
				if (seq !== listRequestSeq.current) return;
				const notes: { slug: string; error: string }[] = [];
				const merged: GhIssue[] = [];
				for (const { slug, res } of results) {
					if (res === null || res.error) {
						notes.push({ slug, error: res?.error ?? t("general.requestFailed") });
						continue;
					}
					for (const item of res.issues ?? []) merged.push({ ...item, repoSlug: slug });
				}
				merged.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
				const nextIssues = merged.slice(0, AGGREGATE_ITEM_CAP);
				const nextAt = Date.now();
				setRepoNotes(notes);
				setAggregateTruncated(merged.length > AGGREGATE_ITEM_CAP);
				setError(null);
				setIssues(nextIssues);
				setLoadedAt(nextAt);
				setLoading(false);
				writeSwrCache(ISSUE_LIST_CACHE, issueCacheKey, {
					at: nextAt,
					issues: nextIssues,
					repoNotes: notes,
					aggregateTruncated: merged.length > AGGREGATE_ITEM_CAP,
				});
			});
			return;
		}
		void rpc
			// One `all` fetch (label/author still server-side); the rail's
			// state rows narrow it client-side so their counts stay honest.
			.request<{ issues?: GhIssue[]; error?: string }>("github.issues", ghParams(cwd, repoSlug, filterParams))
			.then(res => {
				if (seq !== listRequestSeq.current) return;
				const nextIssues = res?.issues ?? [];
				const nextAt = Date.now();
				setRepoNotes([]);
				setAggregateTruncated(false);
				setIssues(nextIssues);
				setError(res?.error ?? null);
				setLoadedAt(nextAt);
				setLoading(false);
				if (!res?.error) {
					writeSwrCache(ISSUE_LIST_CACHE, issueCacheKey, {
						at: nextAt,
						issues: nextIssues,
						repoNotes: [],
						aggregateTruncated: false,
					});
				}
			})
			.catch(err => {
				if (seq === listRequestSeq.current) {
					setError(err instanceof Error ? err.message : String(err));
					setLoading(false);
				}
			});
	}, [rpc, cwd, repoSlug, aggregateRepos, labelFilter, authorFilter, issueCacheKey]);
	const refresh = useFocusRefreshedLoad(load);
	const allIssues = issues ?? [];
	const filteredIssues = allIssues
		.filter(i => matchesQuery(query, i.number, i.title))
		.filter(i =>
			state === "all" ? true : state === "musepi" ? isMusepiIssue(i) : isOpenState(i.state) === (state === "open"),
		);
	const issueStateCount = (target: "open" | "closed" | "all" | "musepi"): number =>
		target === "all"
			? allIssues.length
			: target === "musepi"
				? allIssues.filter(isMusepiIssue).length
				: allIssues.filter(i => isOpenState(i.state) === (target === "open")).length;
	// Derived selection, same precedence as the PR pane (pick, saved, first);
	// keyed `<repo>#<number>` because numbers collide across repos.
	const keyOf = (item: GhIssue): string => `${item.repoSlug ?? repoSlug ?? cwd}#${item.number}`;
	const savedRaw = readStorage(repoKey(cwd, "issue-selected")) ?? "";
	const savedKey = savedRaw.includes("#") ? savedRaw : savedRaw ? `${cwd}#${savedRaw}` : null;
	const activeItem =
		(selectedKey !== null ? filteredIssues.find(i => keyOf(i) === selectedKey) : undefined) ??
		(savedKey !== null ? filteredIssues.find(i => keyOf(i) === savedKey) : undefined) ??
		filteredIssues[0] ??
		null;
	const activeKey = activeItem ? keyOf(activeItem) : null;
	const activeIssue = activeItem?.number ?? null;
	const pickIssue = (item: GhIssue): void => {
		const key = keyOf(item);
		setSelectedKey(key);
		writeStorage(repoKey(cwd, "issue-selected"), key);
	};
	const linkQuery = isLinkQuery(query);
	// Same rail idiom as the PR pane: repo picker, then the state rows,
	// then the server-side label/author filters as rail inputs.
	const rail = (
		<div className="gui-pr-scope" role="group" aria-label={t("pr scope filter")}>
			<PrRepoPicker picker={picker} />
			<div className="gui-pr-scope-heading">{t("pr scope state")}</div>
			<ThumbGroup activeKey={state} label={t("pr scope state")}>
				{(
					[
						{ value: "open", labelKey: "state open" },
						{ value: "closed", labelKey: "state closed" },
						{ value: "all", labelKey: "state all" },
						{ value: "musepi", labelKey: "general.prScopeMusepi" },
					] as const
				).map(option => (
					<ScopeRow
						key={option.value}
						label={t(option.labelKey)}
						count={issueStateCount(option.value)}
						active={state === option.value}
						onSelect={() => pickState(option.value)}
					/>
				))}
			</ThumbGroup>
			<div className="gui-pr-scope-heading">{t("pr filter")}</div>
			<div className="gui-pr-rail-inputs">
				<input
					className="gui-pr-rail-input"
					value={labelFilter}
					onChange={e => pickLabelFilter(e.target.value)}
					placeholder={t("filter by label")}
					aria-label={t("filter by label")}
				/>
				<input
					className="gui-pr-rail-input"
					value={authorFilter}
					onChange={e => pickAuthorFilter(e.target.value)}
					placeholder={t("filter by author")}
					aria-label={t("filter by author")}
				/>
			</div>
		</div>
	);
	return (
		<div ref={paneRef} className="gui-pr-pane">
			<PrWorkspace
				narrow={narrow}
				scopeTree={rail}
				notice={error ? <div className="gui-pr-load-state gui-pr-error">{error}</div> : undefined}
				itemLabel={activeIssue === null ? t("pr select detail") : `#${activeIssue}`}
				list={
					issues ? (
						<>
							<div className="gui-pr-search-row">
								<SearchField
									className="gui-pr-search"
									value={query}
									onChange={onQueryChange}
									placeholder={t("general.prSearchPlaceholder")}
								/>
							</div>
							{aggregateRepos && (repoNotes.length > 0 || aggregateTruncated) && (
								<div className="gui-pr-aggregate-notes" role="status">
									{repoNotes.map(note => (
										<div key={note.slug} className="gui-pr-aggregate-note">
											{t("pr aggregate repo failed")} {note.slug}: {note.error}
										</div>
									))}
									{aggregateTruncated && (
										<div className="gui-pr-aggregate-note">
											{t("pr aggregate truncated", { count: AGGREGATE_ITEM_CAP })}
										</div>
									)}
								</div>
							)}
							{linkQuery && (
								<button
									type="button"
									className="gui-changes-row"
									onClick={() => void openExternalUrl(query.trim())}
								>
									<Icon name="external-link" className="h-3.5 w-3.5 flex-shrink-0" />
									<span className="min-w-0 flex-1 truncate text-left">{t("general.prOpenLink")}</span>
								</button>
							)}
							<WindowedRows items={filteredIssues} rowH={72}>
								{issue => (
									<button
										key={keyOf(issue)}
										type="button"
										className={`gui-changes-row gui-pr-list-row${activeKey === keyOf(issue) ? " gui-changes-row--active" : ""}`}
										onClick={() => pickIssue(issue)}
										onPointerMove={trackPrRowPointer}
									>
										<span className="gui-pr-list-copy">
											<span className="gui-pr-row-head">
												<span
													className={`gui-changes-badge ${isOpenState(issue.state) ? "gui-pr-badge--open" : "gui-pr-badge--closed"}`}
												>
													{isOpenState(issue.state) ? "O" : "C"}
												</span>
												<span className="gui-pr-row-number">#{issue.number}</span>
												<PrAvatar login={issue.author?.login} size="sm" />
												<span className="gui-pr-row-author">{issue.author?.login}</span>
												<span className="gui-pr-row-time">{relTime(Date.parse(issue.updatedAt))}</span>
											</span>
											<span className="gui-pr-list-title" title={issue.title}>
												{issue.title}
											</span>
											<span className="gui-pr-list-meta">
												{issue.repoSlug && (
													<span className="gui-pr-row-repo" title={issue.repoSlug}>
														{issue.repoSlug}
													</span>
												)}
												{issue.labels.slice(0, 3).map(label => (
													<span
														key={label.name}
														className="gui-issue-label"
														style={
															label.color
																? {
																		background: `#${label.color}22`,
																		color: `#${label.color}`,
																		borderColor: `#${label.color}44`,
																	}
																: undefined
														}
													>
														{label.name}
													</span>
												))}
												{issue.comments.length > 0 && (
													<span>
														<Icon name="chat-1" className="h-3 w-3" />
														{issue.comments.length}
													</span>
												)}
											</span>
										</span>
									</button>
								)}
							</WindowedRows>
							{filteredIssues.length === 0 && <div className="gui-pr-load-state">{t("no open issues")}</div>}
						</>
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
				detail={
					issues ? (
						activeItem !== null ? (
							<IssueDetail
								key={activeKey}
								rpc={rpc}
								cwd={cwd}
								repoSlug={activeItem.repoSlug ?? repoSlug}
								number={activeItem.number}
								onChanged={refresh}
							/>
						) : (
							<div className="gui-pr-detail-empty">{t("pr select detail")}</div>
						)
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
			/>
			<div className="gui-pr-footbar">
				<span>
					{filteredIssues.length} {t("issues")}
				</span>
				<span className="gui-pr-footbar-right">
					<span>
						{t("pr updated at")} {loadedAt !== null ? new Date(loadedAt).toLocaleTimeString() : "—"}
					</span>
					<button
						type="button"
						className="gui-pr-footbar-refresh"
						disabled={loading}
						aria-label={t("settings.refresh")}
						title={t("settings.refresh")}
						onClick={refresh}
					>
						<Icon name="refresh" className={`h-3.5 w-3.5${loading ? " animate-spin" : ""}`} />
					</button>
				</span>
			</div>
		</div>
	);
}

/** 搜索过滤：普通文本按标题子串过滤；`#123` 精确匹配编号；http(s) 链接不
 * 过滤列表，由面板渲染一行「打开链接」。 */
export function isOpenState(state: string): boolean {
	return state.toUpperCase() === "OPEN";
}

export function matchesQuery(query: string, number: number, title: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	const num = /^#(\d+)$/.exec(query.trim());
	if (num) return number === Number(num[1]);
	return title.toLowerCase().includes(q);
}

export function isLinkQuery(query: string): boolean {
	return /^https?:\/\/\S+$/i.test(query.trim());
}

/** PR surface tabs: pull requests / issues (choice persisted locally). */
export type PrCenterTab = "prs" | "issues";
const PR_CENTER_TAB_KEY = "musepi-gui-prcenter-tab";

/** PR/issue center body — hosted full-page by the main-view board page. */
export function PrCenter({
	rpc,
	cwd,
	repoSlug,
	aggregateRepos,
	picker,
	tab: controlledTab,
	onTabChange,
	hideToolbar = false,
}: {
	rpc: RpcClient;
	cwd: string;
	/** Single-repo remote mode (slug targets a repo with no local cwd). */
	repoSlug?: string | null;
	/** All-repositories aggregate mode (fan-out slug list). */
	aggregateRepos?: string[] | null;
	/** Repo picker model; omitted in tests/embeds. */
	picker?: RepoPickerModel | null;
	/** Optional controlled tab when the hosting page renders the switcher in its header row. */
	tab?: PrCenterTab;
	onTabChange?(next: PrCenterTab): void;
	/** Omit the redundant subtab bar when the hosting header renders the switcher. */
	hideToolbar?: boolean;
}): ReactNode {
	const [innerTab, setInnerTab] = useState<PrCenterTab>(() => {
		try {
			return localStorage.getItem(PR_CENTER_TAB_KEY) === "issues" ? "issues" : "prs";
		} catch {
			return "prs";
		}
	});
	const tab = controlledTab ?? innerTab;
	// 搜索词在两个子页间共享：切换 tab 不换词，列表各自解释（编号/标题/链接）。
	// Persisted with the tab choice — leaving and returning to the board
	// restores the scan the reader was in the middle of.
	const [query, setQueryState] = useState(() => readStorage("musepi-gui-prcenter-query") ?? "");
	const setQuery = (next: string): void => {
		setQueryState(next);
		writeStorage("musepi-gui-prcenter-query", next);
	};
	const pick = (next: PrCenterTab): void => {
		if (onTabChange) onTabChange(next);
		else setInnerTab(next);
		try {
			localStorage.setItem(PR_CENTER_TAB_KEY, next);
		} catch {
			// convenience only
		}
	};
	return (
		<div className="flex h-full min-h-0 flex-col">
			{!hideToolbar && (
				<div className="gui-pr-toolbar">
					<div className="gui-pane-subtabs" role="tablist" aria-label={t("settings.pullRequests")}>
						<button
							type="button"
							role="tab"
							aria-selected={tab === "prs"}
							className={`gui-pane-subtab${tab === "prs" ? " gui-pane-subtab--active" : ""}`}
							onClick={() => pick("prs")}
						>
							{t("pull requests")}
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={tab === "issues"}
							className={`gui-pane-subtab${tab === "issues" ? " gui-pane-subtab--active" : ""}`}
							onClick={() => pick("issues")}
						>
							{t("issues")}
						</button>
					</div>
				</div>
			)}
			<div className="flex min-h-0 flex-1 flex-col">
				{tab === "prs" ? (
					<PrPane
						rpc={rpc}
						cwd={cwd}
						repoSlug={repoSlug}
						aggregateRepos={aggregateRepos}
						picker={picker}
						query={query}
						onQueryChange={setQuery}
					/>
				) : (
					<IssuesPane
						rpc={rpc}
						cwd={cwd}
						repoSlug={repoSlug}
						aggregateRepos={aggregateRepos}
						picker={picker}
						query={query}
						onQueryChange={setQuery}
					/>
				)}
			</div>
		</div>
	);
}

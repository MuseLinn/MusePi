import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { ChevronDown, ListFilter, Monitor, Plus, Search, Settings, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { botFace } from "../../lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "../../lib/bot-photo";
import { tintFromText } from "../../lib/bot-tints";
import type { SessionClient } from "../../lib/client";
import { formatWhen } from "../../lib/format";
import type { RpcClient } from "../../lib/rpc";
import { MuseBrandMark } from "./MuseBrandMark";
import { PullToRefresh } from "./PullToRefresh";
import { Segmented } from "./Segmented";
import { type LaneIdentity, type MobileLaneFilter, orphanIdentities } from "./SessionsSheet";
import { laneOf } from "./session-lane";
import "../../styles/mobile-split.css";

const KNOWN_AVATAR_PRESETS = AVATAR_PRESETS.map(preset => preset.id);

/** Minimum viewport width (CSS px) for the wide-mobile / tablet / unfolded
 *  foldable master-detail split layout. */
export const MOBILE_SPLIT_MIN_WIDTH_PX = 720;

export type SplitSessionFilter = "all" | "working" | "idle";

/**
 * True when the mobile shell should render the master-detail split layout:
 * mobile surface, not a desktop window, at least 720px wide, and not
 * overridden by HarmonyOS's native side rail.
 */
export function isMobileSplitActive(mobile: boolean, desktop: boolean): boolean {
	if (!mobile || desktop) return false;
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (document.documentElement.dataset.harmonyChrome === "rail") return false;
	return window.innerWidth >= MOBILE_SPLIT_MIN_WIDTH_PX;
}

/** Reactive wrapper around `isMobileSplitActive` across resizes, rotations, and
 *  HarmonyOS chrome attribute updates. */
export function useMobileSplitMode(mobile: boolean, desktop: boolean): boolean {
	const [split, setSplit] = useState(() => isMobileSplitActive(mobile, desktop));
	useEffect(() => {
		const sync = (): void => setSplit(isMobileSplitActive(mobile, desktop));
		sync();
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const mq = window.matchMedia?.(`(min-width: ${MOBILE_SPLIT_MIN_WIDTH_PX}px)`);
		mq?.addEventListener("change", sync);
		window.addEventListener("resize", sync);
		window.addEventListener("orientationchange", sync);
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-harmony-chrome"],
		});
		return () => {
			mq?.removeEventListener("change", sync);
			window.removeEventListener("resize", sync);
			window.removeEventListener("orientationchange", sync);
			observer.disconnect();
		};
	}, [mobile, desktop]);
	return split;
}

/** Last non-empty path segment for compact `host · project` subtitles. */
export function projectBasename(cwd: string | null | undefined): string {
	if (!cwd) return "";
	const trimmed = cwd.replace(/[\\/]+$/, "");
	if (!trimmed) return "";
	const parts = trimmed.split(/[\\/]/);
	return parts[parts.length - 1] ?? "";
}

export interface MobileSplitSidebarProps {
	open: boolean;
	sessions: readonly WorkspaceSessionInfo[];
	focusedSessionId: string | null;
	/** Label displayed inside the top host selector pill (e.g. "All devices" or active host). */
	hostPillLabel: string;
	/** Host name shown in each session row's `host · project` subtitle. */
	hostRowName: string;
	/** Optional live client for fetching uploaded bot photos (`bot.avatarRead`). */
	client?: SessionClient;
	/** Bot & room identities (drives rich avatars on bot sessions and 1-tap unstarted bot rows). */
	laneIdentities?: readonly LaneIdentity[];
	onOpenDevices(): void;
	onOpenSettings(): void;
	onSelectSession(id: string): void;
	onNewSession(): void;
	onOpenBot?(botId: string): void;
	onOpenGroup?(groupId: string): void;
	onRefresh(): void | Promise<void>;
}

/**
 * Collapsible master sidebar for wide mobile / unfolded foldable / tablet
 * split-pane view. Composes the official MusePi mascot orb badge (zero background
 * rAF), host switcher pill, All | Workbench | Bot lane switcher, AgentAvatar rows
 * wrapped in PullToRefresh, and sticky bottom "+ Ask anything, or start a run" +
 * quick search controls.
 */
export function MobileSplitSidebar({
	open,
	sessions,
	focusedSessionId,
	hostPillLabel,
	hostRowName,
	client,
	laneIdentities,
	onOpenDevices,
	onOpenSettings,
	onSelectSession,
	onNewSession,
	onOpenBot,
	onOpenGroup,
	onRefresh,
}: MobileSplitSidebarProps): ReactNode {
	const [filterOpen, setFilterOpen] = useState(false);
	const [filter, setFilter] = useState<SplitSessionFilter>("all");
	const [laneFilter, setLaneFilter] = useState<MobileLaneFilter>("all");
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const searchInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	const rpc = useMemo<RpcClient | null>(
		() =>
			client
				? ({
						request: (method: string, params?: unknown) =>
							client.rpc(method, params as Record<string, unknown> | undefined),
					} as unknown as RpcClient)
				: null,
		[client],
	);

	const identityMap = useMemo(() => {
		const map = new Map<string, LaneIdentity>();
		for (const identity of laneIdentities ?? []) {
			map.set(`${identity.kind}:${identity.id}`, identity);
		}
		return map;
	}, [laneIdentities]);

	const photoBotIds = useMemo(
		() =>
			(laneIdentities ?? [])
				.filter(identity => identity.kind === "bot" && isPhotoAvatar(identity.avatar))
				.map(identity => identity.id),
		[laneIdentities],
	);
	const botPhotos = useBotPhotos(open ? rpc : null, photoBotIds);

	const { workingSessions, idleSessions, botSessions, groupSessions, botOrphans, groupOrphans, totalVisible } =
		useMemo(() => {
			const q = query.trim().toLowerCase();
			const matchesLane = (session: WorkspaceSessionInfo): boolean => {
				const lane = laneOf(session);
				if (laneFilter === "workbench") return lane === "project";
				if (laneFilter === "bot") return lane === "bot" || lane === "group";
				return true;
			};
			const sorted = [...sessions]
				.filter(session => {
					if (!matchesLane(session)) return false;
					if (filter === "working" && session.working !== true) return false;
					if (filter === "idle" && session.working === true) return false;
					if (!q) return true;
					const title = (session.title ?? "").toLowerCase();
					const ownerName = (session.ownerName ?? "").toLowerCase();
					const cwd = (session.cwd ?? "").toLowerCase();
					const project = projectBasename(session.cwd).toLowerCase();
					return (
						title.includes(q) ||
						ownerName.includes(q) ||
						cwd.includes(q) ||
						project.includes(q) ||
						hostRowName.toLowerCase().includes(q)
					);
				})
				.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

			const working: WorkspaceSessionInfo[] = [];
			const idle: WorkspaceSessionInfo[] = [];
			const bots: WorkspaceSessionInfo[] = [];
			const groups: WorkspaceSessionInfo[] = [];
			for (const session of sorted) {
				const lane = laneOf(session);
				if (session.working === true) {
					working.push(session);
				} else if (lane === "bot") {
					bots.push(session);
				} else if (lane === "group") {
					groups.push(session);
				} else {
					idle.push(session);
				}
			}

			const includeOrphans = laneFilter !== "workbench" && filter !== "working";
			const orphans = includeOrphans
				? orphanIdentities(laneIdentities, sessions).filter(
						identity => !q || identity.name.toLowerCase().includes(q),
					)
				: [];
			const unstartedBots = orphans.filter(identity => identity.kind === "bot");
			const unstartedGroups = orphans.filter(identity => identity.kind === "group");

			return {
				workingSessions: working,
				idleSessions: idle,
				botSessions: bots,
				groupSessions: groups,
				botOrphans: unstartedBots,
				groupOrphans: unstartedGroups,
				totalVisible:
					working.length +
					idle.length +
					bots.length +
					groups.length +
					unstartedBots.length +
					unstartedGroups.length,
			};
		}, [sessions, laneIdentities, laneFilter, filter, query, hostRowName]);

	const toggleSearch = (): void => {
		setSearchOpen(prev => {
			if (prev) setQuery("");
			return !prev;
		});
	};

	const renderRow = (session: WorkspaceSessionInfo): ReactNode => {
		const active = session.id === focusedSessionId;
		const rowLane = laneOf(session);
		const isBotOrGroup = rowLane === "bot" || rowLane === "group";
		const ownerKey = session.owner ? `${session.owner.kind}:${session.owner.id}` : null;
		const identity = ownerKey ? identityMap.get(ownerKey) : undefined;
		const photoSrc = session.owner?.kind === "bot" ? botPhotos[session.owner.id] : undefined;
		const avatarState = session.working ? "working" : session.paused ? "waiting" : "listening";
		const face = isBotOrGroup
			? botFace(
					{
						id: identity?.id ?? session.owner?.id ?? session.id,
						avatar: identity?.avatar,
						mascotFaceColor: identity?.mascotFaceColor,
						material: identity?.material,
					},
					KNOWN_AVATAR_PRESETS,
				)
			: null;
		const tint = isBotOrGroup
			? identity?.color || tintFromText(identity?.name ?? session.ownerName ?? session.id)
			: undefined;
		const displayTitle =
			isBotOrGroup && (identity?.name || session.ownerName)
				? (identity?.name ?? session.ownerName ?? t("transcript.untitledSession"))
				: session.title?.trim() || t("transcript.untitledSession");
		const project = projectBasename(session.cwd);
		const subtitle = isBotOrGroup
			? session.title?.trim() || hostRowName
			: project
				? `${hostRowName} · ${project}`
				: hostRowName;
		return (
			<button
				key={session.id}
				type="button"
				className={active ? "ms-session-row ms-session-row--active" : "ms-session-row"}
				data-split-session-id={session.id}
				data-split-lane={rowLane}
				aria-current={active ? "true" : undefined}
				onClick={() => onSelectSession(session.id)}
			>
				<span className="ms-session-avatar" aria-hidden="true">
					{face ? (
						<AgentAvatar
							state={avatarState}
							size={28}
							preset={face.preset}
							seed={face.seed}
							style={face.style}
							tint={tint}
							ink={face.faceColor}
							material={face.material}
							photoSrc={photoSrc}
						/>
					) : (
						<AgentAvatar state={avatarState} size={28} seed={session.id} />
					)}
					{session.working === true && <span className="ms-session-working-dot" />}
				</span>
				<span className="ms-session-copy">
					<span className="ms-session-row-head">
						<span className="ms-session-title">{displayTitle}</span>
						<span className="ms-session-time">{formatWhen(session.updatedAt)}</span>
					</span>
					<span className="ms-session-row-sub">
						{!isBotOrGroup && <Monitor size={12} className="ms-session-sub-icon" aria-hidden="true" />}
						<span className="ms-session-sub-text">{subtitle}</span>
					</span>
				</span>
			</button>
		);
	};

	const renderOrphanRow = (identity: LaneIdentity): ReactNode => {
		const face = botFace(identity, KNOWN_AVATAR_PRESETS);
		const tint = identity.color || tintFromText(identity.name);
		const photoSrc = identity.kind === "bot" ? botPhotos[identity.id] : undefined;
		return (
			<button
				key={`${identity.kind}:${identity.id}`}
				type="button"
				className="ms-session-row ms-session-row--orphan"
				data-split-orphan-id={`${identity.kind}:${identity.id}`}
				onClick={() => {
					if (identity.kind === "bot") onOpenBot?.(identity.id);
					else onOpenGroup?.(identity.id);
				}}
			>
				<span className="ms-session-avatar" aria-hidden="true">
					<AgentAvatar
						state="listening"
						size={28}
						preset={face.preset}
						seed={face.seed}
						style={face.style}
						tint={tint}
						ink={face.faceColor}
						material={face.material}
						photoSrc={photoSrc}
					/>
				</span>
				<span className="ms-session-copy">
					<span className="ms-session-row-head">
						<span className="ms-session-title">{identity.name}</span>
					</span>
					<span className="ms-session-row-sub">
						<span className="ms-session-sub-text">{t("shell.botTapToStart")}</span>
					</span>
				</span>
			</button>
		);
	};

	return (
		<aside
			className={open ? "ms-sidebar ms-sidebar--open" : "ms-sidebar ms-sidebar--collapsed"}
			aria-hidden={!open}
			data-mobile-split-sidebar=""
			data-open={open ? "true" : "false"}
		>
			<div className="ms-sidebar-inner">
				<div className="ms-sidebar-top">
					<div className="ms-brand-mark" aria-hidden="true">
						<MuseBrandMark size={32} variant="badge" className="ms-brand-emblem" />
					</div>
					<button
						type="button"
						className="ms-host-pill"
						data-split-host-pill=""
						onClick={onOpenDevices}
						aria-haspopup="dialog"
						title={hostPillLabel}
					>
						<span className="ms-host-pill-label">{hostPillLabel}</span>
						<ChevronDown size={14} className="ms-host-pill-chev" aria-hidden="true" />
					</button>
					<div className="ms-top-actions">
						<button
							type="button"
							className={filterOpen || filter !== "all" ? "ms-top-btn ms-top-btn--active" : "ms-top-btn"}
							data-split-filter-toggle=""
							onClick={() => setFilterOpen(prev => !prev)}
							aria-label={t("shell.splitFilterSessions")}
							title={t("shell.splitFilterSessions")}
							aria-expanded={filterOpen}
						>
							<ListFilter size={15} aria-hidden="true" />
						</button>
						<button
							type="button"
							className="ms-top-btn"
							data-split-settings-btn=""
							onClick={onOpenSettings}
							aria-label={t("settings.settings")}
							title={t("settings.settings")}
						>
							<Settings size={15} aria-hidden="true" />
						</button>
					</div>
				</div>

				<div className="ms-lane-bar" data-split-lane-switcher="">
					<Segmented<MobileLaneFilter>
						value={laneFilter}
						onChange={setLaneFilter}
						ariaLabel={t("shell.laneFilterLabel")}
						options={[
							{ value: "all", label: t("shell.laneAll") },
							{ value: "workbench", label: t("shell.laneWorkbench") },
							{ value: "bot", label: t("shell.laneBot") },
						]}
					/>
				</div>

				{filterOpen && (
					<div className="ms-filter-strip" role="group" aria-label={t("shell.splitFilterSessions")}>
						{(
							[
								{ id: "all", label: t("shell.splitFilterAll") },
								{ id: "working", label: t("shell.splitWorkingGroup") },
								{ id: "idle", label: t("shell.splitIdleGroup") },
							] as const
						).map(item => (
							<button
								key={item.id}
								type="button"
								className={filter === item.id ? "ms-filter-chip ms-filter-chip--active" : "ms-filter-chip"}
								data-split-filter={item.id}
								aria-pressed={filter === item.id}
								onClick={() => setFilter(item.id)}
							>
								{item.label}
							</button>
						))}
					</div>
				)}

				{searchOpen && (
					<div className="ms-search-bar" data-split-search-bar="">
						<Search size={14} aria-hidden="true" />
						<input
							ref={searchInputRef}
							type="search"
							className="ms-search-input"
							value={query}
							onChange={event => setQuery(event.target.value)}
							onKeyDown={event => {
								if (event.key === "Escape") {
									setQuery("");
									setSearchOpen(false);
								}
							}}
							placeholder={t("shell.splitSearchPlaceholder")}
							aria-label={t("shell.splitSearchPlaceholder")}
						/>
						{query.length > 0 && (
							<button
								type="button"
								className="ms-search-clear"
								onClick={() => setQuery("")}
								aria-label={t("shell.close")}
							>
								<X size={13} aria-hidden="true" />
							</button>
						)}
					</div>
				)}

				<div className="ms-session-scroll">
					<PullToRefresh variant="list" onRefresh={onRefresh}>
						<div className="ms-session-list">
							{workingSessions.length > 0 && (
								<div className="ms-group" data-split-group="working">
									<div className="ms-group-heading">{t("shell.splitWorkingGroup")}</div>
									{workingSessions.map(renderRow)}
								</div>
							)}
							{idleSessions.length > 0 && (
								<div className="ms-group" data-split-group="idle">
									<div className="ms-group-heading">{t("shell.splitIdleGroup")}</div>
									{idleSessions.map(renderRow)}
								</div>
							)}
							{(botSessions.length > 0 || botOrphans.length > 0) && (
								<div className="ms-group" data-split-group="bots">
									<div className="ms-group-heading">{t("shell.splitBotsGroup")}</div>
									{botSessions.map(renderRow)}
									{botOrphans.map(renderOrphanRow)}
								</div>
							)}
							{(groupSessions.length > 0 || groupOrphans.length > 0) && (
								<div className="ms-group" data-split-group="groups">
									<div className="ms-group-heading">{t("shell.splitGroupsGroup")}</div>
									{groupSessions.map(renderRow)}
									{groupOrphans.map(renderOrphanRow)}
								</div>
							)}
							{totalVisible === 0 && (
								<div className="ms-session-empty">
									{sessions.length === 0 && (laneIdentities?.length ?? 0) === 0
										? t("shell.splitNoSessions")
										: t("shell.splitNoMatches")}
								</div>
							)}
						</div>
					</PullToRefresh>
				</div>

				<div className="ms-sidebar-footer">
					<button type="button" className="ms-new-run-btn" data-split-new-run="" onClick={onNewSession}>
						<Plus size={16} aria-hidden="true" />
						<span className="ms-new-run-label">{t("shell.splitNewRun")}</span>
					</button>
					<button
						type="button"
						className={searchOpen ? "ms-search-toggle ms-search-toggle--active" : "ms-search-toggle"}
						data-split-search-toggle=""
						onClick={toggleSearch}
						aria-label={t("shell.splitSearchConversations")}
						title={t("shell.splitSearchConversations")}
						aria-expanded={searchOpen}
					>
						<Search size={16} aria-hidden="true" />
					</button>
				</div>
			</div>
		</aside>
	);
}

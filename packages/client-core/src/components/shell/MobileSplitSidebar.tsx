import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { ChevronDown, ListFilter, Monitor, Plus, Search, Settings, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { formatWhen } from "../../lib/format";
import { PullToRefresh } from "./PullToRefresh";
import "../../styles/mobile-split.css";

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
	onOpenDevices(): void;
	onOpenSettings(): void;
	onSelectSession(id: string): void;
	onNewSession(): void;
	onRefresh(): void | Promise<void>;
}

/**
 * Collapsible master sidebar for wide mobile / unfolded foldable / tablet
 * split-pane view. Composes MusePi's static SVG π emblem (zero background rAF),
 * host switcher pill, status-grouped session list wrapped in PullToRefresh,
 * and sticky bottom "+ Ask anything, or start a run" + quick search controls.
 */
export function MobileSplitSidebar({
	open,
	sessions,
	focusedSessionId,
	hostPillLabel,
	hostRowName,
	onOpenDevices,
	onOpenSettings,
	onSelectSession,
	onNewSession,
	onRefresh,
}: MobileSplitSidebarProps): ReactNode {
	const [filterOpen, setFilterOpen] = useState(false);
	const [filter, setFilter] = useState<SplitSessionFilter>("all");
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const searchInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	const { workingSessions, idleSessions, totalVisible } = useMemo(() => {
		const q = query.trim().toLowerCase();
		const sorted = [...sessions]
			.filter(session => {
				if (filter === "working" && session.working !== true) return false;
				if (filter === "idle" && session.working === true) return false;
				if (!q) return true;
				const title = (session.title ?? "").toLowerCase();
				const cwd = (session.cwd ?? "").toLowerCase();
				const project = projectBasename(session.cwd).toLowerCase();
				return title.includes(q) || cwd.includes(q) || project.includes(q) || hostRowName.toLowerCase().includes(q);
			})
			.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

		const working: WorkspaceSessionInfo[] = [];
		const idle: WorkspaceSessionInfo[] = [];
		for (const session of sorted) {
			if (session.working === true) working.push(session);
			else idle.push(session);
		}
		return { workingSessions: working, idleSessions: idle, totalVisible: sorted.length };
	}, [sessions, filter, query, hostRowName]);

	const toggleSearch = (): void => {
		setSearchOpen(prev => {
			if (prev) setQuery("");
			return !prev;
		});
	};

	const renderRow = (session: WorkspaceSessionInfo): ReactNode => {
		const active = session.id === focusedSessionId;
		const project = projectBasename(session.cwd);
		const subtitle = project ? `${hostRowName} · ${project}` : hostRowName;
		return (
			<button
				key={session.id}
				type="button"
				className={active ? "ms-session-row ms-session-row--active" : "ms-session-row"}
				data-split-session-id={session.id}
				aria-current={active ? "true" : undefined}
				onClick={() => onSelectSession(session.id)}
			>
				<span className="ms-session-row-head">
					{session.working === true && <span className="ms-session-working-dot" aria-hidden="true" />}
					<span className="ms-session-title">{session.title?.trim() || t("transcript.untitledSession")}</span>
					<span className="ms-session-time">{formatWhen(session.updatedAt)}</span>
				</span>
				<span className="ms-session-row-sub">
					<Monitor size={12} className="ms-session-sub-icon" aria-hidden="true" />
					<span className="ms-session-sub-text">{subtitle}</span>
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
						<svg
							className="ms-brand-emblem"
							viewBox="0 0 32 32"
							fill="none"
							xmlns="http://www.w3.org/2000/svg"
							aria-hidden="true"
						>
							<circle className="ms-brand-emblem-dot" cx="16" cy="5.2" r="1.35" />
							<circle className="ms-brand-emblem-dot" cx="9.2" cy="6.8" r="0.95" />
							<circle className="ms-brand-emblem-dot" cx="22.8" cy="6.2" r="0.95" />
							<path
								d="M6.4 11.6C9.5 9.3 13.8 9.2 18.8 9.6C21.8 9.85 24.1 9.5 25.8 8.5"
								stroke="currentColor"
								strokeWidth="2.45"
								strokeLinecap="round"
								strokeLinejoin="round"
							/>
							<path
								d="M12.5 10.3C12.2 15.6 11.3 19.9 9.5 23.4"
								stroke="currentColor"
								strokeWidth="2.45"
								strokeLinecap="round"
							/>
							<path
								d="M20.2 10.2C19.6 14.9 19.5 18.9 20.5 21.8C21 23.1 22.3 23.6 23.7 22.8"
								stroke="currentColor"
								strokeWidth="2.45"
								strokeLinecap="round"
								strokeLinejoin="round"
							/>
						</svg>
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
							{totalVisible === 0 && (
								<div className="ms-session-empty">
									{sessions.length === 0 ? t("shell.splitNoSessions") : t("shell.splitNoMatches")}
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

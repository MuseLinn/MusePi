import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { PanelLeftClose as PanelLeftCloseIconData, PanelLeft as PanelLeftIconData } from "lucide";
import { Archive, ChevronRight, Loader2, Pencil, Plus, Search, Square, Trash2 } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { formatWhen, shortenPath } from "../../lib/format";
import { sessionTitleMorphId, useMorphTarget } from "../../lib/scene-morph";
import { useArchivedSessions } from "../../lib/session-archive";
import { ConfirmDialog } from "./ConfirmDialog";
import { ThemeWallpaperLayer } from "./ThemeWallpaperLayer";

/**
 * Multi-session workspace: a directory of session cards so remote peers can
 * watch work progress across the whole host, then focus any live session.
 * Deliberately light — no transcripts here, just working/paused state and
 * counts, per the "focus on work progress" design. A collapsible session
 * list sidebar mirrors the desktop shell's left rail for quick scanning.
 */
export function WorkspaceView({
	client,
	sessions,
	onSelect,
	onCreateSession,
	onDeleteSession,
	onRenameSession,
	onStopSession,
	mobile,
}: {
	client: SessionClient;
	sessions: readonly WorkspaceSessionInfo[];
	onSelect(sessionId: string): void;
	/** Create a fresh session (peer session.create RPC, write token gated). */
	onCreateSession?(): Promise<unknown>;
	/** Delete a session by id (peer session.delete RPC). */
	onDeleteSession?(sessionId: string): Promise<unknown>;
	/** Rename a session (peer session.rename RPC). */
	onRenameSession?(sessionId: string, title: string): Promise<unknown>;
	/** Stop a working session's running turn (peer session.abort RPC). */
	onStopSession?(sessionId: string): Promise<unknown>;
	/** Phone-shaped surface: single column, no project rail, compact header. */
	mobile?: boolean;
}): ReactNode {
	const [sidebarOpen, setSidebarOpen] = useState(true);
	const [query, setQuery] = useState("");
	// Collapsed project groups (keyed by cwd; "" = no folder).
	const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
	// Archive: the shared session-archive store, so the desktop GUI and this
	// peer/mobile shell see ONE archive (they used to keep separate keys,
	// `musepi-gui-archived` vs `musepi-collab-archived` — 2026-09-15).
	const { ids: archived, toggle: toggleArchived } = useArchivedSessions();
	const [archivedView, setArchivedView] = useState(false);
	const toggleArchive = (id: string): void => {
		toggleArchived(id);
	};
	const activeSessions = useMemo(() => sessions.filter(s => !archived.has(s.id)), [sessions, archived]);
	const workingCount = useMemo(() => activeSessions.filter(s => s.working).length, [activeSessions]);
	const visibleSessions = useMemo(() => {
		const base = archivedView ? sessions : activeSessions;
		const needle = query.trim().toLowerCase();
		if (!needle) return base;
		return base.filter(s => {
			const name = (s.title ?? "").toLowerCase();
			const ownerName = (s.ownerName ?? "").toLowerCase();
			const cwd = (s.cwd ?? "").toLowerCase();
			return name.includes(needle) || ownerName.includes(needle) || cwd.includes(needle);
		});
	}, [sessions, activeSessions, archivedView, query]);
	const groups = useMemo(() => groupByProject(visibleSessions), [visibleSessions]);
	// Two different silences need two different sentences: a host with no
	// sessions is not a view hiding all of them. Without the second branch an
	// active view whose every session is archived renders a blank grid, which
	// reads as "still loading".
	const emptyHint =
		sessions.length === 0
			? t("transcript.noSessionsYet")
			: !archivedView && activeSessions.length === 0
				? t("shell.allSessionsArchived")
				: query.trim() && visibleSessions.length === 0
					? t("general.noResults")
					: null;
	return (
		<div className="sh-workspace" data-surface={mobile ? "mobile" : undefined}>
			<aside className={`sh-ws-sidebar${sidebarOpen ? "" : " sh-ws-sidebar--closed"}`}>
				<div className="sh-ws-sidebar-top">
					<button
						type="button"
						className="sh-ws-sidebar-toggle"
						onClick={() => setSidebarOpen(v => !v)}
						aria-label={sidebarOpen ? t("settings.collapseSessionList") : t("settings.expandSessionList")}
						title={sidebarOpen ? t("settings.collapseSessionList") : t("settings.expandSessionList")}
					>
						<MorphIcon
							icon={sidebarOpen ? PanelLeftCloseIconData : PanelLeftIconData}
							size={14}
							spring="snappy"
							reducedMotion="user"
						/>
					</button>
					{sidebarOpen && onCreateSession && (
						<button
							type="button"
							className="sh-ws-sidebar-new"
							onClick={() => void onCreateSession()}
							title={t("settings.newSession")}
						>
							<Plus size={12} />
							<span>{t("settings.newSession")}</span>
						</button>
					)}
				</div>
				{sidebarOpen && (
					<>
						<label className="sh-ws-search">
							<Search size={12} className="sh-ws-search-icon" aria-hidden />
							<input
								type="search"
								className="sh-ws-search-input"
								value={query}
								onChange={e => setQuery(e.target.value)}
								placeholder={t("settings.searchSessions")}
								aria-label={t("settings.searchSessions")}
							/>
						</label>
						<div className="sh-ws-sidebar-head">{t("settings.projects")}</div>
						<div className="sh-ws-sidebar-list">
							{groups.map(group => {
								const key = group.cwd ?? "";
								const collapsed = collapsedGroups.has(key);
								return (
									<section key={key} className="sh-ws-group">
										<button
											type="button"
											className="sh-ws-group-head"
											onClick={() =>
												setCollapsedGroups(prev => {
													const next = new Set(prev);
													if (collapsed) next.delete(key);
													else next.add(key);
													return next;
												})
											}
											aria-expanded={!collapsed}
										>
											<ChevronRight size={11} className={`tr-chev${collapsed ? "" : " tr-chev--open"}`} />
											<span className="sh-ws-group-name" title={group.cwd ?? undefined}>
												{group.cwd ? projectName(group.cwd) : t("settings.uncategorized")}
											</span>
											<span className="sh-ws-group-count">{group.rows.length}</span>
										</button>
										{!collapsed &&
											group.rows.map(session => (
												<WorkspaceSideItem key={session.id} session={session} onSelect={onSelect} />
											))}
									</section>
								);
							})}
							{emptyHint && <p className="sh-ws-sidebar-empty">{emptyHint}</p>}
						</div>
					</>
				)}
			</aside>
			<div className="sh-ws-main">
				<ThemeWallpaperLayer surface="home" />
				<div className="sh-workspace-head">
					<div className="sh-workspace-head-text">
						<h1 className="sh-workspace-title">{t("tools.workspace")}</h1>
						<p className="sh-workspace-desc">{t("transcript.sessionsMachineTapOne")}</p>
						<div className="sh-ws-stats">
							<span className="sh-ws-stat">
								{t("settings.active")} · {activeSessions.length}
							</span>
							{workingCount > 0 && (
								<span className="sh-ws-stat sh-ws-stat--working">
									<Loader2 size={11} className="sh-ws-spin" />
									{t("settings.working")} · {workingCount}
								</span>
							)}
							{archived.size > 0 && (
								<span className="sh-ws-stat">
									{t("settings.archived")} · {archived.size}
								</span>
							)}
						</div>
					</div>
					<div className="sh-workspace-actions">
						{archived.size > 0 && (
							<button
								type="button"
								className="sh-ws-create sh-ws-create--ghost"
								onClick={() => setArchivedView(v => !v)}
								title={archivedView ? t("settings.showActiveSessions") : t("settings.showArchived")}
							>
								<Archive size={14} />
								<span>
									{archivedView ? t("settings.active") : t("settings.archived")} ({archived.size})
								</span>
							</button>
						)}
						{onCreateSession && (
							<button
								type="button"
								className="sh-ws-create"
								onClick={() => void onCreateSession()}
								title={t("settings.newSession")}
							>
								<Plus size={14} />
								<span>{t("settings.newSession")}</span>
							</button>
						)}
					</div>
				</div>
				<div className="sh-workspace-grid">
					{visibleSessions.map(session => (
						<WorkspaceCard
							key={session.id}
							session={session}
							onSelect={onSelect}
							onDeleteSession={onDeleteSession}
							onRenameSession={onRenameSession}
							onArchive={toggleArchive}
							onStopSession={onStopSession}
						/>
					))}
				</div>
				{emptyHint && <p className="sh-workspace-empty">{emptyHint}</p>}
			</div>
		</div>
	);
}

/** Compact one-line row for the collapsible left rail (desktop-shell parity). */
function WorkspaceSideItem({
	session,
	onSelect,
}: {
	session: WorkspaceSessionInfo;
	onSelect(sessionId: string): void;
}): ReactNode {
	const title = session.title?.trim() || t("transcript.untitledSession");
	return (
		<button
			type="button"
			className={`sh-ws-side-item${session.working ? " sh-ws-side-item--working" : ""}`}
			onClick={() => onSelect(session.id)}
			title={t("transcript.openSession")}
		>
			{session.working ? (
				<Loader2 size={10} className="sh-ws-spin" />
			) : (
				<span className={`sh-ws-side-dot${session.paused ? " sh-ws-side-dot--paused" : ""}`} aria-hidden />
			)}
			<span className="sh-ws-side-title" title={title}>
				{title}
			</span>
			<span className="sh-ws-side-time">{formatWhen(session.updatedAt)}</span>
		</button>
	);
}

function WorkspaceCard({
	session,
	onSelect,
	onDeleteSession,
	onRenameSession,
	onArchive,
	onStopSession,
}: {
	session: WorkspaceSessionInfo;
	onSelect(sessionId: string): void;
	onDeleteSession?(sessionId: string): Promise<unknown>;
	onRenameSession?(sessionId: string, title: string): Promise<unknown>;
	/** Toggle archived (localStorage, desktop-GUI parity). */
	onArchive?(sessionId: string): void;
	onStopSession?(sessionId: string): Promise<unknown>;
}): ReactNode {
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState(session.title ?? "");
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [deleteBusy, setDeleteBusy] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const isUntitled = !session.title?.trim();
	const title = isUntitled ? t("transcript.untitledSession") : session.title!.trim();
	const when = formatWhen(session.updatedAt);
	// Mobile 列表→会话 morph source/target (M1.10 §3.3 批次 B): the card
	// title shares the header title's morph id — on the way into a session
	// it is the cached source, on the way back it flies from the header.
	const titleMorphRef = useMorphTarget<HTMLElement>(sessionTitleMorphId(session.id));
	const commitRename = (): void => {
		if (!renaming) return;
		setRenaming(false);
		const next = draft.trim();
		if (next && next !== title && onRenameSession) void onRenameSession(session.id, next);
	};
	return (
		<div className={`sh-ws-card${session.working ? " sh-ws-card--working" : ""}`}>
			<button
				type="button"
				className="sh-ws-card-main"
				onClick={() => onSelect(session.id)}
				title={t("transcript.openSession")}
			>
				<div className="sh-ws-card-top">
					{renaming ? (
						<input
							className="sh-ws-rename-input"
							value={draft}
							onChange={e => setDraft(e.target.value)}
							onBlur={commitRename}
							onKeyDown={e => {
								if (e.key === "Enter") commitRename();
								if (e.key === "Escape") setRenaming(false);
							}}
							autoFocus
						/>
					) : (
						<span
							ref={titleMorphRef}
							className={`sh-ws-title${isUntitled ? " sh-ws-title--untitled" : ""}`}
							title={title}
							data-morph-id={sessionTitleMorphId(session.id)}
						>
							{title}
						</span>
					)}
					{session.working ? (
						<span className="sh-ws-status sh-ws-status--working">
							<Loader2 size={11} className="sh-ws-spin" />
							{t("settings.working")}
						</span>
					) : session.paused ? (
						<span className="sh-ws-status sh-ws-status--paused">{t("tools.paused")}</span>
					) : (
						<span className="sh-ws-status">{t("settings.idle")}</span>
					)}
				</div>
				<div className="sh-ws-card-meta">
					<span className="sh-ws-meta">{when}</span>
					<span className="sh-ws-meta">
						{t("transcript.messagesWithCount", { count: String(session.messageCount) })}
					</span>
					{session.cwd && (
						<span className="sh-ws-meta sh-ws-meta-cwd" title={session.cwd}>
							{shortenPath(session.cwd)}
						</span>
					)}
					{!session.live && <span className="sh-chip">{t("transcript.history")}</span>}
				</div>
			</button>
			<div className="sh-ws-card-actions">
				{session.working && onStopSession && (
					<button
						type="button"
						className="sh-ws-action-btn"
						title={t("composer.stopCurrentTurn")}
						onClick={e => {
							e.stopPropagation();
							void onStopSession(session.id);
						}}
					>
						<Square size={12} />
					</button>
				)}
				<button
					type="button"
					className="sh-ws-action-btn"
					title={t("settings.archive")}
					onClick={e => {
						e.stopPropagation();
						onArchive?.(session.id);
					}}
				>
					<Archive size={12} />
				</button>
				{onRenameSession && (
					<button
						type="button"
						className="sh-ws-action-btn"
						title={t("settings.rename")}
						onClick={e => {
							e.stopPropagation();
							setDraft(title);
							setRenaming(v => !v);
						}}
					>
						<Pencil size={12} />
					</button>
				)}
				{onDeleteSession && (
					<button
						type="button"
						className="sh-ws-action-btn"
						title={t("settings.delete")}
						onClick={e => {
							e.stopPropagation();
							setDeleteError(null);
							setConfirmingDelete(true);
						}}
					>
						<Trash2 size={12} />
					</button>
				)}
			</div>
			<ConfirmDialog
				open={confirmingDelete}
				title={t("general.confirmDeleteSession")}
				confirmLabel={t("settings.delete")}
				busy={deleteBusy}
				destructive
				error={deleteError}
				onConfirm={() => {
					if (!onDeleteSession) return;
					setDeleteBusy(true);
					setDeleteError(null);
					void (async () => {
						try {
							await onDeleteSession(session.id);
							setConfirmingDelete(false);
						} catch (error) {
							setDeleteError(error instanceof Error ? error.message : String(error));
						} finally {
							setDeleteBusy(false);
						}
					})();
				}}
				onClose={() => {
					setConfirmingDelete(false);
					setDeleteError(null);
				}}
			/>
		</div>
	);
}

/** Project-block grouping: sessions bucketed by working directory. */
function groupByProject(
	sessions: readonly WorkspaceSessionInfo[],
): { cwd: string | null; rows: WorkspaceSessionInfo[] }[] {
	const map = new Map<string, WorkspaceSessionInfo[]>();
	for (const s of sessions) {
		const key = s.cwd ?? "";
		let rows = map.get(key);
		if (!rows) {
			rows = [];
			map.set(key, rows);
		}
		rows.push(s);
	}
	return [...map.entries()]
		.map(([cwd, rows]) => ({
			cwd: cwd === "" ? null : cwd,
			rows: rows.sort((a, b) => b.updatedAt - a.updatedAt),
		}))
		.sort((a, b) => b.rows[0]!.updatedAt - a.rows[0]!.updatedAt);
}

/** Display name for a project block: last path segment across POSIX and Windows paths (full path in title). */
export function projectName(cwd: string): string {
	const trimmed = cwd.replace(/[\\/]+$/, "");
	const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	const base = sep >= 0 ? trimmed.slice(sep + 1) : trimmed;
	return base || cwd;
}

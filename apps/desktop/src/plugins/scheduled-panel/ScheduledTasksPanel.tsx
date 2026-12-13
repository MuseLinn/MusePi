import { t } from "@musepi/client-core";
import { projectLabels } from "@musepi/client-core/src/lib/project-label";
import { emitTaskNavAction, readTaskNav, subscribeTaskNav } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";

/**
 * Task center SECOND-TIER PANEL — occupies the app's sidebar slot, the same
 * place the home session list uses. It is NOT a column inside
 * ScheduledTasksPage: a column there disappears on the empty state and sits
 * to the right of the slot, which is why the earlier attempt still looked
 * like one container with three tabs.
 *
 * Markup follows the shared `gui-side-panel.css` spec (rail → one panel →
 * content): primary action, one compact tools row, flat sections, full-width
 * hover rows. Data comes from the page through `lib/scheduled-task-nav` —
 * one cron.list source, one selected id. This component sends actions; the
 * page owns all mutations. Rendering it in the shell also means it stays
 * visible on the empty state and folds/peeks with the rest of the two-tier
 * shell.
 *
 * The same component is the Cordis plugin `sidebar.panel.scheduled` surface
 * (see `src/plugins/scheduled-panel/`). A plugin slot mount cannot pass
 * geometry props, so width comes from `--gui-side-w` on the keeper; direct
 * mounts and contract tests may pass `width`/`collapsed` explicitly.
 */

type StatusFilter = "all" | "enabled" | "paused" | "failed";

export function ScheduledTasksPanel({
	width,
	collapsed,
}: {
	/** Optional geometry override; plugin mounts inherit the CSS variable. */
	width?: number;
	collapsed?: boolean;
}): ReactNode {
	const nav = useSyncExternalStore(subscribeTaskNav, readTaskNav, readTaskNav);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<StatusFilter>("all");

	const visible = useMemo(() => {
		const q = query.trim().toLowerCase();
		return nav.tasks.filter(task => {
			if (q && !task.name.toLowerCase().includes(q) && !task.cwd.toLowerCase().includes(q)) return false;
			if (filter === "enabled" && !task.enabled) return false;
			if (filter === "paused" && task.enabled) return false;
			if (filter === "failed" && task.lastStatus !== "error") return false;
			return true;
		});
	}, [nav.tasks, query, filter]);

	/**
	 * Tasks group by OWNER: a bot's routines are the bot's, so they sit under
	 * its name rather than under whatever folder it happens to work in. A bot
	 * uses one folder everywhere, and listing it twice — once as "Hagen", once
	 * as that folder's path — would read as two unrelated places.
	 *
	 * Everything else keeps project grouping by cwd, which is how the task
	 * center has always worked.
	 */
	const groups = useMemo(() => {
		const byKey = new Map<string, { key: string; botId?: string; cwd: string; tasks: typeof visible }>();
		for (const task of visible) {
			const botId = task.botId?.trim();
			const key = botId ? `bot:${botId}` : `cwd:${task.cwd.trim() || "~"}`;
			const bucket = byKey.get(key) ?? { key, botId: botId || undefined, cwd: task.cwd.trim() || "~", tasks: [] };
			bucket.tasks.push(task);
			byKey.set(key, bucket);
		}
		return (
			[...byKey.values()]
				// Bots first, then folders, each alphabetical; the bare `~` bucket
				// stays at the end of the folder run as before.
				.sort((a, b) => {
					if (a.botId !== undefined && b.botId === undefined) return -1;
					if (a.botId === undefined && b.botId !== undefined) return 1;
					if (a.cwd === "~") return b.cwd === "~" ? 0 : 1;
					if (b.cwd === "~") return -1;
					return a.cwd.localeCompare(b.cwd);
				})
				.map(group => ({ ...group, tasks: [...group.tasks].sort((a, b) => a.name.localeCompare(b.name)) }))
		);
	}, [visible]);
	const folderGroups = groups.filter(group => group.botId === undefined);
	const labels = useMemo(() => projectLabels(folderGroups.map(group => group.cwd)), [folderGroups]);
	// Capsule form: new-task plus one timer glyph per task, names in titles.
	if (collapsed) {
		return (
			<aside
				className="gui-pane-side gui-pane-side--immersive gui-pane-side--collapsed gui-scheduled-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
				style={{ width: "var(--gui-side-capsule-w)" }}
				aria-label={t("settings.scheduledTasks")}
			>
				<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
				<div className="gui-side-capsule">
					<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
					<button
						type="button"
						className="gui-side-capsule-btn"
						disabled={nav.busy}
						title={t("settings.scheduledNew")}
						aria-label={t("settings.scheduledNew")}
						onClick={() => emitTaskNavAction({ type: "new" })}
					>
						<Icon name="add" className="h-4 w-4" />
					</button>
					<span className="gui-side-capsule-sep" aria-hidden="true" />
					{nav.tasks.slice(0, 24).map(task => (
						<button
							key={task.id}
							type="button"
							className={`gui-side-capsule-btn${nav.selectedId === task.id ? " gui-side-capsule-btn--active" : ""}`}
							title={task.name || t("settings.scheduledUntitled")}
							aria-label={task.name || t("settings.scheduledUntitled")}
							onClick={() => emitTaskNavAction({ type: "select", id: task.id })}
						>
							<Icon name={task.botId ? "robot-2" : "timer"} className="h-4 w-4" />
						</button>
					))}
				</div>
			</aside>
		);
	}
	return (
		<aside
			className="gui-pane-side gui-pane-side--immersive gui-scheduled-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
			style={width === undefined ? undefined : { width }}
			aria-label={t("settings.scheduledTasks")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
			<div className="gui-side-panel-head">
				{/* No panel heading: the destination title already lives in the
				 * content header. A second one is exactly the redundant chrome
				 * the two-tier spec forbids; the count belongs to each group. */}
				<button
					type="button"
					className="gui-side-panel-primary"
					disabled={nav.busy}
					onClick={() => emitTaskNavAction({ type: "new" })}
				>
					<Icon name="add" className="h-3.5 w-3.5" />
					<span>{t("settings.scheduledNew")}</span>
				</button>
				<div className="gui-side-panel-tools">
					<label className="gui-side-panel-search">
						<Icon name="search" className="h-3.5 w-3.5 shrink-0" />
						<input
							value={query}
							onChange={event => setQuery(event.target.value)}
							placeholder={t("settings.search")}
							aria-label={t("settings.search")}
						/>
					</label>
					<select
						className="gui-side-panel-filter"
						value={filter}
						onChange={event => setFilter(event.target.value as StatusFilter)}
						aria-label={t("settings.scheduledFilterStatus")}
					>
						<option value="all">{t("settings.scheduledFilterAll")}</option>
						<option value="enabled">{t("settings.scheduledEnabled")}</option>
						<option value="paused">{t("settings.scheduledFilterPaused")}</option>
						<option value="failed">{t("settings.scheduledFilterFailed")}</option>
					</select>
				</div>
			</div>
			<div className="gui-side-panel-scroll">
				{groups.length === 0 ? (
					/* The content area owns the full empty state. The panel keeps
					 * a compact one-line hint at the top of the list region —
					 * no second illustration, no vertically centered duplicate. */
					<div className="gui-side-panel-empty">
						<div className="gui-side-panel-empty-title">
							{nav.tasks.length === 0 ? t("settings.scheduledPanelEmpty") : t("settings.scheduledNoMatches")}
						</div>
						{nav.tasks.length === 0 && (
							<div className="gui-side-panel-empty-desc">{t("settings.scheduledPanelEmptyHint")}</div>
						)}
					</div>
				) : (
					groups.map(group => (
						<div key={group.key} className="gui-side-panel-section">
							<div className="gui-side-panel-section-title">
								{/* A bot heading carries the bot's mark, a folder heading a
								 *  folder: the two kinds of owner are told apart by the glyph
								 *  before the name is read. */}
								{group.botId ? (
									<Icon name="robot-2" className="h-3.5 w-3.5 shrink-0" />
								) : (
									<Icon name="folder-3" className="h-3.5 w-3.5 shrink-0" />
								)}
								<span title={group.botId ? (nav.botNames[group.botId] ?? group.botId) : group.cwd}>
									{group.botId
										? (nav.botNames[group.botId] ?? group.botId)
										: (labels.get(group.cwd) ?? group.cwd)}
								</span>
								<span className="gui-side-panel-count">{group.tasks.length}</span>
							</div>
							{group.tasks.map(task => (
								<button
									key={task.id}
									type="button"
									className={`gui-side-panel-row${nav.selectedId === task.id ? " gui-side-panel-row--active" : ""}`}
									onClick={() => emitTaskNavAction({ type: "select", id: task.id })}
								>
									<span className="gui-side-panel-row-dot" />
									<span className="gui-side-panel-row-label">
										{task.name || t("settings.scheduledUntitled")}
									</span>
									{task.endsAt !== undefined && Date.now() > task.endsAt ? (
										<span className="gui-side-panel-row-ended">{t("settings.scheduledEnded")}</span>
									) : !task.enabled ? (
										<Icon name="pause" className="gui-side-panel-row-meta h-3 w-3 shrink-0" />
									) : null}
								</button>
							))}
						</div>
					))
				)}
			</div>
		</aside>
	);
}

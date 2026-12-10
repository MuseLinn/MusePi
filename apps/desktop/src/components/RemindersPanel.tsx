import { relTime, t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** One row of the welcome-scene reminders (kimi 实时提醒 parity). */
export interface ReminderRow {
	id: string;
	title: string;
	/** Session updatedAt (epoch ms) — shown as relative time on unread rows. */
	timestamp: number;
	/** Live session with a running agent turn → 进行中 status. */
	working: boolean;
	/** Completed-but-unread session → bullet row. */
	unread: boolean;
	/** Session workspace (cwd basename) — shown as a project badge. */
	project?: string;
}

/** Persisted collapse preference: 1 = collapsed, 0 = expanded. */
const COLLAPSED_KEY = "musepi-gui-reminders-collapsed";

/** Pre-layout floor for the list height (px): row padding 7+7 + 13px line
 *  ≈ 33, plus headroom. The rendered rows are the authority once laid out;
 *  this only keeps the first paint from collapsing the list. */
const ROW_H = 34;
/** List vertical padding (px): 2 top + 4 bottom in .gui-reminders-list. */
const LIST_PAD = 6;
/** Cap: beyond this height the list scrolls INSIDE the card, so the welcome
 *  composer is never pushed off-screen by unread growth. */
const MAX_LIST_H = 200;

function loadCollapsed(): boolean {
	try {
		return localStorage.getItem(COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

/**
 * Welcome-scene reminders (kimi 实时提醒 parity): below the empty-state
 * composer, background-working sessions (进行中) first, then completed-but-
 * unread ones. Click a row to open the session; 一键已读 clears the unread
 * markers. Renders nothing while there is nothing to remind about.
 *
 * The card is collapsible (header toggle, preference persisted) and the
 * list height tracks the row count — idle states occupy a single header
 * row or a few rows, busy states grow up to MAX_LIST_H and scroll inside
 * the card, so the empty-state composer never shifts.
 */
export function RemindersPanel({
	reminders,
	onSelect,
	onMarkAllRead,
}: {
	reminders: readonly ReminderRow[];
	onSelect(sessionId: string): void;
	onMarkAllRead(): void;
}): ReactNode {
	const [collapsed, setCollapsed] = useState(loadCollapsed);
	const listRef = useRef<HTMLDivElement | null>(null);
	// Measured list height (rows + padding), not a row-count estimate: the
	// estimate rounding up/down by a few px made a fully visible list scroll
	// by 1–2px and paint a scrollbar. The estimate stays as the floor so a
	// zero measurement (tests, pre-layout) never collapses the list.
	const [measuredListH, setMeasuredListH] = useState<number | null>(null);
	useLayoutEffect(() => {
		const list = listRef.current;
		if (!list) return;
		const measure = (): void => {
			const rows = list.querySelectorAll<HTMLElement>(".gui-reminder-row");
			if (rows.length === 0) {
				setMeasuredListH(null);
				return;
			}
			let height = LIST_PAD;
			for (const row of rows) height += row.getBoundingClientRect().height;
			setMeasuredListH(Math.ceil(height));
		};
		measure();
		if (typeof ResizeObserver !== "function") return;
		const observer = new ResizeObserver(measure);
		observer.observe(list);
		for (const row of list.querySelectorAll(".gui-reminder-row")) observer.observe(row);
		return () => observer.disconnect();
	}, [reminders]);

	// Persist the preference (side effect outside the state updater).
	useEffect(() => {
		try {
			localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
		} catch {
			// storage unavailable
		}
	}, [collapsed]);

	const toggle = useCallback((): void => {
		setCollapsed(prev => !prev);
	}, []);

	if (reminders.length === 0) return null;
	const unreadCount = reminders.reduce((n, r) => n + (r.unread ? 1 : 0), 0);
	// Dynamic list height: content-scaled up to the cap (scrolls beyond),
	// driven through a CSS var so height transitions animate both ways.
	const estimatedH = reminders.length * ROW_H + LIST_PAD;
	const listH = Math.min(Math.max(measuredListH ?? estimatedH, estimatedH), MAX_LIST_H);
	return (
		<section className="gui-reminders" aria-label={t("settings.realTimeReminders")}>
			<div className="gui-reminders-head">
				<button
					type="button"
					className="gui-reminders-toggle"
					onClick={toggle}
					aria-expanded={!collapsed}
					title={collapsed ? t("settings.expandReminders") : t("settings.collapseReminders")}
				>
					<Icon name="arrow-down-s" className={`gui-reminders-chevron${collapsed ? " is-collapsed" : ""}`} />
					<span className="gui-reminders-title">{t("settings.realTimeReminders")}</span>
					{unreadCount > 0 && <span className="gui-reminders-count">{unreadCount}</span>}
				</button>
				{unreadCount > 0 && (
					<button type="button" className="gui-reminders-readall" onClick={onMarkAllRead}>
						{t("settings.markAllRead")}
					</button>
				)}
			</div>
			<div
				className="gui-reminders-list"
				ref={listRef}
				data-collapsed={collapsed ? "" : undefined}
				style={{ "--list-h": `${listH}px` } as CSSProperties}
				aria-hidden={collapsed}
			>
				{reminders.map(r => (
					<button
						key={r.id}
						type="button"
						className={`gui-reminder-row${r.working ? " gui-reminder-row--working" : ""}`}
						title={r.title}
						onClick={() => onSelect(r.id)}
					>
						<span className="gui-reminder-bullet" aria-hidden />
						<span className="gui-reminder-title">{r.title}</span>
						{r.project && (
							<span className="gui-reminder-project" title={r.project}>
								<Icon name="folder" className="h-3 w-3" />
								<span>{r.project}</span>
							</span>
						)}
						{r.working ? (
							<span className="gui-reminder-status" aria-label={t("settings.inProgress")}>
								<span className="gui-reminder-dot" aria-hidden />
								{t("settings.inProgress")}
							</span>
						) : (
							<span className="gui-reminder-time">{relTime(r.timestamp)}</span>
						)}
					</button>
				))}
			</div>
		</section>
	);
}

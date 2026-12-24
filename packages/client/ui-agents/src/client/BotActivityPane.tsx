/**
 * Right-side BotManagePane "动态" (Activity) tab.
 *
 * Calm, borderless L3 timeline with:
 *   - zero `backdrop-filter` (Win32/Linux right-panel safety)
 *   - zero idle `setInterval` polling (refreshes via daemon events + debounce)
 *   - pinned "进行中" group for running items with inline `helper.stop`
 *   - natural-day collapsible history groups (latest day expanded by default)
 *   - click-to-jump for turns and inline recap expansion for non-chat records
 */

import type { RpcClient } from "@musepi/client-core";
import { fmtDuration, type TranslationKey, t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	BOT_HELPER_MAX_ACTIVE,
	type BotActivityItem,
	type BotActivityKind,
	type BotActivityListResult,
} from "@musepi/pi-wire";
import {
	ArrowLeftRight,
	CalendarClock,
	CheckCircle2,
	ChevronDown,
	LoaderCircle,
	MailCheck,
	MessageSquare,
	OctagonPause,
	Square,
	XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Filter tabs: "all" plus the five wire kinds. */
type ActivityFilter = "all" | BotActivityKind;

const FILTER_OPTIONS: readonly { id: ActivityFilter; labelKey: TranslationKey }[] = [
	{ id: "all", labelKey: "agents.botActivityAll" },
	{ id: "helper", labelKey: "agents.botActivityKindHelper" },
	{ id: "turn", labelKey: "agents.botActivityKindTurn" },
	{ id: "work", labelKey: "agents.botActivityKindWork" },
	{ id: "routine", labelKey: "agents.botActivityKindRoutine" },
	{ id: "channel", labelKey: "agents.botActivityKindChannel" },
];

const REFRESH_DEBOUNCE_MS = 300;

export interface ActivityDayGroup {
	key: string;
	label: string;
	items: BotActivityItem[];
}

function localDayKey(ts: number): string {
	const d = new Date(ts);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

function formatDayLabel(dayKey: string, now: number): string {
	const todayKey = localDayKey(now);
	if (dayKey === todayKey) return t("agents.botActivityToday");
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	if (dayKey === localDayKey(yesterday.getTime())) return t("agents.botActivityYesterday");
	const [yStr, mStr, dStr] = dayKey.split("-");
	const y = Number(yStr);
	const m = Number(mStr);
	const d = Number(dStr);
	const currentYear = new Date(now).getFullYear();
	const date = new Date(y, m - 1, d);
	if (Number.isNaN(date.getTime())) return dayKey;
	return date.toLocaleDateString(undefined, {
		...(y !== currentYear ? { year: "numeric" } : {}),
		month: "short",
		day: "numeric",
	});
}

/** Group settled history items by local natural day (newest day first). */
export function groupActivityByLocalDay(
	items: readonly BotActivityItem[],
	now: number = Date.now(),
): ActivityDayGroup[] {
	const sorted = [...items].sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));
	const buckets = new Map<string, BotActivityItem[]>();
	for (const item of sorted) {
		const key = localDayKey(item.timestamp);
		const list = buckets.get(key);
		if (list) list.push(item);
		else buckets.set(key, [item]);
	}
	const groups: ActivityDayGroup[] = [];
	for (const [key, list] of buckets.entries()) {
		groups.push({ key, label: formatDayLabel(key, now), items: list });
	}
	return groups;
}

function formatClock(ts: number): string {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function kindLabel(kind: BotActivityKind): string {
	switch (kind) {
		case "helper":
			return t("agents.botActivityKindHelper");
		case "turn":
			return t("agents.botActivityKindTurn");
		case "work":
			return t("agents.botActivityKindWork");
		case "routine":
			return t("agents.botActivityKindRoutine");
		case "channel":
			return t("agents.botActivityKindChannel");
	}
}

function itemIcon(item: BotActivityItem): ReactNode {
	if (item.status === "running") return <LoaderCircle size={14} className="bm-activity-spin" aria-hidden="true" />;
	if (item.status === "failed") return <XCircle size={14} aria-hidden="true" />;
	if (item.status === "stopped") return <OctagonPause size={14} aria-hidden="true" />;
	switch (item.kind) {
		case "work":
			return <ArrowLeftRight size={14} aria-hidden="true" />;
		case "routine":
			return <CalendarClock size={14} aria-hidden="true" />;
		case "channel":
			return <MailCheck size={14} aria-hidden="true" />;
		case "turn":
			return <MessageSquare size={14} aria-hidden="true" />;
		default:
			return <CheckCircle2 size={14} aria-hidden="true" />;
	}
}

function mergeDeduped(existing: readonly BotActivityItem[], incoming: readonly BotActivityItem[]): BotActivityItem[] {
	const map = new Map<string, BotActivityItem>();
	for (const item of existing) map.set(item.id, item);
	for (const item of incoming) map.set(item.id, item);
	return [...map.values()].sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));
}

export interface BotActivityPaneProps {
	rpc: RpcClient;
	botId: string;
	sessionId?: string;
	onJumpToTurn?(sessionId: string, entryId: string): void;
	onOpenFileInPanel?(path: string): void;
}

export function BotActivityPane({
	rpc,
	botId,
	sessionId,
	onJumpToTurn,
	onOpenFileInPanel,
}: BotActivityPaneProps): ReactNode {
	const [filter, setFilter] = useState<ActivityFilter>("all");
	const [running, setRunning] = useState<readonly BotActivityItem[]>([]);
	const [items, setItems] = useState<readonly BotActivityItem[]>([]);
	const [nextBefore, setNextBefore] = useState<number | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [expandedRecapId, setExpandedRecapId] = useState<string | null>(null);
	const [openDays, setOpenDays] = useState<ReadonlySet<string>>(() => new Set());
	const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(new Set());

	const daysInitializedRef = useRef(false);
	const activeReqRef = useRef(0);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const fetchPage = useCallback(
		async (opts: { beforeTimestamp?: number; append?: boolean } = {}): Promise<void> => {
			const reqId = ++activeReqRef.current;
			if (opts.append) setLoadingMore(true);
			else setLoading(true);
			setError(null);
			try {
				const kinds = filter === "all" ? undefined : [filter];
				const res = await rpc.request<BotActivityListResult>("bot.activity.list", {
					botId,
					...(kinds ? { kinds } : {}),
					...(opts.beforeTimestamp !== undefined ? { beforeTimestamp: opts.beforeTimestamp } : {}),
				});
				if (reqId !== activeReqRef.current) return;
				const nextRunning = Array.isArray(res?.running) ? res.running : [];
				const nextItems = Array.isArray(res?.items) ? res.items : [];
				setRunning(nextRunning);
				setItems(prev => (opts.append ? mergeDeduped(prev, nextItems) : nextItems));
				setNextBefore(res?.nextBeforeTimestamp);
				if (!opts.append && !daysInitializedRef.current && nextItems.length > 0) {
					daysInitializedRef.current = true;
					setOpenDays(new Set([localDayKey(nextItems[0]!.timestamp)]));
				}
			} catch (err) {
				if (reqId !== activeReqRef.current) return;
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (reqId === activeReqRef.current) {
					setLoading(false);
					setLoadingMore(false);
				}
			}
		},
		[rpc, botId, filter],
	);

	// Reset day fold state when switching bot or kind filter.
	useEffect(() => {
		daysInitializedRef.current = false;
		setExpandedRecapId(null);
	}, [botId, filter]);

	useEffect(() => {
		void fetchPage();
	}, [fetchPage]);

	// Strictly event-driven refresh (zero idle setInterval polling).
	useEffect(() => {
		const scheduleRefresh = (): void => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
			debounceRef.current = setTimeout(() => {
				debounceRef.current = null;
				void fetchPage();
			}, REFRESH_DEBOUNCE_MS);
		};
		const unsubscribe = rpc.addEventListener?.(event => {
			const kind = event.kind;
			if (kind === "helper-started" || kind === "helper-updated" || kind === "helper-completed") {
				scheduleRefresh();
				return;
			}
			if (kind === "global-event") {
				const type = (event.payload as { type?: unknown } | undefined)?.type;
				if (type === "bots.activity" || type === "bots.changed" || type === "crons.changed") {
					scheduleRefresh();
				}
				return;
			}
			if (kind === "event" && (!sessionId || event.sessionId === sessionId)) {
				const type = (event.payload as { type?: unknown } | undefined)?.type;
				if (type === "agent_end") scheduleRefresh();
			}
		});
		return () => {
			if (debounceRef.current !== null) {
				clearTimeout(debounceRef.current);
				debounceRef.current = null;
			}
			unsubscribe?.();
		};
	}, [rpc, sessionId, fetchPage]);

	const dayGroups = useMemo(() => groupActivityByLocalDay(items), [items]);

	const toggleDay = (key: string): void => {
		setOpenDays(prev => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	const handleStopHelper = async (helperId: string): Promise<void> => {
		if (stoppingIds.has(helperId)) return;
		setStoppingIds(prev => {
			const next = new Set(prev);
			next.add(helperId);
			return next;
		});
		try {
			const res = (await rpc.request("helper.stop", { helperId, sessionId })) as
				| { ok?: boolean; error?: string }
				| undefined;
			if (res && res.ok === false) {
				throw new Error(res.error || t("agents.botActivityError"));
			}
			void fetchPage();
		} catch (err) {
			pushActionToast({
				kind: "error",
				message: t("agents.botActivityError"),
				details: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setStoppingIds(prev => {
				const next = new Set(prev);
				next.delete(helperId);
				return next;
			});
		}
	};

	const handleRowClick = (item: BotActivityItem): void => {
		if (!item.target) return;
		if (item.target.type === "turn") {
			onJumpToTurn?.(item.target.sessionId, item.target.entryId);
			return;
		}
		setExpandedRecapId(prev => (prev === item.id ? null : item.id));
	};

	const renderRow = (item: BotActivityItem, pinned: boolean): ReactNode => {
		const isStopping = item.helperId ? stoppingIds.has(item.helperId) : false;
		const recapOpen = expandedRecapId === item.id && item.target?.type === "recap";
		return (
			<div key={item.id} className="bm-activity-item" data-activity-id={item.id} data-status={item.status}>
				<div className="bm-activity-row">
					<button
						type="button"
						className="bm-activity-row-hit"
						data-clickable={item.target ? "" : undefined}
						aria-expanded={item.target?.type === "recap" ? recapOpen : undefined}
						onClick={() => handleRowClick(item)}
					>
						<span className={`bm-activity-tile${pinned ? " bm-activity-tile--running" : ""}`}>
							{itemIcon(item)}
						</span>
						<span className="bm-activity-main">
							<span className="bm-activity-top">
								<span className="bm-activity-title" title={item.title}>
									{item.title}
								</span>
								{!pinned && <span className="bm-activity-tag">{kindLabel(item.kind)}</span>}
							</span>
							{item.summary ? (
								<span className="bm-activity-summary" title={item.summary}>
									{item.summary}
								</span>
							) : null}
							<span className="bm-activity-meta">
								{item.routeLabel ? <span className="bm-activity-route">{item.routeLabel}</span> : null}
								<span className="bm-activity-time">
									{pinned && item.durationMs !== undefined
										? fmtDuration(item.durationMs)
										: formatClock(item.timestamp)}
								</span>
								{!pinned && item.durationMs !== undefined ? (
									<span className="bm-activity-dur">{fmtDuration(item.durationMs)}</span>
								) : null}
								{item.status === "failed" ? (
									<span className="bm-activity-status--failed">{t("agents.botActivityStatusFailed")}</span>
								) : item.status === "stopped" ? (
									<span className="bm-activity-status--stopped">{t("agents.botActivityStatusStopped")}</span>
								) : null}
							</span>
						</span>
					</button>
					{pinned && item.helperId ? (
						<button
							type="button"
							className="bm-activity-stop"
							disabled={isStopping}
							onClick={() => void handleStopHelper(item.helperId!)}
						>
							<Square size={10} aria-hidden="true" />{" "}
							{isStopping ? t("agents.botActivityStopping") : t("agents.botActivityStop")}
						</button>
					) : null}
				</div>
				{recapOpen && item.target?.type === "recap" ? (
					<div className="bm-activity-recap">
						<div className="bm-activity-recap-text">{item.target.detail}</div>
						{item.target.artifactPaths && item.target.artifactPaths.length > 0 ? (
							<div className="bm-activity-artifacts">
								<span className="bm-activity-artifacts-label">{t("agents.botActivityRecapArtifacts")}</span>
								{item.target.artifactPaths.map(filePath => (
									<button
										key={filePath}
										type="button"
										className="bm-activity-artifact"
										onClick={() => onOpenFileInPanel?.(filePath)}
									>
										{filePath}
									</button>
								))}
							</div>
						) : null}
					</div>
				) : null}
			</div>
		);
	};

	return (
		<div className="bm-activity" data-bot-activity={botId}>
			<div className="bm-activity-toolbar">
				<div className="bm-activity-filters" role="tablist" aria-label={t("agents.botManageTabActivity")}>
					{FILTER_OPTIONS.map(opt => (
						<button
							key={opt.id}
							type="button"
							role="tab"
							aria-selected={filter === opt.id}
							className={`bm-activity-filter${filter === opt.id ? " bm-activity-filter--active" : ""}`}
							onClick={() => setFilter(opt.id)}
						>
							{t(opt.labelKey)}
						</button>
					))}
				</div>
				{running.length > 0 || filter === "helper" ? (
					<span className="bm-activity-cap">
						{t("agents.botActivityCapHint", { max: String(BOT_HELPER_MAX_ACTIVE) })}
					</span>
				) : null}
			</div>

			{running.length > 0 && (
				<section className="bm-activity-group bm-activity-group--running">
					<div className="bm-activity-group-head bm-activity-group-head--static">
						<span className="bm-activity-pulse" aria-hidden="true" />
						<span className="bm-activity-group-title">
							{t("agents.botActivityInProgress", { count: String(running.length) })}
						</span>
					</div>
					<div className="bm-activity-list">{running.map(item => renderRow(item, true))}</div>
				</section>
			)}

			{error ? (
				<div className="bm-activity-state">
					<span className="bm-activity-error">{error}</span>
					<button type="button" className="bm-activity-more" onClick={() => void fetchPage()}>
						{t("agents.botActivityRetry")}
					</button>
				</div>
			) : loading && items.length === 0 && running.length === 0 ? (
				<div className="bm-activity-state">{t("agents.botActivityLoading")}</div>
			) : dayGroups.length === 0 && running.length === 0 ? (
				<div className="bm-activity-state">{t("agents.botActivityEmpty")}</div>
			) : (
				dayGroups.map(group => {
					const open = openDays.has(group.key);
					return (
						<section key={group.key} className="bm-activity-group" data-day-key={group.key}>
							<button
								type="button"
								className="bm-activity-group-head"
								aria-expanded={open}
								onClick={() => toggleDay(group.key)}
							>
								<ChevronDown
									size={13}
									className={`bm-activity-chev${open ? " bm-activity-chev--open" : ""}`}
									aria-hidden="true"
								/>
								<span className="bm-activity-group-title">{group.label}</span>
								<span className="bm-activity-group-count">{group.items.length}</span>
							</button>
							{open ? (
								<div className="bm-activity-list">{group.items.map(item => renderRow(item, false))}</div>
							) : null}
						</section>
					);
				})
			)}

			{nextBefore !== undefined && (
				<button
					type="button"
					className="bm-activity-more"
					disabled={loadingMore}
					onClick={() => void fetchPage({ beforeTimestamp: nextBefore, append: true })}
				>
					{loadingMore ? t("agents.botActivityLoading") : t("agents.botActivityLoadMore")}
				</button>
			)}
		</div>
	);
}

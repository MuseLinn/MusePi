import { t, useLocale } from "@musepi/client-core";
import {
	SessionList,
	type SessionListNode,
	type SessionStatus,
} from "@musepi/client-ui-sidebar/src/client/SessionList";
import type { ReactNode } from "react";
import { memo, useMemo } from "react";

/** Bucket a timestamp into a date-group label (ZCode groups tab). */
function dateGroup(ts: string): string {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return "";
	const now = new Date();
	const startOfDay = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
	if (days <= 0) return t("settings.today");
	if (days === 1) return t("settings.yesterday");
	if (days <= 7) return t("settings.last7Days");
	return t("settings.earlier");
}

const GROUP_ORDER = ["today", "yesterday", "last 7 days", "earlier"];

/**
 * Date-grouped **会话列表**(ZCode groups tab):sessions bucketed into
 * today / yesterday / last 7 days / earlier, each with a section header.
 * Each group renders the shared SessionList for its roots.
 *
 * ⚠️ 命名:这是会话列表按日期分组,**不是消息树**(TUI `/tree` 语义)。
 * 会话内消息树的构建与载体是 `lib/message-tree.ts`(buildMessageTree)——
 * 轨迹面板未来的「时间线/分支树」切换与 TUI `/trace` 共用它。
 */
function GroupedSessionListInner({
	nodes,
	selectedId,
	onSelect,
	onContextMenu,
	unread,
	failed,
	pausedIds,
	workingIds,
	needsYouIds,
	statuses,
	manualTags,
	emojis,
	searchQuery,
	retitlingId,
	onRenameSession,
}: {
	nodes: SessionListNode[];
	selectedId: string | null;
	onSelect(id: string): void;
	onContextMenu?(sessionId: string, x: number, y: number): void;
	unread?: ReadonlySet<string>;
	/** Unread ids whose latest completed turn failed (host read state). */
	failed?: ReadonlySet<string>;
	pausedIds?: ReadonlySet<string>;
	workingIds?: ReadonlySet<string>;
	/** Sessions that owe the person something — forwarded to the rows. */
	needsYouIds?: ReadonlySet<string>;
	/** Session id whose title an AI rename is generating — forwarded so that
	 *  row shows its spinner. */
	retitlingId?: string | null;
	/** Lifecycle status per session id — tints member rows' left square. */
	statuses?: ReadonlyMap<string, SessionStatus>;
	/** User-assigned color per session id (manual override of status). */
	manualTags?: ReadonlyMap<string, SessionStatus>;
	emojis?: ReadonlyMap<string, string>;
	/** Active session-search query — forwarded so matched titles are marked. */
	searchQuery?: string;
	onRenameSession?(id: string, title: string): void;
}): ReactNode {
	// t() reads the locale store non-reactively — subscribe so a language
	// switch re-buckets the date-group labels through the memo below.
	const locale = useLocale();
	// Bucketing memoized on the node list (locale in the deps for the same
	// non-reactive t() reason): a sidebar re-render for unrelated state must
	// not re-group every session before the memoized SessionList even gets
	// to compare props.
	const groups = useMemo(() => {
		const buckets = new Map<string, SessionListNode[]>();
		for (const n of nodes) {
			// Bucket by LAST-ACTIVITY (openchamber `time.updated` parity, the same
			// key the in-group SessionList sorts by): a session created last week
			// but resumed today belongs under "today", not "earlier" (creation
			// time). Fall back to the creation timestamp for old daemons.
			const g = dateGroup(n.entry.updatedAt ?? n.entry.timestamp) || "earlier";
			const list = buckets.get(g) ?? [];
			list.push(n);
			buckets.set(g, list);
		}
		return buckets;
	}, [nodes, locale]);
	const ordered = GROUP_ORDER.filter(g => groups.has(g)).concat(
		[...groups.keys()].filter(g => !GROUP_ORDER.includes(g)),
	);
	if (ordered.length === 0) {
		// An active search already states its own result (count / no-match copy),
		// and its matches may sit in other sections (pinned, 定时任务) — the
		// empty-workspace fallback would contradict that.
		if (searchQuery?.trim()) return null;
		return <p className="px-2 py-4 text-[13px] text-[var(--color-text-faint)]">{t("transcript.noSessionsYet")}</p>;
	}
	return (
		<>
			{ordered.map(g => (
				<div key={g} className="mb-1.5">
					{/* ZCode group header: sentence case, low-contrast, generous
					 * spacing — no uppercase, no bright text. */}
					<div className="gui-group-label px-2 pb-1 pt-2.5">{g}</div>
					<SessionList
						nodes={groups.get(g)!}
						selectedId={selectedId}
						onSelect={onSelect}
						onContextMenu={onContextMenu}
						unread={unread}
						failed={failed}
						pausedIds={pausedIds}
						workingIds={workingIds}
						needsYouIds={needsYouIds}
						statuses={statuses}
						manualTags={manualTags}
						emojis={emojis}
						onRenameSession={onRenameSession}
						searchQuery={searchQuery}
						retitlingId={retitlingId}
					/>
				</div>
			))}
		</>
	);
}

/**
 * Memoized like SessionList: the sidebar re-renders constantly (poll merges,
 * menu state, keystrokes), and neither the bucketing nor the group shells
 * need to move until the node list or one of the row-marker sets changes.
 */
export const GroupedSessionList = memo(GroupedSessionListInner);

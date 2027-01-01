import { t, useLocale } from "@musepi/client-core";
import type { InlineRemoteSessionItem } from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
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
	subtitles,
	searchQuery,
	retitlingId,
	onRenameSession,
	inlineRemoteItems,
	activeHostLabel,
	onOpenRemoteSession,
	onRemoteContextMenu,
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
	/** Lifecycle status per session id (kept for caller compatibility). */
	statuses?: ReadonlyMap<string, SessionStatus>;
	/** User-assigned color per session id (kept for caller compatibility). */
	manualTags?: ReadonlyMap<string, SessionStatus>;
	emojis?: ReadonlyMap<string, string>;
	/** Optional muted project subtitle per session id. */
	subtitles?: ReadonlyMap<string, string>;
	/** Active session-search query — forwarded so matched titles are marked. */
	searchQuery?: string;
	onRenameSession?(id: string, title: string): void;
	/** Cross-host sessions merged into the date-grouped view (Orca/VS Code parity). */
	inlineRemoteItems?: readonly InlineRemoteSessionItem[];
	/** Active host label shown when date groups mix multiple hosts. */
	activeHostLabel?: string;
	onOpenRemoteSession?(hostId: string, sessionId: string): void;
	onRemoteContextMenu?(item: InlineRemoteSessionItem, x: number, y: number): void;
}): ReactNode {
	// t() reads the locale store non-reactively — subscribe so a language
	// switch re-buckets the date-group labels through the memo below.
	const locale = useLocale();
	// Bucketing memoized on the node list (locale in the deps for the same
	// non-reactive t() reason): a sidebar re-render for unrelated state must
	// not re-group every session before the memoized SessionList even gets
	// to compare props.
	const groups = useMemo(() => {
		const buckets = new Map<string, { nodes: SessionListNode[]; remote: InlineRemoteSessionItem[] }>();
		const ensure = (g: string) => {
			let bucket = buckets.get(g);
			if (!bucket) {
				bucket = { nodes: [], remote: [] };
				buckets.set(g, bucket);
			}
			return bucket;
		};
		for (const n of nodes) {
			const g = dateGroup(n.entry.updatedAt ?? n.entry.timestamp) || t("settings.earlier");
			ensure(g).nodes.push(n);
		}
		for (const item of inlineRemoteItems ?? []) {
			const iso = new Date(item.session.updatedAt || Date.now()).toISOString();
			const g = dateGroup(iso) || t("settings.earlier");
			ensure(g).remote.push(item);
		}
		return buckets;
	}, [nodes, inlineRemoteItems, locale]);
	const localizedOrder = [
		t("settings.today"),
		t("settings.yesterday"),
		t("settings.last7Days"),
		t("settings.earlier"),
		...GROUP_ORDER,
	];
	const ordered = localizedOrder
		.filter((g, i) => localizedOrder.indexOf(g) === i && groups.has(g))
		.concat([...groups.keys()].filter(g => !localizedOrder.includes(g)));
	if (ordered.length === 0) {
		if (searchQuery?.trim()) return null;
		return <p className="px-2 py-4 text-[13px] text-[var(--color-text-faint)]">{t("transcript.noSessionsYet")}</p>;
	}
	return (
		<>
			{ordered.map(g => {
				const bucket = groups.get(g)!;
				return (
					<div key={g} className="gui-session-group">
						<div className="gui-group-label">
							<span className="gui-group-label-text">{g}</span>
							<span className="gui-group-count">{bucket.nodes.length + bucket.remote.length}</span>
						</div>
						<SessionList
							nodes={bucket.nodes}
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
							subtitles={subtitles}
							onRenameSession={onRenameSession}
							searchQuery={searchQuery}
							retitlingId={retitlingId}
							inlineRemoteItems={bucket.remote.length > 0 ? bucket.remote : undefined}
							activeHostLabel={
								bucket.nodes.length > 0 && (inlineRemoteItems?.length ?? 0) > 0 ? activeHostLabel : undefined
							}
							onOpenRemoteSession={onOpenRemoteSession}
							onRemoteContextMenu={onRemoteContextMenu}
						/>
					</div>
				);
			})}
		</>
	);
}

/**
 * Memoized like SessionList: the sidebar re-renders constantly (poll merges,
 * menu state, keystrokes), and neither the bucketing nor the group shells
 * need to move until the node list or one of the row-marker sets changes.
 */
export const GroupedSessionList = memo(GroupedSessionListInner);

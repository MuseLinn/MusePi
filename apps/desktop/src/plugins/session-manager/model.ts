import type { SessionLifecycle, SessionListRow } from "./types";

/**
 * Pure view-model for the 会话管理 page: session.list rows + the local archive
 * store become one lane-classified, sortable, filterable, paginated row set.
 * Kept out of the component so selection rules (lane classification, status
 * precedence, project/bot identity, null-last time ordering, page clamping)
 * are unit-testable without a DOM.
 */

/** One archived session's archive time, keyed by session id. */
export type ArchivedTimes = ReadonlyMap<string, number>;

/** Ownership lane separating workbench projects, bots, and shared rooms. */
export type SessionLane = "project" | "bot" | "group";

export type LaneFilter = "all" | SessionLane;

/** 进行中 / 已完成 / 已归档 — the archive store wins over live activity. */
type SessionStatus = "running" | "completed" | "archived";

/** Why a finished conversation stopped — the wire shape's own union, named
 *  for the view axis it drives (normal completion, cut-off turn, user abort,
 *  error, or a read still in flight). */
export type SessionOutcome = SessionLifecycle;

export type StatusFilter = "all" | SessionStatus;

export type SessionSortKey = "title" | "project" | "status" | "updatedAt" | "messageCount";

export interface SessionSort {
	key: SessionSortKey;
	dir: "asc" | "desc";
}

export interface SessionFilters {
	lane: LaneFilter;
	/** Full cwd path, {@link PROJECT_ALL} or {@link PROJECT_NONE}. */
	project: string;
	/** Bot owner id/name, or {@link BOT_ALL}. */
	bot: string;
	status: StatusFilter;
	/** Activity window in days; 0 = any time. */
	days: number;
	query: string;
}

export interface SessionView {
	id: string;
	lane: SessionLane;
	/** Stored/auto title, else an id prefix (the session list's own fallback). */
	title: string;
	cwd: string | null;
	/** Basename label from projectLabels for workbench sessions; empty for bot/group lanes. */
	project: string;
	/** Bot or room id when known (or legacy synthetic folder id). */
	ownerId: string | null;
	/** Resolved bot/room display name; empty for workbench sessions. */
	ownerName: string;
	/** True when a group-lane row represents a two-bot direct message. */
	isDm: boolean;
	model: string | null;
	source: string | null;
	agentCount: number;
	status: SessionStatus;
	/** Why the session stopped; null while running or archived (archive time
	 *  replaces it in the status column). */
	outcome: SessionOutcome | null;
	/** Last activity, ISO (falls back to the creation timestamp). */
	updatedAt: string | null;
	/** Completion/archive time; null while the session is still running. */
	completedAt: string | null;
	archivedAt: number | null;
	messageCount: number;
}

/** "All projects" sentinel — a cwd can never be an asterisk. */
export const PROJECT_ALL = "*";
/** Sessions with no cwd: one bucket, distinct from "all". */
export const PROJECT_NONE = "";
/** "All bots" sentinel — matches any bot owner in the bot lane. */
export const BOT_ALL = "*";

const PAGE_SIZE = 20;

const DAY_MS = 86_400_000;

const LEGACY_GROUP_DIR = /^group-[0-9a-f]{6,}/i;
const LEGACY_BOT_DIR = /^bot-[0-9a-f]{6,}/i;

function parsed(value: string | undefined | null): number | null {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function basenameOf(rawPath: string): string {
	const trimmed = rawPath.replace(/[\\/]+$/, "");
	const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function titleOf(row: SessionListRow): string {
	const title = typeof row.title === "string" ? row.title.trim() : "";
	return title.length > 0 ? title : row.id.slice(0, 10);
}

/** Classify a `session.list` row into workbench (`project`), `bot`, or `group`.
 *  Uses daemon ownership markers first, falling back to legacy `bot-*`/`group-*`
 *  folder basenames only when all explicit lane fields are absent. */
export function laneOfRow(row: SessionListRow): SessionLane {
	if (row.kind === "group" || row.owner?.kind === "group" || row.agentRole?.id === "group") {
		return "group";
	}
	if (row.kind === "bot" || row.owner?.kind === "bot" || row.agentRole?.id === "bot") {
		return "bot";
	}
	const hasExplicitLane = row.kind !== undefined || row.owner?.kind !== undefined || row.agentRole?.id !== undefined;
	if (!hasExplicitLane && typeof row.cwd === "string" && row.cwd.length > 0) {
		const base = basenameOf(row.cwd);
		if (LEGACY_GROUP_DIR.test(base)) return "group";
		if (LEGACY_BOT_DIR.test(base)) return "bot";
	}
	return "project";
}

/** Strip provider prefix for compact chip display while preserving full id in tooltip. */
export function shortModelLabel(model: string | null): string | null {
	if (!model) return null;
	const trimmed = model.trim();
	if (trimmed.length === 0) return null;
	const slash = trimmed.lastIndexOf("/");
	return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

/** Build the page's row set: auxiliary sessions (subagents/advisors) are
 *  navigation details of their parent, not managed conversations. */
export function buildSessionViews(
	rows: readonly SessionListRow[],
	archived: ArchivedTimes,
	labels: ReadonlyMap<string, string>,
): SessionView[] {
	const views: SessionView[] = [];
	for (const row of rows) {
		if (row.subagent === true || row.advisor === true) continue;
		const lane = laneOfRow(row);
		const updatedMs = parsed(row.updatedAt) ?? parsed(row.timestamp);
		const updatedAt = updatedMs === null ? null : iso(updatedMs);
		const archivedAt = archived.get(row.id) ?? null;
		const status: SessionStatus = archivedAt !== null ? "archived" : row.working === true ? "running" : "completed";
		// Archived rows show when they were archived; a completed row's last
		// activity IS its completion time, and a running row has none yet.
		const completedAt =
			status === "archived"
				? archivedAt !== null && archivedAt > 0
					? iso(archivedAt)
					: updatedAt
				: status === "completed"
					? updatedAt
					: null;
		const cwd = typeof row.cwd === "string" && row.cwd.length > 0 ? row.cwd : null;
		const legacyOwnerId =
			lane !== "project" &&
			cwd !== null &&
			(LEGACY_BOT_DIR.test(basenameOf(cwd)) || LEGACY_GROUP_DIR.test(basenameOf(cwd)))
				? basenameOf(cwd)
				: null;
		const ownerId = lane === "project" ? null : (row.owner?.id ?? row.agentRole?.ownerId ?? legacyOwnerId ?? null);
		const roleName = typeof row.agentRole?.name === "string" ? row.agentRole.name.trim() : "";
		const title = titleOf(row);
		const ownerName = lane === "project" ? "" : roleName.length > 0 ? roleName : title;
		const model = typeof row.model === "string" && row.model.trim().length > 0 ? row.model.trim() : null;
		const source = typeof row.source === "string" && row.source.trim().length > 0 ? row.source.trim() : null;
		const agentCount =
			typeof row.agentCount === "number" && Number.isFinite(row.agentCount) && row.agentCount > 0
				? Math.floor(row.agentCount)
				: 0;
		views.push({
			id: row.id,
			lane,
			title,
			cwd,
			project: lane === "project" && cwd !== null ? (labels.get(cwd) ?? cwd) : "",
			ownerId,
			ownerName,
			isDm: lane === "group" && row.agentRole?.dm === true,
			model,
			source,
			agentCount,
			status,
			outcome: status === "completed" ? (row.status ?? null) : null,
			updatedAt,
			completedAt,
			archivedAt,
			messageCount: typeof row.messageCount === "number" ? row.messageCount : 0,
		});
	}
	return views;
}

/** Counts per lane across all visible session views. */
export function laneCounts(views: readonly SessionView[]): {
	all: number;
	project: number;
	bot: number;
	group: number;
} {
	let project = 0;
	let bot = 0;
	let group = 0;
	for (const view of views) {
		if (view.lane === "bot") bot += 1;
		else if (view.lane === "group") group += 1;
		else project += 1;
	}
	return { all: views.length, project, bot, group };
}

/** Distinct workbench projects in display order — bot/room directories never enter. */
export function projectOptions(views: readonly SessionView[]): Array<{ value: string; label: string; count: number }> {
	const byCwd = new Map<string, { label: string; count: number }>();
	let none = 0;
	for (const view of views) {
		if (view.lane !== "project") continue;
		if (view.cwd === null) {
			none += 1;
			continue;
		}
		const entry = byCwd.get(view.cwd);
		if (entry) entry.count += 1;
		else byCwd.set(view.cwd, { label: view.project, count: 1 });
	}
	const options = [...byCwd.entries()]
		.map(([value, entry]) => ({ value, label: entry.label, count: entry.count }))
		.sort((a, b) => compareText(a.label, b.label) || compareText(a.value, b.value));
	if (none > 0) options.push({ value: PROJECT_NONE, label: "", count: none });
	return options;
}

/** Distinct bots in display order for filtering inside the Bot lane. */
export function botOptions(views: readonly SessionView[]): Array<{ value: string; label: string; count: number }> {
	const byBot = new Map<string, { label: string; count: number }>();
	for (const view of views) {
		if (view.lane !== "bot") continue;
		const key = view.ownerId ?? view.ownerName;
		if (!key) continue;
		const label = view.ownerName || key;
		const entry = byBot.get(key);
		if (entry) entry.count += 1;
		else byBot.set(key, { label, count: 1 });
	}
	return [...byBot.entries()]
		.map(([value, entry]) => ({ value, label: entry.label, count: entry.count }))
		.sort((a, b) => compareText(a.label, b.label) || compareText(a.value, b.value));
}

/** Title / project / owner / model / path / id match for the search box.
 *  Message-body matches come from `session.search` and are unioned by the page. */
export function matchesSessionText(view: SessionView, rawQuery: string): boolean {
	const query = rawQuery.trim().toLowerCase();
	if (query.length === 0) return true;
	return (
		view.title.toLowerCase().includes(query) ||
		view.project.toLowerCase().includes(query) ||
		view.ownerName.toLowerCase().includes(query) ||
		(view.model?.toLowerCase().includes(query) ?? false) ||
		(view.cwd?.toLowerCase().includes(query) ?? false) ||
		view.id.toLowerCase().includes(query)
	);
}

export function filterViews(views: readonly SessionView[], filters: SessionFilters, now: number): SessionView[] {
	const cutoff = filters.days > 0 ? now - filters.days * DAY_MS : null;
	return views.filter(view => {
		if (filters.lane !== "all" && view.lane !== filters.lane) return false;
		if ((filters.lane === "project" || filters.lane === "all") && filters.project !== PROJECT_ALL) {
			if (view.lane !== "project" || (view.cwd ?? PROJECT_NONE) !== filters.project) return false;
		}
		if (filters.lane === "bot" && filters.bot !== BOT_ALL) {
			if ((view.ownerId ?? view.ownerName) !== filters.bot) return false;
		}
		if (filters.status !== "all" && view.status !== filters.status) return false;
		if (cutoff !== null) {
			const last = parsed(view.updatedAt);
			if (last === null || last < cutoff) return false;
		}
		return matchesSessionText(view, filters.query);
	});
}

const STATUS_RANK: Record<SessionStatus, number> = { running: 0, completed: 1, archived: 2 };

function compareText(a: string, b: string): number {
	const left = a.toLowerCase();
	const right = b.toLowerCase();
	return left < right ? -1 : left > right ? 1 : 0;
}

/** Null/absent times always sink to the bottom; direction only applies to
 *  real values so "oldest first" never puts unknown dates on top. */
function compareTime(a: string | null, b: string | null, dir: "asc" | "desc"): number {
	const left = parsed(a);
	const right = parsed(b);
	if (left === null && right === null) return 0;
	if (left === null) return 1;
	if (right === null) return -1;
	return dir === "asc" ? left - right : right - left;
}

export function sortViews(views: readonly SessionView[], sort: SessionSort): SessionView[] {
	const sorted = [...views];
	sorted.sort((a, b) => {
		let result = 0;
		switch (sort.key) {
			case "title":
				result = compareText(a.title, b.title);
				break;
			case "project":
				result = compareText(a.project || a.ownerName, b.project || b.ownerName);
				break;
			case "status":
				result = STATUS_RANK[a.status] - STATUS_RANK[b.status];
				break;
			case "messageCount":
				result = a.messageCount - b.messageCount;
				break;
			case "updatedAt":
				result = compareTime(a.updatedAt, b.updatedAt, sort.dir);
				break;
		}
		if (sort.dir === "desc" && sort.key !== "updatedAt") result = -result;
		return result || compareText(a.id, b.id);
	});
	return sorted;
}

export function pageTotal(total: number, size = PAGE_SIZE): number {
	return Math.max(1, Math.ceil(total / size));
}

export function clampPage(page: number, total: number, size = PAGE_SIZE): number {
	return Math.min(Math.max(1, page), pageTotal(total, size));
}

export function pageSlice<T>(items: readonly T[], page: number, size = PAGE_SIZE): T[] {
	const start = (page - 1) * size;
	return items.slice(start, start + size);
}

/** Toggle one header/row checkbox target over a page of ids. */
export function toggleAll(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
	const next = new Set(selected);
	const allSelected = ids.length > 0 && ids.every(id => next.has(id));
	for (const id of ids) {
		if (allSelected) next.delete(id);
		else next.add(id);
	}
	return next;
}

/** MM-DD HH:mm (the year appears only for a different year) — dense enough
 *  for a metadata line, unambiguous enough to scan. */
export function formatSessionTime(value: string | null, now = new Date()): string {
	const ms = parsed(value);
	if (ms === null) return "—";
	const date = new Date(ms);
	const sameYear = date.getFullYear() === now.getFullYear();
	return date.toLocaleString(undefined, {
		...(sameYear ? {} : { year: "numeric" }),
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});
}

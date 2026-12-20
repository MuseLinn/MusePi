import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	type CaldavFetch,
	caldavDeleteEvent,
	caldavDiscoverCalendars,
	caldavPutEvent,
	caldavSyncCalendar,
	type DiscoveredCaldavCalendar,
} from "../caldav";
import { type ExportableCronTask, type ExternalCalendarEvent, exportIcsCalendar, parseIcsEvents } from "../ics";
import type { DaemonService } from "./types";

/**
 * AgendaService — 任务中心日历事项（Agenda / Todo）与外部 ICS 日历订阅服务（L2 宿主服务）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `agenda.list` / `agenda.upsert` / `agenda.toggle` / `agenda.delete` /
 *   `agenda.feedAdd` / `agenda.feedSync` / `agenda.feedDelete` / `agenda.exportIcs`。
 * - 输出：`<agentDir>/agenda.json` 持久化落盘；变更经 `onAgendaChanged` 广播
 *   `agenda.changed` 给所有已连客户端；导出标准 RFC 5545 `.ics` 文本。
 * - 生命周期：`start` 加载磁盘数据并启动 30 分钟订阅刷新定时器；`stop` 清除定时器。
 */

export interface AgendaItem {
	id: string;
	title: string;
	/** Local date `YYYY-MM-DD`. */
	date: string;
	/** Optional local time `HH:mm`. */
	time?: string;
	notes?: string;
	done: boolean;
	doneAt?: number;
	/** Linked CalDAV calendar + UID when pushed to an external calendar (prevents duplicates). */
	externalFeedId?: string;
	externalUid?: string;
	createdAt: number;
	updatedAt: number;
}

export type CalendarFeedKind = "ics" | "caldav";

export interface CalendarFeed {
	id: string;
	name: string;
	/** "ics" = read-only feed; "caldav" = bidirectional CalDAV collection. */
	kind?: CalendarFeedKind;
	url: string;
	username?: string;
	/** Reference into CredentialService; password is never persisted in agenda.json. */
	credentialId?: string;
	ctag?: string;
	color?: string;
	enabled: boolean;
	lastSyncAt?: number;
	lastError?: string;
	events: ExternalCalendarEvent[];
}

interface AgendaStoreFile {
	version: 1;
	items: AgendaItem[];
	feeds: CalendarFeed[];
}

export interface AgendaCredentialStore {
	set(params: { id?: string; label: string; kind: "basic"; secret: string }): Promise<{ credential: { id: string } }>;
	resolve(id: string): Promise<string | undefined>;
	delete(params: { id: string }): Promise<unknown>;
}

export interface AgendaServiceDeps {
	agentDir(): string;
	onAgendaChanged(): void;
	listTasks?(): readonly ExportableCronTask[];
	credentials?(): AgendaCredentialStore | undefined;
	fetchText?(url: string): Promise<string>;
	caldavFetch?: CaldavFetch;
}

const FEED_COLORS = ["#3B82F6", "#10B981", "#F59E0B", "#EC4899", "#8B5CF6", "#06B6D4"] as const;
const FEED_REFRESH_INTERVAL_MS = 30 * 60_000;
const FEED_FETCH_TIMEOUT_MS = 12_000;

function normalizeFeedUrl(raw: string): string {
	const trimmed = raw.trim();
	const normalized = trimmed.replace(/^webcals?:\/\//i, "https://");
	let parsed: URL;
	try {
		parsed = new URL(normalized);
	} catch {
		throw new Error("Invalid calendar URL");
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("Calendar URL must use http://, https://, or webcal://");
	}
	return parsed.toString();
}

function validIsoDate(raw: unknown): string {
	if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
		throw new Error("date must be YYYY-MM-DD");
	}
	return raw.trim();
}

function validTimeHm(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	if (typeof raw !== "string" || !/^\d{2}:\d{2}$/.test(raw.trim())) {
		throw new Error("time must be HH:mm");
	}
	return raw.trim();
}

async function defaultFetchText(url: string): Promise<string> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FEED_FETCH_TIMEOUT_MS);
	try {
		const res = await fetch(url, {
			signal: controller.signal,
			headers: { Accept: "text/calendar, text/plain;q=0.9, */*;q=0.5" },
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	} finally {
		clearTimeout(timer);
	}
}

export class AgendaService implements DaemonService {
	readonly key = "agenda";
	readonly routes = {
		"agenda.list": "list",
		"agenda.upsert": "upsert",
		"agenda.toggle": "toggle",
		"agenda.delete": "deleteItem",
		"agenda.caldavDiscover": "caldavDiscover",
		"agenda.feedAdd": "feedAdd",
		"agenda.feedSync": "feedSync",
		"agenda.feedDelete": "feedDelete",
		"agenda.eventUpsert": "eventUpsert",
		"agenda.eventDelete": "eventDelete",
		"agenda.exportIcs": "exportIcs",
	} as const;

	readonly #deps: AgendaServiceDeps;
	#items: AgendaItem[] = [];
	#feeds: CalendarFeed[] = [];
	#loaded = false;
	#timer: ReturnType<typeof setInterval> | null = null;

	constructor(deps: AgendaServiceDeps) {
		this.#deps = deps;
	}

	start(): void {
		this.#ensureLoaded();
		if (this.#feeds.some(f => f.enabled)) {
			void this.feedSync({}).catch(() => {});
		}
		this.#timer = setInterval(() => {
			if (this.#feeds.some(f => f.enabled)) {
				void this.feedSync({}).catch(() => {});
			}
		}, FEED_REFRESH_INTERVAL_MS);
		this.#timer.unref?.();
	}

	stop(): void {
		if (this.#timer) {
			clearInterval(this.#timer);
			this.#timer = null;
		}
	}

	#storePath(): string {
		return path.join(this.#deps.agentDir(), "agenda.json");
	}

	#ensureLoaded(): void {
		if (this.#loaded) return;
		this.#loaded = true;
		try {
			const raw = fs.readFileSync(this.#storePath(), "utf-8");
			const parsed = JSON.parse(raw) as Partial<AgendaStoreFile>;
			this.#items = Array.isArray(parsed.items) ? parsed.items : [];
			this.#feeds = Array.isArray(parsed.feeds) ? parsed.feeds : [];
		} catch {
			this.#items = [];
			this.#feeds = [];
		}
	}

	#save(): void {
		const target = this.#storePath();
		fs.mkdirSync(path.dirname(target), { recursive: true });
		const payload: AgendaStoreFile = {
			version: 1,
			items: this.#items,
			feeds: this.#feeds,
		};
		fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
	}

	#sortedItems(): AgendaItem[] {
		return [...this.#items].sort((a, b) => {
			if (a.date !== b.date) return a.date.localeCompare(b.date);
			if (a.done !== b.done) return a.done ? 1 : -1;
			return (a.time ?? "99:99").localeCompare(b.time ?? "99:99") || a.createdAt - b.createdAt;
		});
	}

	/** Strip daemon-only `rawIcs` before sending feeds over wire. */
	#wireFeeds(): CalendarFeed[] {
		return this.#feeds.map(f => ({
			...f,
			events: f.events.map(({ rawIcs: _raw, ...rest }) => rest),
		}));
	}

	list(): { items: AgendaItem[]; feeds: CalendarFeed[] } {
		this.#ensureLoaded();
		return { items: this.#sortedItems(), feeds: this.#wireFeeds() };
	}

	upsert(params: Record<string, unknown>): { item: AgendaItem; items: AgendaItem[] } {
		this.#ensureLoaded();
		const title = typeof params.title === "string" ? params.title.trim() : "";
		if (!title) throw new Error("agenda.upsert: title is required");
		const date = validIsoDate(params.date);
		const time = validTimeHm(params.time);
		const notes = typeof params.notes === "string" && params.notes.trim() ? params.notes.trim() : undefined;
		const now = Date.now();
		const id = typeof params.id === "string" && params.id.trim() ? params.id.trim() : "";
		const existing = id ? this.#items.find(x => x.id === id) : undefined;
		let item: AgendaItem;
		if (existing) {
			const done = typeof params.done === "boolean" ? params.done : existing.done;
			item = {
				...existing,
				title,
				date,
				...(time ? { time } : { time: undefined }),
				...(notes ? { notes } : { notes: undefined }),
				done,
				doneAt: done ? (existing.doneAt ?? now) : undefined,
				updatedAt: now,
			};
			this.#items = this.#items.map(x => (x.id === existing.id ? item : x));
		} else {
			const done = params.done === true;
			item = {
				id: `ag-${crypto.randomUUID().slice(0, 8)}`,
				title,
				date,
				...(time ? { time } : {}),
				...(notes ? { notes } : {}),
				done,
				...(done ? { doneAt: now } : {}),
				createdAt: now,
				updatedAt: now,
			};
			this.#items.push(item);
		}
		this.#save();
		this.#deps.onAgendaChanged();
		return { item, items: this.#sortedItems() };
	}

	toggle(params: Record<string, unknown>): { item: AgendaItem; items: AgendaItem[] } {
		this.#ensureLoaded();
		const id = typeof params.id === "string" ? params.id.trim() : "";
		const existing = this.#items.find(x => x.id === id);
		if (!existing) throw new Error(`agenda.toggle: unknown item "${id}"`);
		const now = Date.now();
		const done = typeof params.done === "boolean" ? params.done : !existing.done;
		const item: AgendaItem = {
			...existing,
			done,
			doneAt: done ? now : undefined,
			updatedAt: now,
		};
		this.#items = this.#items.map(x => (x.id === id ? item : x));
		this.#save();
		this.#deps.onAgendaChanged();
		return { item, items: this.#sortedItems() };
	}

	deleteItem(params: Record<string, unknown>): { ok: true; items: AgendaItem[] } {
		this.#ensureLoaded();
		const id = typeof params.id === "string" ? params.id.trim() : "";
		const before = this.#items.length;
		this.#items = this.#items.filter(x => x.id !== id);
		if (this.#items.length !== before) {
			this.#save();
			this.#deps.onAgendaChanged();
		}
		return { ok: true, items: this.#sortedItems() };
	}

	async #resolveCaldavAuth(feed: CalendarFeed): Promise<{ username: string; password: string }> {
		const username = feed.username?.trim() ?? "";
		if (!username || !feed.credentialId) {
			throw new Error("CalDAV calendar is missing credentials");
		}
		const store = this.#deps.credentials?.();
		const password = store ? await store.resolve(feed.credentialId) : undefined;
		if (!password) {
			throw new Error("CalDAV password not found in credential store");
		}
		return { username, password };
	}

	async #syncOneFeed(feed: CalendarFeed, force = false): Promise<CalendarFeed> {
		try {
			if (feed.kind === "caldav") {
				const auth = await this.#resolveCaldavAuth(feed);
				const result = await caldavSyncCalendar({
					calendarUrl: feed.url,
					auth,
					feedId: feed.id,
					previousCtag: force ? undefined : feed.ctag,
					fetchFn: this.#deps.caldavFetch,
				});
				return {
					...feed,
					...(result.ctag ? { ctag: result.ctag } : {}),
					events: result.unchanged ? feed.events : result.events,
					lastSyncAt: Date.now(),
					lastError: undefined,
				};
			}
			const fetcher = this.#deps.fetchText ?? defaultFetchText;
			const text = await fetcher(feed.url);
			const events = parseIcsEvents(text, feed.id);
			return {
				...feed,
				events,
				lastSyncAt: Date.now(),
				lastError: undefined,
			};
		} catch (err) {
			return {
				...feed,
				lastSyncAt: Date.now(),
				lastError: err instanceof Error ? err.message : String(err),
			};
		}
	}

	async feedAdd(params: Record<string, unknown>): Promise<{ feed: CalendarFeed; feeds: CalendarFeed[] }> {
		this.#ensureLoaded();
		const url = normalizeFeedUrl(typeof params.url === "string" ? params.url : "");
		const kind: CalendarFeedKind = params.kind === "caldav" ? "caldav" : "ics";
		const rawName = typeof params.name === "string" ? params.name.trim() : "";
		const name = rawName || new URL(url).hostname;
		const color =
			typeof params.color === "string" && params.color.trim()
				? params.color.trim()
				: FEED_COLORS[this.#feeds.length % FEED_COLORS.length];

		let username: string | undefined;
		let credentialId: string | undefined;
		if (kind === "caldav") {
			username = typeof params.username === "string" ? params.username.trim() : "";
			const password = typeof params.password === "string" ? params.password : "";
			if (!username || !password) {
				throw new Error("CalDAV requires username and password (or app-specific password)");
			}
			const store = this.#deps.credentials?.();
			if (!store) {
				throw new Error("Credential store unavailable for CalDAV");
			}
			const saved = await store.set({ label: `CalDAV: ${name}`, kind: "basic", secret: password });
			credentialId = saved.credential.id;
		}

		const base: CalendarFeed = {
			id: `feed-${crypto.randomUUID().slice(0, 8)}`,
			name,
			kind,
			url,
			...(username ? { username } : {}),
			...(credentialId ? { credentialId } : {}),
			color,
			enabled: true,
			events: [],
		};
		const synced = await this.#syncOneFeed(base, true);
		this.#feeds.push(synced);
		this.#save();
		this.#deps.onAgendaChanged();
		const wireFeeds = this.#wireFeeds();
		const wireFeed = wireFeeds.find(f => f.id === synced.id) ?? synced;
		return { feed: wireFeed, feeds: wireFeeds };
	}

	async feedSync(params: Record<string, unknown>): Promise<{ feeds: CalendarFeed[] }> {
		this.#ensureLoaded();
		const targetId = typeof params.id === "string" && params.id.trim() ? params.id.trim() : null;
		const force = params.force === true || Boolean(targetId);
		const next: CalendarFeed[] = [];
		let touched = false;
		for (const feed of this.#feeds) {
			if ((targetId && feed.id === targetId) || (!targetId && feed.enabled)) {
				next.push(await this.#syncOneFeed(feed, force));
				touched = true;
			} else {
				next.push(feed);
			}
		}
		if (touched) {
			this.#feeds = next;
			this.#save();
			this.#deps.onAgendaChanged();
		}
		return { feeds: this.#wireFeeds() };
	}

	async feedDelete(params: Record<string, unknown>): Promise<{ ok: true; feeds: CalendarFeed[] }> {
		this.#ensureLoaded();
		const id = typeof params.id === "string" ? params.id.trim() : "";
		const target = this.#feeds.find(f => f.id === id);
		const before = this.#feeds.length;
		this.#feeds = this.#feeds.filter(f => f.id !== id);
		if (this.#feeds.length !== before) {
			if (target?.credentialId) {
				await this.#deps
					.credentials?.()
					?.delete({ id: target.credentialId })
					.catch(() => {});
			}
			this.#save();
			this.#deps.onAgendaChanged();
		}
		return { ok: true, feeds: this.#wireFeeds() };
	}

	async caldavDiscover(params: Record<string, unknown>): Promise<{ calendars: DiscoveredCaldavCalendar[] }> {
		const url = normalizeFeedUrl(typeof params.url === "string" ? params.url : "");
		const username = typeof params.username === "string" ? params.username.trim() : "";
		const password = typeof params.password === "string" ? params.password : "";
		if (!username || !password) {
			throw new Error("CalDAV requires username and password (or app-specific password)");
		}
		const calendars = await caldavDiscoverCalendars({
			serverUrl: url,
			auth: { username, password },
			fetchFn: this.#deps.caldavFetch,
		});
		return { calendars };
	}

	async eventUpsert(
		params: Record<string, unknown>,
	): Promise<{ event: ExternalCalendarEvent; feeds: CalendarFeed[]; items: AgendaItem[] }> {
		this.#ensureLoaded();
		const feedId = typeof params.feedId === "string" ? params.feedId.trim() : "";
		const feed = this.#feeds.find(f => f.id === feedId);
		if (!feed) throw new Error(`agenda.eventUpsert: unknown calendar "${feedId}"`);
		if (feed.kind !== "caldav") throw new Error("Only CalDAV calendars support writing events");
		const title = typeof params.title === "string" ? params.title.trim() : "";
		if (!title) throw new Error("agenda.eventUpsert: title is required");
		const date = validIsoDate(params.date);
		const startTime = validTimeHm(params.startTime);
		const endTime = validTimeHm(params.endTime);
		const allDay = params.allDay === true || !startTime;
		const location =
			typeof params.location === "string" && params.location.trim() ? params.location.trim() : undefined;
		const description =
			typeof params.description === "string" && params.description.trim() ? params.description.trim() : undefined;
		const agendaId =
			typeof params.agendaId === "string" && params.agendaId.trim() ? params.agendaId.trim() : undefined;
		const linkedAgenda = agendaId ? this.#items.find(x => x.id === agendaId) : undefined;
		const uid =
			typeof params.uid === "string" && params.uid.trim()
				? params.uid.trim()
				: linkedAgenda?.externalFeedId === feed.id
					? linkedAgenda.externalUid
					: undefined;
		const existing = uid ? feed.events.find(e => e.uid === uid) : undefined;
		const auth = await this.#resolveCaldavAuth(feed);
		const put = await caldavPutEvent({
			calendarUrl: feed.url,
			auth,
			event: { uid, title, date, startTime, endTime, allDay, location, description },
			existingHref: existing?.href,
			existingEtag: existing?.etag,
			existingRawIcs: existing?.rawIcs,
			fetchFn: this.#deps.caldavFetch,
		});
		const nextEvent: ExternalCalendarEvent = {
			uid: put.uid,
			feedId: feed.id,
			title,
			date,
			...(startTime && !allDay ? { startTime } : {}),
			...(endTime && !allDay ? { endTime } : {}),
			allDay,
			...(location ? { location } : {}),
			...(description ? { description } : {}),
			href: put.href,
			...(put.etag ? { etag: put.etag } : {}),
			rawIcs: put.rawIcs,
			readonly: false,
		};
		const updatedEvents = existing
			? feed.events.map(e => (e.uid === existing.uid ? nextEvent : e))
			: [...feed.events, nextEvent];
		this.#feeds = this.#feeds.map(f =>
			f.id === feed.id ? { ...f, events: updatedEvents, lastSyncAt: Date.now(), lastError: undefined } : f,
		);
		if (linkedAgenda) {
			this.#items = this.#items.map(x =>
				x.id === linkedAgenda.id
					? { ...x, externalFeedId: feed.id, externalUid: put.uid, updatedAt: Date.now() }
					: x,
			);
		}
		this.#save();
		this.#deps.onAgendaChanged();
		const { rawIcs: _raw, ...wireEvent } = nextEvent;
		return { event: wireEvent, feeds: this.#wireFeeds(), items: this.#sortedItems() };
	}

	async eventDelete(
		params: Record<string, unknown>,
	): Promise<{ ok: true; feeds: CalendarFeed[]; items: AgendaItem[] }> {
		this.#ensureLoaded();
		const feedId = typeof params.feedId === "string" ? params.feedId.trim() : "";
		const uid = typeof params.uid === "string" ? params.uid.trim() : "";
		const feed = this.#feeds.find(f => f.id === feedId);
		if (!feed) throw new Error(`agenda.eventDelete: unknown calendar "${feedId}"`);
		if (feed.kind !== "caldav") throw new Error("Only CalDAV calendars support deleting events");
		const existing = feed.events.find(e => e.uid === uid);
		if (!existing || !existing.href) throw new Error(`agenda.eventDelete: unknown event "${uid}"`);
		const auth = await this.#resolveCaldavAuth(feed);
		await caldavDeleteEvent({
			href: existing.href,
			auth,
			etag: existing.etag,
			fetchFn: this.#deps.caldavFetch,
		});
		const baseHref = existing.href;
		this.#feeds = this.#feeds.map(f =>
			f.id === feed.id ? { ...f, events: f.events.filter(e => e.href !== baseHref && e.uid !== uid) } : f,
		);
		this.#items = this.#items.map(x =>
			x.externalFeedId === feed.id && x.externalUid === uid
				? { ...x, externalFeedId: undefined, externalUid: undefined, updatedAt: Date.now() }
				: x,
		);
		this.#save();
		this.#deps.onAgendaChanged();
		return { ok: true, feeds: this.#wireFeeds(), items: this.#sortedItems() };
	}

	exportIcs(): { ics: string; filename: string } {
		this.#ensureLoaded();
		const tasks = this.#deps.listTasks?.() ?? [];
		return {
			ics: exportIcsCalendar({ items: this.#items, tasks }),
			filename: "musepi-schedule.ics",
		};
	}
}

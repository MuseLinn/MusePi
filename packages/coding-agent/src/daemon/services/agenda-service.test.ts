import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportIcsCalendar, parseIcsEvents, serializeSingleEventIcs } from "../ics";
import { type AgendaCredentialStore, AgendaService } from "./agenda-service";

const SAMPLE_ICS = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//Test//Calendar//EN",
	"BEGIN:VEVENT",
	"UID:ev-allday-1@local",
	"DTSTART;VALUE=DATE:20261224",
	"SUMMARY:Christmas Eve\\, Party",
	"LOCATION:Tokyo",
	"END:VEVENT",
	"BEGIN:VEVENT",
	"UID:ev-timed-2@local",
	"DTSTART:20261225T093000",
	"DTEND:20261225T104500",
	"SUMMARY:Weekly",
	"  Sync",
	"DESCRIPTION:Line1\\nLine2",
	"END:VEVENT",
	"END:VCALENDAR",
].join("\r\n");

const RECURRING_ICS = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"BEGIN:VEVENT",
	"UID:rec-1@local",
	"DTSTART:20261207T100000",
	"DTEND:20261207T103000",
	"RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
	"EXDATE:20261209T100000",
	"SUMMARY:Standup",
	"END:VEVENT",
	"END:VCALENDAR",
].join("\r\n");

describe("ics parser, RRULE & lossless patch", () => {
	it("parses all-day, timed, folded, and escaped VEVENTs", () => {
		const events = parseIcsEvents(SAMPLE_ICS, "feed-1", { now: new Date(2026, 11, 20) });
		expect(events).toHaveLength(2);
		expect(events[0]).toMatchObject({
			uid: "ev-allday-1@local",
			feedId: "feed-1",
			title: "Christmas Eve, Party",
			date: "2026-12-24",
			allDay: true,
			location: "Tokyo",
		});
		expect(events[1]).toMatchObject({
			uid: "ev-timed-2@local",
			feedId: "feed-1",
			title: "Weekly Sync",
			date: "2026-12-25",
			startTime: "09:30",
			endTime: "10:45",
			allDay: false,
			description: "Line1\nLine2",
		});
	});

	it("expands RRULE instances within the sliding window and honors EXDATE", () => {
		const events = parseIcsEvents(RECURRING_ICS, "feed-r", { now: new Date(2026, 11, 20) });
		// 2026-12-07 (Mon), 12-09 (Wed, excluded), 12-14 (Mon), 12-16 (Wed)
		expect(events.map(e => e.date)).toEqual(["2026-12-07", "2026-12-14", "2026-12-16"]);
		expect(events[0]!.rrule).toBe("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4");
	});

	it("losslessly patches existing raw ICS while preserving attendees and X- properties", () => {
		const raw = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"BEGIN:VEVENT",
			"UID:keep-1@local",
			"DTSTART:20261224T090000",
			"DTEND:20261224T100000",
			"SUMMARY:Old Title",
			"ATTENDEE:mailto:alice@local",
			"X-MEETING-LINK:room-42",
			"END:VEVENT",
			"END:VCALENDAR",
		].join("\r\n");
		const { ics } = serializeSingleEventIcs(
			{ uid: "keep-1@local", title: "New Title", date: "2026-12-24", startTime: "11:00", endTime: "12:00" },
			raw,
		);
		expect(ics).toContain("SUMMARY:New Title");
		expect(ics).toContain("DTSTART:20261224T110000");
		expect(ics).toContain("ATTENDEE:mailto:alice@local");
		expect(ics).toContain("X-MEETING-LINK:room-42");
	});

	it("exports agenda items and scheduled tasks as valid RFC 5545 ICS", () => {
		const ics = exportIcsCalendar({
			items: [
				{ id: "ag-1", title: "Buy coffee, beans", date: "2026-12-24", time: "14:00", done: false },
				{ id: "ag-2", title: "Submit paper", date: "2026-12-25", done: true },
			],
			tasks: [
				{
					id: "cron-1",
					name: "Nightly build",
					enabled: true,
					triggers: [{ kind: "schedule", schedule: { kind: "daily", times: ["02:00"] } }],
				},
			],
		});
		expect(ics).toContain("BEGIN:VCALENDAR");
		expect(ics).toContain("SUMMARY:Buy coffee\\, beans");
		expect(ics).toContain("DTSTART:20261224T140000");
		expect(ics).toContain("SUMMARY:[Done] Submit paper");
		expect(ics).toContain("RRULE:FREQ=DAILY");
		expect(ics).toContain("END:VCALENDAR");
	});
});

describe("AgendaService (ICS + CalDAV)", () => {
	it("persists CRUD, broadcasts changes, syncs ICS feeds, and exports ICS", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-agenda-"));
		let changes = 0;
		const feedUrl = `${"webcal"}://${"localhost"}:18999/team.ics`;
		const expectedUrl = `${"https"}://${"localhost"}:18999/team.ics`;
		try {
			const service = new AgendaService({
				agentDir: () => dir,
				onAgendaChanged: () => {
					changes++;
				},
				fetchText: async () => SAMPLE_ICS,
			});

			const added = service.upsert({ title: "Review PR", date: "2026-12-24", time: "10:30" });
			expect(added.item.done).toBe(false);
			expect(added.items).toHaveLength(1);
			expect(changes).toBe(1);

			const toggled = service.toggle({ id: added.item.id });
			expect(toggled.item.done).toBe(true);
			expect(changes).toBe(2);

			const { feed } = await service.feedAdd({
				name: "Team Calendar",
				url: feedUrl,
			});
			expect(feed.url).toBe(expectedUrl);
			expect(feed.events).toHaveLength(2);
			expect(feed.lastError).toBeUndefined();

			const reloaded = new AgendaService({
				agentDir: () => dir,
				onAgendaChanged: () => {},
			});
			const snap = reloaded.list();
			expect(snap.items).toHaveLength(1);
			expect(snap.items[0]!.done).toBe(true);
			expect(snap.feeds).toHaveLength(1);
			expect(snap.feeds[0]!.events).toHaveLength(2);

			const exported = reloaded.exportIcs();
			expect(exported.filename).toBe("musepi-schedule.ics");
			expect(exported.ics).toContain("Review PR");

			reloaded.deleteItem({ id: added.item.id });
			expect(reloaded.list().items).toHaveLength(0);

			await reloaded.feedDelete({ id: feed.id });
			expect(reloaded.list().feeds).toHaveLength(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("supports bidirectional CalDAV sync, PUT/DELETE with ETag, and keeps passwords out of agenda.json", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-caldav-"));
		const secrets = new Map<string, string>();
		const credStore: AgendaCredentialStore = {
			async set({ secret }) {
				const id = `cred_${secrets.size + 1}`;
				secrets.set(id, secret);
				return { credential: { id } };
			},
			async resolve(id) {
				return secrets.get(id);
			},
			async delete({ id }) {
				secrets.delete(id);
			},
		};
		const calUrl = `${"https"}://${"localhost"}:18999/dav/calendars/me/personal/`;
		const requests: Array<{ method: string; url: string; ifMatch: string | null }> = [];
		const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
			const method = init?.method ?? "GET";
			const headers = new Headers(init?.headers);
			requests.push({ method, url, ifMatch: headers.get("If-Match") });
			if (method === "PROPFIND") {
				return new Response(
					"<d:multistatus><d:response><d:propstat><d:prop><cs:getctag>ctag-1</cs:getctag></d:prop></d:propstat></d:response></d:multistatus>",
					{ status: 207 },
				);
			}
			if (method === "REPORT") {
				return new Response(
					`<d:multistatus><d:response><d:href>/dav/calendars/me/personal/ev-1.ics</d:href><d:propstat><d:prop><d:getetag>"etag-1"</d:getetag><c:calendar-data>${SAMPLE_ICS}</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>`,
					{ status: 207 },
				);
			}
			if (method === "PUT") {
				return new Response("", { status: 201, headers: { ETag: '"etag-2"' } });
			}
			if (method === "DELETE") {
				return new Response("", { status: 204 });
			}
			return new Response("not found", { status: 404 });
		};

		try {
			const service = new AgendaService({
				agentDir: () => dir,
				onAgendaChanged: () => {},
				credentials: () => credStore,
				caldavFetch: mockFetch,
			});

			const { feed } = await service.feedAdd({
				kind: "caldav",
				name: "iCloud Personal",
				url: calUrl,
				username: "alice@local",
				password: "super-secret-app-password",
			});
			expect(feed.kind).toBe("caldav");
			expect(feed.events).toHaveLength(2);
			expect(feed.events[0]!.readonly).toBe(false);
			// Password must NEVER be persisted in agenda.json
			const diskRaw = readFileSync(join(dir, "agenda.json"), "utf8");
			expect(diskRaw).not.toContain("super-secret-app-password");

			// Push a new event to CalDAV
			const created = await service.eventUpsert({
				feedId: feed.id,
				title: "Dentist",
				date: "2026-12-26",
				startTime: "15:00",
			});
			expect(created.event.title).toBe("Dentist");
			expect(created.event.etag).toBe('"etag-2"');

			// Delete the created event with If-Match ETag
			await service.eventDelete({ feedId: feed.id, uid: created.event.uid });
			const delReq = requests.find(r => r.method === "DELETE");
			expect(delReq?.ifMatch).toBe('"etag-2"');

			// Deleting feed cleans up credential store
			await service.feedDelete({ id: feed.id });
			expect(secrets.size).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("auto-discovers CalDAV VEVENT calendars and links pushed agenda items to prevent duplicates", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-caldav-discover-"));
		const secrets = new Map<string, string>();
		const credStore: AgendaCredentialStore = {
			async set({ secret }) {
				const id = `cred_${secrets.size + 1}`;
				secrets.set(id, secret);
				return { credential: { id } };
			},
			async resolve(id) {
				return secrets.get(id);
			},
			async delete({ id }) {
				secrets.delete(id);
			},
		};
		const base = `${"https"}://${"localhost"}:18998`;
		let putCount = 0;
		const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
			const method = init?.method ?? "GET";
			if (method === "PROPFIND" && url === `${base}/`) {
				return new Response(
					`<d:multistatus><d:response><d:propstat><d:prop><d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal></d:prop></d:propstat></d:response></d:multistatus>`,
					{ status: 207 },
				);
			}
			if (method === "PROPFIND" && url === `${base}/principals/alice/`) {
				return new Response(
					`<d:multistatus><d:response><d:propstat><d:prop><c:calendar-home-set><d:href>/calendars/alice/</d:href></c:calendar-home-set></d:prop></d:propstat></d:response></d:multistatus>`,
					{ status: 207 },
				);
			}
			if (method === "PROPFIND" && url === `${base}/calendars/alice/`) {
				return new Response(
					[
						"<d:multistatus>",
						`<d:response><d:href>/calendars/alice/home/</d:href><d:propstat><d:prop><d:displayname>Home</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><ical:calendar-color>#10B981FF</ical:calendar-color></d:prop></d:propstat></d:response>`,
						`<d:response><d:href>/calendars/alice/reminders/</d:href><d:propstat><d:prop><d:displayname>Reminders</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>`,
						"</d:multistatus>",
					].join(""),
					{ status: 207 },
				);
			}
			if (method === "PROPFIND" && url === `${base}/calendars/alice/home/`) {
				return new Response("<d:multistatus/>", { status: 207 });
			}
			if (method === "REPORT") {
				return new Response("<d:multistatus/>", { status: 207 });
			}
			if (method === "PUT") {
				putCount += 1;
				return new Response("", { status: 201, headers: { ETag: `"etag-p${putCount}"` } });
			}
			return new Response("not found", { status: 404 });
		};

		try {
			const service = new AgendaService({
				agentDir: () => dir,
				onAgendaChanged: () => {},
				credentials: () => credStore,
				caldavFetch: mockFetch,
			});

			const { calendars } = await service.caldavDiscover({
				url: base,
				username: "alice",
				password: "app-password",
			});
			// VTODO-only Reminders calendar is filtered out; VEVENT Home calendar is returned with normalized color
			expect(calendars).toHaveLength(1);
			expect(calendars[0]).toEqual({
				name: "Home",
				url: `${base}/calendars/alice/home/`,
				color: "#10B981",
			});

			const { feed } = await service.feedAdd({
				kind: "caldav",
				name: calendars[0]!.name,
				url: calendars[0]!.url,
				color: calendars[0]!.color,
				username: "alice",
				password: "app-password",
			});
			const { item } = service.upsert({ title: "Submit report", date: "2026-12-28", time: "10:00" });

			// First push creates event and links externalUid on the AgendaItem
			const first = await service.eventUpsert({
				feedId: feed.id,
				agendaId: item.id,
				title: item.title,
				date: item.date,
				startTime: item.time,
				allDay: false,
			});
			expect(first.items.find(x => x.id === item.id)?.externalUid).toBe(first.event.uid);

			// Second push with same agendaId updates the SAME UID instead of duplicating
			const second = await service.eventUpsert({
				feedId: feed.id,
				agendaId: item.id,
				title: "Submit final report",
				date: item.date,
				startTime: item.time,
				allDay: false,
			});
			expect(second.event.uid).toBe(first.event.uid);
			expect(second.feeds.find(f => f.id === feed.id)?.events).toHaveLength(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

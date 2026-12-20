/**
 * Zero-dependency RFC 5545 ICS parser & exporter for MusePi Task Center.
 *
 * - `parseIcsEvents` parses external calendar feeds (Apple iCloud, Google
 *   Calendar, Outlook, Feishu/DingTalk, university timetables) into local
 *   date-indexed events for the calendar grid and day inspector.
 * - `exportIcsCalendar` exports MusePi agenda items and scheduled tasks as a
 *   standard `.ics` file that any system calendar can import.
 */

export interface ExternalCalendarEvent {
	uid: string;
	feedId: string;
	title: string;
	/** Local start date `YYYY-MM-DD`. */
	date: string;
	/** Inclusive local end date `YYYY-MM-DD` when spanning multiple days. */
	endDate?: string;
	/** Local `HH:mm` start time (absent for all-day events). */
	startTime?: string;
	/** Local `HH:mm` end time (absent for all-day events). */
	endTime?: string;
	allDay?: boolean;
	location?: string;
	description?: string;
	/** Original RFC 5545 RRULE string when recurring. */
	rrule?: string;
	/** CalDAV resource href for bidirectional writeback. */
	href?: string;
	/** CalDAV ETag for optimistic concurrency (If-Match). */
	etag?: string;
	/** Raw VCALENDAR text retained daemon-side for lossless round-trip patching. */
	rawIcs?: string;
	/** True for read-only ICS feeds; false for writable CalDAV calendars. */
	readonly?: boolean;
}

export interface ExportableAgendaItem {
	id: string;
	title: string;
	date: string;
	time?: string;
	notes?: string;
	done: boolean;
}

export interface ExportableCronTask {
	id: string;
	name: string;
	enabled: boolean;
	prompt?: string;
	triggers: Array<
		| {
				kind: "schedule";
				schedule: {
					kind: "once" | "daily" | "weekly" | "monthly" | "cron";
					date?: string;
					time?: string;
					times?: string[];
					weekdays?: number[];
					dayOfMonth?: number;
					cron?: string;
				};
		  }
		| { kind: string }
	>;
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function localDateIso(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localTimeHm(d: Date): string {
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function unescapeIcsText(raw: string): string {
	return raw
		.replace(/\\n/gi, "\n")
		.replace(/\\,/g, ",")
		.replace(/\\;/g, ";")
		.replace(/\\\\/g, "\\")
		.trim();
}

function escapeIcsText(raw: string): string {
	return raw
		.replace(/\\/g, "\\\\")
		.replace(/\r?\n/g, "\\n")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,");
}

/** Parse an ICS DTSTART/DTEND property value into local date/time parts. */
function parseIcsDateValue(
	params: string,
	value: string,
): { date: string; time?: string; allDay: boolean } | null {
	const clean = value.trim();
	const isDateParam = /(?:^|;)VALUE=DATE(?:$|;)/i.test(params);
	// YYYYMMDD (all-day)
	const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(clean);
	if (dateOnly || (isDateParam && clean.length >= 8)) {
		const m = /^(\d{4})(\d{2})(\d{2})/.exec(clean);
		if (!m) return null;
		return { date: `${m[1]}-${m[2]}-${m[3]}`, allDay: true };
	}
	// YYYYMMDDTHHMMSS(Z)?
	const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(clean);
	if (!dt) return null;
	const year = Number(dt[1]);
	const month = Number(dt[2]) - 1;
	const day = Number(dt[3]);
	const hour = Number(dt[4]);
	const minute = Number(dt[5]);
	const second = Number(dt[6]);
	if (dt[7]) {
		// UTC → convert to local wall clock so the calendar aligns with the user.
		const d = new Date(Date.UTC(year, month, day, hour, minute, second));
		if (Number.isNaN(d.getTime())) return null;
		return { date: localDateIso(d), time: localTimeHm(d), allDay: false };
	}
	return {
		date: `${dt[1]}-${dt[2]}-${dt[3]}`,
		time: `${dt[4]}:${dt[5]}`,
		allDay: false,
	};
}

function shiftIsoDate(iso: string, deltaDays: number): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
	if (!m) return iso;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
	return localDateIso(d);
}

function isoToDate(iso: string): Date | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
	if (!m) return null;
	return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

const RRULE_DAY_TO_DOW: Record<string, number> = {
	SU: 0,
	MO: 1,
	TU: 2,
	WE: 3,
	TH: 4,
	FR: 5,
	SA: 6,
};

/** Expand an RFC 5545 RRULE within `[windowStartIso, windowEndIso]`. */
function expandRruleDates(input: {
	startDate: string;
	rrule: string;
	exdates: Set<string>;
	windowStartIso: string;
	windowEndIso: string;
	maxInstances?: number;
}): string[] {
	const startObj = isoToDate(input.startDate);
	if (!startObj) return [input.startDate];
	const parts = new Map<string, string>();
	for (const seg of input.rrule.split(";")) {
		const eq = seg.indexOf("=");
		if (eq <= 0) continue;
		parts.set(seg.slice(0, eq).trim().toUpperCase(), seg.slice(eq + 1).trim().toUpperCase());
	}
	const freq = parts.get("FREQ");
	if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
		return input.exdates.has(input.startDate) ? [] : [input.startDate];
	}
	const interval = Math.max(1, Number.parseInt(parts.get("INTERVAL") ?? "1", 10) || 1);
	const countLimit = parts.has("COUNT") ? Math.max(1, Number.parseInt(parts.get("COUNT")!, 10) || 1) : undefined;
	let untilIso = input.windowEndIso;
	const untilRaw = parts.get("UNTIL");
	if (untilRaw) {
		const parsedUntil = parseIcsDateValue("", untilRaw);
		if (parsedUntil && parsedUntil.date < untilIso) untilIso = parsedUntil.date;
	}
	const byDayRaw = parts.get("BYDAY");
	const byDays = byDayRaw
		? byDayRaw
				.split(",")
				.map(token => RRULE_DAY_TO_DOW[token.slice(-2)])
				.filter((d): d is number => d !== undefined)
		: [];
	const byMonthDay = parts.has("BYMONTHDAY")
		? Number.parseInt(parts.get("BYMONTHDAY")!.split(",")[0]!, 10)
		: startObj.getDate();

	const results: string[] = [];
	const maxInstances = input.maxInstances ?? 120;
	let produced = 0;
	const pushIfInWindow = (iso: string): boolean => {
		if (iso < input.startDate) return true;
		if (iso > untilIso) return false;
		produced++;
		if (countLimit !== undefined && produced > countLimit) return false;
		if (iso >= input.windowStartIso && iso <= input.windowEndIso && !input.exdates.has(iso)) {
			results.push(iso);
		}
		return results.length < maxInstances;
	};

	if (freq === "DAILY") {
		const cur = new Date(startObj.getTime());
		for (let guard = 0; guard < 2000; guard++) {
			if (!pushIfInWindow(localDateIso(cur))) break;
			cur.setDate(cur.getDate() + interval);
		}
	} else if (freq === "WEEKLY") {
		const targetDows = byDays.length > 0 ? [...new Set(byDays)].sort((a, b) => a - b) : [startObj.getDay()];
		const weekAnchor = new Date(startObj.getTime());
		weekAnchor.setDate(weekAnchor.getDate() - weekAnchor.getDay());
		for (let week = 0; week < 400; week++) {
			let stopped = false;
			for (const dow of targetDows) {
				const cand = new Date(weekAnchor.getTime());
				cand.setDate(weekAnchor.getDate() + week * 7 * interval + dow);
				const iso = localDateIso(cand);
				if (iso < input.startDate) continue;
				if (!pushIfInWindow(iso)) {
					stopped = true;
					break;
				}
			}
			if (stopped) break;
		}
	} else if (freq === "MONTHLY") {
		for (let step = 0; step < 240; step++) {
			const totalMonths = startObj.getMonth() + step * interval;
			const y = startObj.getFullYear() + Math.floor(totalMonths / 12);
			const m = ((totalMonths % 12) + 12) % 12;
			const daysInM = new Date(y, m + 1, 0).getDate();
			if (byMonthDay >= 1 && byMonthDay <= daysInM) {
				if (!pushIfInWindow(localDateIso(new Date(y, m, byMonthDay)))) break;
			}
		}
	} else {
		for (let step = 0; step < 40; step++) {
			const y = startObj.getFullYear() + step * interval;
			const cand = new Date(y, startObj.getMonth(), startObj.getDate());
			if (!pushIfInWindow(localDateIso(cand))) break;
		}
	}
	return results;
}

export interface ParseIcsOptions {
	maxEvents?: number;
	now?: Date;
	windowPastDays?: number;
	windowFutureDays?: number;
}

/** Parse RFC 5545 `.ics` text into external calendar events (with RRULE sliding-window expansion). */
export function parseIcsEvents(
	icsText: string,
	feedId: string,
	options?: number | ParseIcsOptions,
): ExternalCalendarEvent[] {
	const opts: ParseIcsOptions = typeof options === "number" ? { maxEvents: options } : (options ?? {});
	const maxEvents = opts.maxEvents ?? 1500;
	const now = opts.now ?? new Date();
	const windowStartIso = shiftIsoDate(localDateIso(now), -(opts.windowPastDays ?? 60));
	const windowEndIso = shiftIsoDate(localDateIso(now), opts.windowFutureDays ?? 180);

	// RFC 5545 §3.1: unfold CRLF/LF followed by a single space or horizontal tab.
	const unfolded = icsText.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
	const lines = unfolded.split(/\r?\n/);

	const events: ExternalCalendarEvent[] = [];
	let inEvent = false;
	let uid = "";
	let summary = "";
	let location = "";
	let description = "";
	let rrule = "";
	let exdates = new Set<string>();
	let start: { date: string; time?: string; allDay: boolean } | null = null;
	let end: { date: string; time?: string; allDay: boolean } | null = null;

	const flush = (): void => {
		if (!start || !summary) return;
		let spanDays = 0;
		if (end) {
			const sDate = isoToDate(start.date);
			const eDate = isoToDate(start.allDay && end.allDay ? shiftIsoDate(end.date, -1) : end.date);
			if (sDate && eDate) {
				const diff = Math.round((eDate.getTime() - sDate.getTime()) / 86_400_000);
				if (diff > 0) spanDays = diff;
			}
		}
		const baseUid = uid || `${feedId}:${start.date}:${summary}:${events.length}`;
		const dates = rrule
			? expandRruleDates({
					startDate: start.date,
					rrule,
					exdates,
					windowStartIso,
					windowEndIso,
				})
			: [start.date];
		for (const occDate of dates) {
			if (events.length >= maxEvents) break;
			const endDate = spanDays > 0 ? shiftIsoDate(occDate, spanDays) : undefined;
			events.push({
				uid: rrule ? `${baseUid}#${occDate}` : baseUid,
				feedId,
				title: summary,
				date: occDate,
				...(endDate ? { endDate } : {}),
				...(start.time ? { startTime: start.time } : {}),
				...(!start.allDay && end?.time ? { endTime: end.time } : {}),
				allDay: start.allDay,
				...(location ? { location } : {}),
				...(description ? { description: description.slice(0, 400) } : {}),
				...(rrule ? { rrule } : {}),
				readonly: true,
			});
		}
	};

	for (const rawLine of lines) {
		const line = rawLine.trimEnd();
		if (line === "BEGIN:VEVENT") {
			inEvent = true;
			uid = "";
			summary = "";
			location = "";
			description = "";
			rrule = "";
			exdates = new Set<string>();
			start = null;
			end = null;
			continue;
		}
		if (line === "END:VEVENT") {
			if (inEvent) flush();
			inEvent = false;
			if (events.length >= maxEvents) break;
			continue;
		}
		if (!inEvent) continue;
		const colon = line.indexOf(":");
		if (colon <= 0) continue;
		const left = line.slice(0, colon);
		const value = line.slice(colon + 1);
		const semi = left.indexOf(";");
		const prop = (semi >= 0 ? left.slice(0, semi) : left).toUpperCase();
		const params = semi >= 0 ? left.slice(semi + 1) : "";

		if (prop === "UID") uid = value.trim();
		else if (prop === "SUMMARY") summary = unescapeIcsText(value);
		else if (prop === "LOCATION") location = unescapeIcsText(value);
		else if (prop === "DESCRIPTION") description = unescapeIcsText(value);
		else if (prop === "RRULE") rrule = value.trim();
		else if (prop === "EXDATE") {
			for (const item of value.split(",")) {
				const parsed = parseIcsDateValue(params, item);
				if (parsed) exdates.add(parsed.date);
			}
		}
		else if (prop === "DTSTART") start = parseIcsDateValue(params, value);
		else if (prop === "DTEND") end = parseIcsDateValue(params, value);
	}

	return events;
}

const ICS_WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

function formatIcsLocalDateTime(dateIso: string, timeHm?: string): { prop: string; endProp: string } {
	const compactDate = dateIso.replace(/-/g, "");
	if (!timeHm || !/^\d{2}:\d{2}$/.test(timeHm)) {
		const nextDay = shiftIsoDate(dateIso, 1).replace(/-/g, "");
		return {
			prop: `DTSTART;VALUE=DATE:${compactDate}`,
			endProp: `DTEND;VALUE=DATE:${nextDay}`,
		};
	}
	const [hh, mm] = timeHm.split(":");
	const startStr = `${compactDate}T${hh}${mm}00`;
	const d = new Date(
		Number(dateIso.slice(0, 4)),
		Number(dateIso.slice(5, 7)) - 1,
		Number(dateIso.slice(8, 10)),
		Number(hh),
		Number(mm) + 30,
	);
	const endStr = `${localDateIso(d).replace(/-/g, "")}T${localTimeHm(d).replace(":", "")}00`;
	return {
		prop: `DTSTART:${startStr}`,
		endProp: `DTEND:${endStr}`,
	};
}

/** Export MusePi agenda items and scheduled tasks as RFC 5545 `.ics` text. */
export function exportIcsCalendar(input: {
	items: readonly ExportableAgendaItem[];
	tasks: readonly ExportableCronTask[];
	now?: Date;
}): string {
	const now = input.now ?? new Date();
	const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
	const todayIso = localDateIso(now);

	const out: string[] = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//MusePi//TaskCenter//EN",
		"CALSCALE:GREGORIAN",
		"X-WR-CALNAME:MusePi",
	];

	for (const item of input.items) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) continue;
		const { prop, endProp } = formatIcsLocalDateTime(item.date, item.time);
		out.push("BEGIN:VEVENT");
		out.push(`UID:musepi-agenda-${item.id}@musepi.local`);
		out.push(`DTSTAMP:${stamp}`);
		out.push(prop);
		out.push(endProp);
		out.push(`SUMMARY:${escapeIcsText(item.done ? `[Done] ${item.title}` : item.title)}`);
		if (item.notes?.trim()) out.push(`DESCRIPTION:${escapeIcsText(item.notes.trim())}`);
		out.push(`STATUS:${item.done ? "COMPLETED" : "CONFIRMED"}`);
		out.push("END:VEVENT");
	}

	for (const task of input.tasks) {
		if (!task.enabled) continue;
		for (let i = 0; i < task.triggers.length; i++) {
			const trigger = task.triggers[i];
			if (!trigger || trigger.kind !== "schedule" || !("schedule" in trigger)) continue;
			const s = trigger.schedule;
			let startDate = todayIso;
			let rrule = "";
			const timeHm = s.times?.[0] ?? s.time ?? "09:00";
			if (s.kind === "once") {
				if (!s.date || !/^\d{4}-\d{2}-\d{2}$/.test(s.date)) continue;
				startDate = s.date;
			} else if (s.kind === "daily") {
				rrule = "RRULE:FREQ=DAILY";
			} else if (s.kind === "weekly") {
				const days = (s.weekdays ?? []).map(d => ICS_WEEKDAYS[d]).filter(Boolean);
				rrule = days.length > 0 ? `RRULE:FREQ=WEEKLY;BYDAY=${days.join(",")}` : "RRULE:FREQ=WEEKLY";
			} else if (s.kind === "monthly") {
				rrule = `RRULE:FREQ=MONTHLY;BYMONTHDAY=${Math.max(1, Math.min(31, s.dayOfMonth ?? 1))}`;
			} else {
				continue;
			}
			const { prop, endProp } = formatIcsLocalDateTime(startDate, timeHm);
			out.push("BEGIN:VEVENT");
			out.push(`UID:musepi-cron-${task.id}-${i}@musepi.local`);
			out.push(`DTSTAMP:${stamp}`);
			out.push(prop);
			out.push(endProp);
			if (rrule) out.push(rrule);
			out.push(`SUMMARY:${escapeIcsText(`[MusePi] ${task.name}`)}`);
			if (task.prompt?.trim()) out.push(`DESCRIPTION:${escapeIcsText(task.prompt.trim().slice(0, 500))}`);
			out.push("END:VEVENT");
		}
	}

	out.push("END:VCALENDAR");
	return `${out.join("\r\n")}\r\n`;
}

/** Serialize or losslessly patch a single VEVENT VCALENDAR for CalDAV PUT. */
export function serializeSingleEventIcs(
	event: {
		uid?: string;
		title: string;
		date: string;
		startTime?: string;
		endTime?: string;
		allDay?: boolean;
		location?: string;
		description?: string;
	},
	existingRawIcs?: string,
	now: Date = new Date(),
): { uid: string; ics: string } {
	const uid = (event.uid?.trim() || `musepi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@musepi.local`).replace(
		/#\d{4}-\d{2}-\d{2}$/,
		"",
	);
	const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
	const compactDate = event.date.replace(/-/g, "");
	let dtStartLine: string;
	let dtEndLine: string;
	if (event.allDay || !event.startTime || !/^\d{2}:\d{2}$/.test(event.startTime)) {
		dtStartLine = `DTSTART;VALUE=DATE:${compactDate}`;
		dtEndLine = `DTEND;VALUE=DATE:${shiftIsoDate(event.date, 1).replace(/-/g, "")}`;
	} else {
		const [sh, sm] = event.startTime.split(":");
		dtStartLine = `DTSTART:${compactDate}T${sh}${sm}00`;
		if (event.endTime && /^\d{2}:\d{2}$/.test(event.endTime)) {
			const [eh, em] = event.endTime.split(":");
			dtEndLine = `DTEND:${compactDate}T${eh}${em}00`;
		} else {
			const d = new Date(
				Number(event.date.slice(0, 4)),
				Number(event.date.slice(5, 7)) - 1,
				Number(event.date.slice(8, 10)),
				Number(sh),
				Number(sm) + 60,
			);
			dtEndLine = `DTEND:${localDateIso(d).replace(/-/g, "")}T${localTimeHm(d).replace(":", "")}00`;
		}
	}

	if (existingRawIcs && existingRawIcs.includes("BEGIN:VEVENT")) {
		const unfolded = existingRawIcs.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
		const lines = unfolded.split(/\r?\n/).filter(l => l.length > 0);
		const replacements = new Map<string, string | null>([
			["SUMMARY", `SUMMARY:${escapeIcsText(event.title)}`],
			["DTSTART", dtStartLine],
			["DTEND", dtEndLine],
			["LAST-MODIFIED", `LAST-MODIFIED:${stamp}`],
			["LOCATION", event.location?.trim() ? `LOCATION:${escapeIcsText(event.location.trim())}` : null],
			["DESCRIPTION", event.description?.trim() ? `DESCRIPTION:${escapeIcsText(event.description.trim())}` : null],
		]);
		const seen = new Set<string>();
		const patched: string[] = [];
		let inEvent = false;
		for (const line of lines) {
			if (line === "BEGIN:VEVENT") {
				inEvent = true;
				patched.push(line);
				continue;
			}
			if (line === "END:VEVENT") {
				for (const [key, val] of replacements) {
					if (!seen.has(key) && val) patched.push(val);
				}
				inEvent = false;
				patched.push(line);
				continue;
			}
			if (inEvent) {
				const colon = line.indexOf(":");
				if (colon > 0) {
					const left = line.slice(0, colon);
					const semi = left.indexOf(";");
					const prop = (semi >= 0 ? left.slice(0, semi) : left).toUpperCase();
					if (replacements.has(prop)) {
						const nextVal = replacements.get(prop);
						seen.add(prop);
						if (nextVal) patched.push(nextVal);
						continue;
					}
				}
			}
			patched.push(line);
		}
		return { uid, ics: `${patched.join("\r\n")}\r\n` };
	}

	const out = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//MusePi//TaskCenter//EN",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		`DTSTAMP:${stamp}`,
		dtStartLine,
		dtEndLine,
		`SUMMARY:${escapeIcsText(event.title)}`,
		...(event.location?.trim() ? [`LOCATION:${escapeIcsText(event.location.trim())}`] : []),
		...(event.description?.trim() ? [`DESCRIPTION:${escapeIcsText(event.description.trim())}`] : []),
		"END:VEVENT",
		"END:VCALENDAR",
	];
	return { uid, ics: `${out.join("\r\n")}\r\n` };
}

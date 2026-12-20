/**
 * Zero-dependency RFC 4791 CalDAV bidirectional client for MusePi.
 *
 * Works with Apple iCloud (App-Specific Password), Nextcloud, Fastmail,
 * Radicale, Baïkal, and other standard CalDAV servers over HTTPS + Basic Auth.
 * Passwords are never persisted here — AgendaService resolves them on demand
 * from CredentialService.
 */

import { type ExternalCalendarEvent, parseIcsEvents, serializeSingleEventIcs } from "./ics";

export type CaldavFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CaldavAuth {
	username: string;
	password: string;
}

export interface CaldavEventInput {
	uid?: string;
	title: string;
	date: string;
	startTime?: string;
	endTime?: string;
	allDay?: boolean;
	location?: string;
	description?: string;
}

function basicAuthHeader(auth: CaldavAuth): string {
	const raw = `${auth.username}:${auth.password}`;
	return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
}

function decodeXmlEntities(text: string): string {
	return text
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

function extractTag(xml: string, localName: string): string | undefined {
	const re = new RegExp(
		`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`,
		"i",
	);
	const m = re.exec(xml);
	return m ? decodeXmlEntities(m[1]!).trim() : undefined;
}

function resolveHref(baseUrl: string, href: string): string {
	try {
		return new URL(href, baseUrl).toString();
	} catch {
		return href;
	}
}

function cleanEtag(raw: string | null | undefined): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	return trimmed || undefined;
}

/** Parse a CalDAV multistatus XML response into `{ href, etag, ics }[]`. */
export function parseCaldavMultistatus(
	xml: string,
	baseUrl: string,
): Array<{ href: string; etag?: string; ics: string }> {
	const results: Array<{ href: string; etag?: string; ics: string }> = [];
	const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
	for (const match of xml.matchAll(responseRe)) {
		const block = match[1] ?? "";
		const hrefRaw = extractTag(block, "href");
		const ics = extractTag(block, "calendar-data");
		if (!hrefRaw || !ics || !ics.includes("BEGIN:VEVENT")) continue;
		const etag = cleanEtag(extractTag(block, "getetag"));
		results.push({
			href: resolveHref(baseUrl, hrefRaw),
			...(etag ? { etag } : {}),
			ics,
		});
	}
	return results;
}

/** Fetch current `getctag` from a CalDAV calendar collection (optional fast-path). */
export async function caldavFetchCtag(input: {
	calendarUrl: string;
	auth: CaldavAuth;
	fetchFn?: CaldavFetch;
}): Promise<string | undefined> {
	const fetchFn = input.fetchFn ?? fetch;
	const body = [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">',
		"  <d:prop><cs:getctag/></d:prop>",
		"</d:propfind>",
	].join("\n");
	try {
		const res = await fetchFn(input.calendarUrl, {
			method: "PROPFIND",
			headers: {
				Authorization: basicAuthHeader(input.auth),
				Depth: "0",
				"Content-Type": "application/xml; charset=utf-8",
			},
			body,
		});
		if (!res.ok) return undefined;
		const xml = await res.text();
		return extractTag(xml, "getctag");
	} catch {
		return undefined;
	}
}

/** Pull all VEVENT resources from a CalDAV calendar collection via RFC 4791 REPORT. */
export async function caldavSyncCalendar(input: {
	calendarUrl: string;
	auth: CaldavAuth;
	feedId: string;
	previousCtag?: string;
	fetchFn?: CaldavFetch;
	now?: Date;
}): Promise<{ events: ExternalCalendarEvent[]; ctag?: string; unchanged: boolean }> {
	const fetchFn = input.fetchFn ?? fetch;
	const ctag = await caldavFetchCtag({
		calendarUrl: input.calendarUrl,
		auth: input.auth,
		fetchFn,
	});
	if (ctag && input.previousCtag && ctag === input.previousCtag) {
		return { events: [], ctag, unchanged: true };
	}

	const reportBody = [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">',
		"  <d:prop>",
		"    <d:getetag/>",
		"    <c:calendar-data/>",
		"  </d:prop>",
		"  <c:filter>",
		'    <c:comp-filter name="VCALENDAR">',
		'      <c:comp-filter name="VEVENT"/>',
		"    </c:comp-filter>",
		"  </c:filter>",
		"</c:calendar-query>",
	].join("\n");

	const res = await fetchFn(input.calendarUrl, {
		method: "REPORT",
		headers: {
			Authorization: basicAuthHeader(input.auth),
			Depth: "1",
			"Content-Type": "application/xml; charset=utf-8",
		},
		body: reportBody,
	});
	if (!res.ok) {
		throw new Error(`CalDAV REPORT failed (HTTP ${res.status})`);
	}
	const xml = await res.text();
	const resources = parseCaldavMultistatus(xml, input.calendarUrl);
	const events: ExternalCalendarEvent[] = [];
	for (const resource of resources) {
		const parsed = parseIcsEvents(resource.ics, input.feedId, { now: input.now });
		for (const ev of parsed) {
			events.push({
				...ev,
				href: resource.href,
				...(resource.etag ? { etag: resource.etag } : {}),
				rawIcs: resource.ics,
				readonly: false,
			});
		}
	}
	return { events, ...(ctag ? { ctag } : {}), unchanged: false };
}

/** Create or update a VEVENT on a CalDAV calendar with optimistic locking (If-Match). */
export async function caldavPutEvent(input: {
	calendarUrl: string;
	auth: CaldavAuth;
	event: CaldavEventInput;
	existingHref?: string;
	existingEtag?: string;
	existingRawIcs?: string;
	fetchFn?: CaldavFetch;
	now?: Date;
}): Promise<{ uid: string; href: string; etag?: string; rawIcs: string }> {
	const fetchFn = input.fetchFn ?? fetch;
	const { uid, ics } = serializeSingleEventIcs(input.event, input.existingRawIcs, input.now);
	const base = input.calendarUrl.endsWith("/") ? input.calendarUrl : `${input.calendarUrl}/`;
	const safeUid = encodeURIComponent(uid.replace(/[^a-zA-Z0-9._@-]/g, "_"));
	const targetHref = input.existingHref || `${base}${safeUid}.ics`;

	const headers: Record<string, string> = {
		Authorization: basicAuthHeader(input.auth),
		"Content-Type": "text/calendar; charset=utf-8",
	};
	if (input.existingEtag) {
		headers["If-Match"] = input.existingEtag;
	} else if (!input.existingHref) {
		headers["If-None-Match"] = "*";
	}

	const res = await fetchFn(targetHref, {
		method: "PUT",
		headers,
		body: ics,
	});
	if (res.status === 412) {
		throw new Error("CalDAV conflict (HTTP 412): event was modified remotely. Sync and retry.");
	}
	if (!res.ok) {
		throw new Error(`CalDAV PUT failed (HTTP ${res.status})`);
	}
	const etag = cleanEtag(res.headers.get("etag")) ?? input.existingEtag;
	return { uid, href: targetHref, ...(etag ? { etag } : {}), rawIcs: ics };
}

/** Delete a VEVENT resource on a CalDAV calendar with optional ETag lock. */
export async function caldavDeleteEvent(input: {
	href: string;
	auth: CaldavAuth;
	etag?: string;
	fetchFn?: CaldavFetch;
}): Promise<void> {
	const fetchFn = input.fetchFn ?? fetch;
	const headers: Record<string, string> = {
		Authorization: basicAuthHeader(input.auth),
	};
	if (input.etag) headers["If-Match"] = input.etag;
	const res = await fetchFn(input.href, {
		method: "DELETE",
		headers,
	});
	if (res.status === 404 || res.status === 410) return;
	if (res.status === 412) {
		throw new Error("CalDAV conflict (HTTP 412): event was modified remotely. Sync and retry.");
	}
	if (!res.ok) {
		throw new Error(`CalDAV DELETE failed (HTTP ${res.status})`);
	}
}

export interface DiscoveredCaldavCalendar {
	name: string;
	url: string;
	color?: string;
}

function extractNestedHref(xml: string, containerLocalName: string): string | undefined {
	const block = extractTag(xml, containerLocalName);
	if (!block) return undefined;
	return extractTag(block, "href");
}

function normalizeCalendarColor(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
	if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) return trimmed.slice(0, 7);
	return undefined;
}

/**
 * RFC 6764 + RFC 4791 CalDAV auto-discovery:
 * Given a server root (e.g. iCloud, Fastmail, Nextcloud) or direct calendar URL,
 * discovers `current-user-principal` → `calendar-home-set` → list of VEVENT calendars.
 */
export async function caldavDiscoverCalendars(input: {
	serverUrl: string;
	auth: CaldavAuth;
	fetchFn?: CaldavFetch;
}): Promise<DiscoveredCaldavCalendar[]> {
	const fetchFn = input.fetchFn ?? fetch;
	const authHeader = basicAuthHeader(input.auth);

	const propfind = async (
		url: string,
		depth: "0" | "1",
		body: string,
	): Promise<{ res: Response; finalUrl: string; xml: string }> => {
		const res = await fetchFn(url, {
			method: "PROPFIND",
			headers: {
				Authorization: authHeader,
				Depth: depth,
				"Content-Type": "application/xml; charset=utf-8",
			},
			body,
		});
		if (res.status === 401 || res.status === 403) {
			throw new Error(`CalDAV authentication failed (HTTP ${res.status}): check username and app-specific password`);
		}
		const xml = res.ok || res.status === 207 ? await res.text() : "";
		return { res, finalUrl: res.url || url, xml };
	};

	const rootBody = [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">',
		"  <d:prop>",
		"    <d:current-user-principal/>",
		"    <c:calendar-home-set/>",
		"    <d:resourcetype/>",
		"    <d:displayname/>",
		"  </d:prop>",
		"</d:propfind>",
	].join("\n");

	let rootAttempt = await propfind(input.serverUrl, "0", rootBody);
	if (!rootAttempt.res.ok && rootAttempt.res.status !== 207) {
		const wellKnown = new URL("/.well-known/caldav", input.serverUrl).toString();
		if (wellKnown !== input.serverUrl) {
			rootAttempt = await propfind(wellKnown, "0", rootBody);
		}
	}
	if (!rootAttempt.res.ok && rootAttempt.res.status !== 207) {
		throw new Error(`CalDAV discovery failed (HTTP ${rootAttempt.res.status})`);
	}

	// If user already pasted a direct calendar collection URL, return it directly.
	const rootResType = extractTag(rootAttempt.xml, "resourcetype") ?? "";
	if (/<(?:[a-zA-Z0-9_-]+:)?calendar(?:\s|\/|>)/i.test(rootResType)) {
		const displayName = extractTag(rootAttempt.xml, "displayname") || new URL(rootAttempt.finalUrl).hostname;
		return [{ name: displayName, url: rootAttempt.finalUrl }];
	}

	let homeHref = extractNestedHref(rootAttempt.xml, "calendar-home-set");
	let homeBase = rootAttempt.finalUrl;

	if (!homeHref) {
		const principalHref = extractNestedHref(rootAttempt.xml, "current-user-principal");
		if (!principalHref) {
			throw new Error("CalDAV server did not return a principal or calendar home URL");
		}
		const principalUrl = resolveHref(rootAttempt.finalUrl, principalHref);
		const principalBody = [
			'<?xml version="1.0" encoding="utf-8"?>',
			'<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">',
			"  <d:prop><c:calendar-home-set/></d:prop>",
			"</d:propfind>",
		].join("\n");
		const principalRes = await propfind(principalUrl, "0", principalBody);
		if (!principalRes.res.ok && principalRes.res.status !== 207) {
			throw new Error(`CalDAV principal lookup failed (HTTP ${principalRes.res.status})`);
		}
		homeHref = extractNestedHref(principalRes.xml, "calendar-home-set");
		homeBase = principalRes.finalUrl;
	}

	if (!homeHref) {
		throw new Error("CalDAV calendar-home-set not found");
	}
	const homeUrl = resolveHref(homeBase, homeHref);

	const listBody = [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ical="http://apple.com/ns/ical/">',
		"  <d:prop>",
		"    <d:displayname/>",
		"    <d:resourcetype/>",
		"    <c:supported-calendar-component-set/>",
		"    <ical:calendar-color/>",
		"  </d:prop>",
		"</d:propfind>",
	].join("\n");
	const listRes = await propfind(homeUrl, "1", listBody);
	if (!listRes.res.ok && listRes.res.status !== 207) {
		throw new Error(`CalDAV calendar listing failed (HTTP ${listRes.res.status})`);
	}

	const calendars: DiscoveredCaldavCalendar[] = [];
	const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
	for (const match of listRes.xml.matchAll(responseRe)) {
		const block = match[1] ?? "";
		const hrefRaw = extractTag(block, "href");
		if (!hrefRaw) continue;
		const resType = extractTag(block, "resourcetype") ?? "";
		if (!/<(?:[a-zA-Z0-9_-]+:)?calendar(?:\s|\/|>)/i.test(resType)) continue;
		if (/schedule-inbox|schedule-outbox/i.test(resType)) continue;
		const comps = extractTag(block, "supported-calendar-component-set");
		if (comps && !/name=["']VEVENT["']/i.test(comps)) continue;

		const url = resolveHref(listRes.finalUrl, hrefRaw);
		const fallbackName = decodeURIComponent(hrefRaw.replace(/\/+$/, "").split("/").pop() || "Calendar");
		const name = extractTag(block, "displayname") || fallbackName;
		const color = normalizeCalendarColor(extractTag(block, "calendar-color"));
		calendars.push({ name, url, ...(color ? { color } : {}) });
	}
	return calendars;
}

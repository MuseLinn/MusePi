/**
 * Saved remote hosts. Public metadata lives in localStorage; each room link
 * (including its E2E key and write token) lives in a separate secure-store
 * item. Native shells never mirror new host credentials into plaintext.
 */
import { parseCollabLink } from "@musepi/collab-proto";
import { t } from "../i18n/index.js";
import { secureGet, secureRemove, secureSet } from "./secure-store";

export interface HostCandidate {
	id: string;
	kind: "lan" | "tunnel" | "relay";
	/** Relay WebSocket URL, without the E2E key or write token. */
	address: string;
}

export interface HostRecord {
	id: string;
	label: string;
	deviceName: string;
	access: { kind: "peer" | "direct"; credentialRef: string };
	candidates: HostCandidate[];
	lastUsedAt: number;
	/** Optional SHA-256 certificate or host identity fingerprint for pinning. */
	fingerprint?: string;
}

export interface ResolvedHost extends HostRecord {
	link: string;
}

interface LegacyConnection {
	link: string;
	name: string;
	label?: string;
	at: number;
}

const HOSTS_KEY = "musepi.hosts.v1";
const LEGACY_KEY = "musepi.collab.recent";
const HOSTS_MAX = 8;

function credentialRef(id: string): string {
	return `musepi.host.${id}.credential`;
}

/**
 * Parse a direct daemon host link (`ws://`, `wss://`, or `musepi-host://`,
 * excluding collab `/r/<roomId>` room links) and return its sanitized WebSocket
 * address with `?token=` and `#fragment` stripped.
 */
export function parseDirectHostAddress(link: string): string | null {
	const trimmed = link.trim();
	if (!trimmed) return null;
	const isWs = /^wss?:\/\//i.test(trimmed);
	const isMusepiHost = /^musepi-host:\/\//i.test(trimmed);
	if (!isWs && !isMusepiHost) return null;
	try {
		const parsed = new URL(isMusepiHost ? trimmed.replace(/^musepi-host:\/\//i, "https://") : trimmed);
		if (/^\/r\/[A-Za-z0-9_-]{10,64}/.test(parsed.pathname)) return null;
		parsed.searchParams.delete("token");
		parsed.hash = "";
		if (isMusepiHost) {
			const isLocal =
				parsed.hostname === "127.0.0.1" ||
				parsed.hostname === "localhost" ||
				parsed.hostname === "::1" ||
				parsed.hostname === "[::1]";
			const proto = isLocal ? "ws:" : "wss:";
			const pathname = parsed.pathname === "/" ? "/ws" : parsed.pathname;
			return `${proto}//${parsed.host}${pathname}${parsed.search}`;
		}
		return parsed.toString();
	} catch {
		return null;
	}
}

/** Stable local dedupe id. This is not a server-issued identity. */
export function hostIdForLink(link: string): string {
	const parsed = parseCollabLink(link);
	const text = "error" in parsed ? (parseDirectHostAddress(link) ?? link) : parsed.wsUrl;
	let first = 0x811c9dc5;
	let second = 0x9e3779b9;
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		first = Math.imul(first ^ code, 0x01000193);
		second = Math.imul(second ^ code, 0x85ebca6b);
	}
	return `host-${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

/** Host part used as the default display label. */
export function hostOf(link: string): string {
	const parsed = parseCollabLink(link);
	try {
		return new URL("error" in parsed ? (parseDirectHostAddress(link) ?? link) : parsed.wsUrl).host;
	} catch {
		return link;
	}
}

/**
 * A saved address without protocol noise: `host:port`, plus whether the link
 * goes through a relay. The key, scheme and room path are transport details —
 * a companion app shows where it connects, not how.
 *
 * Shared by the connect screen and the settings list so the same computer
 * cannot read as two different things in two places.
 */
export function addressParts(address: string): { host: string; relay: boolean } {
	try {
		const url = new URL(address.replace(/^wss?:/, "http:"));
		return { host: url.host, relay: url.pathname.startsWith("/r/") };
	} catch {
		return { host: address, relay: false };
	}
}

/** Transport-free address, with the relay hint when there is one. */
export function addressLabel(address: string): string {
	const parts = addressParts(address);
	return parts.relay ? `${parts.host} · ${t("settings.hostPathRelay")}` : parts.host;
}

/** ` · N 条线路` when a saved host carries alternate endpoints; empty otherwise. */
export function routesSuffix(host: Pick<HostRecord, "candidates">): string {
	return host.candidates.length > 1
		? ` · ${t("settings.hostRoutesCount", { count: String(host.candidates.length) })}`
		: "";
}

/**
 * The one subtitle every saved-host surface shows: primary address (with the
 * relay hint) plus the route count. Connect screen, settings list and the
 * Harmony mirror all read the same words for the same computer.
 */
export function hostSubtitle(host: HostRecord): string {
	return `${addressLabel(host.candidates[0]?.address ?? "")}${routesSuffix(host)}`;
}

function candidateFor(address: string, id = "primary"): HostCandidate {
	let lan = false;
	try {
		const hostname = new URL(address).hostname;
		lan =
			hostname === "localhost" ||
			hostname === "127.0.0.1" ||
			hostname === "::1" ||
			hostname === "[::1]" ||
			/^(10\.|192\.168\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(hostname) ||
			(/^172\./.test(hostname) && Number(hostname.split(".")[1]) >= 16 && Number(hostname.split(".")[1]) <= 31);
	} catch {
		// parseCollabLink already validates real records; keep malformed data inert.
	}
	return { id, kind: lan ? "lan" : "relay", address };
}

function isHostRecord(value: unknown): value is HostRecord {
	if (typeof value !== "object" || value === null) return false;
	const host = value as HostRecord;
	return (
		typeof host.id === "string" &&
		typeof host.label === "string" &&
		typeof host.deviceName === "string" &&
		(host.access?.kind === "peer" || host.access?.kind === "direct") &&
		typeof host.access.credentialRef === "string" &&
		Array.isArray(host.candidates) &&
		host.candidates.every(
			candidate =>
				typeof candidate === "object" &&
				candidate !== null &&
				typeof candidate.id === "string" &&
				(candidate.kind === "lan" || candidate.kind === "tunnel" || candidate.kind === "relay") &&
				typeof candidate.address === "string",
		) &&
		typeof host.lastUsedAt === "number"
	);
}

function persistHosts(hosts: HostRecord[]): void {
	localStorage.setItem(HOSTS_KEY, JSON.stringify(hosts.slice(0, HOSTS_MAX)));
}

export function loadHosts(): HostRecord[] {
	try {
		const raw = localStorage.getItem(HOSTS_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isHostRecord).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
	} catch {
		return [];
	}
}

export async function resolveHost(record: HostRecord): Promise<ResolvedHost | null> {
	const link = await secureGet(record.access.credentialRef);
	if (!link || hostIdForLink(link) !== record.id) return null;
	return { ...record, link };
}

/**
 * Record a successfully welcomed host, preserving a user-chosen label.
 * `preferredAddress` (the candidate that actually carried the connection)
 * sorts first, so the next cold start dials the route that worked.
 */
export async function rememberHost(
	link: string,
	deviceName: string,
	label?: string,
	options?: { preferredAddress?: string },
): Promise<ResolvedHost | null> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) {
		const directAddress = parseDirectHostAddress(link);
		if (!directAddress) return null;
		const id = hostIdForLink(link);
		const access = { kind: "direct" as const, credentialRef: credentialRef(id) };
		if (!(await secureSet(access.credentialRef, link, { mirror: false }))) return null;
		const existing = loadHosts().find(host => host.id === id);
		const record: HostRecord = {
			id,
			label: label?.trim() || existing?.label || hostOf(link),
			deviceName: deviceName.trim() || existing?.deviceName || "peer",
			access,
			candidates: [candidateFor(directAddress, "primary")],
			lastUsedAt: Date.now(),
		};
		persistHosts([record, ...loadHosts().filter(host => host.id !== id)]);
		return { ...record, link };
	}
	const id = hostIdForLink(link);
	const access = { kind: "peer" as const, credentialRef: credentialRef(id) };
	if (!(await secureSet(access.credentialRef, link, { mirror: false }))) return null;
	const existing = loadHosts().find(host => host.id === id);
	const addresses = parsed.wsUrls && parsed.wsUrls.length > 0 ? [...parsed.wsUrls] : [parsed.wsUrl];
	const preferred = options?.preferredAddress;
	if (preferred && addresses.length > 1) {
		const at = addresses.indexOf(preferred);
		if (at > 0) addresses.splice(0, 0, ...addresses.splice(at, 1));
	}
	const record: HostRecord = {
		id,
		label: label?.trim() || existing?.label || hostOf(link),
		deviceName: deviceName.trim() || existing?.deviceName || "peer",
		access,
		candidates: addresses.map((address, index) => candidateFor(address, index === 0 ? "primary" : `alt-${index}`)),
		lastUsedAt: Date.now(),
	};
	persistHosts([record, ...loadHosts().filter(host => host.id !== id)]);
	return { ...record, link };
}

export async function loadResolvedHosts(): Promise<ResolvedHost[]> {
	await migrateLegacyConnections();
	const resolved = await Promise.all(loadHosts().map(resolveHost));
	return resolved.filter((host): host is ResolvedHost => host !== null).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

export const HOSTS_CHANGED_EVENT = "musepi:hosts-changed";

export interface HostsChangedDetail {
	action: "rename" | "forget";
	id: string;
	label?: string;
}

function dispatchHostsChanged(detail: HostsChangedDetail): void {
	if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
	try {
		window.dispatchEvent(new CustomEvent<HostsChangedDetail>(HOSTS_CHANGED_EVENT, { detail }));
	} catch {
		// Ignore environments without CustomEvent dispatch support.
	}
}

export function renameHost(id: string, label: string): void {
	const existing = loadHosts().find(host => host.id === id);
	const resolvedLabel = label.trim() || hostOf(existing?.candidates[0]?.address ?? existing?.label ?? "");
	persistHosts(loadHosts().map(host => (host.id === id ? { ...host, label: resolvedLabel } : host)));
	if (existing) dispatchHostsChanged({ action: "rename", id, label: resolvedLabel });
}

/** Alias used by native shell bridges (`window.__musepiRenameHost`). */
export function renameHostById(id: string, label: string): void {
	renameHost(id, label);
}

export async function removeHost(id: string): Promise<void> {
	const host = loadHosts().find(item => item.id === id);
	if (!host) return;
	await secureRemove(host.access.credentialRef);
	persistHosts(loadHosts().filter(item => item.id !== id));
	dispatchHostsChanged({ action: "forget", id });
}

/** Remove a saved host + secure credential and broadcast `HOSTS_CHANGED_EVENT`. */
export async function forgetHostById(id: string): Promise<boolean> {
	const host = loadHosts().find(item => item.id === id);
	if (!host) return false;
	await removeHost(id);
	return true;
}

function isLegacyConnection(value: unknown): value is LegacyConnection {
	if (typeof value !== "object" || value === null) return false;
	const connection = value as LegacyConnection;
	return typeof connection.link === "string" && typeof connection.name === "string";
}

/** Migrate only after every new credential reaches its target store. A failed
 *  native write keeps the legacy source intact for the next launch. */
async function migrateLegacyConnections(): Promise<void> {
	const raw = await secureGet(LEGACY_KEY);
	if (!raw) return;
	let complete = true;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			for (const entry of parsed.filter(isLegacyConnection)) {
				if (!(await rememberHost(entry.link, entry.name, entry.label))) complete = false;
			}
		}
	} catch {
		complete = false;
	}
	if (complete) await secureRemove(LEGACY_KEY);
}

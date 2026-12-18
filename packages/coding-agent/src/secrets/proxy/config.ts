/**
 * Validation and pure matching for `proxy` delivery metadata.
 *
 * A proxy entry's rules only ever describe exact HTTPS destinations: an exact
 * DNS host, the default port 443, an optional path prefix matched on segment
 * boundaries, and explicit HTTP methods. No wildcard, IP literal, local name,
 * query or userinfo can become a rule; the approval card and Vault editor use
 * this same normalizer, and the proxy server re-reads stored metadata on every
 * request so a rule edit/removal takes effect immediately.
 */
import { isIP } from "node:net";
import type { SecretProxyConfig, SecretProxyMethod, SecretProxyProposedRule, SecretProxyRule } from "./types";

export const MAX_PROXY_RULES = 20;
export const MAX_PROXY_PATH_PREFIX = 2048;
export const MAX_PROXY_HOST_LENGTH = 253;
export const PROXY_PORT = 443;
export const PROXY_METHODS: readonly SecretProxyMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const PROXY_METHOD_SET = new Set<string>(PROXY_METHODS);
export const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_AUTH_HEADERS = new Set([
	"proxy-authorization",
	"proxy-connection",
	"proxy-authenticate",
	"connection",
	"keep-alive",
	"host",
	"content-length",
	"transfer-encoding",
	"te",
	"trailer",
	"upgrade",
]);
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];
const BLOCKED_EXACT_HOSTS = new Set(["localhost", "local", "internal", "broadcasthost"]);
const ALLOWED_CONFIG_KEYS = new Set(["scheme", "header", "username", "rules"]);
const ALLOWED_RULE_KEYS = new Set(["host", "pathPrefix", "methods"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Normalize an exact lowercase ASCII DNS hostname, rejecting IPs and local names. */
export function normalizeProxyHost(raw: unknown, label = "proxy host"): string {
	if (typeof raw !== "string") throw new Error(`${label} must be a string`);
	let host = raw.trim().toLowerCase();
	if (host === "") throw new Error(`${label} must not be empty`);
	if (host.endsWith(".")) host = host.slice(0, -1);
	if (host.length === 0 || host.length > MAX_PROXY_HOST_LENGTH) {
		throw new Error(`${label} must be 1..${MAX_PROXY_HOST_LENGTH} characters`);
	}
	if (/[\s/\\@:*?#[\]%]/u.test(host)) {
		throw new Error(`${label} must be an exact hostname without wildcard, port, path or userinfo`);
	}
	if (isIP(host) !== 0) throw new Error(`${label} must be a DNS hostname, not an IP address`);
	// URL parses IDNA to punycode and rejects malformed labels.
	let ascii: string;
	try {
		const parsed = new URL(`https://${host}`);
		if (
			parsed.username ||
			parsed.password ||
			parsed.port ||
			parsed.pathname !== "/" ||
			parsed.search ||
			parsed.hash
		) {
			throw new Error("bad host");
		}
		ascii = parsed.hostname.toLowerCase().replace(/\.$/, "");
	} catch {
		throw new Error(`${label} is not a valid hostname`);
	}
	if (ascii === "" || ascii.length > MAX_PROXY_HOST_LENGTH) throw new Error(`${label} is not a valid hostname`);
	if (isIP(ascii) !== 0) throw new Error(`${label} must be a DNS hostname, not an IP address`);
	if (BLOCKED_EXACT_HOSTS.has(ascii) || LOCAL_SUFFIXES.some(suffix => ascii.endsWith(suffix))) {
		throw new Error(`${label} must not be a local or internal hostname`);
	}
	const labels = ascii.split(".");
	if (labels.length < 2) throw new Error(`${label} must be a fully-qualified public hostname`);
	for (const part of labels) {
		if (part.length === 0 || part.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(part)) {
			throw new Error(`${label} is not a valid hostname`);
		}
	}
	return ascii;
}

/** Normalize a path prefix: origin path only, no query/fragment/backslash/.. escapes. */
export function normalizeProxyPathPrefix(raw: unknown, label = "proxy pathPrefix"): string {
	if (raw === undefined || raw === null || raw === "") return "/";
	if (typeof raw !== "string") throw new Error(`${label} must be a string`);
	const value = raw.trim();
	if (value === "") return "/";
	if (!value.startsWith("/")) throw new Error(`${label} must start with "/"`);
	if (value.length > MAX_PROXY_PATH_PREFIX) throw new Error(`${label} is too long`);
	if (/[\s\\?#\u0000-\u001f\u007f]/u.test(value)) {
		throw new Error(`${label} must be a path without query, fragment, whitespace or backslash`);
	}
	if (/%2f|%5c|%2e|%00/i.test(value)) throw new Error(`${label} must not contain encoded separators or dots`);
	for (const segment of value.split("/")) {
		if (segment === ".." || segment === ".") throw new Error(`${label} must not contain dot segments`);
	}
	let pathname: string;
	try {
		const parsed = new URL(value, "https://proxy.invalid");
		if (parsed.origin !== "https://proxy.invalid" || parsed.search || parsed.hash) {
			throw new Error("bad path");
		}
		pathname = parsed.pathname;
	} catch {
		throw new Error(`${label} is not a valid path prefix`);
	}
	if (!pathname.startsWith("/")) pathname = `/${pathname}`;
	if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.replace(/\/+$/u, "") || "/";
	if (pathname.length > MAX_PROXY_PATH_PREFIX) throw new Error(`${label} is too long`);
	return pathname;
}

function normalizeMethods(raw: unknown): SecretProxyMethod[] {
	if (!Array.isArray(raw) || raw.length === 0) {
		throw new Error("proxy rule methods must be a non-empty array");
	}
	const out: SecretProxyMethod[] = [];
	const seen = new Set<string>();
	for (const candidate of raw) {
		if (typeof candidate !== "string") throw new Error("proxy rule methods must be strings");
		const method = candidate.trim().toUpperCase();
		if (!PROXY_METHOD_SET.has(method)) {
			throw new Error(`Unsupported proxy method "${candidate}"; allowed: ${PROXY_METHODS.join(", ")}`);
		}
		if (seen.has(method)) continue;
		seen.add(method);
		out.push(method as SecretProxyMethod);
	}
	if (out.length === 0) throw new Error("proxy rule methods must not be empty");
	return out;
}

export function normalizeSecretProxyRule(raw: unknown): Required<SecretProxyRule> {
	if (!isRecord(raw)) throw new Error("proxy rule must be an object");
	const unknownKeys = Object.keys(raw).filter(key => !ALLOWED_RULE_KEYS.has(key));
	if (unknownKeys.length > 0) throw new Error(`proxy rule has unknown field(s): ${unknownKeys.join(", ")}`);
	const host = normalizeProxyHost(raw.host, "proxy rule host");
	const pathPrefix = normalizeProxyPathPrefix(raw.pathPrefix, "proxy rule pathPrefix");
	const methods = normalizeMethods(raw.methods);
	return { host, pathPrefix, methods };
}

export function normalizeSecretProxyConfig(raw: unknown): SecretProxyConfig {
	if (!isRecord(raw)) throw new Error("proxy configuration must be an object");
	const unknownKeys = Object.keys(raw).filter(key => !ALLOWED_CONFIG_KEYS.has(key));
	if (unknownKeys.length > 0) throw new Error(`proxy configuration has unknown field(s): ${unknownKeys.join(", ")}`);
	const scheme = raw.scheme;
	if (scheme !== "bearer" && scheme !== "header" && scheme !== "basic") {
		throw new Error('proxy.scheme must be "bearer", "header" or "basic"');
	}
	const rawHeader = raw.header;
	const rawUsername = raw.username;
	if (rawHeader !== undefined && rawHeader !== null && typeof rawHeader !== "string") {
		throw new Error("proxy.header must be a string");
	}
	if (rawUsername !== undefined && rawUsername !== null && typeof rawUsername !== "string") {
		throw new Error("proxy.username must be a string");
	}
	const header = typeof rawHeader === "string" ? rawHeader.trim() : "";
	const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
	if (scheme === "header") {
		if (header === "" || !HEADER_NAME_RE.test(header)) {
			throw new Error('proxy.header must be a valid HTTP header name for the "header" scheme');
		}
		if (FORBIDDEN_AUTH_HEADERS.has(header.toLowerCase())) {
			throw new Error(`proxy.header must not be a hop-by-hop, proxy or framing header: ${header}`);
		}
		if (username !== "") throw new Error('proxy.username is only valid for the "basic" scheme');
	} else {
		if (header !== "") throw new Error('proxy.header is only valid for the "header" scheme');
		if (scheme === "basic") {
			if (username === "") throw new Error('proxy.username is required for the "basic" scheme');
			if (/[\r\n\u0000]/u.test(username)) throw new Error("proxy.username must not contain control characters");
		} else if (username !== "") {
			throw new Error('proxy.username is only valid for the "basic" scheme');
		}
	}
	if (!Array.isArray(raw.rules)) {
		throw new Error(`proxy.rules must be an array of 1 to ${MAX_PROXY_RULES} rules`);
	}
	const rules: Required<SecretProxyRule>[] = [];
	const seen = new Set<string>();
	for (const candidate of raw.rules) {
		const rule = normalizeSecretProxyRule(candidate);
		const key = `${rule.host}\u0000${rule.pathPrefix}`;
		if (seen.has(key)) throw new Error(`proxy.rules has duplicate rule for ${rule.host}${rule.pathPrefix}`);
		seen.add(key);
		rules.push(rule);
	}
	if (rules.length < 1 || rules.length > MAX_PROXY_RULES) {
		throw new Error(`proxy.rules must contain 1 to ${MAX_PROXY_RULES} rules`);
	}
	return {
		scheme,
		...(scheme === "header" ? { header } : {}),
		...(scheme === "basic" ? { username } : {}),
		rules: rules.map(rule => ({
			host: rule.host,
			pathPrefix: rule.pathPrefix,
			methods: rule.methods,
		})),
	};
}

/** Re-validate and normalize one rule for an approval card / rule append. */
export function normalizeProposedProxyRule(raw: unknown): SecretProxyProposedRule {
	const rule = normalizeSecretProxyRule(raw);
	return { host: rule.host, pathPrefix: rule.pathPrefix, methods: rule.methods };
}

export function proxyAuthHeaderName(config: Pick<SecretProxyConfig, "scheme" | "header">): string {
	return config.scheme === "header" ? (config.header ?? "") : "Authorization";
}

export function formatProxyAuthHeader(config: SecretProxyConfig, value: string): string {
	switch (config.scheme) {
		case "bearer":
			return `Bearer ${value}`;
		case "header":
			return value;
		case "basic": {
			if (typeof config.username !== "string" || config.username === "") {
				throw new Error("Stored proxy secret is missing the Basic username");
			}
			return `Basic ${Buffer.from(`${config.username}:${value}`, "utf8").toString("base64")}`;
		}
	}
}

/** Whether one request header value carries this entry's fake in its configured shape. */
export function proxyHeaderMatchesFake(
	config: Pick<SecretProxyConfig, "scheme" | "header" | "username">,
	headerValue: string,
	fake: string,
): boolean {
	if (fake === "") return false;
	switch (config.scheme) {
		case "bearer": {
			const match = /^Bearer (\S+)$/i.exec(headerValue.trim());
			return match !== null && match[1] === fake;
		}
		case "header":
			return headerValue.trim() === fake;
		case "basic": {
			if (typeof config.username !== "string" || config.username === "") return false;
			const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(headerValue.trim());
			if (!match) return false;
			let decoded: string;
			try {
				decoded = Buffer.from(match[1]!, "base64").toString("utf8");
			} catch {
				return false;
			}
			const colon = decoded.indexOf(":");
			if (colon < 0) return false;
			return decoded.slice(0, colon) === config.username && decoded.slice(colon + 1) === fake;
		}
	}
}

/** Path prefix boundary match: `/v1` matches `/v1` and `/v1/x`, never `/v10` or `/v1x`. */
export function proxyPathMatchesPrefix(pathname: string, pathPrefix: string): boolean {
	const prefix = pathPrefix === "" ? "/" : pathPrefix;
	if (prefix === "/") return pathname.startsWith("/");
	const normalized = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
	return pathname === normalized || pathname.startsWith(`${normalized}/`);
}

export function proxyRuleMatches(
	rule: Pick<SecretProxyRule, "host" | "pathPrefix" | "methods">,
	host: string,
	pathname: string,
	method: string,
): boolean {
	return (
		rule.host === host &&
		proxyPathMatchesPrefix(pathname, rule.pathPrefix ?? "/") &&
		rule.methods.includes(method.toUpperCase() as SecretProxyMethod)
	);
}

/** First matching rule index, or -1. */
export function findProxyRuleIndex(
	config: Pick<SecretProxyConfig, "rules">,
	host: string,
	pathname: string,
	method: string,
): number {
	const upper = method.toUpperCase();
	return config.rules.findIndex(rule => proxyRuleMatches(rule, host, pathname, upper));
}

/** Sanitize a request pathname for display/audit: no query/fragment/control chars. */
export function sanitizeProxyPathname(raw: string): string {
	let pathname = raw;
	const cut = pathname.search(/[?#]/u);
	if (cut >= 0) pathname = pathname.slice(0, cut);
	pathname = pathname.replace(/[\u0000-\u001f\u007f]/gu, "");
	if (!pathname.startsWith("/")) pathname = `/${pathname}`;
	return pathname.length > MAX_PROXY_PATH_PREFIX ? pathname.slice(0, MAX_PROXY_PATH_PREFIX) : pathname;
}

/**
 * Whether an IP address is globally routable unicast. Used after DNS resolution
 * of the upstream host: every returned address must pass, and the connection is
 * pinned to one of them.
 */
export function isPublicUnicastAddress(address: string, family?: number): boolean {
	const value = address.trim().toLowerCase();
	const kind = family === 4 || family === 6 ? family : isIP(value);
	if (kind === 4) {
		const parts = value.split(".").map(part => Number(part));
		if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
		const [a, b, c] = parts as [number, number, number, number];
		if (a === 0 || a === 10 || a === 127) return false;
		if (a === 100 && b >= 64 && b <= 127) return false;
		if (a === 169 && b === 254) return false;
		if (a === 172 && b >= 16 && b <= 31) return false;
		if (a === 192 && b === 168) return false;
		if (a === 192 && b === 0 && c === 0) return false;
		if (a === 192 && b === 0 && c === 2) return false;
		if (a === 198 && (b === 18 || b === 19)) return false;
		if (a === 198 && b === 51 && c === 100) return false;
		if (a === 203 && b === 0 && c === 113) return false;
		if (a >= 224) return false;
		// 192.88.99.0/24 (6to4 relay anycast) is reserved.
		if (a === 192 && b === 88 && c === 99) return false;
		return true;
	}
	if (kind === 6) {
		let canonical = value;
		if (canonical.startsWith("[") && canonical.endsWith("]")) canonical = canonical.slice(1, -1);
		// Zone ids are never public.
		if (canonical.includes("%")) return false;
		// Embed IPv4 checks for IPv4-mapped/compatible and NAT64/6to4 forms.
		const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/u.exec(canonical);
		let embedded: string | null = v4Tail?.[1] ?? null;
		const hexMatch = /^([0-9a-f:]+)$/u.exec(canonical);
		if (!embedded && hexMatch) {
			const expanded = expandIpv6(canonical);
			if (!expanded) return false;
			const groups = expanded;
			if (groups.slice(0, 5).every(g => g === 0) && (groups[5] === 0 || groups[5] === 0xffff)) {
				embedded = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
			} else if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every(g => g === 0)) {
				embedded = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
			} else if (groups[0] === 0x2002) {
				embedded = `${groups[1]! >> 8}.${groups[1]! & 0xff}.${groups[2]! >> 8}.${groups[2]! & 0xff}`;
			}
		}
		if (embedded) return isPublicUnicastAddress(embedded, 4);
		const groups = expandIpv6(canonical);
		if (!groups) return false;
		const first = groups[0]!;
		if (groups.every(g => g === 0)) return false;
		if (groups.slice(0, 7).every(g => g === 0) && groups[7] === 1) return false; // ::1
		if ((first & 0xfe00) === 0xfc00) return false; // ULA
		if ((first & 0xffc0) === 0xfe80) return false; // link-local
		if ((first & 0xff00) === 0xff00) return false; // multicast
		if (first === 0x2001 && groups[1] === 0x0db8) return false; // documentation
		if (first === 0x2001 && (groups[1] ?? 0) === 0x0000) return false; // Teredo/special 2001::/32
		if (first === 0x0100 && groups.slice(1, 4).every(g => g === 0)) return false; // discard
		if ((first & 0xfff0) === 0x3ff0) return false; // documentation? 3fff::/20
		if ((first & 0xe000) !== 0x2000) return false; // only 2000::/3 global unicast
		return true;
	}
	return false;
}

function expandIpv6(raw: string): number[] | null {
	if (!raw.includes(":")) return null;
	const double = raw.indexOf("::");
	let left = raw;
	let right = "";
	if (double >= 0) {
		left = raw.slice(0, double);
		right = raw.slice(double + 2);
	}
	const parseSide = (side: string): number[] | null => {
		if (side === "") return [];
		const groups = side.split(":");
		const out: number[] = [];
		for (const group of groups) {
			if (group.includes(".")) {
				const v4 = group.split(".").map(part => Number(part));
				if (v4.length !== 4 || v4.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
				out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
				continue;
			}
			if (!/^[0-9a-f]{1,4}$/iu.test(group)) return null;
			out.push(Number.parseInt(group, 16));
		}
		return out;
	};
	const l = parseSide(left);
	const r = parseSide(right);
	if (!l || !r) return null;
	if (double >= 0) {
		const missing = 8 - l.length - r.length;
		if (missing < 0) return null;
		return [...l, ...Array.from({ length: missing }, () => 0), ...r];
	}
	return l.length === 8 ? l : null;
}

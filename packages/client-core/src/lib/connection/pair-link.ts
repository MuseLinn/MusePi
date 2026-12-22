import { newHostId, normalizeRemoteHostUrl } from "../remote-hosts";
import type { ConnectionTarget } from "./targets";

export type PairRouteTag = "lan" | "tailscale" | "tunnel" | "direct";

export interface PairLinkPayload {
	/** Human-readable device name, e.g. "rog" or "Home-VPS". */
	name: string;
	/** Primary daemon WebSocket endpoint (without token). */
	url: string;
	/** Alternate endpoints for the same daemon in priority order (LAN → Tailscale → Tunnel). */
	candidates: string[];
	/** Optional bearer/session token. */
	token?: string;
}

export interface ParsedPairLink extends PairLinkPayload {
	/** Human-friendly route tags derived from primary + candidate endpoints. */
	routes: PairRouteTag[];
}

const PAIR_SCHEME = "musepi:";

/** Classify an endpoint so the UI can explain roaming paths in plain words. */
export function classifyRoute(endpoint: string): PairRouteTag {
	try {
		const host = new URL(endpoint).hostname.toLowerCase();
		if (host.endsWith(".ts.net") || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) {
			return "tailscale";
		}
		if (
			host === "localhost" ||
			host === "127.0.0.1" ||
			host === "::1" ||
			host.endsWith(".local") ||
			/^10\./.test(host) ||
			/^192\.168\./.test(host) ||
			/^172\.(1[6-9]|2\d|3[01])\./.test(host)
		) {
			return "lan";
		}
		if (
			host.endsWith(".trycloudflare.com") ||
			host.endsWith(".ngrok-free.app") ||
			host.endsWith(".ngrok.io") ||
			host.endsWith(".ngrok.app")
		) {
			return "tunnel";
		}
		return "direct";
	} catch {
		return "direct";
	}
}

function dedupeEndpoints(primary: string, candidates: readonly string[]): { url: string; candidates: string[] } {
	const seen = new Set<string>();
	const all: string[] = [];
	for (const raw of [primary, ...candidates]) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		try {
			const normalized = normalizeRemoteHostUrl(trimmed);
			if (seen.has(normalized)) continue;
			seen.add(normalized);
			all.push(normalized);
		} catch {
			// Skip malformed alternate candidates instead of aborting the whole link.
		}
	}
	if (all.length === 0) throw new Error("Pairing link has no valid endpoint");
	const [first, ...rest] = all;
	return { url: first, candidates: rest };
}

/**
 * Encode a host's reachable endpoints into a single copyable `musepi://pair`
 * link so another computer can join with one paste and automatically roam
 * across LAN, Tailscale and Tunnel routes.
 */
export function encodePairLink(input: {
	name: string;
	url: string;
	candidates?: readonly string[];
	token?: string;
}): string {
	const { url, candidates } = dedupeEndpoints(input.url, input.candidates ?? []);
	const params = new URLSearchParams();
	params.set("v", "1");
	const cleanName = input.name.trim();
	if (cleanName) params.set("n", cleanName);
	params.set("u", url);
	for (const candidate of candidates) {
		params.append("c", candidate);
	}
	if (input.token?.trim()) params.set("t", input.token.trim());
	return `musepi://pair?${params.toString()}`;
}

function defaultLabelFromUrl(endpoint: string): string {
	try {
		const parsed = new URL(endpoint);
		return parsed.hostname || endpoint;
	} catch {
		return endpoint;
	}
}

/**
 * Parse a `musepi://pair?...` link — or forgivingly accept a plain
 * `ws://`, `wss://`, `http://` or `https://` endpoint (including `?token=`)
 * so pasting any MusePi link works on the first try.
 */
export function parsePairLink(rawInput: string): ParsedPairLink {
	const trimmed = rawInput.trim();
	if (!trimmed) throw new Error("Pairing link is empty");

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("Paste a musepi://pair link or a valid host URL");
	}

	if (parsed.protocol === PAIR_SCHEME) {
		if (parsed.hostname !== "pair" && parsed.pathname !== "//pair" && parsed.pathname !== "/pair") {
			throw new Error("Unsupported MusePi link type");
		}
		const primaryRaw = parsed.searchParams.get("u") ?? "";
		const candidateRaws = parsed.searchParams.getAll("c");
		const { url, candidates } = dedupeEndpoints(primaryRaw, candidateRaws);
		const name = parsed.searchParams.get("n")?.trim() || defaultLabelFromUrl(url);
		const token = parsed.searchParams.get("t")?.trim() || undefined;
		const routes = [...new Set([url, ...candidates].map(classifyRoute))];
		return { name, url, candidates, ...(token ? { token } : {}), routes };
	}

	if (
		parsed.protocol === "ws:" ||
		parsed.protocol === "wss:" ||
		parsed.protocol === "http:" ||
		parsed.protocol === "https:"
	) {
		const token = parsed.searchParams.get("token")?.trim() || undefined;
		const cleanParams = new URLSearchParams(parsed.searchParams);
		cleanParams.delete("token");
		const qs = cleanParams.toString();
		const stripped = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}${qs ? `?${qs}` : ""}`;
		const url = normalizeRemoteHostUrl(stripped);
		const name = defaultLabelFromUrl(url);
		return {
			name,
			url,
			candidates: [],
			...(token ? { token } : {}),
			routes: [classifyRoute(url)],
		};
	}

	throw new Error("Paste a musepi://pair link or a ws/wss/http/https URL");
}

/** Convert a parsed pairing link directly into a persisted `ConnectionTarget`. */
export function targetFromPairLink(parsed: ParsedPairLink, labelOverride?: string): ConnectionTarget {
	return {
		id: newHostId(),
		label: labelOverride?.trim() || parsed.name,
		url: parsed.url,
		...(parsed.candidates.length > 0 ? { candidates: parsed.candidates } : {}),
		...(parsed.token ? { token: parsed.token } : {}),
		kind: "manual",
	};
}

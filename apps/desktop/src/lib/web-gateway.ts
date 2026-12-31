/**
 * Web-hosted desktop gateway bootstrap helpers.
 *
 * When the full `apps/desktop` renderer is served over HTTP(S) by the daemon's
 * desktop gateway (`musepi serve --web-port <p>`, optionally with
 * `--remote-token <t>`), it discovers its same-origin `/ws` endpoint from
 * `/__daemon.json` and, when auth is required, exchanges the remote access
 * token for an HttpOnly session cookie via `/__auth/login`.
 *
 * Non-gateway HTTP origins (Vite dev server, static `web-demo`) answer 404 or
 * HTML for `/__daemon.json`, so `probeWebGateway` returns `null` and boot
 * falls through unchanged.
 */

import { resolveActiveTargetId } from "@musepi/client-core/src/lib/connection/target-store";
import { type ConnectionTarget, LOCAL_TARGET_ID, stripToken } from "@musepi/client-core/src/lib/connection/targets";
import { isElectron } from "./electron";

type WebGatewayScope = "owner" | "viewer";

export interface WebGatewayProbeResult {
	wsUrl: string;
	authRequired: boolean;
	authenticated: boolean;
	surface: "desktop" | "compat";
	scope?: WebGatewayScope;
}

export type WebGatewayLoginResult =
	{ ok: true } | { ok: false; status: number; reason: "invalid" | "rate_limited" | "network" };

/**
 * Point the built-in local row at the gateway's same-origin WebSocket.
 * The stored loopback port stays on disk; only the in-memory connect URL changes,
 * and leftover candidates are dropped so the browser never falls back to `:8300`.
 */
export function bindGatewayLocalTarget(target: ConnectionTarget, wsUrl: string): ConnectionTarget {
	if (target.id !== LOCAL_TARGET_ID && target.kind !== "local") return target;
	const { candidates: _candidates, ...rest } = target;
	return { ...rest, url: wsUrl };
}

/**
 * Which host row owns this endpoint when the shell is served by the desktop
 * web gateway. Same-origin `/ws` is the local daemon even though the stored
 * local row still names `ws://127.0.0.1:8300`.
 */
export function resolveGatewayActiveTargetId(
	targets: readonly ConnectionTarget[],
	daemonUrl: string,
	chosenId: string | null,
	gatewayWsUrl: string | null | undefined,
): string | null {
	if (gatewayWsUrl && stripToken(daemonUrl) === stripToken(gatewayWsUrl)) return LOCAL_TARGET_ID;
	return resolveActiveTargetId(targets, daemonUrl, chosenId);
}

/** True when the document runs over HTTP(S) (outside Electron `file://`). */
export function isWebHostedDocument(loc?: Pick<Location, "protocol">): boolean {
	const current = loc ?? (typeof window !== "undefined" ? window.location : undefined);
	return current?.protocol === "http:" || current?.protocol === "https:";
}

/** True when running in a plain browser over HTTP(S) without the Electron preload bridge. */
export function isRemoteWebBrowser(loc?: Pick<Location, "protocol">): boolean {
	return isWebHostedDocument(loc) && !isElectron();
}

/** Build the same-origin WebSocket URL for `wsPath` (`https:` → `wss:`). */
export function sameOriginWsUrl(wsPath = "/ws", loc?: Pick<Location, "protocol" | "host">): string {
	const current = loc ?? window.location;
	const proto = current.protocol === "https:" ? "wss:" : "ws:";
	const normalizedPath = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
	return `${proto}//${current.host}${normalizedPath}`;
}

/** Parse `#token=<value>` or `#...&token=<value>` from the URL fragment. */
export function extractHashToken(hash?: string): string | null {
	const raw = hash ?? (typeof window !== "undefined" ? window.location.hash : "");
	const trimmed = raw.startsWith("#") ? raw.slice(1) : raw;
	if (!trimmed) return null;
	const params = new URLSearchParams(trimmed);
	const token = params.get("token")?.trim();
	return token ? token : null;
}

/** Remove `token` from `location.hash` without reloading or leaving history. */
export function clearHashToken(win?: Pick<Window, "location" | "history">): void {
	const target = win ?? (typeof window !== "undefined" ? window : undefined);
	if (!target) return;
	const raw = target.location.hash;
	const trimmed = raw.startsWith("#") ? raw.slice(1) : raw;
	if (!trimmed) return;
	const params = new URLSearchParams(trimmed);
	if (!params.has("token")) return;
	params.delete("token");
	const rest = params.toString();
	const nextHash = rest ? `#${rest}` : "";
	const nextUrl = `${target.location.pathname}${target.location.search}${nextHash}`;
	target.history.replaceState(null, "", nextUrl);
}

/** Exchange a remote access token for the gateway's HttpOnly session cookie. */
export async function loginWebGateway(token: string, fetchImpl: typeof fetch = fetch): Promise<WebGatewayLoginResult> {
	try {
		const res = await fetchImpl("/__auth/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ token }),
			cache: "no-store",
			credentials: "same-origin",
		});
		if (res.ok) return { ok: true };
		if (res.status === 429) return { ok: false, status: res.status, reason: "rate_limited" };
		return { ok: false, status: res.status, reason: "invalid" };
	} catch {
		return { ok: false, status: 0, reason: "network" };
	}
}

/** Clear the gateway's HttpOnly session cookie. */
export async function logoutWebGateway(fetchImpl: typeof fetch = fetch): Promise<void> {
	try {
		await fetchImpl("/__auth/logout", {
			method: "POST",
			cache: "no-store",
			credentials: "same-origin",
		});
	} catch {
		// Best effort: clearing client state proceeds even if the daemon is gone.
	}
}

/**
 * Probe `/__daemon.json` on the current HTTP(S) origin. Returns `null` when
 * this document is not served by the daemon's desktop web gateway.
 */
export async function probeWebGateway(options?: {
	fetchImpl?: typeof fetch;
	loc?: Pick<Location, "protocol" | "host" | "hash">;
	onClearHash?: () => void;
}): Promise<WebGatewayProbeResult | null> {
	const fetchImpl = options?.fetchImpl ?? fetch;
	const loc = options?.loc ?? (typeof window !== "undefined" ? window.location : undefined);
	if (!loc || !isWebHostedDocument(loc)) return null;

	let config: { surface?: unknown; wsPath?: unknown; authRequired?: unknown };
	try {
		const res = await fetchImpl("/__daemon.json", { cache: "no-store", credentials: "same-origin" });
		if (!res.ok) return null;
		const contentType = res.headers.get("content-type") ?? "";
		if (!contentType.includes("application/json")) return null;
		config = (await res.json()) as { surface?: unknown; wsPath?: unknown; authRequired?: unknown };
	} catch {
		return null;
	}

	const wsPath = typeof config?.wsPath === "string" && config.wsPath.startsWith("/") ? config.wsPath : null;
	const authRequired = config?.authRequired === true;
	const surface = config?.surface === "desktop" ? "desktop" : "compat";
	if (!wsPath || (surface !== "desktop" && !authRequired)) return null;

	let authenticated = !authRequired;
	let scope: WebGatewayScope | undefined = authRequired ? undefined : "owner";
	if (authRequired) {
		const hashToken = extractHashToken(loc.hash);
		if (hashToken) {
			await loginWebGateway(hashToken, fetchImpl);
			options?.onClearHash?.();
		}
		try {
			const statusRes = await fetchImpl("/__auth/status", { cache: "no-store", credentials: "same-origin" });
			if (statusRes.ok) {
				const status = (await statusRes.json()) as { authenticated?: unknown; scope?: unknown };
				authenticated = status?.authenticated === true;
				if (status?.scope === "owner" || status?.scope === "viewer") scope = status.scope;
			}
		} catch {
			authenticated = false;
		}
	}

	return {
		wsUrl: sameOriginWsUrl(wsPath, loc),
		authRequired,
		authenticated,
		surface,
		...(scope ? { scope } : {}),
	};
}

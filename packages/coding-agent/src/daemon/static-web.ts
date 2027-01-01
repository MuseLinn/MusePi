/**
 * HTTP static server and optional single-origin desktop gateway for the daemon.
 *
 * In `compat` mode (default), serves the built `client-core` SPA over loopback
 * HTTP for the Electron compat shell (`loadURL`), while the JSON-RPC WS stays
 * on `ws-transport.ts`.
 *
 * In `desktop` gateway mode (`surface: "desktop"`, `requireAuth: true`, `ws`),
 * serves the full `apps/desktop` SPA, `/__auth/*` cookie login/logout/status,
 * same-origin `/ws` JSON-RPC WebSocket upgrades (via Bun.serve native
 * websocket support), `/extensions/artifacts/*`, and plugin routes on one
 * HTTP(S) origin behind Tailscale Serve, Cloudflare Tunnel, or a reverse proxy.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import type { AccessScope, RemoteAccessGrantStore } from "./access-grants";
import { isPrivateAddress, lanRequested } from "./listen-scope";
import { isAllowedLoopbackHostHeader, isAllowedLoopbackOrigin, isLoopbackHostname } from "./loopback-guard";
import type { DaemonConnection } from "./server";
import {
	isMalformedOriginHeader,
	rejectionForOrigin,
	requestEffectiveOrigin,
	RouteTable,
	validateAuthorityHost,
	type WebRouteRegistry,
} from "./web-routes";

export interface DaemonWebWsBridge {
	onMessage(conn: DaemonConnection, text: string): void;
	onClose(connId: string): void;
	maxRequestBytes?: number;
}

export interface DaemonWebOptions {
	/** Port to bind. 0 picks a free ephemeral port. */
	port: number;
	/** Bind host. Defaults to loopback (local GUI / compat shell). */
	host?: string;
	/**
	 * Open this listener to the local network.
	 *
	 * Without it the handle binds loopback whatever `host` says: this server
	 * hands out compiled plugin modules, which is an execution surface, so a
	 * stray `host` value in a config file must not be enough to publish it. See
	 * `listen-scope.ts` for the three layers, including the accept-time check
	 * that drops any peer whose addresses are not on a private network.
	 */
	confirmLan?: boolean;
	/** Absolute path to the renderer dist directory (`apps/desktop/dist` or `client-core/dist`). */
	distDir: string;
	/** Which frontend bundle this listener serves (default `"compat"`). */
	surface?: "desktop" | "compat";
	/** Require token authentication (HttpOnly session cookie or Bearer token) for
	 *  `/ws`, `/extensions/artifacts/*`, and plugin routes. Never exposes the raw
	 *  token in `/__daemon.json`. */
	requireAuth?: boolean;
	/** Allow non-loopback `Host` headers (Tailscale `*.ts.net`, Cloudflare Tunnel,
	 *  reverse proxy). Defaults to `options.requireAuth === true`. */
	allowForwardedHost?: boolean;
	/** Optional same-origin JSON-RPC WebSocket bridge served at `/ws`. */
	ws?: DaemonWebWsBridge;
	/** Daemon JSON-RPC WebSocket port — served to the renderer via
	 *  `/__daemon.json` in legacy compat mode. */
	wsPort?: number;
	/** Bearer token for the daemon WS. Required when `requireAuth` is true. */
	token?: string;
	/** Optional scoped per-device grant store (`owner` / `viewer` tokens with live revocation). */
	grantStore?: RemoteAccessGrantStore;
	/** Optional persisted 32-byte HMAC key for signed gateway session cookies. */
	cookieKey?: Buffer;
}

interface GatewayWsData {
	connId: string;
	remoteAddress?: string;
	accessScope: AccessScope;
	grantId?: string;
	conn: DaemonConnection | null;
	closed: boolean;
}

const SESSION_COOKIE = "musepi_web_session";
const AUTH_STATUS_PATH = "/__auth/status";
const AUTH_LOGIN_PATH = "/__auth/login";
const AUTH_LOGOUT_PATH = "/__auth/logout";
const WS_PATH = "/ws";
const DEFAULT_MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const LOGIN_RATE_LIMIT_MAX = 10;
const LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;

function timingSafeEqualStr(a: string, b: string): boolean {
	const bufA = Buffer.from(a);
	const bufB = Buffer.from(b);
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

function readCookie(req: Request, name: string): string | null {
	const header = req.headers.get("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		const key = part.slice(0, eq).trim();
		if (key === name) {
			try {
				return decodeURIComponent(part.slice(eq + 1).trim());
			} catch {
				return part.slice(eq + 1).trim();
			}
		}
	}
	return null;
}

function extractBearerToken(req: Request): string | null {
	const auth = req.headers.get("authorization");
	if (!auth) return null;
	const match = /^Bearer\s+(.+)$/i.exec(auth);
	return match?.[1]?.trim() || null;
}

function isSameOriginRequest(req: Request, trustProxy: boolean): boolean {
	const expected = requestEffectiveOrigin(req, { trustProxy });
	if (!expected) return false;
	return rejectionForOrigin(req, expected) === null;
}

function isSecureRequest(req: Request, url: URL, trustProxy: boolean): boolean {
	const forwardedProto = trustProxy
		? req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
		: undefined;
	return forwardedProto === "https" || url.protocol === "https:";
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			...(extraHeaders ?? {}),
		},
	});
}

export interface DaemonWebHandle {
	/** Actual listening port (useful when port 0 was requested). */
	port: number;
	/** Loopback origin (http://127.0.0.1:<port>). */
	url: string;
	/**
	 * Plugin-owned routes on this port.
	 *
	 * The daemon hands this to plugins so they can serve their own HTTP API and
	 * event streams instead of polling `ext.call`. Undefined only when the
	 * server was constructed without a route table (tests that want the plain
	 * static behaviour).
	 */
	routes?: WebRouteRegistry;
	close: () => Promise<void>;
}

const DAEMON_CONFIG_PATH = "/__daemon.json";

/**
 * The address this handle listens on, after the LAN policy.
 *
 * `options.host` is honoured only when it names loopback or when the LAN is
 * confirmed: this server serves compiled plugin modules, so an address sitting
 * in a config file is evidence of intent, never permission. A caller that asks
 * for `0.0.0.0` without confirming gets loopback and a warning — refusing to
 * start would be worse than starting safe and saying so.
 */
function resolveBindHost(options: DaemonWebOptions): string {
	const requested = options.host?.trim();
	const wantsLan = options.confirmLan === true || lanRequested();
	const requestedIsLoopback = !requested || requested === "127.0.0.1" || requested === "localhost";
	if (!wantsLan) {
		if (!requestedIsLoopback) {
			logger.warn(
				`web handle ignoring host ${requested}: LAN access needs confirmLan (or MUSEPI_LAN=1); binding loopback`,
			);
		}
		return "127.0.0.1";
	}
	// `::` is the IPv6 wildcard; treat it as the same intent as `0.0.0.0` rather
	// than binding a family the rest of this file cannot address.
	if (!requested || requested === "localhost" || requested === "::") return "0.0.0.0";
	return requested;
}

/** Injected compat slot host: served only to
 *  `?shell=1` (the Electron compat shell). The client-core bundle stays a
 *  passive renderer — this script is the host that pulls the daemon's
 *  compiled `conversation.chat.node` extension components (extensions.list) and
 *  registers them on `window.MusePiCompatHost`; the bundle's Transcript then
 *  dispatches registered kinds through the same seat it uses for an injected
 *  renderTranscriptNode. Runs entirely outside the React tree; the bundle
 *  exposes window.MusePiReact so blob-imported modules bind to its instance.
 */
export function compatSlotHostScript(): string {
	return `
<script>
(() => {
	const rpc = (() => {
		let ws = null;
		let seq = 0;
		const pending = new Map();
		const open = () =>
			new Promise((resolve, reject) => {
				if (ws && ws.readyState === WebSocket.OPEN) return resolve();
				fetch("/__daemon.json")
					.then(r => r.json())
					.then(cfg => {
						if (!cfg || typeof cfg.wsUrl !== "string") throw new Error("no wsUrl");
						const url = cfg.wsUrl + (typeof cfg.token === "string" ? "?token=" + encodeURIComponent(cfg.token) : "");
						ws = new WebSocket(url);
						ws.onopen = resolve;
						ws.onerror = () => reject(new Error("daemon ws error"));
						ws.onmessage = ev => {
							let msg;
							try {
								msg = JSON.parse(ev.data);
							} catch {
								return;
							}
							if (msg && typeof msg.id === "number") {
								const p = pending.get(msg.id);
								if (p) {
									pending.delete(msg.id);
									msg.error ? p.reject(new Error(String(msg.error))) : p.resolve(msg.result);
								}
							}
						};
					})
					.catch(reject);
			});
		return (method, params) =>
			open().then(() =>
				new Promise((resolve, reject) => {
					const id = ++seq;
					pending.set(id, { resolve, reject });
					ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
				}),
			);
	})();
	const load = async () => {
		let registry;
		try {
			registry = await rpc("extensions.list", {});
		} catch {
			return; // daemon unreachable — no extensions to host
		}
		// Shell modes: compatibility = conversation.chat.node only; extended adds
		// the composer/panel/statusbar slots; enhanced keeps those plus native
		// shell UI (Electron side). The injected host registers components for
		// the slots the current mode consumes.
		const mode = registry && registry.shell && typeof registry.shell.mode === "string"
			? registry.shell.mode
			: "compatibility";
		const slots = new Set(["conversation.chat.node"]);
		if (mode === "extended" || mode === "enhanced") {
			slots.add("conversation.composer.dock");
			slots.add("panel.tab.dock");
			slots.add("statusbar");
		}
		const items = registry && Array.isArray(registry.components)
			? registry.components.filter(c => c && slots.has(c.slot) && c.code)
			: [];
		if (items.length === 0) return;
		const host = window.MusePiCompatHost;
		if (!host || typeof host.register !== "function") return;
		for (const item of items) {
			try {
				if (item.css) {
					const style = document.createElement("style");
					style.setAttribute("data-slot-css", item.extensionId + ":" + item.slot);
					style.textContent = item.css;
					document.head.appendChild(style);
				}
				const url = URL.createObjectURL(new Blob([item.code], { type: "text/javascript" }));
				const mod = await import(url);
				if (typeof mod.default === "function") {
					host.register(item.slot, item.entryKinds ?? [], mod.default, item.extensionId);
				}
				URL.revokeObjectURL(url);
			} catch {
				// component failed to compile/load — built-in rendering stays
			}
		}
	};
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", load, { once: true });
	} else {
		load();
	}
})();
</script>
`;
}

/** Boot config for the served renderer. Desktop gateway mode never includes
 *  the bearer token or a hardcoded loopback WS URL — even when loopback
 *  desktop serving skips cookie auth. */
export function daemonWebConfig(options: DaemonWebOptions): string {
	const surface = options.surface ?? "compat";
	if (surface === "desktop" || options.requireAuth === true) {
		return JSON.stringify({
			surface,
			wsPath: options.ws ? WS_PATH : undefined,
			authRequired: options.requireAuth === true,
		});
	}
	return JSON.stringify({
		wsUrl: options.wsPort ? `ws://127.0.0.1:${options.wsPort}/` : undefined,
		token: options.token,
	});
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".cjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".wasm": "application/wasm",
	".webmanifest": "application/manifest+json",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".xml": "application/xml; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
};

function safeDistPath(distDir: string, urlPath: string): string {
	const root = path.normalize(distDir);
	const resolved = path.normalize(path.join(root, decodeURIComponent(urlPath)));
	// Compare by relative path, not string prefix: a dist dir spelled with
	// forward slashes (env-configured) normalizes to backslashes on Windows, and
	// a prefix test then rejects every asset and answers index.html for all of
	// them — module scripts fail with a MIME error.
	const relative = path.relative(root, resolved);
	if (relative.startsWith("..") || path.isAbsolute(relative)) return path.join(root, "index.html");
	return resolved;
}

/**
 * Serve the renderer bundle over HTTP (and optionally host same-origin `/ws`
 * JSON-RPC + cookie auth in desktop gateway mode). SPA fallback: any non-asset
 * path (no extension) returns index.html so client-side routing works.
 */
export async function startDaemonWeb(options: DaemonWebOptions): Promise<DaemonWebHandle> {
	if (!options.distDir || !(await Bun.file(path.join(options.distDir, "index.html")).exists())) {
		throw new Error(`renderer dist not found at ${options.distDir} (build client-core first)`);
	}
	const requireAuth = options.requireAuth === true;
	const surface = options.surface ?? "compat";
	const allowForwardedHost = options.allowForwardedHost ?? requireAuth;
	if (requireAuth && !options.token) {
		throw new Error("startDaemonWeb: requireAuth needs a non-empty token");
	}
	const authToken = options.token ?? "";
	const grantStore = options.grantStore;
	const cookieKey = requireAuth
		? options.cookieKey && options.cookieKey.byteLength === 32
			? options.cookieKey
			: randomBytes(32)
		: Buffer.alloc(0);
	const signSessionCookie = (principalId: string): string =>
		`${principalId}.${createHmac("sha256", cookieKey).update(principalId).digest("hex")}`;
	const loginFailures = new Map<string, { count: number; resetAt: number }>();
	const textDecoder = new TextDecoder();
	const wsBridge = options.ws;
	const maxRequestBytes = wsBridge?.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
	let wsCounter = 0;

	const authenticateTokenValue = (
		token: string,
	): { principalId: string; scope: AccessScope; grantId?: string } | null => {
		if (!token) return null;
		if (timingSafeEqualStr(token, authToken)) {
			return { principalId: "master", scope: "owner" };
		}
		const grant = grantStore?.authenticateToken(token);
		if (grant) {
			return { principalId: grant.id, scope: grant.scope, grantId: grant.id };
		}
		return null;
	};

	const authenticateRequest = (
		req: Request,
		allowQueryToken = false,
	): { principalId: string; scope: AccessScope; grantId?: string } | null => {
		if (!requireAuth) return { principalId: "local", scope: "owner" };
		const cookie = readCookie(req, SESSION_COOKIE);
		if (cookie) {
			const dot = cookie.indexOf(".");
			if (dot > 0) {
				const principalId = cookie.slice(0, dot);
				const expected = signSessionCookie(principalId);
				if (timingSafeEqualStr(cookie, expected)) {
					if (principalId === "master") {
						return { principalId: "master", scope: "owner" };
					}
					const active = grantStore?.isGrantActive(principalId);
					if (active) {
						return { principalId: active.id, scope: active.scope, grantId: active.id };
					}
				}
			}
		}
		const bearer = extractBearerToken(req);
		if (bearer) {
			const hit = authenticateTokenValue(bearer);
			if (hit) return hit;
		}
		if (allowQueryToken) {
			const url = new URL(req.url);
			const queryToken = url.searchParams.get("token");
			if (queryToken) {
				const hit = authenticateTokenValue(queryToken);
				if (hit) return hit;
			}
		}
		return null;
	};

	const checkLoginRateLimit = (ip: string): boolean => {
		const now = Date.now();
		const entry = loginFailures.get(ip);
		if (!entry) return true;
		if (now >= entry.resetAt) {
			loginFailures.delete(ip);
			return true;
		}
		return entry.count < LOGIN_RATE_LIMIT_MAX;
	};

	const recordLoginFailure = (ip: string): void => {
		const now = Date.now();
		const entry = loginFailures.get(ip);
		if (!entry || now >= entry.resetAt) {
			loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_RATE_LIMIT_WINDOW_MS });
			return;
		}
		entry.count += 1;
	};

	const bindHost = resolveBindHost(options);
	// Layer 3 only when the bind is wide. `listen-scope.ts` explains why the
	// check exists; the note there about checking BOTH ends cannot be honoured
	// on this server (see the fetch branch below).
	const wideBind = bindHost === "0.0.0.0";
	// Declared before serve() so the fetch handler closes over it. Its `origin`
	// needs the ACTUAL port (0 = ephemeral), so it is created just after the
	// server reports one — the handler reads the variable, not a value captured
	// at construction.
	let routeTable: RouteTable | undefined;
	let server: Bun.Server<GatewayWsData> | undefined;
	const fetchHandler = async (req: Request, srv: Bun.Server<GatewayWsData>): Promise<Response> => {
		const peer = srv.requestIP(req)?.address;
		// Layer 3 for a wide bind. `Bun.serve` exposes no `connection` event,
		// so the check runs at the head of the fetch path: a refused peer is
		// answered 403 before reaching a plugin route, the SPA or
		// `__daemon.json`.
		if (wideBind && !isPrivateAddress(peer)) {
			logger.warn(`web handle refused ${peer ?? "unknown"}: not a private network`);
			return new Response("forbidden", { status: 403 });
		}
		const hostHeader = req.headers.get("host") ?? undefined;
		if (hostHeader !== undefined && validateAuthorityHost(hostHeader) === null) {
			return new Response("bad request", { status: 400 });
		}
		if (!allowForwardedHost) {
			if (!wideBind && !isAllowedLoopbackHostHeader(hostHeader)) {
				logger.warn(`web handle refused Host ${hostHeader ?? "missing"}: not loopback`);
				return new Response("forbidden", { status: 403 });
			}
			if (wideBind) {
				const hostname = hostHeader?.startsWith("[")
					? hostHeader.slice(1, hostHeader.indexOf("]"))
					: (hostHeader ?? "").replace(/:\d+$/, "");
				if (!hostname || (!isLoopbackHostname(hostname) && !isPrivateAddress(hostname))) {
					logger.warn(`web handle refused Host ${hostHeader ?? "missing"}: DNS rebinding`);
					return new Response("forbidden", { status: 403 });
				}
			}
		}
		const url = new URL(req.url);
		if (wsBridge && url.pathname === WS_PATH && req.method === "GET") {
			if (isMalformedOriginHeader(req)) {
				return new Response("bad request", { status: 400 });
			}
			const originHeader = req.headers.get("origin") ?? undefined;
			const originAllowed =
				requireAuth || wideBind
					? isSameOriginRequest(req, allowForwardedHost)
					: isAllowedLoopbackOrigin(originHeader);
			if (!originAllowed) {
				logger.warn(`web ws refused cross-origin ${originHeader ?? "unknown"}`);
				return new Response("forbidden", { status: 403 });
			}
			const auth = authenticateRequest(req, true);
			if (!auth) {
				return new Response("unauthorized", { status: 401 });
			}
			const upgraded = srv.upgrade(req, {
				data: {
					connId: `webws${++wsCounter}`,
					remoteAddress: peer,
					accessScope: auth.scope,
					grantId: auth.grantId,
					conn: null,
					closed: false,
				},
			});
			if (upgraded) return undefined as unknown as Response;
			return new Response("websocket upgrade failed", { status: 400 });
		}
		if (requireAuth && url.pathname === AUTH_STATUS_PATH && req.method === "GET") {
			const auth = authenticateRequest(req);
			return jsonResponse({
				authenticated: auth !== null,
				authRequired: true,
				...(auth ? { scope: auth.scope } : {}),
			});
		}
		if (requireAuth && url.pathname === AUTH_LOGIN_PATH && req.method === "POST") {
			if (isMalformedOriginHeader(req)) {
				return jsonResponse({ error: "invalid origin" }, 400);
			}
			if (!isSameOriginRequest(req, allowForwardedHost)) {
				return jsonResponse({ error: "cross-origin login rejected" }, 403);
			}
			const clientKey = peer ?? "unknown";
			if (!checkLoginRateLimit(clientKey)) {
				return jsonResponse({ error: "too many attempts" }, 429);
			}
			let token = "";
			try {
				const body = (await req.json()) as { token?: unknown };
				token = typeof body?.token === "string" ? body.token.trim() : "";
			} catch {
				token = "";
			}
			const auth = authenticateTokenValue(token);
			if (!auth) {
				recordLoginFailure(clientKey);
				return jsonResponse({ error: "invalid token" }, 401);
			}
			loginFailures.delete(clientKey);
			const cookieParts = [
				`${SESSION_COOKIE}=${signSessionCookie(auth.principalId)}`,
				"HttpOnly",
				"SameSite=Lax",
				"Path=/",
			];
			if (isSecureRequest(req, url, allowForwardedHost)) cookieParts.push("Secure");
			return jsonResponse({ ok: true, scope: auth.scope }, 200, { "set-cookie": cookieParts.join("; ") });
		}
		if (requireAuth && url.pathname === AUTH_LOGOUT_PATH && req.method === "POST") {
			if (isMalformedOriginHeader(req)) {
				return jsonResponse({ error: "invalid origin" }, 400);
			}
			if (!isSameOriginRequest(req, allowForwardedHost)) {
				return jsonResponse({ error: "cross-origin logout rejected" }, 403);
			}
			const cookieParts = [`${SESSION_COOKIE}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
			if (isSecureRequest(req, url, allowForwardedHost)) cookieParts.push("Secure");
			return jsonResponse({ ok: true }, 200, { "set-cookie": cookieParts.join("; ") });
		}
		if (url.pathname === DAEMON_CONFIG_PATH) {
			if (!requireAuth && !isAllowedLoopbackOrigin(req.headers.get("origin") ?? undefined) && !wideBind) {
				return new Response("forbidden", { status: 403 });
			}
			const config = daemonWebConfig(options);
			return new Response(config, {
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store",
				},
			});
		}
		// Plugin routes and extension artifacts run before the static/SPA path.
		// In auth-gated mode, matched routes require auth while unmatched paths
		// still fall through to public SPA static assets.
		if (routeTable?.matches(url.pathname)) {
			if (requireAuth && !authenticateRequest(req)) {
				return jsonResponse({ error: "unauthorized" }, 401);
			}
			const handled = await routeTable.dispatch(req);
			if (handled !== undefined) return handled;
		}
		const isRoot = url.pathname === "/";
		const filePath = isRoot ? path.join(options.distDir, "index.html") : safeDistPath(options.distDir, url.pathname);
		let file = Bun.file(filePath);
		if (!isRoot && !(await file.exists()) && !path.extname(filePath)) {
			// SPA fallback for client-route paths (no extension).
			file = Bun.file(path.join(options.distDir, "index.html"));
		}
		// Compat shell: `?shell=1` (Electron compat) gets the compat slot
		// host injected — never in desktop surface mode (the desktop bundle
		// already owns its own slot host).
		if (surface !== "desktop" && isRoot && url.searchParams.get("shell") === "1" && filePath.endsWith("index.html")) {
			const html = await file.text();
			const withHost = html.includes("</head>")
				? html.replace("</head>", `${compatSlotHostScript()}</head>`)
				: html + compatSlotHostScript();
			return new Response(withHost, {
				headers: { "content-type": "text/html; charset=utf-8" },
			});
		}
		return new Response(file, {
			headers: {
				"content-type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
			},
		});
	};
	server = wsBridge
		? Bun.serve<GatewayWsData>({
				hostname: bindHost,
				port: options.port,
				fetch: fetchHandler,
				websocket: {
					idleTimeout: 60,
					sendPings: true,
					open(ws) {
						const conn: DaemonConnection = {
							id: ws.data.connId,
							remoteAddress: ws.data.remoteAddress,
							accessScope: ws.data.accessScope,
							grantId: ws.data.grantId,
							send: message => {
								if (ws.readyState === 1) {
									ws.send(JSON.stringify(message));
								}
							},
							writableLength: () => ws.getBufferedAmount(),
						};
						ws.data.conn = conn;
						if (ws.data.grantId) {
							grantStore?.attachConnection(ws.data.grantId, conn.id, () => {
								try {
									ws.close(4003, "device revoked");
								} catch {
									// socket already closing
								}
							});
						}
						logger.debug("web ws connection open", { connId: conn.id, scope: ws.data.accessScope });
					},
					message(ws, raw) {
						const conn = ws.data.conn;
						if (!conn) return;
						const bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength;
						if (bytes > maxRequestBytes) {
							conn.send({
								jsonrpc: "2.0",
								id: null,
								error: { code: -32600, message: "Request too large" },
							});
							return;
						}
						const text = typeof raw === "string" ? raw : textDecoder.decode(raw);
						wsBridge.onMessage(conn, text);
					},
					close(ws) {
						if (ws.data.closed) return;
						ws.data.closed = true;
						if (ws.data.grantId) {
							grantStore?.detachConnection(ws.data.connId);
						}
						logger.info("web ws connection closed", { connId: ws.data.connId });
						wsBridge.onClose(ws.data.connId);
					},
				},
			})
		: Bun.serve<GatewayWsData>({
				hostname: bindHost,
				port: options.port,
				fetch: fetchHandler,
			});
	const modeLabel = surface === "desktop" ? "desktop web gateway" : "compat shell target";
	logger.info(`renderer served at http://127.0.0.1:${server.port}/ (${modeLabel})`);
	const port = server.port ?? options.port;
	// Now that the real port is known (0 = ephemeral), the table can name the
	// origin it will compare `Origin` headers against.
	const table = new RouteTable(`http://${bindHost}:${port}`, { allowRequestOrigin: requireAuth });
	routeTable = table;
	return {
		port,
		url: `http://127.0.0.1:${port}/`,
		routes: table,
		close: async () => {
			await server.stop(true);
		},
	};
}

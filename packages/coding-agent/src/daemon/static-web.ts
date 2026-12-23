/**
 * Loopback HTTP static server for the renderer bundle — the "runtime serves
 * the web renderer" half of the desktop-compat chain. The daemon serves
 * the built `client-core` SPA at http://127.0.0.1:<webPort>/; the Electron
 * compat shell `loadURL`s it and overlays the desktop frame (the wrapper that
 * leaves the served content authoritative).
 *
 * Plain GET / static assets only. The JSON-RPC WS stays on the existing
 * net.createServer transport (ws-transport.ts) — Bun.serve's http compat
 * layer drops bytes on upgraded sockets, so upgrades must never reach here.
 */
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import { isPrivateAddress, lanRequested } from "./listen-scope";
import { isAllowedLoopbackHostHeader, isAllowedLoopbackOrigin, isLoopbackHostname } from "./loopback-guard";
import { RouteTable, type WebRouteRegistry } from "./web-routes";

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
	/** Absolute path to the renderer dist directory (client-core/dist). */
	distDir: string;
	/** Daemon JSON-RPC WebSocket port — served to the renderer via
	 *  `/__daemon.json` so the compat shell can connect as a host. */
	wsPort?: number;
	/** Bearer token for the daemon WS (required when remote; the renderer
	 *  passes it as `?token=` — browsers cannot set WS headers). */
	token?: string;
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

/** Boot config for the served renderer: where the daemon WS lives and the
 *  bearer token to present. Absent `wsUrl` → no host-mode (ConnectScreen). */
export function daemonWebConfig(options: DaemonWebOptions): string {
	return JSON.stringify({
		wsUrl: options.wsPort ? `ws://127.0.0.1:${options.wsPort}/` : undefined,
		token: options.token,
	});
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".webmanifest": "application/manifest+json",
	".woff2": "font/woff2",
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
 * Serve the renderer bundle over loopback HTTP. SPA fallback: any non-asset
 * path (no extension) returns index.html so client-side routing works.
 */
export async function startDaemonWeb(options: DaemonWebOptions): Promise<DaemonWebHandle> {
	if (!options.distDir || !(await Bun.file(path.join(options.distDir, "index.html")).exists())) {
		throw new Error(`renderer dist not found at ${options.distDir} (build client-core first)`);
	}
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
	let server: ReturnType<typeof Bun.serve> | undefined;
	server = Bun.serve({
		hostname: bindHost,
		port: options.port,
		async fetch(req) {
			// Layer 3 for a wide bind. `Bun.serve` exposes no `connection` event,
			// so the check runs at the head of the fetch path: a refused peer is
			// answered 403 before reaching a plugin route, the SPA or
			// `__daemon.json` (which carries the bearer token).
			//
			// This checks the REMOTE end only. `requestIP` reports the peer, not
			// the local address of this connection, so the "both ends private"
			// rule `listen-scope.ts` describes for `node:net` listeners is applied
			// here in its half-form. The missing half is covered by the bind
			// address: a wide bind accepts on every interface, and the remote
			// check is what refuses a stranger.
			if (wideBind) {
				const peer = server?.requestIP(req)?.address;
				if (!isPrivateAddress(peer)) {
					logger.warn(`web handle refused ${peer ?? "unknown"}: not a private network`);
					return new Response("forbidden", { status: 403 });
				}
			}
			const hostHeader = req.headers.get("host") ?? undefined;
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
			const url = new URL(req.url);
			if (url.pathname === DAEMON_CONFIG_PATH) {
				if (!isAllowedLoopbackOrigin(req.headers.get("origin") ?? undefined) && !wideBind) {
					return new Response("forbidden", { status: 403 });
				}
				const config = daemonWebConfig(options);
				return new Response(config, {
					headers: { "content-type": "application/json; charset=utf-8" },
				});
			}
			// Plugin routes before the static/SPA path: an unmatched `/api/x`
			// would otherwise fall through to the SPA fallback and answer with
			// index.html, which reads to the plugin as "my route returned HTML".
			const handled = await routeTable?.dispatch(req);
			if (handled !== undefined) return handled;
			const isRoot = url.pathname === "/";
			const filePath = isRoot
				? path.join(options.distDir, "index.html")
				: safeDistPath(options.distDir, url.pathname);
			let file = Bun.file(filePath);
			if (!isRoot && !(await file.exists()) && !path.extname(filePath)) {
				// SPA fallback for client-route paths (no extension).
				file = Bun.file(path.join(options.distDir, "index.html"));
			}
			// Compat shell: `?shell=1` (Electron compat) gets the compat slot
			// host injected — the daemon-hosted extension components for
			// conversation.chat.node. Plain browsers (collab peers) never see it.
			if (isRoot && url.searchParams.get("shell") === "1" && filePath.endsWith("index.html")) {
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
		},
	});
	logger.info(`renderer served at http://127.0.0.1:${server.port}/ (compat shell target)`);
	const port = server.port ?? options.port;
	// Now that the real port is known (0 = ephemeral), the table can name the
	// origin it will compare `Origin` headers against.
	const table = new RouteTable(`http://${bindHost}:${port}`);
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

/**
 * SecretProxyServer — in-process local HTTPS credential proxy for `proxy`
 * delivery entries.
 *
 * Listens on 127.0.0.1:0. A child process reaches it via `HTTPS_PROXY` with a
 * per-grant opaque token; CONNECT is authenticated (407), TLS is terminated
 * with a per-host leaf signed by an in-memory one-time CA, and only HTTP/1.1
 * origin-form requests are accepted. A request whose configured auth header
 * carries one grant fake is matched to that entry alone: its allowlisted
 * host/443/path/method gets the real value injected into that one header (or
 * asked through the approval bridge), never another entry's value/rule. All
 * other traffic passes through unchanged and is not logged/audited.
 *
 * Upstream connections are pinned to globally-routable DNS answers and always
 * verify the real upstream certificate; redirects are never followed. Injected
 * responses force identity encoding and stream through a byte-safe redactor.
 */
import * as dns from "node:dns/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as http from "node:http";
import * as https from "node:https";
import type { Socket } from "node:net";
import * as path from "node:path";
import * as tls from "node:tls";
import type { SecretEntryView } from "@musepi/pi-wire";
import { getAgentSecretStore, secretBotIncludes, secretScopeIncludes } from "../agent-store";
import { type ProxyAuditFinishPatch, ProxyAuditLedger } from "./audit";
import {
	findProxyRuleIndex,
	formatProxyAuthHeader,
	isPublicUnicastAddress,
	normalizeProxyHost,
	normalizeProxyPathPrefix,
	PROXY_METHODS,
	PROXY_PORT,
	proxyAuthHeaderName,
	proxyHeaderMatchesFake,
	sanitizeProxyPathname,
} from "./config";
import { createSecretStreamRedactor } from "./redactor";
import {
	buildProxyEnv,
	createProxyGrant,
	PROXY_APPROVAL_TIMEOUT_DEFAULT_MS,
	PROXY_GRANT_TTL_MS,
	type ProxyGrant,
	type ProxyGrantEntry,
	randomGrantToken,
	randomProxyId,
	removeGrantDirectory,
	sha256Hex,
} from "./session";
import {
	createProxyCertificateAuthority,
	issueProxyLeafCertificate,
	type ProxyCertificateAuthority,
	type ProxyLeafCertificate,
	writeProxyCaFile,
} from "./tls";
import type {
	SecretProxyApprovalDecision,
	SecretProxyApprovalRequest,
	SecretProxyApprovalResult,
	SecretProxyConfig,
	SecretProxyMethod,
	SecretProxyProposedRule,
} from "./types";
import { SecretProxyError as ProxyError } from "./types";

export interface SecretProxyServerOptions {
	agentDir: string;
	auditPath?: string;
	/** Test seams: production leaves these unset. */
	resolveHostForTests?: (host: string) => Promise<Array<{ address: string; family: number }>>;
	allowPrivateUpstreamForTests?: boolean;
	upstreamCaForTests?: string | Buffer;
	/** Test seam: connect the verified hostname to a local upstream port. */
	upstreamPortForTests?: number;
	now?: () => number;
	upstreamTimeoutMs?: number;
	/** Override the default 120s approval prompt budget (tests / settings). */
	approvalTimeoutMs?: number;
	denyMode?: "forward" | "reject";
	auditRetentionDays?: number;
	caFilePath?: string;
}

export interface CreateProxyGrantOptions {
	cwd: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	toolCallId?: string;
	entryNames: string[];
	requestApproval?: (request: SecretProxyApprovalRequest) => Promise<SecretProxyApprovalResult>;
	approvalTimeoutMs?: number;
	denyMode?: "forward" | "reject";
	auditRetentionDays?: number;
}

export interface PreparedProxyGrant {
	grantId: string;
	env: Record<string, string>;
	proxyEnv: Record<string, string>;
	dispose(): void;
}

interface ApprovalState {
	key: string;
	grantId: string;
	ownerRequestId: string;
	controller: AbortController;
	waiters: number;
	settled: boolean;
	promise: Promise<SecretProxyApprovalResult>;
}

interface TunnelContext {
	host: string;
	grant: ProxyGrant;
}

const HOP_BY_HOP_HEADERS = new Set([
	"connection",
	"proxy-connection",
	"proxy-authorization",
	"proxy-authenticate",
	"keep-alive",
	"te",
	"trailer",
	"upgrade",
]);

function writeSimpleResponse(
	res: ServerResponse,
	status: number,
	body: string,
	headers: Record<string, string> = {},
): void {
	if (res.headersSent) {
		res.end();
		return;
	}
	const bytes = Buffer.from(body, "utf8");
	res.writeHead(status, {
		"content-type": "text/plain; charset=utf-8",
		"content-length": String(bytes.length),
		...headers,
	});
	res.end(bytes);
}

/** Collect raw header values keyed by lowercase name (duplicates preserved). */
function rawHeaderValues(req: IncomingMessage): Map<string, string[]> {
	const map = new Map<string, string[]>();
	const raw = req.rawHeaders ?? [];
	for (let i = 0; i + 1 < raw.length; i += 2) {
		const name = String(raw[i]).toLowerCase();
		const value = String(raw[i + 1]);
		const list = map.get(name);
		if (list) list.push(value);
		else map.set(name, [value]);
	}
	return map;
}

function singleHeader(map: Map<string, string[]>, name: string): string | undefined {
	const values = map.get(name.toLowerCase());
	if (!values || values.length !== 1) return undefined;
	return values[0];
}

function requestPathname(req: IncomingMessage): { pathname: string; ok: boolean } {
	const url = req.url ?? "";
	if (!url.startsWith("/") || url.startsWith("//")) return { pathname: "/", ok: false };
	let parsed: URL;
	try {
		parsed = new URL(url, "https://proxy.invalid");
	} catch {
		return { pathname: "/", ok: false };
	}
	if (parsed.origin !== "https://proxy.invalid") return { pathname: "/", ok: false };
	const pathname = parsed.pathname;
	if (/[\\\u0000-\u001f\u007f]/u.test(pathname)) return { pathname, ok: false };
	if (/%2f|%5c|%2e|%00/i.test(pathname)) return { pathname, ok: false };
	for (const segment of pathname.split("/")) {
		if (segment === ".." || segment === ".") return { pathname, ok: false };
	}
	return { pathname, ok: true };
}

function hostHeaderMatches(hostHeader: string | undefined, host: string): boolean {
	if (!hostHeader) return false;
	const normalized = hostHeader.trim().toLowerCase();
	if (normalized === host) return true;
	if (normalized === `${host}:443`) return true;
	return false;
}

function withoutHopByHop(headers: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined) continue;
		const lower = name.toLowerCase();
		if (HOP_BY_HOP_HEADERS.has(lower) || lower === "host") continue;
		out[lower === name ? name : lower] = value;
	}
	return out;
}

function responseHeadersFor(upstream: http.IncomingHttpHeaders, injected: boolean): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [name, value] of Object.entries(upstream)) {
		if (value === undefined) continue;
		const lower = name.toLowerCase();
		if (HOP_BY_HOP_HEADERS.has(lower)) continue;
		if (injected && (lower === "content-length" || lower === "content-encoding")) continue;
		out[name] = value;
	}
	return out;
}

export class SecretProxyServer {
	readonly #options: SecretProxyServerOptions;
	readonly #now: () => number;
	readonly #auditPath: string;
	readonly #caCertPath: string;
	#httpServer: http.Server | null = null;
	#tlsHttpServer: http.Server | null = null;
	#audit: ProxyAuditLedger | null = null;
	#ca: ProxyCertificateAuthority | null = null;
	#leafCache = new Map<string, ProxyLeafCertificate>();
	#grants = new Map<string, ProxyGrant>();
	#tlsContexts = new WeakMap<Socket, TunnelContext>();
	#pendingApprovals = new Map<string, ApprovalState>();
	#pendingByGrant = new Map<string, number>();
	#port: number | null = null;
	#started = false;
	#closed = false;
	#sockets = new Set<Socket>();

	constructor(options: SecretProxyServerOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#auditPath = path.resolve(options.auditPath ?? path.join(path.resolve(options.agentDir), "proxy-audit.db"));
		this.#caCertPath = path.resolve(
			options.caFilePath ?? path.join(path.resolve(options.agentDir), "secrets", "proxy", "ca.pem"),
		);
	}

	get port(): number | null {
		return this.#port;
	}

	get caFilePath(): string {
		return this.#caCertPath;
	}

	get caId(): string | null {
		return this.#ca?.id ?? null;
	}

	get started(): boolean {
		return this.#started;
	}

	async start(): Promise<void> {
		if (this.#started) return;
		if (this.#closed) throw new ProxyError("unavailable", "The local credential proxy is closed.");
		let audit: ProxyAuditLedger;
		try {
			audit = new ProxyAuditLedger(this.#auditPath);
		} catch (error) {
			throw new ProxyError(
				"unavailable",
				`The local credential proxy could not open its audit ledger: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		let ca: ProxyCertificateAuthority;
		try {
			ca = createProxyCertificateAuthority(this.#now());
			writeProxyCaFile(ca, this.#caCertPath);
		} catch (error) {
			audit.close();
			throw new ProxyError(
				"unavailable",
				`The local credential proxy could not create its CA: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		this.#audit = audit;
		this.#ca = ca;
		try {
			audit.prune(this.#options.auditRetentionDays);
		} catch {
			// pruning is best effort; table exists
		}
		const tlsServer = http.createServer((req, res) => {
			void this.#handleTlsRequest(req, res).catch(() => {
				writeSimpleResponse(res, 502, "Bad Gateway");
			});
		});
		tlsServer.on("clientError", (_error, socket) => {
			try {
				socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
			} catch {
				socket.destroy();
			}
		});
		const proxyServer = http.createServer((_req, res) => {
			// Plain HTTP proxying is intentionally unsupported: proxy delivery only
			// covers HTTPS authorization headers and never injects cleartext traffic.
			writeSimpleResponse(res, 405, "HTTPS CONNECT only");
		});
		proxyServer.on("connect", (req, socket, head) => {
			this.#handleConnect(req, socket as Socket, head).catch(() => {
				try {
					socket.destroy();
				} catch {
					// already closed
				}
			});
		});
		proxyServer.on("connection", socket => {
			this.#sockets.add(socket);
			socket.once("close", () => this.#sockets.delete(socket));
		});
		proxyServer.on("clientError", (_error, socket) => {
			try {
				socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
			} catch {
				socket.destroy();
			}
		});
		this.#tlsHttpServer = tlsServer;
		this.#httpServer = proxyServer;
		await new Promise<void>((resolve, reject) => {
			const onError = (error: Error): void => {
				proxyServer.off("listening", onListening);
				reject(error);
			};
			const onListening = (): void => {
				proxyServer.off("error", onError);
				resolve();
			};
			proxyServer.once("error", onError);
			proxyServer.once("listening", onListening);
			proxyServer.listen(0, "127.0.0.1");
		}).catch(error => {
			audit.close();
			throw new ProxyError(
				"unavailable",
				`The local credential proxy could not listen on loopback: ${error instanceof Error ? error.message : String(error)}`,
			);
		});
		const address = proxyServer.address();
		this.#port = address && typeof address === "object" ? Number(address.port) : null;
		if (this.#port === null || !Number.isFinite(this.#port) || this.#port <= 0) {
			await this.stop();
			throw new ProxyError("unavailable", "The local credential proxy did not get a loopback port.");
		}
		this.#started = true;
	}

	async stop(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#started = false;
		for (const grant of this.#grants.values()) {
			grant.disposed = true;
			removeGrantDirectory(grant.grantDir);
		}
		this.#grants.clear();
		this.#leafCache.clear();
		for (const state of this.#pendingApprovals.values()) {
			state.settled = true;
			try {
				state.controller.abort();
			} catch {
				// ignore
			}
		}
		this.#pendingApprovals.clear();
		this.#pendingByGrant.clear();
		for (const socket of this.#sockets) {
			try {
				socket.destroy();
			} catch {
				// ignore
			}
		}
		this.#sockets.clear();
		for (const server of [this.#httpServer, this.#tlsHttpServer]) {
			if (!server) continue;
			try {
				(server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
				await new Promise<void>(resolve => server.close(() => resolve()));
			} catch {
				// listener already closed / never listening
			}
		}
		this.#httpServer = null;
		this.#tlsHttpServer = null;
		this.#audit?.close();
		this.#audit = null;
		this.#ca = null;
	}

	/** Create a per-call be accessible to tests and the service. */
	getGrant(token: string): ProxyGrant | undefined {
		const grant = this.#grants.get(sha256Hex(token));
		if (!grant || grant.disposed || grant.expiresAt <= this.#now()) return undefined;
		return grant;
	}

	get pendingApprovalCount(): number {
		return this.#pendingApprovals.size;
	}

	/** Mint a per-bash-call grant + fake env/proxy env. */
	async createGrant(options: CreateProxyGrantOptions): Promise<PreparedProxyGrant> {
		if (!this.#started) await this.start();
		if (!this.#started || this.#closed || !this.#ca || !this.#port) {
			throw new ProxyError("unavailable", "The local credential proxy is not available.");
		}
		const names = [...new Set(options.entryNames)];
		if (names.length === 0) throw new ProxyError("grant", "The proxy grant has no entries.");
		const store = getAgentSecretStore(this.#options.agentDir);
		try {
			this.#audit?.prune(options.auditRetentionDays ?? this.#options.auditRetentionDays);
		} catch {
			// retention sweep is best effort; the table still exists
		}
		const snapshots = new Map<
			string,
			{ scheme: "bearer" | "header" | "basic"; header: string; username?: string; purpose: string }
		>();
		for (const name of names) {
			const entry = await store.getEntry(name);
			if (!entry || entry.kind !== "secret" || entry.delivery !== "proxy" || !entry.proxy) {
				throw new ProxyError("grant", `Proxy entry ${name} is not available for a proxy grant.`);
			}
			snapshots.set(name, {
				scheme: entry.proxy.scheme,
				header: proxyAuthHeaderName(entry.proxy),
				...(entry.proxy.scheme === "basic" ? { username: entry.proxy.username } : {}),
				purpose: entry.purpose,
			});
		}
		const token = randomGrantToken();
		let grant: ProxyGrant;
		try {
			grant = createProxyGrant({
				agentDir: this.#options.agentDir,
				cwd: options.cwd,
				sessionId: options.sessionId,
				...(options.botId ? { botId: options.botId } : {}),
				...(options.botName ? { botName: options.botName } : {}),
				...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
				entryNames: names,
				caFilePath: this.#caCertPath,
				token,
				port: this.#port,
				now: this.#now(),
				expiresAt: this.#now() + PROXY_GRANT_TTL_MS,
				approvalTimeoutMs:
					options.approvalTimeoutMs ?? this.#options.approvalTimeoutMs ?? PROXY_APPROVAL_TIMEOUT_DEFAULT_MS,
				denyMode: options.denyMode ?? this.#options.denyMode ?? "forward",
				...(options.requestApproval ? { requestApproval: options.requestApproval } : {}),
			});
		} catch (error) {
			throw new ProxyError(
				"unavailable",
				`Could not prepare the local credential proxy grant: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		for (const [name, entry] of grant.entries) {
			const info = snapshots.get(name)!;
			entry.scheme = info.scheme;
			entry.header = info.header;
			entry.username = info.username;
		}
		this.#grants.set(grant.tokenHashHex, grant);
		const proxyEnv = this.#buildGrantEnv(grant);
		const env: Record<string, string> = {};
		for (const [name, entry] of grant.entries) env[`MUSEPI_SECRET_${name}`] = entry.fake;
		// The lookup table only needs the SHA-256 token hash (map key) plus the
		// per-entry fakes; drop the raw token/userinfo URL from the grant record
		// after the child env has been built.
		grant.token = "";
		grant.proxyUrl = "";
		let disposed = false;
		const dispose = (): void => {
			if (disposed) return;
			disposed = true;
			if (grant.disposed) return;
			grant.disposed = true;
			this.#grants.delete(grant.tokenHashHex);
			removeGrantDirectory(grant.grantDir);
		};
		return { grantId: grant.id, env, proxyEnv, dispose };
	}

	#buildGrantEnv(grant: ProxyGrant): Record<string, string> {
		return buildProxyEnv({
			proxyUrl: grant.proxyUrl,
			caFilePath: grant.caFilePath,
			grantDir: grant.grantDir,
		});
	}

	async #getLeaf(host: string): Promise<ProxyLeafCertificate> {
		const ca = this.#ca;
		if (!ca) throw new ProxyError("unavailable", "Proxy CA is not initialized.");
		const cached = this.#leafCache.get(host);
		if (cached && cached.expiresAt > this.#now() + 60_000) {
			this.#leafCache.delete(host);
			this.#leafCache.set(host, cached);
			return cached;
		}
		const leaf = issueProxyLeafCertificate(ca, host, this.#now());
		this.#leafCache.set(host, leaf);
		while (this.#leafCache.size > 256) {
			const oldest = this.#leafCache.keys().next().value;
			if (oldest === undefined) break;
			this.#leafCache.delete(oldest);
		}
		return leaf;
	}

	async #handleConnect(req: IncomingMessage, clientSocket: Socket, head: Buffer): Promise<void> {
		const token = this.#extractProxyToken(req.headers["proxy-authorization"]);
		const grant = token ? this.getGrant(token) : undefined;
		if (!grant) {
			clientSocket.end(
				'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="MusePi Local Proxy"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
			);
			return;
		}
		const authority = req.url ?? "";
		const match = /^([^:/\s@]+):(\d+)$/u.exec(authority);
		let host: string;
		try {
			if (!match) throw new Error("invalid authority");
			if (Number(match[2]) !== PROXY_PORT) throw new Error("port");
			host = normalizeProxyHost(match[1], "CONNECT host");
		} catch {
			clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
			return;
		}
		let leaf: ProxyLeafCertificate;
		try {
			leaf = await this.#getLeaf(host);
		} catch {
			clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
			return;
		}
		await new Promise<void>(resolve => {
			clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: MusePi Local Proxy\r\n\r\n", () =>
				resolve(),
			);
		});
		if (head.length > 0) clientSocket.unshift(head);
		let secureContext: tls.SecureContext;
		try {
			secureContext = tls.createSecureContext({ key: leaf.keyPem, cert: leaf.certPem });
		} catch {
			clientSocket.destroy();
			return;
		}
		let tlsSocket: tls.TLSSocket;
		try {
			tlsSocket = new tls.TLSSocket(clientSocket, {
				isServer: true,
				secureContext,
				ALPNProtocols: ["http/1.1"],
				requestCert: false,
				rejectUnauthorized: false,
			});
		} catch {
			clientSocket.destroy();
			return;
		}
		this.#sockets.add(tlsSocket);
		tlsSocket.once("close", () => this.#sockets.delete(tlsSocket));
		tlsSocket.on("error", () => {
			// handshake / reset: nothing to inject; upstream never contacted
		});
		this.#tlsContexts.set(tlsSocket, { host, grant });
		// Feed the decrypted stream into a dedicated HTTP/1.1 parser. The shared
		// parser instance is not listening; emitting "connection" is enough.
		const parser = this.#tlsHttpServer;
		if (!parser) {
			tlsSocket.destroy();
			return;
		}
		parser.emit("connection", tlsSocket);
	}

	#extractProxyToken(raw: string | string[] | undefined): string | undefined {
		const header = Array.isArray(raw) ? raw[0] : raw;
		if (!header) return undefined;
		const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
		if (!match) return undefined;
		let decoded: string;
		try {
			decoded = Buffer.from(match[1]!, "base64").toString("utf8");
		} catch {
			return undefined;
		}
		const colon = decoded.indexOf(":");
		if (colon < 0) return undefined;
		const username = decoded.slice(0, colon);
		const password = decoded.slice(colon + 1);
		if (username !== "") return username;
		return password || undefined;
	}

	async #handleTlsRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const socket = req.socket;
		const context = this.#tlsContexts.get(socket);
		if (!context) {
			writeSimpleResponse(res, 400, "Unknown tunnel");
			return;
		}
		const { host, grant } = context;
		const sni = (socket as tls.TLSSocket & { servername?: string }).servername;
		if (!sni || normalizeProxyHostSafe(sni) !== host) {
			writeSimpleResponse(res, 421, "SNI does not match tunnel host");
			return;
		}
		const startedAt = this.#now();
		const method = (req.method ?? "").toUpperCase();
		if (!PROXY_METHODS.includes(method as SecretProxyMethod)) {
			writeSimpleResponse(res, 405, "Method not allowed through proxy");
			return;
		}
		const raw = rawHeaderValues(req);
		const hostHeader = singleHeader(raw, "host");
		if (!hostHeaderMatches(hostHeader, host)) {
			writeSimpleResponse(res, 400, "Host does not match tunnel");
			return;
		}
		if ((raw.get("host")?.length ?? 0) !== 1) {
			writeSimpleResponse(res, 400, "Duplicate Host");
			return;
		}
		if ((raw.get("content-length")?.length ?? 0) > 1 || (raw.get("transfer-encoding")?.length ?? 0) > 1) {
			writeSimpleResponse(res, 400, "Duplicate framing header");
			return;
		}
		if (raw.has("content-length") && raw.has("transfer-encoding")) {
			writeSimpleResponse(res, 400, "Conflicting body framing");
			return;
		}
		const { pathname, ok } = requestPathname(req);
		if (!ok) {
			writeSimpleResponse(res, 400, "Invalid request path");
			return;
		}
		const store = getAgentSecretStore(this.#options.agentDir);
		const views = new Map<string, SecretEntryView>((await store.list()).map(entry => [entry.name, entry] as const));
		// Identify at most one entry's fake in its configured auth header. A
		// duplicated auth/custom header is deliberately not a fake match.
		const matched: Array<{
			name: string;
			entry: ProxyGrantEntry;
			config: SecretProxyConfig;
			current?: SecretEntryView;
			unavailable: boolean;
		}> = [];
		for (const [name, entry] of grant.entries) {
			const view = views.get(name);
			const currentConfig =
				view && view.kind === "secret" && view.delivery === "proxy" && view.proxy ? view.proxy : undefined;
			const snapshotConfig: SecretProxyConfig = {
				scheme: entry.scheme,
				...(entry.scheme === "header" ? { header: entry.header } : {}),
				...(entry.scheme === "basic" ? { username: entry.username ?? "" } : {}),
				rules: [],
			};
			const detectConfig = currentConfig ?? snapshotConfig;
			const headerName = proxyAuthHeaderName(detectConfig);
			const values = raw.get(headerName.toLowerCase());
			if (!values || values.length !== 1) continue;
			if (!proxyHeaderMatchesFake(detectConfig, values[0]!, entry.fake)) continue;
			const unavailable =
				!view ||
				!currentConfig ||
				view.kind !== "secret" ||
				view.delivery !== "proxy" ||
				!secretScopeIncludes(view.scope, grant.cwd) ||
				!secretBotIncludes(view.bots, grant.botId);
			matched.push({
				name,
				entry,
				config: detectConfig,
				...(view ? { current: view } : {}),
				unavailable,
			});
		}
		if (matched.length === 0) {
			await this.#forward(req, res, context, { pathname, startedAt, inject: null, audit: null });
			return;
		}
		if (matched.length > 1) {
			const first = matched[0]!;
			const auditId = this.#beginAttempt(grant, first.name, first.config, host, method, pathname);
			this.#finishAttempt(auditId, {
				outcome: "ambiguous",
				statusCode: 400,
				durationMs: this.#now() - startedAt,
			});
			writeSimpleResponse(res, 400, "Ambiguous credentials");
			return;
		}
		const hit = matched[0]!;
		const currentView = hit.current;
		const auditId = this.#beginAttempt(grant, hit.name, currentView?.proxy ?? hit.config, host, method, pathname);
		if (auditId === null) {
			writeSimpleResponse(res, 503, "Audit ledger unavailable");
			return;
		}
		if (hit.unavailable || !currentView || !currentView.proxy) {
			this.#finishAttempt(auditId, {
				outcome: "unavailable",
				statusCode: 403,
				durationMs: this.#now() - startedAt,
			});
			writeSimpleResponse(res, 403, "Credential unavailable");
			return;
		}
		const config = currentView.proxy;
		let pathForRule: string;
		try {
			pathForRule = normalizeProxyPathPrefix(pathname, "request path");
		} catch {
			this.#finishAttempt(auditId, {
				outcome: "denied",
				statusCode: 400,
				durationMs: this.#now() - startedAt,
			});
			writeSimpleResponse(res, 400, "Invalid request path");
			return;
		}
		const ruleIndex = findProxyRuleIndex(config, host, pathForRule, method);
		let outcome: string;
		let approvalId: string | undefined;
		let injected = false;
		if (ruleIndex >= 0) {
			injected = true;
			outcome = "injected";
		} else {
			const proposedRule: SecretProxyProposedRule = {
				host,
				pathPrefix: pathForRule,
				methods: [method as SecretProxyMethod],
			};
			const approval = await this.#requestApproval({
				grant,
				context,
				entryName: hit.name,
				purpose: currentView.purpose,
				method: method as SecretProxyMethod,
				host,
				path: sanitizeProxyPathname(pathname),
				proposedRule,
				signal: requestAbortSignal(req),
			});
			approvalId = approval.approvalId;
			if (approval.decision === "once" || approval.decision === "add") {
				injected = true;
				outcome = approval.decision === "add" ? "rule_added" : "allowed_once";
			} else {
				const deniedOutcome =
					approval.outcomeOverride ?? (approval.decision === "deny" ? "denied" : approval.decision);
				if (grant.denyMode === "reject") {
					this.#finishAttempt(auditId, {
						outcome: deniedOutcome,
						approvalId,
						statusCode: 403,
						durationMs: this.#now() - startedAt,
					});
					writeSimpleResponse(res, 403, "Credential request was not approved");
					return;
				}
				await this.#forward(req, res, context, {
					pathname,
					startedAt,
					inject: null,
					audit: { id: auditId, outcome: deniedOutcome, approvalId },
				});
				return;
			}
		}
		let realValue: string | undefined;
		try {
			realValue = await store.getValue(hit.name);
		} catch {
			realValue = undefined;
		}
		if (realValue === undefined) {
			this.#finishAttempt(auditId, {
				outcome: "unavailable",
				approvalId,
				statusCode: 502,
				durationMs: this.#now() - startedAt,
			});
			writeSimpleResponse(res, 502, "Credential unavailable");
			return;
		}
		if (outcome === "rule_added" || outcome === "allowed_once") {
			// SecretService persists an `add` rule before resolving the card; read
			// it once more to prove the write is visible before injecting.
			const fresh = await store.getEntry(hit.name);
			if (outcome === "rule_added") {
				if (!fresh?.proxy || findProxyRuleIndex(fresh.proxy, host, pathForRule, method) < 0) {
					this.#finishAttempt(auditId, {
						outcome: "denied",
						approvalId,
						statusCode: 403,
						durationMs: this.#now() - startedAt,
					});
					writeSimpleResponse(res, 403, "Allowlist rule was not saved");
					return;
				}
			}
		}
		const redactionEntries = await this.#collectRedactionEntries(grant, hit.name, realValue);
		await this.#forward(req, res, context, {
			pathname,
			startedAt,
			inject: { entryName: hit.name, config, realValue, redactionEntries },
			audit: {
				id: auditId,
				outcome,
				...(ruleIndex >= 0 ? { ruleIndex } : {}),
				...(approvalId ? { approvalId } : {}),
			},
			onInjected: () => {
				void store.touch(hit.name).catch(() => {});
			},
		});
	}

	async #collectRedactionEntries(
		grant: ProxyGrant,
		primaryName: string,
		primaryValue: string,
	): Promise<Array<{ name: string; value: string }>> {
		const entries: Array<{ name: string; value: string }> = [{ name: primaryName, value: primaryValue }];
		const store = getAgentSecretStore(this.#options.agentDir);
		const addBasicForms = (name: string, value: string, username: string | undefined): void => {
			if (!username) return;
			const encoded = Buffer.from(`${username}:${value}`, "utf8").toString("base64");
			entries.push({ name, value: `Basic ${encoded}` });
			entries.push({ name, value: encoded });
		};
		try {
			const primary = await store.getEntry(primaryName);
			if (primary?.proxy?.scheme === "basic") addBasicForms(primaryName, primaryValue, primary.proxy.username);
		} catch {
			// primary real value is still covered raw/JSON/URL
		}
		for (const name of grant.entries.keys()) {
			if (name === primaryName) continue;
			try {
				const value = await store.getValue(name);
				if (value === undefined) continue;
				entries.push({ name, value });
				const view = await store.getEntry(name);
				if (view?.proxy?.scheme === "basic") addBasicForms(name, value, view.proxy.username);
			} catch {
				// locked/unavailable other entry: primary still covered
			}
		}
		return entries;
	}

	#beginAttempt(
		grant: ProxyGrant,
		entryName: string,
		config: SecretProxyConfig,
		host: string,
		method: string,
		pathname: string,
	): number | null {
		if (!this.#audit) return null;
		try {
			return this.#audit.beginAttempt({
				ts: this.#now(),
				grantId: grant.id,
				sessionId: grant.sessionId,
				botId: grant.botId,
				botName: grant.botName,
				toolCallId: grant.toolCallId,
				actorKind: grant.actorKind,
				entryName,
				scheme: config.scheme,
				host,
				port: PROXY_PORT,
				method,
				path: sanitizeProxyPathname(pathname),
			});
		} catch {
			return null;
		}
	}

	#finishAttempt(id: number | null, patch: ProxyAuditFinishPatch): void {
		if (id === null || !this.#audit) return;
		try {
			this.#audit.finish(id, patch);
		} catch {
			// audit update failure must not leak/inject; injection already decided
		}
	}

	async #requestApproval(input: {
		grant: ProxyGrant;
		context: TunnelContext;
		entryName: string;
		purpose: string;
		method: SecretProxyMethod;
		host: string;
		path: string;
		proposedRule: SecretProxyProposedRule;
		signal?: AbortSignal;
	}): Promise<{
		decision: SecretProxyApprovalDecision;
		approvalId?: string;
		outcomeOverride?: string;
	}> {
		const requester = input.grant.requestApproval;
		if (!requester) return { decision: "deny", outcomeOverride: "no_rule_forward_fake" };
		const key = `${input.grant.id}\u0000${input.entryName}\u0000${input.host}\u0000${input.method}\u0000${input.path}`;
		let state = this.#pendingApprovals.get(key);
		const callerRequestId = randomProxyId();
		if (!state) {
			const pendingForGrant = this.#pendingByGrant.get(input.grant.id) ?? 0;
			if (pendingForGrant >= 3 || this.#pendingApprovals.size >= 16) {
				return { decision: "deny", outcomeOverride: "denied" };
			}
			const controller = new AbortController();
			const request: SecretProxyApprovalRequest = {
				grantId: input.grant.id,
				sessionId: input.grant.sessionId,
				...(input.grant.botId ? { botId: input.grant.botId } : {}),
				...(input.grant.botName ? { botName: input.grant.botName } : {}),
				entryName: input.entryName,
				...(input.purpose ? { purpose: input.purpose } : {}),
				method: input.method,
				host: input.host,
				path: input.path,
				proposedRule: input.proposedRule,
				timeoutMs: input.grant.approvalTimeoutMs,
				signal: controller.signal,
			};
			const ownerRequestId = callerRequestId;
			const promise = Promise.resolve()
				.then(() => requester(request))
				.catch(() => ({ decision: "deny" as const }))
				.finally(() => {
					const current = this.#pendingApprovals.get(key);
					if (current === state) this.#pendingApprovals.delete(key);
					const n = this.#pendingByGrant.get(input.grant.id) ?? 0;
					if (n <= 1) this.#pendingByGrant.delete(input.grant.id);
					else this.#pendingByGrant.set(input.grant.id, n - 1);
				});
			state = {
				key,
				grantId: input.grant.id,
				ownerRequestId,
				controller,
				waiters: 0,
				settled: false,
				promise,
			};
			this.#pendingApprovals.set(key, state);
			this.#pendingByGrant.set(input.grant.id, pendingForGrant + 1);
			void promise.finally(() => {
				state!.settled = true;
			});
		}
		const shared = state;
		shared.waiters++;
		const onAbort = (): void => {
			shared.waiters = Math.max(0, shared.waiters - 1);
			if (shared.waiters === 0 && !shared.settled) {
				try {
					shared.controller.abort();
				} catch {
					// ignore
				}
			}
		};
		if (input.signal) {
			if (input.signal.aborted) {
				onAbort();
				return { decision: "cancelled" };
			}
			input.signal.addEventListener("abort", onAbort, { once: true });
		}
		let result: SecretProxyApprovalResult;
		try {
			result = await shared.promise;
		} finally {
			shared.waiters = Math.max(0, shared.waiters - 1);
			input.signal?.removeEventListener("abort", onAbort);
		}
		if (result.decision === "once" && callerRequestId !== shared.ownerRequestId) {
			return { decision: "deny", approvalId: result.approvalId, outcomeOverride: "denied" };
		}
		return { decision: result.decision, approvalId: result.approvalId };
	}

	async #forward(
		req: IncomingMessage,
		res: ServerResponse,
		context: TunnelContext,
		options: {
			pathname: string;
			startedAt: number;
			inject: {
				entryName: string;
				config: SecretProxyConfig;
				realValue: string;
				redactionEntries: Array<{ name: string; value: string }>;
			} | null;
			audit: {
				id: number;
				outcome: string;
				ruleIndex?: number;
				approvalId?: string;
			} | null;
			onInjected?: () => void;
		},
	): Promise<void> {
		const { host, grant } = context;
		const inject = options.inject;
		let addresses: Array<{ address: string; family: number }>;
		try {
			addresses = await this.#resolveHost(host);
		} catch (error) {
			const status = error instanceof DestinationRejectedError ? 403 : 502;
			if (options.audit) {
				this.#finishAttempt(options.audit.id, {
					outcome: error instanceof DestinationRejectedError ? "forbidden_destination" : "upstream_error",
					statusCode: status,
					durationMs: this.#now() - options.startedAt,
				});
			}
			writeSimpleResponse(res, status, status === 403 ? "Forbidden destination" : "Upstream unavailable");
			return;
		}
		const headers: Record<string, string | string[]> = withoutHopByHop(req.headers);
		// Preserve a single validated Host header (never trust a different Host).
		headers.host = host;
		if (inject) {
			const authHeader = proxyAuthHeaderName(inject.config);
			for (const name of Object.keys(headers)) {
				if (name.toLowerCase() === authHeader.toLowerCase()) delete headers[name];
			}
			headers[authHeader] = formatProxyAuthHeader(inject.config, inject.realValue);
			// Force an uncompressed, complete body for response-side redaction.
			for (const name of Object.keys(headers)) {
				const lower = name.toLowerCase();
				if (lower === "accept-encoding" || lower === "range" || lower === "if-range") delete headers[name];
			}
			headers["accept-encoding"] = "identity";
			headers["host"] = host;
		}
		const paths = requestPathname(req);
		const pathWithQuery = paths.ok ? (req.url ?? "/") : "/";
		const chosen = addresses[0]!;
		// Pin the upstream connection to the already-validated address while SNI
		// and certificate identity verification use the real hostname. No second
		// DNS lookup is possible between validation and connect.
		const upstreamHost = chosen.address.includes(":") ? `[${chosen.address}]` : chosen.address;
		const upstreamReq = https.request({
			host: upstreamHost,
			port: this.#options.upstreamPortForTests ?? PROXY_PORT,
			method: req.method,
			path: pathWithQuery,
			headers,
			agent: false,
			rejectUnauthorized: true,
			servername: host,
			...(this.#options.upstreamCaForTests ? { ca: this.#options.upstreamCaForTests } : {}),
		});
		const timeoutMs = this.#options.upstreamTimeoutMs ?? 120_000;
		let finished = false;
		let bytesOut = 0;
		let bytesIn = 0;
		let totalTimer: ReturnType<typeof setTimeout> | undefined;
		const cleanupTimers = (): void => {
			if (totalTimer !== undefined) {
				clearTimeout(totalTimer);
				totalTimer = undefined;
			}
		};
		const finishAudit = (patch: ProxyAuditFinishPatch): void => {
			if (!options.audit) return;
			this.#finishAttempt(options.audit.id, {
				...patch,
				durationMs: patch.durationMs ?? this.#now() - options.startedAt,
				bytesOut: patch.bytesOut ?? bytesOut,
				bytesIn: patch.bytesIn ?? bytesIn,
			});
		};
		const fail = (status: number, message: string, outcome: string): void => {
			if (finished) return;
			finished = true;
			cleanupTimers();
			try {
				upstreamReq.destroy();
			} catch {
				// ignore
			}
			if (!res.headersSent) writeSimpleResponse(res, status, message);
			else res.destroy();
			finishAudit({ outcome, statusCode: status });
		};
		totalTimer = setTimeout(() => fail(504, "Gateway timeout", "timeout"), timeoutMs);
		req.on("aborted", () => {
			finished = true;
			cleanupTimers();
			upstreamReq.destroy();
		});
		res.on("close", () => {
			if (!res.writableEnded) {
				finished = true;
				cleanupTimers();
				upstreamReq.destroy();
			}
		});
		upstreamReq.on("error", () => {
			if (finished) return;
			fail(502, "Bad Gateway", "upstream_error");
		});
		upstreamReq.on("response", (upstreamRes: IncomingMessage) => {
			if (finished) {
				upstreamRes.resume();
				return;
			}
			const status = upstreamRes.statusCode ?? 502;
			if (inject) {
				const encoding = String(upstreamRes.headers["content-encoding"] ?? "")
					.trim()
					.toLowerCase();
				if (encoding !== "" && encoding !== "identity") {
					upstreamRes.resume();
					fail(502, "Unsupported response encoding", "response_blocked");
					return;
				}
				if (status === 101) {
					fail(502, "Upgrade is not supported by the local proxy", "response_blocked");
					return;
				}
			}
			const outHeaders = responseHeadersFor(upstreamRes.headers, inject !== null);
			res.writeHead(status, upstreamRes.statusMessage, outHeaders);
			if (!inject) {
				if (options.audit) {
					this.#finishAttempt(options.audit.id, {
						outcome: options.audit.outcome,
						ruleIndex: options.audit.ruleIndex,
						approvalId: options.audit.approvalId,
						statusCode: status,
						durationMs: this.#now() - options.startedAt,
					});
				}
				upstreamRes.on("data", (chunk: Buffer) => {
					bytesIn += chunk.length;
				});
				upstreamRes.on("end", () => {
					finished = true;
					cleanupTimers();
					res.end();
				});
				upstreamRes.on("error", () => {
					finished = true;
					cleanupTimers();
					res.destroy();
				});
				upstreamRes.pipe(res);
				return;
			}
			// Injected response: stream through the byte-safe redactor.
			options.onInjected?.();
			const redactor = createSecretStreamRedactor(inject.redactionEntries);
			res.flushHeaders?.();
			upstreamRes.on("data", (chunk: Buffer) => {
				if (finished) return;
				bytesOut += chunk.length;
				try {
					const redacted = redactor.push(chunk);
					if (redacted.length > 0) res.write(redacted);
				} catch {
					fail(502, "Response redaction failed", "response_blocked");
				}
			});
			upstreamRes.on("end", () => {
				if (finished) return;
				try {
					const tail = redactor.end();
					if (tail.length > 0) res.write(tail);
					res.end();
				} catch {
					res.destroy();
				}
				finished = true;
				cleanupTimers();
				finishAudit({
					outcome: options.audit?.outcome ?? "injected",
					statusCode: status,
					ruleIndex: options.audit?.ruleIndex,
					approvalId: options.audit?.approvalId,
					bytesOut,
					bytesIn,
				});
			});
			upstreamRes.on("error", () => {
				if (finished) return;
				finished = true;
				cleanupTimers();
				res.destroy();
				finishAudit({ outcome: "upstream_error", statusCode: status, bytesOut, bytesIn });
			});
		});
		req.pipe(upstreamReq);
	}

	async #resolveHost(host: string): Promise<Array<{ address: string; family: number }>> {
		let addresses: Array<{ address: string; family: number }>;
		if (this.#options.resolveHostForTests) {
			addresses = await this.#options.resolveHostForTests(host);
		} else {
			addresses = await dns.lookup(host, { all: true, verbatim: true });
		}
		if (!Array.isArray(addresses) || addresses.length === 0) {
			throw new Error("upstream DNS returned no addresses");
		}
		for (const entry of addresses) {
			if (typeof entry?.address !== "string") throw new Error("invalid upstream address");
			if (
				!this.#options.allowPrivateUpstreamForTests &&
				!isPublicUnicastAddress(entry.address, Number(entry.family))
			) {
				throw new DestinationRejectedError();
			}
		}
		return addresses;
	}
}

class DestinationRejectedError extends Error {}

function normalizeProxyHostSafe(raw: string): string | null {
	try {
		return normalizeProxyHost(raw);
	} catch {
		return null;
	}
}

/** Abort an in-flight approval wait when the client drops its request/socket. */
function requestAbortSignal(req: IncomingMessage): AbortSignal | undefined {
	const socket = req.socket;
	if (!socket) return undefined;
	const controller = new AbortController();
	const abort = (): void => {
		if (!controller.signal.aborted) controller.abort();
	};
	socket.once("close", abort);
	req.once("aborted", abort);
	return controller.signal;
}

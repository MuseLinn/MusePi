import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { gzipSync } from "node:zlib";
import { getAgentSecretStore } from "../src/secrets/agent-store";
import { readProxyAuditLedger } from "../src/secrets/proxy/audit";
import { type PreparedProxyGrant, SecretProxyServer } from "../src/secrets/proxy/server";
import { createProxyCertificateAuthority, issueProxyLeafCertificateForHosts } from "../src/secrets/proxy/tls";
import type {
	SecretProxyApprovalRequest,
	SecretProxyApprovalResult,
	SecretProxyConfig,
} from "../src/secrets/proxy/types";

interface UpstreamHit {
	host: string | undefined;
	url: string | undefined;
	method: string | undefined;
	authorization: string | undefined;
	apiKey: string | undefined;
	acceptEncoding: string | undefined;
	range: string | undefined;
}

interface Fixture {
	dir: string;
	agentDir: string;
	server: SecretProxyServer;
	grant: PreparedProxyGrant;
	token: string;
	fake: string;
	real: string;
	hits: UpstreamHit[];
	auditPath: string;
	upstreamPort: number;
	upstreamCaPath: string;
	approvalRequests: Array<{ entryName: string; host: string; path: string; method: string }>;
	approvals: Array<{ decision: "once" | "add" | "deny" | "timeout" | "cancelled"; addRule?: boolean }>;
	client(
		url: string,
		options?: {
			method?: string;
			headers?: Record<string, string>;
			redirect?: "manual" | "follow";
			timeoutMs?: number;
		},
	): Promise<{ status: number; body: string; location?: string; raw: string }>;
	curl(url: string, headers?: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>;
	close(): Promise<void>;
}

const REAL = "sk-proxy-real-secret-123456";
const openCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (openCleanups.length > 0) {
		const cleanup = openCleanups.pop();
		if (cleanup) await cleanup();
	}
});

/**
 * Real curl client (honours grant HTTPS_PROXY/CURL_HOME/.curlrc). Spawned
 * asynchronously so the in-process proxy server can keep serving this test.
 */
async function curlFetch(
	env: Record<string, string | undefined>,
	url: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		redirect?: "manual" | "follow";
		timeoutMs?: number;
	} = {},
): Promise<{ status: number; body: string; location?: string; raw: string }> {
	const marker = "__MUSEPI_CURL_META__";
	const command = [
		"curl",
		"-sS",
		"--max-time",
		String(Math.max(1, Math.ceil((options.timeoutMs ?? 15000) / 1000))),
		"-w",
		`\n${marker}%{http_code}|%{redirect_url}`,
	];
	if (options.method) command.push("-X", options.method);
	if (options.redirect === "follow") command.push("-L");
	for (const [name, value] of Object.entries(options.headers ?? {})) {
		command.push("-H", `${name}: ${value}`);
	}
	command.push(url);
	const proc = Bun.spawn(command, { env: { ...env }, stdout: "pipe", stderr: "pipe", windowsHide: true });
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	if (exitCode !== 0) return { status: -1, body: stderr, raw: stdout };
	const markerIndex = stdout.lastIndexOf(`\n${marker}`);
	if (markerIndex < 0) return { status: -1, body: stdout, raw: stdout };
	const body = stdout.slice(0, markerIndex);
	const meta = stdout.slice(markerIndex + 1 + marker.length).split("|");
	const status = Number(meta[0]);
	const location = meta[1] || undefined;
	return { status, body, ...(location ? { location } : {}), raw: stdout };
}

async function createFixture(
	options: {
		config?: SecretProxyConfig;
		approvals?: Array<{ decision: "once" | "add" | "deny" | "timeout" | "cancelled"; addRule?: boolean }>;
		withApprover?: boolean;
		denyMode?: "forward" | "reject";
		entryName?: string;
		scheme?: "bearer" | "header" | "basic";
		upstreamLeafHosts?: string[];
		approvalHandler?: (request: SecretProxyApprovalRequest) => Promise<SecretProxyApprovalResult>;
		upstreamResponse?: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
	} = {},
): Promise<Fixture> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-server-"));
	const agentDir = path.join(dir, "agent");
	fs.mkdirSync(agentDir, { recursive: true });
	const entryName = options.entryName ?? "GOOD_TOKEN";
	const upstreamCa = createProxyCertificateAuthority();
	const upstreamLeaf = issueProxyLeafCertificateForHosts(
		upstreamCa,
		options.upstreamLeafHosts ?? ["api.good.test", "api.evil.test", "api.other.test"],
	);
	const hits: UpstreamHit[] = [];
	const upstream = https.createServer(
		{
			key: upstreamLeaf.keyPem,
			cert: upstreamLeaf.certPem,
		},
		(req, res) => {
			hits.push({
				host: req.headers.host,
				url: req.url,
				method: req.method,
				authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
				apiKey: typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined,
				acceptEncoding:
					typeof req.headers["accept-encoding"] === "string" ? req.headers["accept-encoding"] : undefined,
				range: typeof req.headers.range === "string" ? req.headers.range : undefined,
			});
			if (options.upstreamResponse) {
				options.upstreamResponse(req, res);
				return;
			}
			const url = req.url ?? "/";
			if (url.startsWith("/redirect")) {
				res.writeHead(302, { location: "https://api.evil.test/v1/echo" });
				res.end("moved");
				return;
			}
			if (url.startsWith("/gzip")) {
				const compressed = gzipSync(Buffer.from(JSON.stringify({ token: REAL }), "utf8"));
				res.writeHead(200, {
					"content-type": "application/json",
					"content-encoding": "gzip",
					"content-length": compressed.length,
				});
				res.end(compressed);
				return;
			}
			if (url.startsWith("/sse")) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				const payload = `data: ${REAL}\n\n`;
				res.write(payload.slice(0, 6));
				setTimeout(() => {
					res.write(payload.slice(6, 14));
					setTimeout(() => {
						res.write(payload.slice(14));
						res.end();
					}, 10);
				}, 10);
				return;
			}
			const body = JSON.stringify({
				url,
				authorization: req.headers.authorization,
				apiKey: req.headers["x-api-key"],
				host: req.headers.host,
				acceptEncoding: req.headers["accept-encoding"],
				range: req.headers.range,
			});
			res.writeHead(200, { "content-type": "application/json" });
			res.end(body);
		},
	);
	await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
	const upstreamPort = (upstream.address() as net.AddressInfo).port;
	const upstreamCaPath = path.join(dir, "upstream-ca.pem");
	fs.writeFileSync(upstreamCaPath, upstreamCa.certPem, "utf8");

	const approvalRequests: Fixture["approvalRequests"] = [];
	const approvalQueue = options.approvals ?? [];
	let approvalIndex = 0;
	const store = getAgentSecretStore(agentDir);
	const config: SecretProxyConfig = options.config ?? {
		scheme: options.scheme ?? "bearer",
		...(options.scheme === "header" ? { header: "X-Api-Key" } : {}),
		...(options.scheme === "basic" ? { username: "bot" } : {}),
		rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET", "POST"] }],
	};
	await store.set(entryName, REAL, "proxy test", "all", "proxy", { proxy: config });

	const auditPath = path.join(dir, "proxy-audit.db");
	const server = new SecretProxyServer({
		agentDir,
		auditPath,
		upstreamCaForTests: upstreamCa.certPem,
		upstreamPortForTests: upstreamPort,
		allowPrivateUpstreamForTests: true,
		resolveHostForTests: async host => {
			if (["api.good.test", "api.evil.test", "api.other.test", "redirect.good.test"].includes(host)) {
				return [{ address: "127.0.0.1", family: 4 }];
			}
			if (host === "api.mixed.test") {
				return [
					{ address: "127.0.0.1", family: 4 },
					{ address: "8.8.8.8", family: 4 },
				];
			}
			throw new Error(`unexpected upstream host ${host}`);
		},
		approvalTimeoutMs: 500,
		denyMode: options.denyMode ?? "forward",
	});
	await server.start();
	const requestApproval =
		options.approvalHandler ??
		(options.withApprover
			? async (request: SecretProxyApprovalRequest): Promise<SecretProxyApprovalResult> => {
					approvalRequests.push({
						entryName: request.entryName,
						host: request.host,
						path: request.path,
						method: request.method,
					});
					const next = approvalQueue[approvalIndex++];
					if (!next) return { decision: "deny" as const };
					if (next.decision === "add" || next.addRule) {
						await store.addProxyRule(request.entryName, request.proposedRule);
					}
					return { decision: next.decision, approvalId: `approval-${approvalIndex}` };
				}
			: undefined);
	const grant = await server.createGrant({
		cwd: dir,
		sessionId: "session-proxy",
		botId: "bot-1",
		botName: "Bot One",
		toolCallId: "call-1",
		entryNames: [entryName],
		...(requestApproval ? { requestApproval } : {}),
		denyMode: options.denyMode ?? "forward",
	});
	const token = new URL(grant.proxyEnv.HTTPS_PROXY ?? "").username;
	const fake = grant.env[`MUSEPI_SECRET_${entryName}`] ?? "";
	const env: Record<string, string | undefined> = {
		...process.env,
		...grant.proxyEnv,
		...grant.env,
	};
	const fixture: Fixture = {
		dir,
		agentDir,
		server,
		grant,
		token,
		fake,
		real: REAL,
		hits,
		auditPath,
		upstreamPort,
		upstreamCaPath,
		approvalRequests,
		approvals: approvalQueue,
		client: (url, opts = {}) =>
			curlFetch(env, url, {
				...(opts.method ? { method: opts.method } : {}),
				headers: {
					...(opts.headers ??
						(options.scheme === "header"
							? { "X-Api-Key": fake }
							: options.scheme === "basic"
								? { Authorization: `Basic ${Buffer.from(`bot:${fake}`, "utf8").toString("base64")}` }
								: { Authorization: `Bearer ${fake}` })),
				},
				...(opts.redirect ? { redirect: opts.redirect } : {}),
				...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
			}),
		curl: async (url, headers = []) => {
			const command = ["curl", "-sS", "--max-time", "15"];
			for (const header of headers) {
				command.push("-H", header);
			}
			command.push(url);
			const proc = Bun.spawn(command, { env: { ...env }, stdout: "pipe", stderr: "pipe", windowsHide: true });
			const [exitCode, stdout, stderr] = await Promise.all([
				proc.exited,
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			return { exitCode: exitCode ?? -1, stdout, stderr };
		},
		close: async () => {
			grant.dispose();
			await server.stop();
			await new Promise<void>(resolve => upstream.close(() => resolve()));
			fs.rmSync(dir, { recursive: true, force: true });
		},
	};
	openCleanups.push(fixture.close);
	return fixture;
}

describe("local credential proxy server (W536)", () => {
	it("injects the real value only for an allowlisted host/path/method and redacts the response", async () => {
		const f = await createFixture();
		const res = await f.client("https://api.good.test/v1/echo?q=top-secret-query");
		expect(res.status).toBe(200);
		const parsed = JSON.parse(res.body);
		expect(parsed.authorization).toBe("Bearer [secret:GOOD_TOKEN]");
		expect(parsed.acceptEncoding).toBe("identity");
		expect(res.body).toContain("[secret:GOOD_TOKEN]");
		expect(res.raw).not.toContain(f.real);
		expect(f.hits).toHaveLength(1);
		expect(f.hits[0]?.authorization).toBe(`Bearer ${f.real}`);
		expect(f.hits[0]?.acceptEncoding).toBe("identity");
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows[0]).toMatchObject({
			entryName: "GOOD_TOKEN",
			host: "api.good.test",
			method: "GET",
			path: "/v1/echo",
			outcome: "injected",
			statusCode: 200,
			sessionId: "session-proxy",
			botId: "bot-1",
		});
		const rawDb = fs.readFileSync(f.auditPath).toString("utf8");
		expect(rawDb).not.toContain(f.real);
		expect(rawDb).not.toContain(f.fake);
		expect(rawDb).not.toContain(f.token);
		expect(rawDb).not.toContain("top-secret-query");
	});

	it("keeps fake on non-allowlisted path/method and host (denied/timeout/no-ui) — never leaks real", async () => {
		const f = await createFixture();
		const badPath = await f.client("https://api.good.test/v1x/echo");
		expect(badPath.status).toBe(200);
		expect(JSON.parse(badPath.body).authorization).toBe(`Bearer ${f.fake}`);
		expect(badPath.raw).not.toContain(f.real);
		const badMethod = await f.client("https://api.good.test/v1/echo", { method: "DELETE" });
		expect(JSON.parse(badMethod.body).authorization).toBe(`Bearer ${f.fake}`);
		const badHost = await f.client("https://api.evil.test/v1/echo");
		expect(badHost.status).toBe(200);
		expect(JSON.parse(badHost.body).authorization).toBe(`Bearer ${f.fake}`);
		expect(f.hits.every(hit => !(hit.authorization ?? "").includes(f.real))).toBe(true);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows.map(r => r.outcome)).toContain("no_rule_forward_fake");
		expect(rows.every(r => !r.path?.includes("?"))).toBe(true);
	});

	it("requires approval once, then asks again; add persists a rule for later requests", async () => {
		const f = await createFixture({
			withApprover: true,
			approvals: [{ decision: "once" }, { decision: "deny" }, { decision: "add", addRule: true }],
		});
		const once1 = await f.client("https://api.good.test/once");
		expect(JSON.parse(once1.body).authorization).toBe("Bearer [secret:GOOD_TOKEN]");
		expect(f.hits[0]?.authorization).toBe(`Bearer ${f.real}`);
		expect(f.approvalRequests).toHaveLength(1);
		const once2 = await f.client("https://api.good.test/once");
		expect(JSON.parse(once2.body).authorization).toBe(`Bearer ${f.fake}`);
		expect(f.approvalRequests).toHaveLength(2);
		const added = await f.client("https://api.good.test/added");
		expect(JSON.parse(added.body).authorization).toBe("Bearer [secret:GOOD_TOKEN]");
		expect(f.approvalRequests).toHaveLength(3);
		const after = await f.client("https://api.good.test/added");
		expect(JSON.parse(after.body).authorization).toBe("Bearer [secret:GOOD_TOKEN]");
		expect(f.approvalRequests).toHaveLength(3);
		expect(f.hits.slice(-2).every(hit => hit.authorization === `Bearer ${f.real}`)).toBe(true);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows.map(r => r.outcome)).toEqual(
			expect.arrayContaining(["allowed_once", "denied", "rule_added", "injected"]),
		);
		const entry = await getAgentSecretStore(f.agentDir).getEntry("GOOD_TOKEN");
		expect(entry?.proxy?.rules.some(rule => rule.pathPrefix === "/added")).toBe(true);
	});

	it("uses header and basic schemes and rejects an ambiguous multi-entry request", async () => {
		const header = await createFixture({ scheme: "header" });
		const res = await header.client("https://api.good.test/v1/echo");
		expect(JSON.parse(res.body).apiKey).toBe("[secret:GOOD_TOKEN]");
		expect(JSON.parse(res.body).authorization).toBeUndefined();
		expect(header.hits[0]?.apiKey).toBe(header.real);

		const basic = await createFixture({ scheme: "basic" });
		const basicRes = await basic.client("https://api.good.test/v1/echo");
		expect(JSON.parse(basicRes.body).authorization).toBe("[secret:GOOD_TOKEN]");
		expect(basic.hits[0]?.authorization).toBe(`Basic ${Buffer.from(`bot:${basic.real}`, "utf8").toString("base64")}`);

		// Two proxy entries in one grant: sending one entry's fake to the other
		// entry's configured header must not mix values.
		const f = await createFixture();
		await getAgentSecretStore(f.agentDir).set("OTHER_TOKEN", "sk-other-real-secret-999", "", "all", "proxy", {
			proxy: { scheme: "bearer", rules: [{ host: "api.other.test", methods: ["GET"] }] },
		});
		const grant2 = await f.server.createGrant({
			cwd: f.dir,
			sessionId: "session-proxy",
			entryNames: ["GOOD_TOKEN", "OTHER_TOKEN"],
		});
		const env2: Record<string, string | undefined> = { ...process.env, ...grant2.proxyEnv, ...grant2.env };
		const otherFake = grant2.env.MUSEPI_SECRET_OTHER_TOKEN!;
		const cross = await curlFetch(env2, "https://api.good.test/v1/echo", {
			headers: { Authorization: `Bearer ${otherFake}` },
		});
		expect(JSON.parse(cross.body).authorization).toBe(`Bearer ${otherFake}`);
		expect(cross.raw).not.toContain("sk-other-real-secret-999");
		expect(cross.raw).not.toContain(f.real);
		expect(f.hits.at(-1)?.authorization).toBe(`Bearer ${otherFake}`);
		grant2.dispose();
	});

	it("does not follow redirects, rejects compressed injected responses and streams SSE redaction", async () => {
		const f = await createFixture();
		// Add /redirect, /gzip, /sse to the allowlist for this test.
		await getAgentSecretStore(f.agentDir).updateProxy("GOOD_TOKEN", {
			scheme: "bearer",
			rules: [
				{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] },
				{ host: "api.good.test", pathPrefix: "/redirect", methods: ["GET"] },
			],
		});
		const redirect = await f.client("https://api.good.test/redirect");
		expect(redirect.status).toBe(302);
		expect(redirect.location).toBe("https://api.evil.test/v1/echo");
		expect(f.hits).toHaveLength(1);
		// Manual follow to the redirect target: this new request is evaluated on its own.
		const target = await f.client("https://api.evil.test/v1/echo");
		expect(target.status).toBe(200);
		expect(JSON.parse(target.body).authorization).toBe(`Bearer ${f.fake}`);

		// SSE (allowed path /sse) and gzip (allowed /gzip) require updating rules.
		await getAgentSecretStore(f.agentDir).updateProxy("GOOD_TOKEN", {
			scheme: "bearer",
			rules: [
				{ host: "api.good.test", pathPrefix: "/sse", methods: ["GET"] },
				{ host: "api.good.test", pathPrefix: "/gzip", methods: ["GET"] },
			],
		});
		const sse = await f.client("https://api.good.test/sse");
		expect(sse.status).toBe(200);
		expect(sse.body).toBe("data: [secret:GOOD_TOKEN]\n\n");
		expect(sse.raw).not.toContain(f.real);
		const gzip = await f.client("https://api.good.test/gzip");
		expect(gzip.status).toBe(502);
		expect(gzip.raw).not.toContain(f.real);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows.some(r => r.outcome === "response_blocked")).toBe(true);
	});

	it("returns 407 without/with invalid token, 403 for non-443 CONNECT and 405 for plain HTTP", async () => {
		const f = await createFixture();
		const rawRequest = async (payload: string): Promise<string> =>
			await new Promise<string>((resolve, reject) => {
				const socket = net.connect(f.server.port!, "127.0.0.1", () => socket.write(payload));
				let data = "";
				socket.on("data", chunk => {
					data += chunk.toString("utf8");
					if (data.includes("\r\n\r\n")) {
						socket.destroy();
						resolve(data);
					}
				});
				socket.on("error", reject);
				setTimeout(() => {
					socket.destroy();
					resolve(data);
				}, 1500);
			});
		expect(await rawRequest("CONNECT api.good.test:443 HTTP/1.1\r\nHost: api.good.test:443\r\n\r\n")).toContain(
			"407 Proxy Authentication Required",
		);
		const wrong = Buffer.from("wrong:").toString("base64");
		expect(
			await rawRequest(
				`CONNECT api.good.test:443 HTTP/1.1\r\nHost: api.good.test:443\r\nProxy-Authorization: Basic ${wrong}\r\n\r\n`,
			),
		).toContain("407");
		const good = Buffer.from(`${f.token}:`).toString("base64");
		expect(
			await rawRequest(
				`CONNECT api.good.test:8443 HTTP/1.1\r\nHost: api.good.test:8443\r\nProxy-Authorization: Basic ${good}\r\n\r\n`,
			),
		).toContain("403 Forbidden");
		expect(await rawRequest("GET http://api.good.test/ HTTP/1.1\r\nHost: api.good.test\r\n\r\n")).toContain("405");
	});

	it("rejects private/reserved upstream DNS answers before connecting", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-private-"));
		const agentDir = path.join(dir, "agent");
		fs.mkdirSync(agentDir, { recursive: true });
		const store = getAgentSecretStore(agentDir);
		await store.set("PRIVATE_TOKEN", REAL, "", "all", "proxy", {
			proxy: { scheme: "bearer", rules: [{ host: "api.private.test", methods: ["GET"] }] },
		});
		const server = new SecretProxyServer({
			agentDir,
			auditPath: path.join(dir, "audit.db"),
			upstreamCaForTests: createProxyCertificateAuthority().certPem,
			resolveHostForTests: async () => [{ address: "127.0.0.1", family: 4 }],
		});
		await server.start();
		const grant = await server.createGrant({ cwd: dir, sessionId: "s", entryNames: ["PRIVATE_TOKEN"] });
		const env: Record<string, string | undefined> = { ...process.env, ...grant.proxyEnv, ...grant.env };
		const res = await curlFetch(env, "https://api.private.test/", {
			headers: { Authorization: `Bearer ${grant.env.MUSEPI_SECRET_PRIVATE_TOKEN}` },
		});
		expect(res.status).toBe(403);
		const rows = readProxyAuditLedger(path.join(dir, "audit.db"));
		expect(rows[0]?.outcome).toBe("forbidden_destination");
		grant.dispose();
		await server.stop();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("rejects an injected request with an invalid upstream certificate (never leaks real)", async () => {
		// Upstream cert covers only api.good.test; the request's SNI is
		// api.other.test, so proxy-side certificate verification must fail 502.
		const f = await createFixture({ upstreamLeafHosts: ["api.good.test"] });
		await getAgentSecretStore(f.agentDir).updateProxy("GOOD_TOKEN", {
			scheme: "bearer",
			rules: [{ host: "api.other.test", methods: ["GET"] }],
		});
		const res = await f.client("https://api.other.test/");
		expect(res.status).toBe(502);
		expect(res.raw).not.toContain(f.real);
		expect(f.hits).toHaveLength(0);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows[0]?.outcome).toBe("upstream_error");
	});

	it("deduplicates concurrent approval waits and allows only one requester on 'once'", async () => {
		let calls = 0;
		const resolvers: Array<(result: SecretProxyApprovalResult) => void> = [];
		const f = await createFixture({
			approvalHandler: async () => {
				calls++;
				return await new Promise<SecretProxyApprovalResult>(resolve => resolvers.push(resolve));
			},
		});
		const first = f.client("https://api.good.test/shared");
		const second = f.client("https://api.good.test/shared");
		for (let i = 0; i < 100 && resolvers.length === 0; i++) await Bun.sleep(10);
		expect(calls).toBe(1);
		expect(resolvers).toHaveLength(1);
		// Let the second concurrent request join the same pending card state.
		await Bun.sleep(80);
		resolvers[0]!({ decision: "once", approvalId: "approval-shared" });
		const [a, b] = await Promise.all([first, second]);
		const auths = [JSON.parse(a.body).authorization, JSON.parse(b.body).authorization];
		expect(auths).toContain("Bearer [secret:GOOD_TOKEN]");
		expect(auths).toContain(`Bearer ${f.fake}`);
		const upstreamAuths = f.hits.map(hit => hit.authorization);
		expect(upstreamAuths).toContain(`Bearer ${f.real}`);
		expect(upstreamAuths).toContain(`Bearer ${f.fake}`);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows.map(row => row.outcome)).toEqual(expect.arrayContaining(["allowed_once", "denied"]));
		expect(calls).toBe(1);
	});

	it("a direct request bypassing the proxy only carries the fake and never the real", async () => {
		const f = await createFixture();
		const proc = Bun.spawn(
			[
				"curl",
				"-sS",
				"--max-time",
				"15",
				"--resolve",
				`api.good.test:${f.upstreamPort}:127.0.0.1`,
				"--cacert",
				f.upstreamCaPath,
				"--noproxy",
				"*",
				...(process.platform === "win32" ? ["--ssl-no-revoke"] : []),
				"-H",
				`Authorization: Bearer ${f.fake}`,
				`https://api.good.test:${f.upstreamPort}/v1/echo`,
			],
			{ stdout: "pipe", stderr: "pipe", windowsHide: true },
		);
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		expect(exitCode, stderr).toBe(0);
		expect(JSON.parse(stdout).authorization).toBe(`Bearer ${f.fake}`);
		expect(stdout).not.toContain(f.real);
		expect(f.hits.at(-1)?.authorization).toBe(`Bearer ${f.fake}`);
		expect(f.grant.env.MUSEPI_SECRET_GOOD_TOKEN).toBe(f.fake);
		expect(JSON.stringify(f.grant.env)).not.toContain(f.real);
		expect(JSON.stringify(f.grant.proxyEnv)).not.toContain(f.real);
	});

	it("works with real curl (Schannel on Windows uses CURL_HOME/.curlrc) and records no secrets", async () => {
		const f = await createFixture();
		const header = `Authorization: Bearer ${f.fake}`;
		const res = await f.curl("https://api.good.test/v1/echo", [header]);
		expect(res.exitCode).toBe(0);
		expect(res.stdout).toContain("[secret:GOOD_TOKEN]");
		expect(res.stdout).not.toContain(f.real);
		// Verify curl actually went through the proxy and the upstream saw the real header.
		expect(f.hits.at(-1)?.authorization).toBe(`Bearer ${f.real}`);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows.some(r => r.outcome === "injected")).toBe(true);
		expect(rows.every(r => !r.path?.includes("?"))).toBe(true);
		const dbText = fs.readFileSync(f.auditPath).toString("utf8");
		expect(dbText).not.toContain(f.real);
		expect(dbText).not.toContain(f.fake);
		expect(dbText).not.toContain(f.token);
	});

	it("rejects denyMode=reject with 403 and never contacts upstream", async () => {
		const f = await createFixture({ denyMode: "reject" });
		await getAgentSecretStore(f.agentDir).updateProxy("GOOD_TOKEN", {
			scheme: "bearer",
			rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] }],
		});
		const res = await f.client("https://api.good.test/not-allowed");
		expect(res.status).toBe(403);
		expect(f.hits).toHaveLength(0);
		const rows = readProxyAuditLedger(f.auditPath);
		expect(rows[0]?.outcome).toBe("no_rule_forward_fake");
		expect(rows[0]?.statusCode).toBe(403);
	});

	it("honors rule edits immediately for an existing grant", async () => {
		const f = await createFixture();
		const before = await f.client("https://api.good.test/v1/echo");
		expect(JSON.parse(before.body).authorization).toBe("Bearer [secret:GOOD_TOKEN]");
		expect(f.hits[0]?.authorization).toBe(`Bearer ${f.real}`);
		await getAgentSecretStore(f.agentDir).updateProxy("GOOD_TOKEN", {
			scheme: "bearer",
			rules: [{ host: "api.other.test", methods: ["GET"] }],
		});
		const after = await f.client("https://api.good.test/v1/echo");
		expect(JSON.parse(after.body).authorization).toBe(`Bearer ${f.fake}`);
		expect(f.hits.at(-1)?.authorization).toBe(`Bearer ${f.fake}`);
	});
});

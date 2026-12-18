import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionUIContext } from "../src/extensibility/extensions/types";
import { agentSecretSnapshot } from "../src/secrets/agent-runtime";
import {
	type AgentSecretAnswer,
	type AgentSecretRequest,
	AgentSecretStore,
	type AgentSecretUIContext,
} from "../src/secrets/agent-store";
import {
	MAX_HTTP_ORIGINS,
	MAX_HTTP_RESPONSE_BYTES,
	normalizeSecretHttpConfig,
	performSecretHttpRequest,
} from "../src/secrets/http-injection";
import type { ToolSession } from "../src/tools";
import { ListSecretsTool } from "../src/tools/list-secrets";
import { RequestSecretTool } from "../src/tools/request-secret";
import { SecretRequestTool } from "../src/tools/secret-request";
import { ToolError } from "../src/tools/tool-errors";

const VALUE = "sk-http-secret-1234";
const ORIGIN = "https://api.example.com";

function makeDir(): string {
	return mkdtempSync(join(tmpdir(), "musepi-http-secret-"));
}

function makeSession(agentDir: string, uiContext?: ExtensionUIContext & AgentSecretUIContext): ToolSession {
	return {
		cwd: agentDir,
		hasUI: uiContext !== undefined,
		uiContext,
		getSessionId: () => "session-1",
		getSessionFile: () => null,
		settings: {
			getAgentDir: () => agentDir,
			get: () => undefined,
			getBashInterceptorRules: () => [],
		},
	} as unknown as ToolSession;
}

function secretUi(handler: (request: AgentSecretRequest) => Promise<AgentSecretAnswer | undefined>) {
	return { requestSecret: handler } as unknown as ExtensionUIContext & AgentSecretUIContext;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find(block => block.type === "text")?.text ?? "";
}

interface FetchCall {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
	redirect: string | undefined;
}

function makeFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>): {
	fetchImpl: typeof fetch;
	calls: FetchCall[];
} {
	const calls: FetchCall[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const call: FetchCall = {
			url: String(input),
			method: init?.method ?? "GET",
			headers: (init?.headers ?? {}) as Record<string, string>,
			body: init?.body,
			redirect: init?.redirect,
		};
		calls.push(call);
		return await handler(call, calls.length - 1);
	}) as unknown as typeof fetch;
	return { fetchImpl, calls };
}

const BEARER = normalizeSecretHttpConfig({ scheme: "bearer", origins: [ORIGIN] });

describe("normalizeSecretHttpConfig", () => {
	it("normalizes exact https origins, deduplicates them and keeps scheme fields", () => {
		const config = normalizeSecretHttpConfig({
			scheme: "header",
			header: " X-API-Key ",
			origins: [`${ORIGIN}/`, "https://api.example.com", "https://portal.example.com:8443"],
		});
		expect(config).toEqual({
			scheme: "header",
			header: "X-API-Key",
			origins: [ORIGIN, "https://portal.example.com:8443"],
		});
		const basic = normalizeSecretHttpConfig({ scheme: "basic", username: " alice ", origins: [ORIGIN] });
		expect(basic).toEqual({ scheme: "basic", username: "alice", origins: [ORIGIN] });
		expect(normalizeSecretHttpConfig({ scheme: "bearer", origins: ["https://API.Example.com:443"] }).origins).toEqual(
			[ORIGIN],
		);
	});

	it("rejects non-https, subdomain wildcards, credentials, paths, queries and fragments", () => {
		for (const origin of [
			"http://api.example.com",
			"https://*.example.com",
			"https://user:pass@api.example.com",
			"https://api.example.com/path",
			"https://api.example.com?x=1",
			"https://api.example.com#frag",
			"https://",
			"not a url",
		]) {
			expect(() => normalizeSecretHttpConfig({ scheme: "bearer", origins: [origin] })).toThrow();
		}
	});

	it("requires 1..10 origins after deduplication and validates scheme-specific fields", () => {
		expect(() => normalizeSecretHttpConfig({ scheme: "bearer", origins: [] })).toThrow(/1 to 10/u);
		const tooMany = Array.from({ length: MAX_HTTP_ORIGINS + 1 }, (_, index) => `https://a${index}.example.com`);
		expect(() => normalizeSecretHttpConfig({ scheme: "bearer", origins: tooMany })).toThrow(/1 to 10/u);
		expect(() => normalizeSecretHttpConfig({ scheme: "header", header: "bad header", origins: [ORIGIN] })).toThrow(
			/header name/u,
		);
		expect(() => normalizeSecretHttpConfig({ scheme: "header", origins: [ORIGIN] })).toThrow(/header/u);
		expect(() => normalizeSecretHttpConfig({ scheme: "basic", origins: [ORIGIN] })).toThrow(/username/u);
		expect(() => normalizeSecretHttpConfig({ scheme: "basic", username: "  ", origins: [ORIGIN] })).toThrow(
			/username/u,
		);
		expect(() => normalizeSecretHttpConfig({ scheme: "bearer", header: "X-Key", origins: [ORIGIN] })).toThrow(
			/only valid for/u,
		);
		expect(() => normalizeSecretHttpConfig({ scheme: "bearer", username: "alice", origins: [ORIGIN] })).toThrow(
			/only valid for/u,
		);
		expect(() => normalizeSecretHttpConfig({ scheme: "bearer", origins: [ORIGIN], extra: true } as never)).toThrow(
			/unknown field/u,
		);
	});
});

describe("HTTP credential storage and isolation", () => {
	it("stores http metadata and keeps the value out of env, files and snapshots", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		const entry = await store.set("HTTP_API", VALUE, "API calls", "all", "http", { http: BEARER });
		expect(entry).toMatchObject({ name: "HTTP_API", delivery: "http", http: BEARER });
		expect(entry.kind).toBe("secret");
		expect(await store.getValue("HTTP_API")).toBe(VALUE);
		expect(JSON.stringify(await store.list())).not.toContain(VALUE);
		expect((await store.values()).some(entry => entry.name === "HTTP_API")).toBe(false);
		expect((await store.redactionValues()).some(entry => entry.name === "HTTP_API")).toBe(true);

		const snapshot = await agentSecretSnapshot(dir, dir);
		expect(snapshot.env.MUSEPI_SECRET_HTTP_API).toBeUndefined();
		expect(JSON.stringify(snapshot.env)).not.toContain(VALUE);
		expect(snapshot.redact(`token ${VALUE}`)).toBe("token [secret:HTTP_API]");

		await store.materializeFile("HTTP_API");
		expect(existsSync(store.filePath("HTTP_API"))).toBe(false);
		expect(JSON.stringify(await store.getEntry("HTTP_API"))).not.toContain(VALUE);
	});

	it("rejects http config on non-http delivery and requires it for http delivery", async () => {
		const store = new AgentSecretStore(makeDir());
		await expect(store.set("BAD_ENV", VALUE, "x", "all", "env", { http: BEARER })).rejects.toThrow(
			/only valid for delivery "http"/u,
		);
		await expect(store.set("NO_HTTP", VALUE, "x", "all", "http")).rejects.toThrow(/requires an http configuration/u);
		await expect(
			store.set("BAD_LOGIN", VALUE, "x", "all", "env", {
				kind: "login",
				login: { site: "example.com", username: "me" },
				http: BEARER,
			}),
		).rejects.toThrow(/only valid for delivery "http"/u);
	});

	it("replacing a value preserves delivery and HTTP configuration; changing delivery removes HTTP metadata", async () => {
		const store = new AgentSecretStore(makeDir());
		await store.set("HTTP_API", VALUE, "first", "all", "http", { http: BEARER });
		const replaced = await store.set("HTTP_API", "sk-http-replaced-5678", undefined, undefined, undefined);
		expect(replaced.delivery).toBe("http");
		expect(replaced.http).toEqual(BEARER);
		expect(await store.getValue("HTTP_API")).toBe("sk-http-replaced-5678");
		const changed = await store.set("HTTP_API", "sk-http-file-9999", undefined, undefined, "file");
		expect(changed.delivery).toBe("file");
		expect(changed.http).toBeUndefined();
		expect(await Bun.file(store.filePath("HTTP_API")).text()).toBe("sk-http-file-9999");
	});
});

describe("performSecretHttpRequest", () => {
	it("injects bearer, custom header and Basic auth and never returns request headers", async () => {
		const { fetchImpl, calls } = makeFetch(() => new Response("ok", { status: 200 }));
		const bearer = await performSecretHttpRequest(BEARER, VALUE, { url: `${ORIGIN}/v1/me` }, { fetchImpl });
		expect(calls[0]).toMatchObject({
			url: `${ORIGIN}/v1/me`,
			method: "GET",
			headers: { Authorization: `Bearer ${VALUE}` },
			redirect: "manual",
		});
		expect(bearer).toMatchObject({ status: 200, body: "ok", truncated: false, redirects: 0 });
		expect(JSON.stringify(bearer)).not.toContain(VALUE);

		const headerConfig = normalizeSecretHttpConfig({ scheme: "header", header: "X-API-Key", origins: [ORIGIN] });
		await performSecretHttpRequest(
			headerConfig,
			VALUE,
			{
				url: `${ORIGIN}/items`,
				method: "post",
				headers: { "X-Trace": "abc", "Content-Type": "text/plain" },
				body: "hi",
			},
			{ fetchImpl },
		);
		expect(calls[1]).toMatchObject({
			url: `${ORIGIN}/items`,
			method: "POST",
			headers: { "X-Trace": "abc", "Content-Type": "text/plain", "X-API-Key": VALUE },
			body: "hi",
		});

		const basic = normalizeSecretHttpConfig({ scheme: "basic", username: "alice", origins: [ORIGIN] });
		await performSecretHttpRequest(basic, VALUE, { url: `${ORIGIN}/basic` }, { fetchImpl });
		const expected = `Basic ${Buffer.from(`alice:${VALUE}`, "utf8").toString("base64")}`;
		expect(calls[2]?.headers.Authorization).toBe(expected);
	});

	it("rejects non-https URLs, subdomains and any origin outside the exact whitelist", async () => {
		const { fetchImpl } = makeFetch(() => new Response("should not happen"));
		for (const url of [
			"http://api.example.com/v1",
			"https://sub.api.example.com/v1",
			"https://api.example.com.evil.test/v1",
			"https://user:pass@api.example.com/v1",
			"https://api.example.com:8443/v1",
		]) {
			await expect(performSecretHttpRequest(BEARER, VALUE, { url }, { fetchImpl })).rejects.toThrow();
		}
	});

	it("rejects caller headers that override the injected auth header, case-insensitively", async () => {
		const { fetchImpl, calls } = makeFetch(() => new Response("ok"));
		await expect(
			performSecretHttpRequest(
				BEARER,
				VALUE,
				{ url: ORIGIN, headers: { authorization: "Bearer attacker" } },
				{ fetchImpl },
			),
		).rejects.toThrow(/must not override the authentication header/u);
		const headerConfig = normalizeSecretHttpConfig({ scheme: "header", header: "X-API-Key", origins: [ORIGIN] });
		await expect(
			performSecretHttpRequest(
				headerConfig,
				VALUE,
				{ url: ORIGIN, headers: { "x-api-key": "caller" } },
				{ fetchImpl },
			),
		).rejects.toThrow(/must not override the authentication header/u);
		expect(calls).toHaveLength(0);
	});

	it("follows same-origin redirects up to five hops and refuses cross-origin redirects", async () => {
		const redirects = makeFetch((_call, index) => {
			if (index < 2) {
				return new Response(null, {
					status: 302,
					headers: { location: index === 0 ? "/step-1" : "https://api.example.com/step-2" },
				});
			}
			return new Response("arrived", { status: 200 });
		});
		const result = await performSecretHttpRequest(
			BEARER,
			VALUE,
			{ url: `${ORIGIN}/start` },
			{ fetchImpl: redirects.fetchImpl },
		);
		expect(result).toMatchObject({ redirects: 2, status: 200, body: "arrived", url: `${ORIGIN}/step-2` });
		expect(redirects.calls).toHaveLength(3);
		expect(redirects.calls.every(call => call.headers.Authorization === `Bearer ${VALUE}`)).toBe(true);

		const cross = makeFetch((_call, index) =>
			index === 0
				? new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } })
				: new Response("leaked", { status: 200 }),
		);
		await expect(
			performSecretHttpRequest(BEARER, VALUE, { url: `${ORIGIN}/start` }, { fetchImpl: cross.fetchImpl }),
		).rejects.toThrow(/cross-origin redirect/u);
		expect(cross.calls).toHaveLength(1);

		const tooMany = makeFetch((_call, index) =>
			index < 6
				? new Response(null, { status: 302, headers: { location: `/hop-${index + 1}` } })
				: new Response("late", { status: 200 }),
		);
		await expect(
			performSecretHttpRequest(BEARER, VALUE, { url: `${ORIGIN}/start` }, { fetchImpl: tooMany.fetchImpl }),
		).rejects.toThrow(/Too many redirects \(max 5\)/u);
		expect(tooMany.calls).toHaveLength(6);
	});

	it("caps the response body and reports truncation", async () => {
		const huge = "x".repeat(MAX_HTTP_RESPONSE_BYTES + 512);
		const { fetchImpl } = makeFetch(() => new Response(huge, { status: 200 }));
		const result = await performSecretHttpRequest(BEARER, VALUE, { url: ORIGIN }, { fetchImpl });
		expect(result.truncated).toBe(true);
		expect(result.bytes).toBe(MAX_HTTP_RESPONSE_BYTES);
		expect(result.body.length).toBe(MAX_HTTP_RESPONSE_BYTES);
	});

	it("alarms with a timeout error when the request hangs", async () => {
		const hangingFetch = ((_input: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
			})) as unknown as typeof fetch;
		await expect(
			performSecretHttpRequest(BEARER, VALUE, { url: ORIGIN }, { fetchImpl: hangingFetch, timeoutMs: 20 }),
		).rejects.toThrow(/timed out/u);
	});
});

describe("request_secret http validation and card request", () => {
	it("requires http config for http delivery and rejects it for env/file", async () => {
		const dir = makeDir();
		const tool = new RequestSecretTool(
			makeSession(
				dir,
				secretUi(async () => ({ action: "cancel" })),
			),
		);
		await expect(
			tool.execute("c-http-missing", { name: "API", purpose: "call", delivery: "http" }),
		).rejects.toBeInstanceOf(ToolError);
		await expect(
			tool.execute("c-env-http", { name: "API", purpose: "call", delivery: "env", http: BEARER }),
		).rejects.toThrow(/only valid with delivery "http"/u);
		await expect(
			tool.execute("c-file-http", { name: "API", purpose: "call", delivery: "file", http: BEARER }),
		).rejects.toThrow(/only valid with delivery "http"/u);
	});

	it("passes the normalized http config to the card and returns secret_request guidance, never the value", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		let seen: AgentSecretRequest | undefined;
		const tool = new RequestSecretTool(
			makeSession(
				dir,
				secretUi(async request => {
					seen = request;
					await store.set(request.name, VALUE, request.purpose, "all", request.delivery, {
						...(request.http ? { http: request.http } : {}),
					});
					return { action: "save" };
				}),
			),
		);
		const result = await tool.execute("c-http", {
			name: "HTTP_API",
			purpose: "call API",
			delivery: "http",
			http: {
				scheme: "header",
				header: "X-API-Key",
				origins: [`${ORIGIN}/`, ORIGIN],
			},
		});
		expect(seen).toMatchObject({
			kind: "fill",
			delivery: "http",
			http: { scheme: "header", header: "X-API-Key", origins: [ORIGIN] },
		});
		const text = textOf(result);
		expect(text).toContain("secret_request");
		expect(text).toContain(ORIGIN);
		expect(text).not.toContain(VALUE);
		expect(result.details).toMatchObject({ delivery: "http", http: { scheme: "header", origins: [ORIGIN] } });
		expect(result.details?.envName).toBeUndefined();
		expect(result.details?.filePath).toBeUndefined();
		expect(JSON.stringify(result)).not.toContain(VALUE);
		expect((await store.getEntry("HTTP_API"))?.delivery).toBe("http");

		// A stored HTTP secret answers immediately and keeps the stored delivery,
		// even when a later request omits delivery/http.
		let opened = false;
		const repeat = new RequestSecretTool(
			makeSession(
				dir,
				secretUi(async () => {
					opened = true;
					return { action: "cancel" };
				}),
			),
		);
		const again = await repeat.execute("c-again", { name: "HTTP_API", purpose: "call API" });
		expect(opened).toBe(false);
		expect(again.details).toMatchObject({ delivery: "http", status: "available", http: { origins: [ORIGIN] } });
		expect(textOf(again)).toContain("secret_request");
	});

	it("allows an out-of-scope HTTP entry and keeps its delivery and config", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		const foreign = resolve(dir, "foreign");
		const here = resolve(dir, "here");
		await store.set("HTTP_API", VALUE, "call API", [foreign], "http", { http: BEARER });
		let asked: AgentSecretRequest | undefined;
		const ui = secretUi(async request => {
			asked = request;
			await store.setScope("HTTP_API", [foreign, here]);
			return { action: "allow" };
		});
		const tool = new RequestSecretTool({ ...makeSession(dir, ui), cwd: here } as unknown as ToolSession);
		const result = await tool.execute("c-allow-http", { name: "HTTP_API", purpose: "call API" });
		expect(asked).toMatchObject({ kind: "allow", delivery: "http", http: BEARER });
		expect(result.details).toMatchObject({ delivery: "http", status: "saved" });
	});
});

describe("secret_request tool", () => {
	it("makes an authenticated request, redacts the response and never returns headers or the value", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("HTTP_API", VALUE, "call API", "all", "http", { http: BEARER });
		const { fetchImpl, calls } = makeFetch(
			() => new Response(`echo ${VALUE}`, { status: 201, statusText: "Created" }),
		);
		const tool = new SecretRequestTool(makeSession(dir), { fetchImpl });
		const result = await tool.execute("c-ok", { name: "HTTP_API", url: `${ORIGIN}/v1/widgets` });
		expect(calls[0]).toMatchObject({ headers: { Authorization: `Bearer ${VALUE}` } });
		const text = textOf(result);
		expect(text).toContain("HTTP 201 Created");
		expect(text).toContain("[secret:HTTP_API]");
		expect(text).not.toContain(VALUE);
		expect(JSON.stringify(result)).not.toContain(VALUE);
		expect(JSON.stringify(result)).not.toContain("Authorization");
		expect(result.details).toMatchObject({ name: "HTTP_API", delivery: "http", status: 201, method: "GET" });
	});

	it("reports clear ToolErrors for missing, login, non-http, out-of-scope and locked entries", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		const tool = new SecretRequestTool(makeSession(dir), { fetchImpl: makeFetch(() => new Response("")).fetchImpl });
		await expect(tool.execute("c-missing", { name: "MISSING", url: ORIGIN })).rejects.toThrow(/No stored secret/u);

		await store.set("LOGIN", VALUE, "site", "all", undefined, {
			kind: "login",
			login: { site: "example.com", username: "me" },
		});
		await expect(tool.execute("c-login", { name: "LOGIN", url: ORIGIN })).rejects.toThrow(/saved login/u);

		await store.set("ENV_SECRET", VALUE, "env");
		await expect(tool.execute("c-env", { name: "ENV_SECRET", url: ORIGIN })).rejects.toThrow(
			/not configured for HTTP injection/u,
		);

		await store.set("SCOPED_HTTP", VALUE, "x", [resolve(dir, "other")], "http", { http: BEARER });
		const hereTool = new SecretRequestTool(
			{ ...makeSession(dir), cwd: resolve(dir, "here") } as unknown as ToolSession,
			{
				fetchImpl: makeFetch(() => new Response("")).fetchImpl,
			},
		);
		await expect(hereTool.execute("c-scope", { name: "SCOPED_HTTP", url: ORIGIN })).rejects.toThrow(
			/not allowed in this workspace/u,
		);
	});

	it("validates URL origin, method, header override and body/method rules as ToolError", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("HTTP_API", VALUE, "call API", "all", "http", { http: BEARER });
		const { fetchImpl, calls } = makeFetch(() => new Response("ok"));
		const tool = new SecretRequestTool(makeSession(dir), { fetchImpl });
		await expect(
			tool.execute("c-sub", { name: "HTTP_API", url: "https://sub.api.example.com/x" }),
		).rejects.toBeInstanceOf(ToolError);
		await expect(tool.execute("c-http", { name: "HTTP_API", url: "http://api.example.com/x" })).rejects.toThrow(
			/https/u,
		);
		await expect(
			tool.execute("c-override", {
				name: "HTTP_API",
				url: `${ORIGIN}/x`,
				headers: { Authorization: "Bearer caller" },
			}),
		).rejects.toThrow(/must not override/u);
		await expect(tool.execute("c-method", { name: "HTTP_API", url: ORIGIN, method: "TRACE" })).rejects.toThrow(
			/method must be/u,
		);
		await expect(tool.execute("c-body-get", { name: "HTTP_API", url: ORIGIN, body: "nope" })).rejects.toThrow(
			/body is not allowed with GET/u,
		);
		expect(calls).toHaveLength(0);
	});

	it("truncates a large response and includes the truncation note", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("HTTP_API", VALUE, "call API", "all", "http", { http: BEARER });
		const huge = "y".repeat(MAX_HTTP_RESPONSE_BYTES + 256);
		const tool = new SecretRequestTool(makeSession(dir), {
			fetchImpl: makeFetch(() => new Response(huge)).fetchImpl,
		});
		const result = await tool.execute("c-big", { name: "HTTP_API", url: `${ORIGIN}/big` });
		expect(result.details?.truncated).toBe(true);
		expect(result.details?.bytes).toBe(MAX_HTTP_RESPONSE_BYTES);
		expect(textOf(result)).toContain("truncated at 1 MiB");
	});

	it("list_secrets reports the http delivery without any value", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("HTTP_API", VALUE, "call API", "all", "http", { http: BEARER });
		const tool = new ListSecretsTool(makeSession(dir));
		const result = await tool.execute();
		expect(result.details?.entries).toEqual([
			expect.objectContaining({
				name: "HTTP_API",
				delivery: "http",
				http: BEARER,
				kind: "secret",
				available: true,
				usable: true,
			}),
		]);
		expect(JSON.stringify(result)).not.toContain(VALUE);
		expect(textOf(result)).toContain(ORIGIN);
	});
});

describe("W503 merged with W501/W502 semantics", () => {
	it("secret_request enforces the per-bot grant and keeps the value out of env/file", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("BOT_HTTP", VALUE, "call API", "all", "http", { http: BEARER, bots: ["bot-b"] });
		const denied = new SecretRequestTool({ ...makeSession(dir), botId: "bot-a" } as unknown as ToolSession, {
			fetchImpl: makeFetch(() => new Response("ok")).fetchImpl,
		});
		await expect(denied.execute("c-bot-deny", { name: "BOT_HTTP", url: ORIGIN })).rejects.toThrow(
			/not granted to this bot/u,
		);
		const { fetchImpl, calls } = makeFetch(() => new Response("ok"));
		const allowed = new SecretRequestTool({ ...makeSession(dir), botId: "bot-b" } as unknown as ToolSession, {
			fetchImpl,
		});
		const result = await allowed.execute("c-bot-ok", { name: "BOT_HTTP", url: ORIGIN });
		expect(result.details?.status).toBe(200);
		expect(calls).toHaveLength(1);
		const snapshot = await agentSecretSnapshot(dir, dir, { botId: "bot-b" });
		expect(snapshot.env.MUSEPI_SECRET_BOT_HTTP).toBeUndefined();
		expect(snapshot.redact(VALUE)).toBe("[secret:BOT_HTTP]");
	});

	it("request_secret alternatives separate HTTP from env/file and reject mismatched picks", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.set("ENV_STRIPE_KEY", "env-secret-value", "purpose", "all", "env");
		await store.set("HTTP_STRIPE_KEY", VALUE, "purpose", "all", "http", { http: BEARER });
		let asked: AgentSecretRequest | undefined;
		const tool = new RequestSecretTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					return { action: "cancel" };
				}),
			),
		);
		await tool.execute("c-alts-env", { name: "STRIPE_KEY", purpose: "purpose" });
		expect(asked?.alternatives?.map(item => item.name)).toEqual(["ENV_STRIPE_KEY"]);
		await tool.execute("c-alts-http", {
			name: "STRIPE_KEY",
			purpose: "purpose",
			delivery: "http",
			http: BEARER,
		});
		expect(asked?.alternatives?.map(item => item.name)).toEqual(["HTTP_STRIPE_KEY"]);

		const picking = new RequestSecretTool(
			makeSession(
				dir,
				secretUi(async () => ({ action: "allow", picked: "HTTP_STRIPE_KEY" })),
			),
		);
		await expect(picking.execute("c-pick-http-for-env", { name: "NEW_KEY", purpose: "purpose" })).rejects.toThrow(
			/cannot be delivered as env/u,
		);
	});

	it("HTTP entries store bots and HTTP metadata together and keep both on replacement", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		const created = await store.set("BOTH", VALUE, "purpose", "all", "http", {
			http: BEARER,
			bots: ["bot-a"],
		});
		expect(created).toMatchObject({ delivery: "http", http: BEARER, bots: ["bot-a"] });
		const replaced = await store.set("BOTH", "sk-http-replaced-9999", undefined, undefined, undefined);
		expect(replaced).toMatchObject({ delivery: "http", http: BEARER, bots: ["bot-a"] });
		const updated = await store.setBots("BOTH", ["bot-a", "bot-b"]);
		expect(updated).toMatchObject({ delivery: "http", http: BEARER, bots: ["bot-a", "bot-b"] });
	});
});

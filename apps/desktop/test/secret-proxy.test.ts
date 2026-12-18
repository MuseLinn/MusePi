import { describe, expect, test } from "bun:test";
import {
	emptyProxyFieldDraft,
	emptyProxyRuleDraft,
	normalizeProxyHost,
	normalizeProxyMethods,
	normalizeProxyPathPrefix,
	PROXY_MAX_RULES,
	proxyFieldDraftFromView,
	proxyRuleSummary,
	proxyRulesSummary,
	proxyUsesFromPayload,
	validateProxyDraft,
} from "../src/plugins/ui-secrets/proxy";

describe("W537 proxy config validation", () => {
	test("normalizes exact public hosts and rejects wildcard / IP / local / port / path forms", () => {
		expect(normalizeProxyHost("API.GitHub.com.")).toBe("api.github.com");
		expect(normalizeProxyHost("  api.example.co.uk ")).toBe("api.example.co.uk");
		expect(normalizeProxyHost("*.github.com")).toBeNull();
		expect(normalizeProxyHost("api.github.com:443")).toBeNull();
		expect(normalizeProxyHost("https://api.github.com")).toBeNull();
		expect(normalizeProxyHost("api.github.com/v1")).toBeNull();
		expect(normalizeProxyHost("127.0.0.1")).toBeNull();
		expect(normalizeProxyHost("localhost")).toBeNull();
		expect(normalizeProxyHost("printer.local")).toBeNull();
		expect(normalizeProxyHost("singlelabel")).toBeNull();
		expect(normalizeProxyHost("-bad.example.com")).toBeNull();
		expect(normalizeProxyHost("api..example.com")).toBeNull();
		expect(normalizeProxyHost("")).toBeNull();
	});

	test("normalizes path prefixes and rejects traversal, query, encoded slashes and whitespace", () => {
		expect(normalizeProxyPathPrefix("")).toBe("/");
		expect(normalizeProxyPathPrefix(" / ")).toBe("/");
		expect(normalizeProxyPathPrefix("/v1/")).toBe("/v1");
		expect(normalizeProxyPathPrefix("/v1/items/")).toBe("/v1/items");
		expect(normalizeProxyPathPrefix("v1")).toBeNull();
		expect(normalizeProxyPathPrefix("//v1")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1?x=1")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1#frag")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1/../admin")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1/%2e%2e/x")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1%2fadmin")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1\\admin")).toBeNull();
		expect(normalizeProxyPathPrefix("/v1 admin")).toBeNull();
	});

	test("normalizes methods to the explicit allowlist, unique and ordered", () => {
		expect(normalizeProxyMethods(["post", "GET", "POST", "CONNECT", "TRACE", "head"])).toEqual([
			"GET",
			"POST",
			"HEAD",
		]);
		expect(normalizeProxyMethods([])).toEqual([]);
	});

	test("blank-field errors are row-level; valid draft yields the exact proxy config", () => {
		const blank = validateProxyDraft({
			scheme: "bearer",
			header: "",
			username: "",
			rules: [emptyProxyRuleDraft()],
		});
		expect(blank.config).toBeUndefined();
		expect(blank.errors.rules[0]?.host).toBe("hostRequired");

		const valid = validateProxyDraft({
			scheme: "bearer",
			header: "",
			username: "",
			rules: [
				{ host: "API.GitHub.com", pathPrefix: "/v1/", methods: ["POST", "GET"] },
				{ host: "uploads.example.com", pathPrefix: "", methods: ["PUT"] },
			],
		});
		expect(valid.errors).toEqual({ rules: [{}, {}] });
		expect(valid.config).toEqual({
			scheme: "bearer",
			rules: [
				{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
				{ host: "uploads.example.com", methods: ["PUT"] },
			],
		});
	});

	test("header and basic schemes validate their own fields; extra fields are dropped", () => {
		const headerBlank = validateProxyDraft({
			scheme: "header",
			header: "   ",
			username: "leftover",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(headerBlank.errors.header).toBe("headerRequired");
		const headerBad = validateProxyDraft({
			scheme: "header",
			header: "Proxy-Authorization",
			username: "",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(headerBad.errors.header).toBe("headerInvalid");
		for (const bad of ["Bad Header", "x:y", "Host", "Transfer-Encoding"]) {
			const result = validateProxyDraft({
				scheme: "header",
				header: bad,
				username: "",
				rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
			});
			expect(result.errors.header).toBe("headerInvalid");
		}
		const headerOk = validateProxyDraft({
			scheme: "header",
			header: " X-API-Key ",
			username: "unused",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(headerOk.config).toEqual({
			scheme: "header",
			header: "X-API-Key",
			rules: [{ host: "api.github.com", methods: ["GET"] }],
		});

		const basicBlank = validateProxyDraft({
			scheme: "basic",
			header: "unused",
			username: "",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(basicBlank.errors.username).toBe("usernameRequired");
		const basicBad = validateProxyDraft({
			scheme: "basic",
			header: "",
			username: "a:b",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(basicBad.errors.username).toBe("usernameInvalid");
		const basicOk = validateProxyDraft({
			scheme: "basic",
			header: "",
			username: " alice ",
			rules: [{ host: "api.github.com", pathPrefix: "", methods: ["GET"] }],
		});
		expect(basicOk.config).toEqual({
			scheme: "basic",
			username: "alice",
			rules: [{ host: "api.github.com", methods: ["GET"] }],
		});
	});

	test("rule-level validation reports path, method, duplicate and 20-rule ceiling", () => {
		const badRows = validateProxyDraft({
			scheme: "bearer",
			header: "",
			username: "",
			rules: [
				{ host: "api.github.com", pathPrefix: "v1", methods: ["GET"] },
				{ host: "api.github.com", pathPrefix: "", methods: [] },
				{ host: "api.github.com", pathPrefix: "", methods: ["GET"] },
				{ host: "api.github.com", pathPrefix: "", methods: ["POST"] },
			],
		});
		expect(badRows.errors.rules[0]?.path).toBe("pathInvalid");
		expect(badRows.errors.rules[1]?.methods).toBe("methodsRequired");
		expect(badRows.errors.rules[2]?.host).toBeUndefined();
		expect(badRows.errors.rules[3]?.host).toBe("duplicate");

		const noRules = validateProxyDraft({ ...emptyProxyFieldDraft(), rules: [] });
		expect(noRules.errors.general).toBe("rulesRequired");

		const tooMany = validateProxyDraft({
			scheme: "bearer",
			header: "",
			username: "",
			rules: Array.from({ length: PROXY_MAX_RULES + 1 }, (_, index) => ({
				host: `api${index}.example.com`,
				pathPrefix: "",
				methods: ["GET"] as const,
			})).map(rule => ({ ...rule, methods: [...rule.methods] })),
		});
		expect(tooMany.errors.general).toBe("rulesTooMany");
	});

	test("rule summaries: host + path + methods, with +N for multiple rules", () => {
		expect(proxyRuleSummary({ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] })).toBe(
			"api.github.com /v1/* · GET,POST",
		);
		expect(proxyRuleSummary({ host: "api.github.com", pathPrefix: "/", methods: ["GET"] })).toBe(
			"api.github.com · GET",
		);
		expect(proxyRulesSummary([])).toBe("");
		expect(
			proxyRulesSummary([
				{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
				{ host: "uploads.example.com", methods: ["PUT"] },
				{ host: "files.example.com", methods: ["GET"] },
			]),
		).toBe("api.github.com /v1/* · GET,POST +2");
	});

	test("proxy field drafts prefill from a stored config and survive a missing config", () => {
		expect(proxyFieldDraftFromView(undefined)).toEqual(emptyProxyFieldDraft());
		expect(
			proxyFieldDraftFromView({
				scheme: "header",
				header: "X-API-Key",
				rules: [{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET"] }],
			}),
		).toEqual({
			scheme: "header",
			header: "X-API-Key",
			username: "",
			rules: [{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET"] }],
		});
	});
});

describe("W537 proxyUsesFromPayload (read-only audit rows)", () => {
	test("keeps only display columns and strips value/query/header/body extras", () => {
		const rows = proxyUsesFromPayload({
			uses: [
				{
					ts: 1_700_000_000_000,
					entryName: "GITHUB_TOKEN",
					host: "api.github.com",
					method: "get",
					outcome: "injected",
					botName: "Hagen",
					botId: "hagen",
					sessionId: "abcdef123456",
					actorKind: "bot",
					statusCode: 200,
					durationMs: 42,
					value: "ghp_SECRET",
					query: "?token=leak",
					headers: { authorization: "Bearer secret" },
					body: "private body",
					path: "/v1/secret?x=1",
				},
				{ ts: 1, entryName: "BAD", host: "api.example.com" },
				{ ts: 2, entryName: "X", host: "api.example.com", method: "CONNECT", outcome: "weird" },
				"nonsense",
			],
		});
		expect(rows).toHaveLength(2);
		expect(rows?.[0]).toEqual({
			ts: 1_700_000_000_000,
			entryName: "GITHUB_TOKEN",
			host: "api.github.com",
			method: "GET",
			outcome: "injected",
			actorKind: "bot",
			botId: "hagen",
			botName: "Hagen",
			sessionId: "abcdef123456",
			statusCode: 200,
			durationMs: 42,
		});
		const serialized = JSON.stringify(rows);
		expect(serialized).not.toContain("ghp_SECRET");
		expect(serialized).not.toContain("token=leak");
		expect(serialized).not.toContain("Bearer secret");
		expect(serialized).not.toContain("private body");
		expect(serialized).not.toContain("/v1/secret");
		expect(rows?.[1]).toMatchObject({ method: "OTHER", outcome: "other" });
	});

	test("returns null when the daemon has no proxyUses payload yet; caps at 100 rows", () => {
		expect(proxyUsesFromPayload(undefined)).toBeNull();
		expect(proxyUsesFromPayload({})).toBeNull();
		expect(proxyUsesFromPayload({ uses: [] })).toEqual([]);
		const many = Array.from({ length: 130 }, (_, index) => ({
			ts: index,
			entryName: "TOKEN",
			host: "api.example.com",
			method: "GET",
			outcome: "injected",
		}));
		expect(proxyUsesFromPayload({ uses: many })).toHaveLength(100);
	});
});

import { describe, expect, it } from "bun:test";
import { X509Certificate } from "node:crypto";
import { secretForms } from "../src/secrets/forms";
import {
	findProxyRuleIndex,
	formatProxyAuthHeader,
	isPublicUnicastAddress,
	normalizeProxyHost,
	normalizeProxyPathPrefix,
	normalizeSecretProxyConfig,
	proxyHeaderMatchesFake,
	proxyPathMatchesPrefix,
} from "../src/secrets/proxy/config";
import { createSecretStreamRedactor } from "../src/secrets/proxy/redactor";
import { createProxyCertificateAuthority, issueProxyLeafCertificate } from "../src/secrets/proxy/tls";

describe("proxy config validation", () => {
	it("normalizes host, path prefix, methods and rule shapes", () => {
		const config = normalizeSecretProxyConfig({
			scheme: "bearer",
			rules: [{ host: "API.Example.COM.", pathPrefix: "/v1/", methods: ["get", "POST", "GET"] }],
		});
		expect(config).toEqual({
			scheme: "bearer",
			rules: [{ host: "api.example.com", pathPrefix: "/v1", methods: ["GET", "POST"] }],
		});
		const header = normalizeSecretProxyConfig({
			scheme: "header",
			header: "X-Api-Key",
			rules: [{ host: "api.good.test", methods: ["DELETE"] }],
		});
		expect(header.rules[0]?.pathPrefix).toBe("/");
		const basic = normalizeSecretProxyConfig({
			scheme: "basic",
			username: "bot",
			rules: [{ host: "api.basic.test", methods: ["HEAD"] }],
		});
		expect(basic.username).toBe("bot");
	});

	it("rejects wildcard, IP, local, port, path, query and userinfo hosts", () => {
		for (const bad of [
			"",
			"*",
			"*.example.com",
			"127.0.0.1",
			"10.0.0.1",
			"::1",
			"[::1]",
			"localhost",
			"foo.local",
			"service.internal",
			"api.example.com:8443",
			"api.example.com/path",
			"https://api.example.com",
			"user@api.example.com",
			"bad host",
			"singlelabel",
			"bad_host.example.com",
			"a..example.com",
		]) {
			expect(() => normalizeProxyHost(bad)).toThrow();
		}
	});

	it("rejects unsafe path prefixes, methods, headers and rule counts", () => {
		expect(normalizeProxyPathPrefix(undefined)).toBe("/");
		expect(normalizeProxyPathPrefix("/v1//x/")).toBe("/v1//x");
		for (const bad of ["v1", "/v1?x=1", "/v1#frag", "/a/../b", "/%2e%2e/x", "/a%2fb", "/a\\b", "/a b"]) {
			expect(() => normalizeProxyPathPrefix(bad)).toThrow();
		}
		for (const method of ["CONNECT", "TRACE", "*", "", 123]) {
			expect(() =>
				normalizeSecretProxyConfig({ scheme: "bearer", rules: [{ host: "api.good.test", methods: [method] }] }),
			).toThrow();
		}
		expect(() =>
			normalizeSecretProxyConfig({ scheme: "bearer", rules: [{ host: "api.good.test", methods: ["GET"] }] }),
		).not.toThrow();
		expect(() => normalizeSecretProxyConfig({ scheme: "bearer", rules: [] })).toThrow();
		expect(() =>
			normalizeSecretProxyConfig({
				scheme: "bearer",
				rules: Array.from({ length: 21 }, (_, i) => ({ host: `api${i}.example.com`, methods: ["GET"] })),
			}),
		).toThrow();
		expect(() =>
			normalizeSecretProxyConfig({
				scheme: "bearer",
				rules: [
					{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] },
					{ host: "api.good.test", pathPrefix: "/v1/", methods: ["POST"] },
				],
			}),
		).toThrow();
		for (const header of ["Proxy-Authorization", "Proxy-Connection", "Host", "Content-Length", "bad header"]) {
			expect(() =>
				normalizeSecretProxyConfig({
					scheme: "header",
					header,
					rules: [{ host: "api.good.test", methods: ["GET"] }],
				}),
			).toThrow();
		}
		expect(() =>
			normalizeSecretProxyConfig({
				scheme: "basic",
				username: "",
				rules: [{ host: "api.good.test", methods: ["GET"] }],
			}),
		).toThrow();
		expect(() =>
			normalizeSecretProxyConfig({
				scheme: "bearer",
				rules: [{ host: "api.good.test", methods: ["GET"] }],
				extra: 1,
			}),
		).toThrow();
	});

	it("matches path prefixes on segment boundaries and methods exactly", () => {
		expect(proxyPathMatchesPrefix("/v1", "/v1")).toBe(true);
		expect(proxyPathMatchesPrefix("/v1/x", "/v1")).toBe(true);
		expect(proxyPathMatchesPrefix("/v10", "/v1")).toBe(false);
		expect(proxyPathMatchesPrefix("/v1x", "/v1")).toBe(false);
		expect(proxyPathMatchesPrefix("/anything", "/")).toBe(true);
		const config = {
			rules: [
				{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] },
				{ host: "api.good.test", pathPrefix: "/v2", methods: ["POST"] },
			],
		} as import("../src/secrets/proxy/types").SecretProxyConfig;
		expect(findProxyRuleIndex(config, "api.good.test", "/v1/a", "GET")).toBe(0);
		expect(findProxyRuleIndex(config, "api.good.test", "/v1/a", "POST")).toBe(-1);
		expect(findProxyRuleIndex(config, "api.good.test", "/v2", "POST")).toBe(1);
		expect(findProxyRuleIndex(config, "other.test", "/v1", "GET")).toBe(-1);
	});

	it("recognizes bearer/header/basic fake values only in their configured shape", () => {
		const bearer = { scheme: "bearer" as const };
		expect(proxyHeaderMatchesFake(bearer, "Bearer mspp_fake", "mspp_fake")).toBe(true);
		expect(proxyHeaderMatchesFake(bearer, "bearer mspp_fake", "mspp_fake")).toBe(true);
		expect(proxyHeaderMatchesFake(bearer, "Bearer  mspp_fake", "mspp_fake")).toBe(false);
		expect(proxyHeaderMatchesFake(bearer, "mspp_fake", "mspp_fake")).toBe(false);
		expect(proxyHeaderMatchesFake(bearer, "Bearer other", "mspp_fake")).toBe(false);
		const header = { scheme: "header" as const, header: "X-Api-Key" };
		expect(proxyHeaderMatchesFake(header, " mspp_fake ", "mspp_fake")).toBe(true);
		const basic = { scheme: "basic" as const, username: "bot" };
		const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
		expect(proxyHeaderMatchesFake(basic, `Basic ${b64("bot:mspp_fake")}`, "mspp_fake")).toBe(true);
		expect(proxyHeaderMatchesFake(basic, `Basic ${b64("other:mspp_fake")}`, "mspp_fake")).toBe(false);
		expect(proxyHeaderMatchesFake(basic, `Basic ${b64("bot:wrong")}`, "mspp_fake")).toBe(false);
		expect(proxyHeaderMatchesFake(basic, `Bearer ${b64("bot:mspp_fake")}`, "mspp_fake")).toBe(false);
		expect(formatProxyAuthHeader({ scheme: "bearer", rules: [] }, "real")).toBe("Bearer real");
		expect(formatProxyAuthHeader({ scheme: "header", header: "X-Key", rules: [] }, "real")).toBe("real");
		expect(formatProxyAuthHeader({ scheme: "basic", username: "bot", rules: [] }, "real")).toBe(
			`Basic ${b64("bot:real")}`,
		);
	});

	it("classifies public vs private/reserved unicast addresses", () => {
		expect(isPublicUnicastAddress("1.1.1.1", 4)).toBe(true);
		expect(isPublicUnicastAddress("2606:4700:4700::1111", 6)).toBe(true);
		for (const bad of [
			"127.0.0.1",
			"10.0.0.1",
			"192.168.1.1",
			"172.16.0.1",
			"169.254.169.254",
			"100.64.0.1",
			"0.0.0.0",
			"224.0.0.1",
			"192.0.2.1",
			"198.18.0.1",
			"::1",
			"::",
			"fe80::1",
			"fc00::1",
			"ff02::1",
			"::ffff:127.0.0.1",
			"64:ff9b::7f00:1",
			"2002:7f00:1::",
		]) {
			expect(isPublicUnicastAddress(bad)).toBe(false);
		}
	});
});

describe("proxy certificate generation", () => {
	it("creates a memory CA and one-host leaf verifiable by node X509", () => {
		const ca = createProxyCertificateAuthority();
		const caCert = new X509Certificate(ca.certPem);
		expect(caCert.ca).toBe(true);
		const leaf = issueProxyLeafCertificate(ca, "api.good.test");
		const leafCert = new X509Certificate(leaf.certPem);
		expect(leafCert.ca).toBe(false);
		expect(leafCert.checkHost("api.good.test")).toBe("api.good.test");
		expect(leafCert.checkHost("evil.test")).toBeUndefined();
		expect(leafCert.verify(caCert.publicKey)).toBe(true);
		expect(leafCert.checkIssued(caCert)).toBe(true);
		const other = issueProxyLeafCertificate(ca, "api.good.test");
		expect(other.keyPem).not.toBe(leaf.keyPem);
	});
});

describe("streaming proxy response redactor", () => {
	it("redacts every secret form at every byte split point and preserves UTF-8", () => {
		const value = "sk-proxy-secret-测试-123";
		const redactor = createSecretStreamRedactor([{ name: "TOKEN", value }]);
		for (const form of secretForms(value)) {
			const input = Buffer.from(`before ${form} after`, "utf8");
			for (let split = 0; split <= input.length; split++) {
				const r = createSecretStreamRedactor([{ name: "TOKEN", value }]);
				const out = Buffer.concat([
					r.push(input.subarray(0, split)),
					r.push(input.subarray(split)),
					r.end(),
				]).toString("utf8");
				expect(out).toBe("before [secret:TOKEN] after");
			}
			const all = Buffer.concat([redactor.push(Buffer.from(`x${form}y`, "utf8")), redactor.end()]);
			expect(all.toString("utf8")).toBe("x[secret:TOKEN]y");
		}
	});

	it("emits non-prefix chunks immediately (SSE zero extra buffering) and handles Unicode boundaries", () => {
		const r = createSecretStreamRedactor([{ name: "TOKEN", value: "secret-value" }]);
		const first = r.push(Buffer.from("data: hello\n\n", "utf8"));
		expect(first.toString("utf8")).toBe("data: hello\n\n");
		const emoji = Buffer.from("🙂", "utf8");
		// Secret forms are UTF-8 bytes; the emoji bytes are unrelated to the form
		// and must pass through intact (possibly split across two calls).
		const a = r.push(emoji.subarray(0, 2));
		const b = r.push(emoji.subarray(2));
		expect(Buffer.concat([a, b]).toString("utf8")).toBe("🙂");
		expect(r.end().length).toBe(0);
	});

	it("keeps partial prefixes across chunks and never nests an existing marker", () => {
		const r = createSecretStreamRedactor([
			{ name: "A", value: "abcdef" },
			{ name: "B", value: "abcd" },
		]);
		expect(r.push(Buffer.from("xxabc", "utf8")).toString()).toBe("xx");
		expect(r.push(Buffer.from("defyy", "utf8")).toString()).toBe("[secret:A]yy");
		expect(r.end().length).toBe(0);
		const marker = createSecretStreamRedactor([{ name: "A", value: "abcdef" }]);
		expect(marker.push("[secret:A]").toString()).toBe("[secret:A]");
	});
});

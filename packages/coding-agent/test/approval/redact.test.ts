/**
 * 送模型前的脱敏，以及"已注册密钥让整次裁决作废"的分界。
 *
 * 这两件事方向相反，所以必须分开测：
 * - 结构性脱敏**保留形状**，让判断仍然看得见"这里有凭据"。
 * - 已注册密钥命中时**整次作废**，因为替换掉之后要批的东西就不见了。
 */
import { describe, expect, test } from "bun:test";
import { containsRegisteredSecret, redactSensitive, redactValue } from "../../src/approval/redact";
import { clearExactSecretsForTests, registerExactSecret } from "../../src/secrets/exact-guard";

describe("structural redaction", () => {
	test("redacts a bearer token but keeps the scheme word", () => {
		const out = redactSensitive("Authorization: Bearer abcdef123456") as string;
		expect(out).toContain("Bearer");
		expect(out).toContain("[redacted-credential-value]");
		expect(out).not.toContain("abcdef123456");
	});

	test("redacts key=value credential lines", () => {
		expect(redactSensitive("password=hunter2") as string).not.toContain("hunter2");
		expect(redactSensitive("export API_KEY=sk-abcdefghijkl") as string).not.toContain("sk-abcdefghijkl");
	});

	test("redacts a password inside a URL", () => {
		const out = redactSensitive("https://user:s3cret@example.com/x") as string;
		expect(out).toContain("user:");
		expect(out).not.toContain("s3cret");
	});

	test("redacts a whole PEM private key block", () => {
		const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----";
		expect(redactSensitive(pem) as string).toContain("[redacted-private-key]");
	});

	test("redacts well-known token prefixes", () => {
		expect(redactSensitive("ghp_abcdefghijklmnop") as string).toContain("[redacted-credential-value]");
		expect(redactSensitive("AKIAABCDEFGHIJKLMNOP") as string).toContain("[redacted-credential-value]");
	});

	test("leaves ordinary text alone", () => {
		const text = "run the test suite and commit";
		expect(redactSensitive(text)).toBe(text);
	});

	test("redactValue walks nested JSON strings but not keys", () => {
		const value = { password: "hunter2", nested: { note: "token=abc123456" } };
		const out = redactValue(value) as Record<string, unknown>;
		// The key name survives (it is a field label); its value is gone.
		expect(Object.keys(out)).toEqual(["password", "nested"]);
		expect(out.password).toBe("[redacted-credential-value]");
		expect(JSON.stringify(out)).not.toContain("abc123456");
	});
});

describe("registered secret scan", () => {
	test("detects a value that was registered as a secret", () => {
		clearExactSecretsForTests();
		registerExactSecret("hunter2-very-specific");
		expect(containsRegisteredSecret("the value is hunter2-very-specific here")).toBe(true);
		expect(containsRegisteredSecret("nothing to see")).toBe(false);
		clearExactSecretsForTests();
	});

	test("the scan runs on raw text, so structural redaction cannot hide a hit", () => {
		clearExactSecretsForTests();
		registerExactSecret("plainvalue");
		const raw = 'password="plainvalue"';
		// Structural redaction would erase it — which is exactly why the scan runs first.
		expect(redactSensitive(raw) as string).not.toContain("plainvalue");
		expect(containsRegisteredSecret(raw)).toBe(true);
		clearExactSecretsForTests();
	});
});

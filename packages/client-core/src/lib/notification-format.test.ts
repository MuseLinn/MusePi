import { describe, expect, test } from "bun:test";
import { parseTimestamp, safeInternalUrl, stripMarkdown } from "./notification-format";
import { originFromKey } from "./notification-origin";

describe("parseTimestamp", () => {
	// A producer's epoch can arrive in any unit; the year is the tell.
	test("reads every epoch unit a producer might send", () => {
		const expected = Date.UTC(2026, 10, 30, 12, 0, 0);
		const ms = expected;
		expect(parseTimestamp(ms)?.getTime()).toBe(expected);
		expect(parseTimestamp(Math.floor(ms / 1000))?.getTime()).toBe(expected);
		expect(parseTimestamp(Math.floor(ms / 1000) * 1e6)?.getTime()).toBe(expected);
		expect(parseTimestamp(ms * 1e6)?.getTime()).toBe(expected);
	});

	test("reads a numeric epoch sent as a string", () => {
		// `new Date("1730000000000")` is Invalid Date in V8, which is how a
		// millisecond value used to render as the year 58527.
		const ms = Date.UTC(2026, 10, 30);
		expect(parseTimestamp(String(ms))?.getTime()).toBe(ms);
		expect(parseTimestamp(` ${ms} `)?.getTime()).toBe(ms);
	});

	test("reads an ISO string", () => {
		expect(parseTimestamp("2026-11-30T12:00:00.000Z")?.toISOString()).toBe("2026-11-30T12:00:00.000Z");
	});

	test("refuses what cannot be trusted rather than showing 1970", () => {
		for (const bad of [undefined, null, "", "   ", "not a date", Number.NaN, 0, -1, 1e9, {} as unknown]) {
			expect(parseTimestamp(bad)).toBeNull();
		}
	});
});

describe("stripMarkdown", () => {
	test("unwraps emphasis and code spans", () => {
		expect(stripMarkdown("**bold** and *italic* and `code`")).toBe("bold and italic and code");
		expect(stripMarkdown("~~gone~~")).toBe("gone");
	});

	test("keeps a link's label and an image's alt text", () => {
		expect(stripMarkdown("see [the docs](https://example.com/x)")).toBe("see the docs");
		expect(stripMarkdown("![a screenshot](/img.png)")).toBe("a screenshot");
	});

	test("keeps fenced code literal", () => {
		const result = stripMarkdown("before\n```ts\nconst a = **b**\n```\nafter");
		expect(result).toContain("const a = **b**");
		expect(result).not.toContain("```");
	});

	test("joins paragraphs with a visible separator", () => {
		expect(stripMarkdown("one\n\ntwo")).toBe("one · two");
	});

	test("strips a list marker but not code that looks like one", () => {
		expect(stripMarkdown("- first\n- second")).toBe("first second");
		expect(stripMarkdown("run `a - b`")).toBe("run a - b");
	});

	test("an unclosed inline span cannot swallow the rest of the body", () => {
		// One stray backtick must not pair with a later one paragraphs away.
		const result = stripMarkdown("a `b\n\nc ` marked**bold** d");
		expect(result).toContain("bold");
		expect(result).not.toContain("**");
	});

	test("non-string bodies are empty, not a throw", () => {
		// Persisted rows are untrusted: a legacy truthy non-string must not crash
		// the three consumers (banner, feed, minimap).
		expect(stripMarkdown(42 as unknown)).toBe("");
		expect(stripMarkdown(null)).toBe("");
	});
});

describe("safeInternalUrl", () => {
	test("accepts an in-app route", () => {
		expect(safeInternalUrl("/notifications")).toBe("/notifications");
		expect(safeInternalUrl("/settings?tab=voice")).toBe("/settings?tab=voice");
	});

	test("refuses another origin however it is spelled", () => {
		for (const bad of [
			"https://evil.example/x",
			"//evil.example/x",
			"/\\evil.example",
			"javascript:alert(1)",
			"/path\nHost: x",
			"/path\rX",
			"",
			undefined,
		]) {
			expect(safeInternalUrl(bad)).toBeNull();
		}
	});
});

describe("origin axis", () => {
	test("the dedupe prefix names the origin every producer already writes", () => {
		expect(originFromKey("session:retry")).toBe("session");
		expect(originFromKey("connector:github:outcome")).toBe("connector");
		expect(originFromKey("craon:x")).toBe("session"); // unknown → the fallback
	});

	test("a feature prefix is mapped to the origin it belongs to", () => {
		// These name a feature, not a category, so they must not become origins.
		expect(originFromKey("notice:reload-failed")).toBe("app");
		expect(originFromKey("capability-center:install")).toBe("app");
		// The companion's upload failure keys on `pet:`, but the companion is not
		// a notification source: it has its own bubble window for its activity.
		expect(originFromKey("pet:file-upload")).toBe("app");
		expect(originFromKey("dictation:off")).toBe("voice");
		expect(originFromKey("mcp:server")).toBe("connector");
	});

	test("a key with no prefix falls back to the caller's default", () => {
		expect(originFromKey(undefined)).toBe("session");
		expect(originFromKey("message:hello")).toBe("session");
		expect(originFromKey(undefined, "app")).toBe("app");
	});
});

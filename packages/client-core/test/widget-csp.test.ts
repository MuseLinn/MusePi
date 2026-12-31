/**
 * The widget face runs in a `srcdoc` iframe, which inherits the host page's
 * CSP. That policy allows `'unsafe-inline'` but not `'unsafe-eval'`, so an
 * `eval()` in the injected bootstrap is silently blocked by the renderer —
 * the annotation entry then reported a null result and the button looked
 * dead. Source-grep guard: the bootstrap must reach the overlay through an
 * inline `<script>`, never through eval.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";

const source = fs.readFileSync(new URL("../src/widgets/html.tsx", import.meta.url), "utf8");

import { injectHtmlFaceHead, readWidgetFaceMessage, serializeInlineJson } from "../src/widgets/html";

describe("widget sandbox bootstrap", () => {
	it("never evaluates code (the inherited CSP has no unsafe-eval)", () => {
		expect(source).not.toMatch(/\beval\s*\(/);
	});

	it("injects the annotation overlay as an inline script, which the CSP allows", () => {
		expect(source).toContain('createElement("script")');
		expect(source).toContain("__musepiAnnotationResult");
	});

	it("keeps <!doctype html> at byte 0 when injecting host head/boot scripts", () => {
		const raw = "<!doctype html><html><head><title>x</title></head><body>ok</body></html>";
		const out = injectHtmlFaceHead(raw, "<style>body{}</style><script>1</script>");
		expect(out.startsWith("<!doctype html>")).toBe(true);
		expect(out.indexOf("<style>body{}</style>")).toBeGreaterThan(out.indexOf("<head>"));
	});

	it("accepts musepi-widget-state patches only from the expected frame window", () => {
		const win = {} as MessageEventSource;
		const other = {} as MessageEventSource;
		expect(readWidgetFaceMessage(other, win, { type: "musepi-widget-state", data: { cnt: 3 } })).toBeNull();
		expect(readWidgetFaceMessage(win, win, { type: "musepi-widget-state", data: { cnt: 3 } })).toEqual({
			kind: "state",
			data: { cnt: 3 },
		});
	});

	it("escapes <, U+2028, and U+2029 in serializeInlineJson so inline scripts stay sealed", () => {
		const input = { note: "</script><script>alert(1)</script>", sep: "a\u2028b\u2029c" };
		const serialized = serializeInlineJson(input);
		expect(serialized).not.toContain("<");
		expect(serialized).not.toContain("</script>");
		expect(serialized).not.toContain("\u2028");
		expect(serialized).not.toContain("\u2029");
		expect(serialized).toContain("\\u003c/script>");
		expect(serialized).toContain("\\u2028");
		expect(serialized).toContain("\\u2029");
		expect(JSON.parse(serialized)).toEqual(input);
	});
});

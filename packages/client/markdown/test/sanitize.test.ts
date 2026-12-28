import { afterEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import {
	MARKDOWN_HTML_SANITIZE_CONFIG,
	MERMAID_SVG_SANITIZE_CONFIG,
	sanitizeMarkdownHtml,
	sanitizeMermaidSvg,
} from "../src/sanitize";

const originalWindow = globalThis.window;

afterEach(() => {
	(globalThis as { window?: unknown }).window = originalWindow;
});

function installDomWindow(): void {
	const win = new Window();
	(globalThis as { window?: unknown }).window = win;
}

describe("DOMPurify markdown & mermaid sanitization", () => {
	it("exposes hardened DOMPurify profiles aligned with SVG foreignObject + MathML rendering", () => {
		expect(MARKDOWN_HTML_SANITIZE_CONFIG.USE_PROFILES).toEqual({ html: true, mathMl: true, svg: true });
		expect(MARKDOWN_HTML_SANITIZE_CONFIG.FORBID_TAGS).toContain("script");
		expect(MARKDOWN_HTML_SANITIZE_CONFIG.FORBID_TAGS).toContain("style");
		expect(MERMAID_SVG_SANITIZE_CONFIG.USE_PROFILES).toEqual({
			html: true,
			svg: true,
			svgFilters: true,
			mathMl: true,
		});
		expect(MERMAID_SVG_SANITIZE_CONFIG.ADD_TAGS).toContain("foreignobject");
		expect(MERMAID_SVG_SANITIZE_CONFIG.HTML_INTEGRATION_POINTS).toEqual({ foreignobject: true });
	});

	it("strips script tags, event handlers, forms, and javascript: links while keeping safe markdown HTML", () => {
		installDomWindow();
		const dirty = [
			`<p>Hello <strong>world</strong> <code>x + 1</code></p>`,
			`<a href="https://example.com" data-ref="1">ok</a>`,
			`<a href="javascript:alert(1)">bad</a>`,
			`<img src="x" onerror="alert(1)">`,
			`<script>alert("xss")</script>`,
			`<iframe src="https://evil.invalid"></iframe>`,
			`<form><input type="text"></form>`,
		].join("");

		const clean = sanitizeMarkdownHtml(dirty);
		expect(clean).toContain("<strong>world</strong>");
		expect(clean).toContain("<code>x + 1</code>");
		expect(clean).toContain('href="https://example.com"');
		expect(clean).toContain('data-ref="1"');
		expect(clean).not.toContain("<script");
		expect(clean).not.toContain("onerror");
		expect(clean).not.toContain("javascript:");
		expect(clean).not.toContain("<iframe");
		expect(clean).not.toContain("<form");
		expect(clean).not.toContain("<input");
	});

	it("preserves Mermaid SVG + foreignObject HTML labels and diagram styles while stripping SVG XSS vectors", () => {
		installDomWindow();
		const dirtySvg = [
			`<svg viewBox="0 0 100 100" onload="alert(1)">`,
			`<style>.node rect { fill: #fff; }</style>`,
			`<g><foreignObject width="80" height="30"><div xmlns="http://www.w3.org/1999/xhtml"><span>Node A</span><img src="x" onerror="alert(2)"></div></foreignObject></g>`,
			`<script>alert(3)</script>`,
			`</svg>`,
		].join("");

		const clean = sanitizeMermaidSvg(dirtySvg);
		expect(clean).toContain("<svg");
		expect(clean).toContain("<style>.node rect { fill: #fff; }</style>");
		expect(clean).toContain("Node A");
		expect(clean).not.toContain("onload");
		expect(clean).not.toContain("onerror");
		expect(clean).not.toContain("<script");
	});

	it("strips common XSS vectors in headless fallback mode when window is absent", () => {
		(globalThis as { window?: unknown }).window = undefined;
		const dirty = `<span onclick="alert(1)">hi</span><script>evil()</script><a href="javascript:alert(1)">x</a>`;
		const clean = sanitizeMarkdownHtml(dirty);
		expect(clean).toContain("hi");
		expect(clean).not.toContain("<script");
		expect(clean).not.toContain("onclick");
		expect(clean).not.toContain("javascript:");
	});
});

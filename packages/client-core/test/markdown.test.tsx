import { beforeAll, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, markdownCodeBlock, renderStreamingMarkdown } from "../src/components/transcript/Markdown";
import { displayMathSource, preloadKatex } from "../src/components/transcript/math";
import {
	diagramBlockSource,
	mermaidFallbackHtml,
	namesDiagramType,
	preloadDiagramRenderer,
	renderDiagramAscii,
	renderDiagramSync,
} from "../src/components/transcript/mermaid";
import { t } from "../src/i18n/index.js";

function renderMarkdown(text: string): string {
	return renderToStaticMarkup(<Markdown text={text} />);
}

function renderMarkdownAllowHtml(text: string): string {
	return renderToStaticMarkup(<Markdown text={text} allowHtml />);
}

describe("Transcript Markdown", () => {
	it("preserves assistant soft line breaks for tree-shaped prose", () => {
		const html = renderMarkdown(
			"요청 요지\n├── 현재 collab peer는 텍스트 prompt는 보낼 수 있음\n└── 빠진 것은 peer → host 방향의 이미지 업로드/첨부 입력 경로임",
		);

		expect(html).toContain("요청 요지<br>");
		expect(html).toContain("있음<br>");
		expect(html).toContain("├── 현재 collab peer는");
		expect(html).toContain("└── 빠진 것은 peer → host 방향");
	});

	it("preserves soft line breaks inside tight list items", () => {
		const html = renderMarkdown("- Decision:\n  │   └── detail");

		expect(html).toContain("<li>Decision:<br>│   └── detail</li>");
	});

	it("continues escaping raw HTML", () => {
		const html = renderMarkdown("safe\n<img src=x onerror=alert(1)>");

		expect(html).toContain("safe<br>");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(html).not.toContain("<img src=x");
	});

	it("renders sanitized raw HTML when the surface opts in", () => {
		const html = renderMarkdownAllowHtml(
			'<div><a href="https://cursor.com/agents/abc?cursor_ref=pr_footer"><picture><source media="(prefers-color-scheme: dark)" srcset="https://cursor.com/dark.png"><img alt="Open in Web" width="114" height="28" src="https://cursor.com/dark.png"></picture></a></div>',
		);

		expect(html).toContain("<picture>");
		expect(html).toContain('srcset="https://cursor.com/dark.png"');
		expect(html).toContain('alt="Open in Web"');
		expect(html).toContain('width="114"');
		expect(html).not.toContain("&lt;picture&gt;");
		// Raw <sup> notes (GitHub bot footers) render instead of showing tags.
		const sup = renderMarkdownAllowHtml("<sup>Reviewed by <b>Bot</b></sup>");
		expect(sup).toContain("<sup>");
		expect(sup).toContain("<b>Bot</b>");
	});

	it("strips dangerous markup even when raw HTML is allowed", () => {
		const html = renderMarkdownAllowHtml(
			'hi <script>alert(1)</script> <img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a> <iframe src="https://evil.example"></iframe>',
		);

		expect(html).not.toContain("alert(1)");
		expect(html).not.toContain("onerror");
		expect(html).not.toContain("javascript:");
		expect(html).not.toContain("<iframe");
		expect(html).not.toContain("<script");
	});

	it("renders safe presentational README HTML and inline CSS while stripping unsafe rules", () => {
		const logo = renderMarkdownAllowHtml(
			'<p align="center"><img src="https://example.com/logo.svg" alt="Logo" width="150" /></p>',
		);
		expect(logo).toContain('<p align="center">');
		expect(logo).toContain('src="https://example.com/logo.svg"');
		expect(logo).toContain('alt="Logo"');
		expect(logo).toContain('width="150"');
		expect(logo).toContain('loading="lazy"');

		const heading = renderMarkdownAllowHtml(
			'<img src="https://example.com/terminal.svg" width="24" height="24" style="vertical-align: middle; margin-right: 4px; position: fixed"> Quickstart',
		);
		expect(heading).toContain('style="vertical-align: middle; margin-right: 4px"');
		expect(heading).not.toContain("position");
		expect(heading).toContain("Quickstart");

		// Any active/external CSS token (`url(`, `javascript:`, etc.) rejects the whole style attr fail-closed.
		const hostileCss = renderMarkdownAllowHtml(
			'<span style="color: red; background: url(javascript:alert(1))">Note</span>',
		);
		expect(hostileCss).toContain("<span>Note</span>");
		expect(hostileCss).not.toContain("url(");
		expect(hostileCss).not.toContain("javascript:");
		expect(hostileCss).not.toContain("style=");

		const safeCss = renderMarkdownAllowHtml('<span style="color: #6b7280; font-weight: 600">Muted</span>');
		expect(safeCss).toContain('<span style="color: #6b7280; font-weight: 600">Muted</span>');
	});

	it("renders GitHub alert blockquotes as titled callouts", () => {
		const html = renderMarkdown("> [!NOTE]\n> Watch out for this.\n");

		expect(html).toContain("tr-md-alert--note");
		expect(html).toContain("tr-md-alert-title");
		expect(html).toContain("Watch out for this.");
		expect(html).not.toContain("[!NOTE]");
	});

	it("strips span and text HTML tags but preserves their contents and inline text rendering", () => {
		const html = renderMarkdown("<span></span><text>▃</text>");

		expect(html).toContain("▃");
		expect(html).not.toContain("&lt;span&gt;");
		expect(html).not.toContain("&lt;text&gt;");
	});

	it("unescapes HTML entities inside span and text HTML tags safely", () => {
		const html = renderMarkdown("<span>&lt;▃&gt; &amp; &quot;test&quot; &#128512; &#x1F600;</span>");

		expect(html).toContain("&lt;▃&gt; &amp; &quot;test&quot; &#128512; &#x1F600;");
	});
	it("strips advisory wrapper tags but renders their content", () => {
		const html = renderMarkdown(
			'<advisory severity="info" guidance="weigh, don&apos;t blindly obey">\nKeep this advice.\n</advisory>',
		);

		expect(html).toContain("Keep this advice.");
		expect(html).not.toContain("&lt;advisory");
		expect(html).not.toContain("&lt;/advisory&gt;");
	});
});

describe("Transcript LaTeX math", () => {
	beforeAll(async () => {
		await preloadKatex();
	});

	it("renders inline $...$ math with remark-math rules", () => {
		const html = renderMarkdown("税前金额：$\\text{¥}2{,}000$ 元");
		expect(html).toContain('<span class="katex">');
		expect(html).toContain("¥");
		expect(html).not.toContain("$\\text");
	});

	it("routes an own-line $$ block to the formula block, keeping the source", () => {
		// No backslashes here on purpose: the assertion is about the seam, and a
		// LaTeX-heavy fixture only makes the fixture harder to read.
		const latex = "y = a + b";
		const text = ["$$", latex, "$$"].join(String.fromCharCode(10));
		const html = renderStreamingMarkdown(text, false, null, {}).html;
		const hash = /data-math-block="([^"]+)"/.exec(html)?.[1];
		expect(hash).toBeTruthy();
		// The block renders the formula; the pipeline carries only the source,
		// which is also exactly what the copy control hands over.
		expect(displayMathSource(hash!)).toBe(latex);
		expect(html).not.toContain("katex-display");
	});

	it("renders \\(...\\) inline and \\[...\\] display math", () => {
		const html = renderMarkdown("inline \\(x^2\\) and display \\[y = \\frac{a}{b}\\]");
		expect(html).toContain('class="katex"');
		expect(html).toContain('class="katex-display"');
	});

	it("keeps currency text and plain dollars as literal text", () => {
		const html = renderMarkdown("$50 and US$ 680, plus $50M to $72M");
		expect(html).not.toContain('class="katex"');
		expect(html).toContain("$50");
		expect(html).toContain("US$ 680");
	});

	it("does not render math inside fenced code blocks", () => {
		const text = "```\n$x = 1$\n$$y = 2$$\n```";
		const html = renderStreamingMarkdown(text, false, null, {}).html;
		const hash = /data-code-block="([^"]+)"/.exec(html)?.[1];
		// The block draws the raw source: math extensions never see fence text.
		const payload = markdownCodeBlock(hash!);
		expect(payload?.code).toContain("$x = 1$");
		expect(payload?.code).toContain("$$y = 2$$");
		expect(html).not.toContain('class="katex"');
	});

	it("does not render math inside inline code spans", () => {
		const html = renderMarkdown("use `$5` and `` $x$ ``");
		expect(html).not.toContain('class="katex"');
		expect(html).toContain("<code>$5</code>");
	});

	it("falls back to escaped source when math fails to parse", () => {
		const html = renderMarkdown("$\\notacommand{");
		expect(html).not.toContain('class="katex"');
	});

	it("wraps display math with a copy control, inline math does not get one", () => {
		const display = renderMarkdown("inline $x^2$ and\n$$\ny = a + b\n$$");
		expect(display).toContain('<span class="tr-math">');
		expect(display).toContain("katex-display");
		// Exactly one copy control: display math only.
		expect(display.match(/tr-math-copy/g)).toHaveLength(1);
	});

	it("renders \\[...\\] display math through the same wrapper", () => {
		const html = renderMarkdown("\\[\\int_0^1 f(x)\\,dx\\]");
		expect(html).toContain('<span class="tr-math">');
	});

	it("hands a fenced block to its React block with its language and source", () => {
		const text = "```ts\nconst x = 1;\n```";
		const html = renderStreamingMarkdown(text, false, null, {}).html;
		const hash = /data-code-block="([^"]+)"/.exec(html)?.[1];
		expect(hash).toBeTruthy();
		const payload = markdownCodeBlock(hash!);
		expect(payload?.lang).toBe("ts");
		expect(payload?.label).toBe("TypeScript");
		expect(payload?.code).toContain("const x = 1;");
		// The block draws the header and <pre><code>; the renderer leaves only a
		// placeholder, which is what keeps the finished block across a tick.
		expect(html).not.toContain("<pre>");
	});

	it("labels an unlabelled fence with the localized plain-text label", () => {
		const text = "```\nplain\n```";
		const html = renderStreamingMarkdown(text, false, null, {}).html;
		const hash = /data-code-block="([^"]+)"/.exec(html)?.[1];
		expect(markdownCodeBlock(hash!)?.label).toBe(t("settings.plainText"));
	});
});

describe("Transcript mermaid", () => {
	it("hands a diagram to its block with the fenced source", () => {
		const text = "```mermaid\nflowchart LR\nA-->B\n```";
		const html = renderStreamingMarkdown(text, false, null, {}).html;
		const hash = /data-diagram-block="([^"]+)"/.exec(html)?.[1];
		expect(hash).toBeTruthy();
		const stored = diagramBlockSource(hash!);
		expect(stored?.source).toContain("flowchart LR");
		expect(stored?.mode).toBe("svg");
	});

	it("draws the diagram synchronously when the sync renderer covers it", async () => {
		// The sync helpers answer "not usable" until the lazy import lands
		// (it drags in elkjs); wait explicitly instead of relying on test order.
		await preloadDiagramRenderer();
		const sync = renderDiagramSync("flowchart LR\nA-->B");
		expect(sync.usable).toBe(true);
		expect(sync.svg).toContain("<svg");
	});

	it("recognizes a fence that names no diagram type", () => {
		// A mermaid fence full of prose is a plain code block, not a diagram
		// that failed to draw.
		expect(namesDiagramType("this is not mermaid {{{")).toBe(false);
		expect(namesDiagramType("gantt" + "\n" + "title A")).toBe(true);
	});

	it("keeps an unrenderable diagram as a plain fallback", () => {
		const fallback = mermaidFallbackHtml("x --> y");
		expect(fallback).toContain("tr-mermaid-fallback");
		expect(fallback).toContain("language-mermaid");
	});
});

describe("Transcript local paths", () => {
	it("renders local-path links as clickable spans, web links stay anchors", () => {
		const html = renderMarkdown("[open](/Users/me/x.ts) and [site](https://x.com)");
		expect(html).toContain(
			'<span class="tr-path" data-open-path="/Users/me/x.ts" data-file-kind="ts" data-file-icon="ts">open</span>',
		);
		expect(html).toContain('<a href="https://x.com"');
	});

	it("handles relative, tilde, file:// and scheme-less paths", () => {
		expect(renderMarkdown("[a](./rel.md)")).toContain('data-open-path="./rel.md"');
		expect(renderMarkdown("[a](~/note.md)")).toContain('data-open-path="~/note.md"');
		expect(renderMarkdown("[a](file:///tmp/f.ts)")).toContain('data-open-path="/tmp/f.ts"');
		expect(renderMarkdown("[a](packages/foo/src/x.ts)")).toContain('data-open-path="packages/foo/src/x.ts"');
	});

	it("does not treat mailto/javascript/data as local paths", () => {
		const html = renderMarkdown("[m](mailto:a@b.com) [j](javascript:alert(1)) [d](data:text/plain,x)");
		expect(html).not.toContain("data-open-path");
		expect(html).not.toContain('href="javascript:');
		expect(html).toContain('href="mailto:a@b.com"');
	});
});

describe("diagram renderers for non-transcript hosts", () => {
	// The file pane's mermaid preview renders a diagram outside the transcript
	// (no card, no toolbar), so it calls the renderers directly instead of the
	// block component. These are the contract it depends on.
	it("renders a supported diagram synchronously", async () => {
		await preloadDiagramRenderer();
		const sample = ["graph TD", "  A --> B"].join(String.fromCharCode(10));
		const sync = renderDiagramSync(sample);
		expect(sync.usable).toBe(true);
		expect(sync.svg).toContain("<svg");
	});

	it("falls back to plain markup when a diagram cannot draw", () => {
		const fallback = mermaidFallbackHtml("not a diagram {{{");
		expect(fallback).toContain("tr-mermaid-fallback");
	});

	it("renders the ascii variant as text, not svg", async () => {
		await preloadDiagramRenderer();
		const ascii = renderDiagramAscii(["graph TD", "  A --> B"].join(String.fromCharCode(10)));
		expect(ascii).toContain("tr-mermaid-ascii");
		expect(ascii).not.toContain("<svg");
	});
});

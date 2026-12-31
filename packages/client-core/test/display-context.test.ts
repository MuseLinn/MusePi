import { describe, expect, it } from "bun:test";
import type { AnnotationPayload } from "../src/annotation/contract";
import { formatAnnotationPrompt } from "../src/annotation/prompt";
import {
	browserAnnotationTargetCount,
	composeDisplayContextPrompt,
	createBrowserAnnotationContext,
	createChatQuoteContext,
	createFileQuoteContext,
	isDisplayContext,
	messageDisplayContext,
	officeQuoteLocation,
	textWithoutDisplayContext,
	withDisplayContextComment,
} from "../src/messages/display-context";

const payload: AnnotationPayload = {
	id: "annotation-1",
	pageUrl: "https://example.com/docs",
	pageTitle: "Docs",
	viewport: { width: 1200, height: 800 },
	devicePixelRatio: 1,
	comment: "old comment",
	elements: [
		{
			id: "element-1",
			element: {
				tag: "button",
				text: "Save",
				selector: "#save",
				path: "main > button#save",
				bounds: { x: 1, y: 2, width: 30, height: 40 },
				center: { x: 16, y: 22 },
				attributes: {},
				computedStyle: {},
				ancestry: [],
			},
		},
	],
	regions: [{ id: "region-1", rect: { x: 3, y: 4, width: 50, height: 60 } }],
	strokes: [],
};

describe("DisplayContext contract", () => {
	it("round-trips both variants through JSON without accepting malformed values", () => {
		const contexts = [
			createBrowserAnnotationContext({ payload, prompt: "annotation prompt" }),
			createChatQuoteContext({ messageId: "assistant-1", quote: "quoted answer", comment: "why?" }),
		];
		for (const context of contexts) expect(isDisplayContext(JSON.parse(JSON.stringify(context)))).toBe(true);
		expect(isDisplayContext({ kind: "chat-quote", quote: 42 })).toBe(false);
		expect(isDisplayContext({ kind: "ordinary-blockquote", quote: "not a context" })).toBe(false);
	});

	it("keeps the legacy annotation prompt byte-for-byte and counts its targets", () => {
		const prompt = formatAnnotationPrompt({ payload, screenshotAttached: true, intro: "Browser annotation" });
		const context = createBrowserAnnotationContext({ payload, prompt });
		expect(context.prompt).toBe(prompt);
		expect(context.pageUrl).toBe("https://example.com/docs");
		expect(context.comment).toBe("old comment");
		expect(browserAnnotationTargetCount(context)).toBe(2);
	});

	it("generates quote and annotation model text from the same contexts used for display", () => {
		const quote = createChatQuoteContext({ quote: "first\nsecond", comment: "why" });
		const annotation = createBrowserAnnotationContext({ payload, prompt: "Intro:\nPage: Docs" });
		expect(composeDisplayContextPrompt([quote], "fix it")).toBe("> first\n> second\n\nwhy\n\nfix it");
		expect(composeDisplayContextPrompt([annotation], "fix it")).toBe("fix it\n\nIntro:\nPage: Docs");
	});

	it("derives file selection and whole-file model text from the same context shown in the UI", () => {
		const selection = createFileQuoteContext({
			path: "src/example.ts",
			quote: "const answer = 42;",
			language: "ts",
			startLine: 2,
			endLine: 2,
			comment: "rename this",
		});
		const prompt = composeDisplayContextPrompt([selection], "fix it");
		expect(prompt).toBe(
			"Comment on this fragment of `src/example.ts` lines 2-2:\n> const answer = 42;\n\nrename this\n\nfix it",
		);
		expect(textWithoutDisplayContext(prompt, selection)).toBe("fix it");
		expect(
			composeDisplayContextPrompt([createFileQuoteContext({ path: "docs/guide.md", quote: "" })], "review"),
		).toBe("Workspace file reference: `docs/guide.md`\n\nreview");
	});

	it("keeps PDF page and glyph anchors in the model prompt and persisted context", () => {
		const context = createFileQuoteContext({
			path: "docs/spec.pdf",
			quote: "安全边界",
			pdf: {
				startPage: 3,
				endPage: 4,
				startIndex: 12,
				endIndex: 7,
				selections: [],
			},
		});
		expect(isDisplayContext(JSON.parse(JSON.stringify(context)))).toBe(true);
		expect(composeDisplayContextPrompt([context], "explain")).toBe(
			"Comment on this fragment of `docs/spec.pdf` PDF pages 3-4:\n> 安全边界\n\nexplain",
		);
		expect(isDisplayContext({ ...context, pdf: { ...context.pdf, startPage: 0 } })).toBe(false);
	});

	it("keeps Office source coordinates in the prompt and compact quote label", () => {
		const word = createFileQuoteContext({
			path: "docs/report.docx",
			quote: "Result",
			office: { kind: "word", paragraphId: 2 },
		});
		const sheet = createFileQuoteContext({
			path: "docs/data.xlsx",
			quote: "42",
			office: { kind: "workbook", sheet: "Data", startCell: "B2", endCell: "B3" },
		});
		expect(isDisplayContext(JSON.parse(JSON.stringify(word)))).toBe(true);
		expect(composeDisplayContextPrompt([word], "explain")).toContain("Word paragraph 3");
		expect(composeDisplayContextPrompt([sheet], "explain")).toContain("sheet Data, cells B2:B3");
		expect(officeQuoteLocation(word.office!)).toBe("P3");
		expect(officeQuoteLocation(sheet.office!)).toBe("Data · B2:B3");
	});

	it("updates browser comments in both the context and its model prompt", () => {
		const context = createBrowserAnnotationContext({
			payload,
			prompt: "Intro:\nPage: Docs\nComment: old comment\n\nElement 1: button",
		});
		const updated = withDisplayContextComment(context, "new comment");
		expect(updated.comment).toBe("new comment");
		expect(updated.prompt).toBe("Intro:\nPage: Docs\nComment: new comment\n\nElement 1: button");
	});

	it("carries comments added to an existing quote into the send prompt", () => {
		const chat = withDisplayContextComment(createChatQuoteContext({ quote: "answer" }), "why?");
		const file = withDisplayContextComment(
			createFileQuoteContext({ path: "src/example.ts", quote: "const answer = 42;" }),
			"rename this",
		);
		expect(composeDisplayContextPrompt([chat, file], "fix it")).toBe(
			"> answer\n\nwhy?\n\nComment on this fragment of `src/example.ts`:\n> const answer = 42;\n\nrename this\n\nfix it",
		);
	});

	it("preserves one context as an object and multiple contexts as an array", () => {
		const first = createChatQuoteContext({ quote: "one" });
		const second = createChatQuoteContext({ quote: "two" });
		expect(messageDisplayContext([first])).toBe(first);
		expect(messageDisplayContext([first, second])).toEqual([first, second]);
		expect(messageDisplayContext([])).toBeUndefined();
	});

	it("removes only context-owned prompt text from the visible remainder", () => {
		const quote = createChatQuoteContext({ quote: "quoted", comment: "note" });
		expect(textWithoutDisplayContext("> quoted\n\nnote\n\nordinary body", quote)).toBe("ordinary body");
		expect(textWithoutDisplayContext("> an ordinary blockquote", undefined)).toBe("> an ordinary blockquote");
	});

	it("hides a trailing referenced_sessions block appended for the model", () => {
		const body =
			'请看这个会话 @history://abc\n\n<referenced_sessions>\n<session id="abc" title="T" ref="history://abc" />\n</referenced_sessions>';
		expect(textWithoutDisplayContext(body, undefined)).toBe("请看这个会话 @history://abc");
	});

	it("hides trailing referenced_plugins and referenced_rules blocks", () => {
		const body =
			'结合 @plugin://google-drive 和 @rule://AGENTS.md\n\n<referenced_plugins>\n<plugin id="google-drive" name="Google Drive" />\n</referenced_plugins>\n\n<referenced_rules>\n<rule id="AGENTS.md" name="AGENTS.md" />\n</referenced_rules>';
		expect(textWithoutDisplayContext(body, undefined)).toBe("结合 @plugin://google-drive 和 @rule://AGENTS.md");
	});

	it("carries an optional quote anchor through persistence without touching the prompt", () => {
		const anchor = { text: "rendered fragment", prefix: "before ", suffix: " after", start: 12 };
		const context = createChatQuoteContext({ messageId: "user-1", quote: "**rendered** fragment", anchor });
		expect(context.anchor).toEqual(anchor);
		expect(isDisplayContext(JSON.parse(JSON.stringify(context)))).toBe(true);
		// The model still reads the Markdown quote; the anchor is UI metadata.
		expect(composeDisplayContextPrompt([context], "")).toBe("> **rendered** fragment");
		// Legacy quotes stay valid and gain no anchor field.
		expect(createChatQuoteContext({ quote: "plain" })).toEqual({ kind: "chat-quote", quote: "plain" });
		expect(isDisplayContext({ kind: "chat-quote", quote: "plain", anchor: { text: 42 } })).toBe(false);
		expect(isDisplayContext({ kind: "chat-quote", quote: "plain", anchor: { text: "x", start: "12" } })).toBe(false);
	});

	it("strips virtual musepi-image:// URIs so the model never treats them as workspace files or MCP resources", () => {
		const virtualImageRef = createFileQuoteContext({ path: "musepi-image://1/附件.png", quote: "" });
		const prompt = composeDisplayContextPrompt([virtualImageRef], "你看得到吗");
		expect(prompt).toBe("Attached image reference: `附件.png`\n\n你看得到吗");
		expect(prompt).not.toContain("musepi-image://");
		expect(prompt).not.toContain("Workspace file reference");
	});
});

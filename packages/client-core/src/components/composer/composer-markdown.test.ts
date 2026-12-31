import { describe, expect, it } from "bun:test";
import { scanComposerMarkdown } from "./composer-markdown";

describe("scanComposerMarkdown", () => {
	it("marks ATX headings only when the hashes are followed by a space", () => {
		const scan = scanComposerMarkdown("# Title\n## Second\n### Third\n#not-a-heading\n#### Too deep");
		expect(scan.headings.map(heading => heading.level)).toEqual([1, 2, 3]);
		expect(scan.headings[0]?.markerTo).toBe(2);
	});

	it("paints closed inline code, bold, italic and strikethrough", () => {
		const draft = "use `code` and **bold** plus *italic* and ~~gone~~";
		const scan = scanComposerMarkdown(draft);
		expect(scan.marks.map(mark => mark.kind)).toEqual(["inlineCode", "bold", "italic", "strike"]);
		expect(draft.slice(scan.marks[0]!.from, scan.marks[0]!.to)).toBe("`code`");
		expect(draft.slice(scan.marks[1]!.from, scan.marks[1]!.to)).toBe("**bold**");
		expect(draft.slice(scan.marks[2]!.from, scan.marks[2]!.to)).toBe("*italic*");
		expect(draft.slice(scan.marks[3]!.from, scan.marks[3]!.to)).toBe("~~gone~~");
	});

	it("leaves unclosed markers plain so typing does not jump ahead", () => {
		const scan = scanComposerMarkdown("**bold and `code");
		expect(scan.marks).toEqual([]);
	});

	it("treats a fenced block as code and skips inner markdown", () => {
		const draft = "```ts\n# not a heading\n**not bold**\n```\nafter";
		const scan = scanComposerMarkdown(draft);
		expect(scan.fences).toHaveLength(1);
		expect(scan.fences[0]?.lang).toBe("ts");
		expect(scan.headings).toEqual([]);
		expect(scan.marks).toEqual([]);
	});

	it("keeps an unclosed fence open through the rest of the draft", () => {
		const scan = scanComposerMarkdown("```js\nconst x = 1;");
		expect(scan.fences).toHaveLength(1);
		expect(scan.fences[0]?.closeFrom).toBeNull();
	});

	it("parses inline code adjacent to bold or italic asterisks", () => {
		for (const draft of ["**`code`**", "*`code`*"]) {
			const scan = scanComposerMarkdown(draft);
			const codeMarks = scan.marks.filter(mark => mark.kind === "inlineCode");
			expect(codeMarks).toHaveLength(1);
			expect(draft.slice(codeMarks[0]!.from, codeMarks[0]!.to)).toBe("`code`");
		}
	});

	it("does not turn globs, math, or intraword ASCII asterisks into italics while preserving prose emphasis", () => {
		for (const draft of ["src/*.ts and dist/*.js", "2*3 + 4*5", "foo*bar*baz"]) {
			expect(scanComposerMarkdown(draft).marks.filter(mark => mark.kind === "italic")).toEqual([]);
		}
		for (const [draft, expected] of [
			["*italic*", "*italic*"],
			["hello *world*!", "*world*"],
			["中文*强调*文本", "*强调*"],
		] as const) {
			const italic = scanComposerMarkdown(draft).marks.filter(mark => mark.kind === "italic");
			expect(italic).toHaveLength(1);
			expect(draft.slice(italic[0]!.from, italic[0]!.to)).toBe(expected);
		}
	});
});

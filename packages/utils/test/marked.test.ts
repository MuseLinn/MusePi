import { describe, expect, test } from "bun:test";
import { Lexer, Marked, type TokenizerAndRendererExtension } from "../src/marked";
import goldens from "./fixtures/marked/goldens.json";

describe("marked compatibility", () => {
	for (const golden of goldens) {
		test(`matches marked tokens and HTML for ${golden.name}`, () => {
			expect([...Lexer.lex(golden.source)]).toEqual(golden.tokens);
			expect(new Marked().parse(golden.source)).toBe(golden.html);
		});
	}

	// Token-shape parity with real marked (verified against marked v15) at the
	// list/blank-line boundary. The TUI streaming lexer freezes prefixes on
	// these shapes, so a list's raw must never absorb a trailing blank run —
	// mid-document OR at end of input — and looseness must not flip with the
	// follower. The tui incremental tests compare this lexer to itself and
	// cannot catch a shape drift.
	const listBoundaryShapes: Array<[string, Array<[string, string] | [string, string, boolean]>]> = [
		[
			"- item\n\n",
			[
				["list", "- item", false],
				["space", "\n\n"],
			],
		],
		[
			"1. a\n2. b\n\n",
			[
				["list", "1. a\n2. b", false],
				["space", "\n\n"],
			],
		],
		[
			"- a\n\n\n",
			[
				["list", "- a", false],
				["space", "\n\n\n"],
			],
		],
		[
			"- [x] done\n\n",
			[
				["list", "- [x] done", false],
				["space", "\n\n"],
			],
		],
		[
			"- item\n\nhello",
			[
				["list", "- item", false],
				["space", "\n\n"],
				["paragraph", "hello"],
			],
		],
		[
			"1. a\n2. b\n\n1) x",
			[
				["list", "1. a\n2. b", false],
				["space", "\n\n"],
				["list", "1) x", false],
			],
		],
		// Same-marker continuation across the blank still merges into one loose list.
		["1. a\n2. b\n\n1. c", [["list", "1. a\n2. b\n\n1. c", true]]],
		// A blank inside an item (indented continuation) stays in the item raw.
		[
			"- a\n\n  b\n\n",
			[
				["list", "- a\n\n  b", true],
				["space", "\n\n"],
			],
		],
	];
	for (const [source, shape] of listBoundaryShapes) {
		test(`keeps the list/blank boundary shape for ${JSON.stringify(source)}`, () => {
			const tokens = [...Lexer.lex(source)].map(token =>
				token.type === "list" ? [token.type, token.raw, token.loose] : [token.type, token.raw],
			);
			expect(tokens).toEqual(shape);
		});
	}

	test("runs block and inline tokenizer/renderer extensions", () => {
		const latexBlock: TokenizerAndRendererExtension = {
			name: "latexBlock",
			level: "block",
			start(src) {
				const index = src.indexOf("$$\n");
				return index === -1 ? undefined : index;
			},
			tokenizer(src) {
				const match = /^\$\$\n([\s\S]+?)\n\$\$(?:\n|$)/.exec(src);
				return match ? { type: "latexBlock", raw: match[0], text: match[1] } : undefined;
			},
			renderer(token) {
				return `<math>${token.text}</math>\n`;
			},
		};
		const inlineLatex: TokenizerAndRendererExtension = {
			name: "latex",
			level: "inline",
			start(src) {
				const index = src.indexOf("$");
				return index === -1 ? undefined : index;
			},
			tokenizer(src) {
				const match = /^\$([^\n$]+)\$/.exec(src);
				return match ? { type: "latex", raw: match[0], text: match[1] } : undefined;
			},
			renderer(token) {
				return `<i>${token.text}</i>`;
			},
		};
		const marked = new Marked().use({ extensions: [latexBlock, inlineLatex] });

		expect([...marked.lexer("before $x_i$\n\n$$\ny^2\n$$\n")]).toEqual([
			{
				type: "paragraph",
				raw: "before $x_i$",
				text: "before $x_i$",
				tokens: [
					{ type: "text", raw: "before ", text: "before ", escaped: false },
					{ type: "latex", raw: "$x_i$", text: "x_i" },
				],
			},
			{ type: "space", raw: "\n\n" },
			{ type: "latexBlock", raw: "$$\ny^2\n$$\n", text: "y^2" },
		]);
		expect(marked.parse("before $x_i$\n\n$$\ny^2\n$$\n")).toBe("<p>before <i>x_i</i></p>\n<math>y^2</math>\n");
	});

	test("4-space indent directly after paragraph text stays in the paragraph", () => {
		// CommonMark lazy continuation: a line indented by at least 4 spaces
		// directly attached to paragraph text is paragraph content, not the
		// start of an indented code block (#8582 family regression).
		const src = "para\n    indented";
		const [token] = [...Lexer.lex(src)];
		expect(token.type).toBe("paragraph");
		expect(token.raw).toBe("para\n    indented");
		expect(new Marked().parse(src)).toBe("<p>para\n    indented</p>\n");
	});

	test("container HTML blocks end at the blank line so inner markdown parses", () => {
		// GitHub <details> bodies carry tables/links inside; consuming the
		// HTML block to </details> swallowed them as raw text. CommonMark
		// type-6 blocks end at the first blank line instead.
		const src = "<details>\n<summary>Head</summary>\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n</details>\n";
		const html = new Marked().parse(src);
		expect(html).toContain("<details>");
		expect(html).toContain("<table>");
		expect(html).not.toContain("| A | B |");

		// Raw-text blocks still run to their close tag, blank lines included.
		const script = "<script>\nlet a = 1;\n\nlet b = 2;\n</script>\n\nafter";
		const [first] = [...Lexer.lex(script)];
		expect(first.type).toBe("html");
		expect(first.raw).toContain("let b = 2;");
	});

	test("4-space indent after a blank line still opens an indented code block", () => {
		// After whitespace-padded blank lines the indent is detached from the
		// paragraph, so the block-start probe still fires.
		const src = "para\n\n    indented";
		expect([...Lexer.lex(src)].map(t => t.type)).toEqual(["paragraph", "space", "code"]);
		const [p, , code] = [...Lexer.lex(src)];
		expect(p.raw).toBe("para");
		expect(code.raw).toBe("    indented");
		expect(new Marked().parse(src)).toBe("<p>para</p>\n<pre><code>indented\n</code></pre>\n");
	});
});

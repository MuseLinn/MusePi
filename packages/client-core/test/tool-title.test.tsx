/**
 * Tool card titles: built-in wire names resolve through i18n into their action
 * name ("运行命令") with the key argument beside it; a renderer shared by
 * several wire names keeps the title of the name that was actually called, and
 * unknown tools keep their raw wire name instead of inventing a localized
 * identity.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n/index.js";
import { TOOL_RENDER_CARD_LABELS, TOOL_RENDER_CARD_TOOLS } from "../src/tool-render/card-tools";
import { readableToolName, resolveToolRenderer, toolCallTitle } from "../src/tool-render/registry";
import { ToolView } from "../src/tool-render/ToolView";

const INITIAL_LOCALE = getLocaleSnapshot();

describe("tool card titles", () => {
	beforeAll(() => setLocale("zh-CN"));
	afterAll(() => setLocale(INITIAL_LOCALE));

	it("localizes the built-in name and separates the key argument from it", () => {
		const html = renderToStaticMarkup(
			<ToolView name="bash" args={{ command: "npm test" }} result={{ content: [] }} />,
		);
		expect(html).toContain(t("tools.toolBash"));
		expect(html).not.toContain("已使用");
		// A dot separator, not parentheses: `运行命令（npm test）` reads as a program
		// call taking a parameter, so a transcript of them scans as code rather than
		// as things that happened.
		expect(html).toContain("tv-arg-sep");
		expect(html).not.toContain("tv-arg-paren");
		expect(html).toContain("npm test");
	});

	it("keeps the same title while running and lets the spinner carry state", () => {
		const html = renderToStaticMarkup(<ToolView name="bash" running args={{ command: "npm test" }} />);
		expect(html).toContain(t("tools.toolBash"));
		expect(html).not.toContain("正在使用");
		expect(html).toContain("tv-spin");
	});

	it("leads with intent on the collapsed row and moves tool name and args into the body", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="read"
				intent="Read splitter grip test geometry section"
				args={{ path: "apps/desktop/test/splitter-grip.test.ts" }}
				result={{ content: [] }}
			/>,
		);
		const headEnd = html.indexOf("</button>");
		const head = html.slice(0, headEnd);
		const headText = head.replace(/<[^>]+>/g, "");
		const body = html.slice(headEnd);
		expect(head).toContain("tv-name--intent");
		expect(headText).toBe("Read splitter grip test geometry section");
		expect(head).toContain(`title="${t("tools.toolRead")} — Read splitter grip test geometry section"`);
		// Exact action + target stay one click away inside the expanded body, without repeating intent.
		expect(body).toContain("tv-body-call");
		expect(body).toContain(t("tools.toolRead"));
		expect(body).toContain("splitter-grip.test.ts");
		expect(body).not.toContain("Read splitter grip test geometry section");
	});

	it("avoids duplicating grep pattern and path inside the body when intent leads the row", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="grep"
				intent="Find panel seam callers"
				args={{ pattern: "panelSeamX", path: "packages/client" }}
				result={{ content: [], details: { matchCount: 2, fileCount: 1 } }}
			/>,
		);
		const body = html.slice(html.indexOf("</button>"));
		expect(body.match(/panelSeamX/g)?.length).toBe(1);
		expect(body).toContain(t("tools.matchWithCount", { count: "2" }));
	});

	it("titles a shared renderer by the wire name that was called", () => {
		expect(resolveToolRenderer("puppeteer")).toBe(resolveToolRenderer("browser"));
		expect(toolCallTitle("puppeteer", resolveToolRenderer("puppeteer"))).toBe(t("tools.toolPuppeteer"));
		expect(toolCallTitle("js", resolveToolRenderer("js"))).toBe(t("tools.toolJs"));
		expect(toolCallTitle("python", resolveToolRenderer("python"))).toBe(t("tools.toolPython"));
		expect(toolCallTitle("puppeteer", resolveToolRenderer("puppeteer"))).not.toBe(
			toolCallTitle("browser", resolveToolRenderer("browser")),
		);
	});

	it("makes an unknown tool's wire name readable instead of printing it raw", () => {
		// A raw `mcp__server__method` name is an identifier in the middle of prose.
		// The method is what happened, so that is what the title says.
		const renderer = resolveToolRenderer("mcp__fixture__ping");
		expect(toolCallTitle("mcp__fixture__ping", renderer)).toBe("Ping");

		const html = renderToStaticMarkup(
			<ToolView name="mcp__fixture__ping" args={{ query: "health" }} result={{ content: [] }} />,
		);
		expect(html).toContain("Ping");
		expect(html).not.toContain("mcp__fixture__ping");
		expect(html).toContain("health");
	});

	it("prefers an explicit renderer label (extension override) over the i18n name", () => {
		const renderer = { ...resolveToolRenderer("bash"), label: "我的 Shell" };
		expect(toolCallTitle("bash", renderer)).toBe("我的 Shell");
	});

	it("resolves a renderer-declared labelKey without any registry entry", () => {
		const renderer = { Summary: () => null, labelKey: "tools.toolAsk" };
		expect(toolCallTitle("plugin_tool", renderer)).toBe(t("tools.toolAsk"));
	});

	it("has a localized title for every card tool in both locales", () => {
		for (const name of TOOL_RENDER_CARD_TOOLS) {
			const key = TOOL_RENDER_CARD_LABELS[name];
			expect(key, `missing title key for ${name}`).toBeDefined();
			if (key === undefined) continue;
			expect(t(key), `untranslated title for ${name}`).not.toBe(name);
			expect(toolCallTitle(name, resolveToolRenderer(name))).toBe(t(key));
		}
		setLocale("en-US");
		try {
			for (const name of TOOL_RENDER_CARD_TOOLS) {
				const key = TOOL_RENDER_CARD_LABELS[name];
				if (key === undefined) continue;
				expect(t(key), `untranslated en title for ${name}`).not.toBe(name);
				expect(toolCallTitle(name, resolveToolRenderer(name))).toBe(t(key));
			}
		} finally {
			setLocale("zh-CN");
		}
	});

	it("titles a tool-registry call by the tools it loads", () => {
		expect(resolveToolRenderer("select_tools")).toBeDefined();
		const html = renderToStaticMarkup(
			<ToolView name="select_tools" args={{ names: ["mcp__a__b", "read", "grep", "bash"] }} />,
		);
		expect(html).toContain(t("tools.toolSelectTools"));
		expect(html).toContain("mcp__a__b");
		expect(html).toContain(t("tools.toolsWithCount", { count: "4" }));
	});

	it("keeps the select_tools load result readable in the body", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="select_tools"
				defaultOpen
				args={{ names: ["read"] }}
				result={{ content: [{ type: "text", text: "Loaded: read" }] }}
			/>,
		);
		expect(html).toContain("Loaded: read");
	});

	it("titles built-in tools that only have the generic body", () => {
		// security_scan has no dedicated renderer, so the head must still be
		// readable while the generic body keeps the raw args digest.
		const html = renderToStaticMarkup(
			<ToolView name="security_scan" args={{ path: "src" }} result={{ content: [] }} />,
		);
		expect(html).toContain(t("tools.toolSecurityScan"));
		expect(html).toContain("src");
		expect(toolCallTitle("checkpoint", resolveToolRenderer("checkpoint"))).toBe(t("tools.toolCheckpoint"));
	});

	it("tolerates malformed args instead of throwing", () => {
		const html = renderToStaticMarkup(<ToolView name="bash" args={null} result={{ content: [] }} />);
		expect(html).toContain(t("tools.toolBash"));
	});

	it("shows the first error line in the head of a failed call", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="bash"
				args={{ command: "bun check" }}
				result={{ content: [{ type: "text", text: "\nTS2307: cannot find module\nmore" }], isError: true }}
			/>,
		);
		const head = html.split("tv-body")[0]!;
		expect(head).toContain("bun check");
		expect(head).toContain("TS2307: cannot find module");
		expect(head).not.toContain("more");
	});

	it("renders the extension lifecycle card from the tool's JSON payload", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="extension_load"
				defaultOpen
				args={{ path: "C:\\ext\\gradient-wallpaper\\index.ts" }}
				result={{
					content: [
						{
							type: "text",
							text: JSON.stringify({ ok: true, addedTools: ["wallpaper"], errors: [], deferred: false }),
						},
					],
				}}
			/>,
		);
		expect(html).toContain(t("tools.toolExtensionLoad"));
		expect(html).toContain("gradient-wallpaper");
		expect(html).toContain(t("tools.extensionAddedTools"));
		expect(html).toContain("wallpaper");
	});

	it("dispatches a running write xd://<tool> call to its real tool before the result", () => {
		const html = renderToStaticMarkup(
			<ToolView
				name="write"
				running
				args={{
					path: "xd://cordis_define",
					content: JSON.stringify({ name: "gradient-wallpaper", purpose: "壁纸" }),
				}}
			/>,
		);
		expect(html).toContain(t("tools.toolCordisDefine"));
		expect(html).toContain("gradient-wallpaper");
		expect(html).not.toContain("xd://");
		expect(html).not.toContain(t("tools.toolWrite"));
	});

	it("keeps old ext_* transcript names on the Cordis card", () => {
		expect(toolCallTitle("ext_define", resolveToolRenderer("ext_define"))).toBe(t("tools.toolCordisDefine"));
		expect(toolCallTitle("ext_run", resolveToolRenderer("ext_run"))).toBe(t("tools.toolCordisRun"));
	});
});

/**
 * A tool with no label of its own used to keep its raw wire name. For an MCP tool
 * that is `mcp__foo__search_threads` — an identifier in the middle of prose, which
 * is the one thing a row should never be.
 */
describe("readable tool names", () => {
	it("turns separators into words", () => {
		expect(readableToolName("read_image")).toBe("Read image");
		expect(readableToolName("search_threads")).toBe("Search threads");
	});

	it("splits camelCase", () => {
		// One separator is enough: the run of capitals from a camelCase name stays
		// together rather than being re-cased word by word.
		expect(readableToolName("readFileSync")).toBe("Read File Sync");
	});

	it("drops the MCP server prefix and keeps the method", () => {
		// The server is context; the method is what happened.
		expect(readableToolName("mcp__mail__search_threads")).toBe("Search threads");
		expect(readableToolName("mcp__agents__mcp_server")).toBe("Mcp server");
	});

	it("never invents meaning beyond reshaping the name", () => {
		expect(readableToolName("foo")).toBe("Foo");
		expect(readableToolName("x")).toBe("X");
	});

	it("leaves an already-readable name readable", () => {
		expect(readableToolName("bash")).toBe("Bash");
	});

	it("does not blank out a name it cannot reshape", () => {
		// An all-separator name has nothing to split; the raw name is better than "".
		expect(readableToolName("___").length).toBeGreaterThan(0);
	});

	it("reaches an unlabelled tool through toolCallTitle", () => {
		const title = toolCallTitle("some_unknown_tool", resolveToolRenderer("some_unknown_tool"));
		expect(title).not.toContain("_");
		expect(title).toBe("Some unknown tool");
	});
});

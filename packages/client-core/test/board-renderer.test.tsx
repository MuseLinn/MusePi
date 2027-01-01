import { describe, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveToolRenderer } from "../src/tool-render/registry";
import { boardRenderer } from "../src/tool-render/tools/board";
import type { ToolRenderProps } from "../src/tool-render/types";

function renderBody(props: Partial<ToolRenderProps>): string {
	const Body = boardRenderer.Body as (p: ToolRenderProps) => ReactNode;
	return renderToStaticMarkup(Body({ args: {}, running: false, ...props } as ToolRenderProps));
}

function renderSummary(props: Partial<ToolRenderProps>): string {
	const Summary = boardRenderer.Summary as (p: ToolRenderProps) => string;
	return Summary({ args: {}, running: false, ...props } as ToolRenderProps);
}

describe("board toolview renderer (Cordis tool.call.toolview plugin)", () => {
	it("mounts boardRenderer via the browser Cordis tool.call.toolview slot", () => {
		expect(resolveToolRenderer("board")).toBe(boardRenderer);
	});

	it("renders structured board card for action=get without leaking raw toolResult JSON", () => {
		const result = {
			role: "toolResult",
			toolCallId: "call_01a2d06de5cb7156",
			toolName: "board",
			content: [
				{
					type: "text",
					text: 'board "五子棋" (1 widgets)\n[1] html "五子棋 · 人机对战" pos={"x":0,"y":0,"w":724,"h":748}',
				},
			],
			details: {
				board: {
					id: "gomoku",
					title: "五子棋",
					widgets: [
						{
							id: "w1",
							type: "html",
							title: "五子棋 · 人机对战",
							pos: { x: 0, y: 0, w: 724, h: 748 },
						},
					],
				},
			},
		};
		const args = { action: "get", id: "gomoku" };
		expect(renderSummary({ args, result: result as never })).toBe("get · 五子棋");

		const html = renderBody({ args, result: result as never });
		expect(html).toContain("五子棋");
		expect(html).toContain("五子棋 · 人机对战");
		expect(html).toContain("html");
		expect(html).toContain("724×748");
		expect(html).not.toContain('"role":"toolResult"');
		expect(html).not.toContain("call_01a2d06de5cb7156");
	});

	it("renders board list for action=list and widget schema pills for action=schema", () => {
		const listHtml = renderBody({
			args: { action: "list" },
			result: {
				content: [{ type: "text", text: "2 board(s)" }],
				details: {
					boards: [
						{ id: "gomoku", title: "五子棋", widgets: [{ id: "w1", type: "html", title: "棋盘" }] },
						{ id: "notes", title: "研究看板", widgets: [] },
					],
				},
			} as never,
		});
		expect(listHtml).toContain("五子棋");
		expect(listHtml).toContain("研究看板");
		expect(listHtml).not.toContain('"role"');

		const schemaHtml = renderBody({
			args: { action: "schema" },
			result: {
				content: [{ type: "text", text: "widget schema" }],
				details: { types: { block: {}, html: {}, markdown: {} } },
			} as never,
		});
		expect(schemaHtml).toContain("block");
		expect(schemaHtml).toContain("html");
		expect(schemaHtml).toContain("markdown");
	});

	it("renders extracted text for resource actions and error state when isError is true", () => {
		const readHtml = renderBody({
			args: { action: "resource.read", id: "gomoku", widgetId: "w1", resourcePath: "game.js" },
			result: {
				content: [{ type: "text", text: "export const size = 15;" }],
			} as never,
		});
		expect(readHtml).toContain("export const size = 15;");
		expect(readHtml).not.toContain('"content"');

		const errHtml = renderBody({
			args: { action: "save", id: "seed-1" },
			result: {
				content: [{ type: "text", text: 'board: "seed-1" is a built-in example and cannot be modified' }],
				isError: true,
			} as never,
		});
		expect(errHtml).toContain("built-in example and cannot be modified");
		expect(errHtml).toContain("tv-board-error");
	});
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeArtifactRevisions } from "../src/components/transcript/artifact-revisions.js";
import { livePhraseFor } from "../src/components/transcript/live-phrase.js";
import { collectTurnFiles } from "../src/components/transcript/turn-files.js";
import { collectTurnSources } from "../src/components/transcript/turn-sources.js";
import { latestWidgetFromEntries } from "../src/components/transcript/widget-standalone.js";
import { runCodeRenderer } from "../src/tool-render/tools/run-code.js";

function assistantRunCode(id: string, code = "await tools.read({ path: 'a.ts' })") {
	return {
		type: "message",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name: "run_code", arguments: { code } }],
		},
	};
}

function runCodeResult(toolCallId: string, details: Record<string, unknown>, content = "ok") {
	return {
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName: "run_code",
			content: [{ type: "text", text: content }],
			details,
		},
	};
}

describe("Code Mode transcript parity", () => {
	test("computeArtifactRevisions folds widget revisions across direct calls and run_code subCalls", () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "demo" } },
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "w-direct", name: "widget", arguments: { title: "Lever Demo" } }],
				},
			},
			{
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "w-direct",
					toolName: "widget",
					content: [{ type: "text", text: "ok" }],
					details: { type: "html", title: "Lever Demo", data: { html: "<div>v1</div>" } },
				},
			},
			assistantRunCode("rc-1", "await tools.widget({ title: 'Lever Demo' })"),
			runCodeResult("rc-1", {
				subCalls: [
					{
						toolCallId: "js-widget-2",
						name: "widget",
						args: { title: "Lever Demo" },
						result: {
							role: "toolResult",
							toolCallId: "js-widget-2",
							toolName: "widget",
							content: [{ type: "text", text: "ok" }],
							details: { type: "html", title: "Lever Demo", data: { html: "<div>v2</div>" } },
						},
					},
				],
			}),
		];
		const rev = computeArtifactRevisions(entries);
		const v1 = rev.widgetByCallId.get("w-direct");
		const v2 = rev.widgetByCallId.get("js-widget-2");
		expect(v1?.isLatest).toBe(false);
		expect(v1?.sameTurnSuperseded).toBe(true);
		expect(v2?.isLatest).toBe(true);
		expect(v2?.version).toBe(2);
		expect(v2?.totalVersions).toBe(2);
	});

	test("latestWidgetFromEntries reads widget subCalls inside run_code", () => {
		const entries = [
			runCodeResult("rc-1", {
				subCalls: [
					{
						toolCallId: "js-widget-1",
						name: "widget",
						result: {
							isError: false,
							details: { type: "html", id: "demo", title: "Inside PTC", data: { html: "<p>hi</p>" } },
						},
					},
					{
						toolCallId: "js-widget-err",
						name: "widget",
						result: {
							isError: true,
							details: { type: "html", id: "demo", title: "Broken", data: { html: "<p>bad</p>" } },
						},
					},
				],
			}),
		];
		const latest = latestWidgetFromEntries(entries);
		expect(latest?.title).toBe("Inside PTC");
		expect(latest?.id).toBe("demo");
	});

	test("collectTurnFiles extracts edits, diffs, writes, and failed writes from run_code statusEvents", () => {
		const blocks = [{ type: "toolCall", id: "rc-1", name: "run_code", arguments: {} }];
		const result = {
			isError: false,
			details: {
				statusEvents: [
					{
						tool: "edit",
						op: "edit",
						ok: true,
						paths: ["src/a.ts"],
						fileDiffs: [{ path: "src/a.ts", diff: "@@ -1 +1 @@\n-old\n+new" }],
					},
					{ tool: "write", op: "write", ok: false, paths: ["src/fail.ts"] },
					{ tool: "write", op: "write", ok: true, paths: ["src/ok.ts"] },
				],
			},
		};
		const files = collectTurnFiles(blocks, id => (id === "rc-1" ? result : undefined));
		expect(files.find(f => f.path === "src/a.ts")).toMatchObject({ added: 1, removed: 1, hasDiff: true });
		expect(files.find(f => f.path === "src/ok.ts")).toMatchObject({ hasDiff: false });
		expect(files.find(f => f.path === "src/fail.ts")).toMatchObject({ failed: true });
	});

	test("collectTurnSources extracts browser pages from run_code browserMeta and subCalls", () => {
		const blocks = [{ type: "toolCall", id: "rc-1", name: "run_code", arguments: {} }];
		const result = {
			isError: false,
			details: {
				statusEvents: [
					{
						tool: "browser",
						op: "browser",
						ok: true,
						browserMeta: {
							action: "read",
							url: "https://example.com",
							pageText: { url: "https://example.com/docs", title: "Docs" },
						},
					},
				],
				subCalls: [
					{
						toolCallId: "js-b-1",
						name: "browser",
						result: {
							isError: false,
							details: { action: "open", url: "https://example.org" },
						},
					},
				],
			},
		};
		const sources = collectTurnSources(blocks, id => (id === "rc-1" ? result : undefined));
		expect(sources.pages.map(p => p.url)).toEqual(["https://example.com/docs", "https://example.org"]);
		expect(sources.readCount).toBe(1);
		expect(sources.passedCount).toBe(1);
	});

	test("livePhraseFor pierces running non-visual statusEvents in run_code", () => {
		const phrase = livePhraseFor({
			working: true,
			streaming: false,
			approvals: 0,
			paused: false,
			toolName: "run_code",
			partialResult: {
				details: {
					statusEvents: [
						{ tool: "read", op: "read", status: "done" },
						{ tool: "bash", op: "run", status: "running" },
					],
				},
			},
		});
		expect(phrase.phase).toBe("tool:running-commands");
	});
});

describe("runCodeRenderer (GUI)", () => {
	test("renders semantic shared activity title, legacy status details, exit failure, TS tag, copy action, and pagination", () => {
		const legacyEvents = Array.from({ length: 26 }, (_, i) => ({
			op: "read",
			path: `src/f-${i}.ts`,
			chars: 100 + i,
		}));
		const Summary = runCodeRenderer.Summary;
		const Body = runCodeRenderer.Body;
		const summaryHtml = renderToStaticMarkup(
			<Summary
				name="run_code"
				args={{ code: "const p: string = await tools.read({ path: 'a.ts' });" }}
				result={{
					content: [{ type: "text", text: "ok" }],
					details: { statusEvents: legacyEvents, durationMs: 420 },
				}}
			/>,
		);
		expect(summaryHtml).toContain("×26");
		expect(summaryHtml).toContain("420ms");

		const bodyHtml = renderToStaticMarkup(
			Body ? (
				<Body
					name="run_code"
					args={{ code: "const p: string = await tools['mcp__srv__do']({});" }}
					result={{
						content: [{ type: "text", text: "result line" }],
						details: {
							statusEvents: [
								{ op: "run", cmd: "exit 2", code: 2, durationMs: 15, argsPreview: '{"command":"exit 2"}' },
								...legacyEvents,
							],
							totalStatusEvents: 35,
							durationMs: 500,
						},
					}}
				/>
			) : null,
		);
		expect(bodyHtml).toContain("src/f-0.ts");
		expect(bodyHtml).toContain("exit 2");
		expect(bodyHtml).toContain("15ms");
		expect(bodyHtml).toContain("tv-rc-call--err");
		expect(bodyHtml).toContain("ts · 500ms");
		expect(bodyHtml).toContain("tv-rc-copy");
		expect(bodyHtml).toContain("8");
		expect(bodyHtml).toContain("7");
	});
});

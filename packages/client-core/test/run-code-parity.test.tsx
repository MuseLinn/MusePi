import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeArtifactRevisions } from "../src/components/transcript/artifact-revisions.js";
import { livePhraseFor } from "../src/components/transcript/live-phrase.js";
import { artifactRowSet } from "../src/components/transcript/round-collapse.js";
import { collectTurnFiles } from "../src/components/transcript/turn-files.js";
import { collectTurnSources } from "../src/components/transcript/turn-sources.js";
import { latestWidgetFromEntries } from "../src/components/transcript/widget-standalone.js";
import { t } from "../src/i18n/index.js";
import { resolveToolRenderer, toolCallTitle } from "../src/tool-render/registry.js";
import { runCodeRenderer } from "../src/tool-render/tools/run-code.js";
import { waitForScriptRenderer } from "../src/tool-render/tools/wait-for-script.js";
import { ToolView } from "../src/tool-render/ToolView.js";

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
		expect(bodyHtml).toContain("tv-rc-wrap");
		expect(bodyHtml).toContain('aria-pressed="false"');
		expect(bodyHtml).toContain("8");
		expect(bodyHtml).toContain("7");
	});

	test("renders real DiffBlock for edit/apply_patch fileDiffs, collapses consecutive identical ok calls, and shows MCP namespace pills", () => {
		const Body = runCodeRenderer.Body!;
		const html = renderToStaticMarkup(
			<Body
				name="run_code"
				args={{ code: "await tools.edit({ path: 'src/app.ts' });" }}
				result={{
					content: [{ type: "text", text: "done" }],
					details: {
						durationMs: 483,
						statusEvents: [
							{
								tool: "edit",
								op: "edit",
								toolCallId: "e1",
								status: "done",
								ok: true,
								durationMs: 32,
								fileDiffs: [
									{
										path: "src/app.ts",
										diff: "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n const b = 3;",
									},
								],
							},
							{
								tool: "read",
								op: "read",
								toolCallId: "r1",
								status: "done",
								ok: true,
								path: "src/a.ts",
								chars: 40,
								durationMs: 10,
							},
							{
								tool: "read",
								op: "read",
								toolCallId: "r2",
								status: "done",
								ok: true,
								path: "src/a.ts",
								chars: 40,
								durationMs: 15,
							},
							{
								tool: "mcp__github__search_issues",
								op: "mcp__github__search_issues",
								toolCallId: "m1",
								status: "done",
								ok: true,
								summary: "is:open",
								durationMs: 120,
								argsPreview: JSON.stringify({ query: "is:open" }),
							},
						],
					},
				}}
			/>,
		);
		expect(html).toContain("tv-diff");
		expect(html).toContain("tv-diff-row--del");
		expect(html).toContain("tv-diff-row--add");
		expect(html).toContain("tv-diff-word--del");
		expect(html).toContain("tv-diff-word--add");
		expect(html).toContain("+1");
		expect(html).toContain("−1");
		expect(html).toContain("×2");
		expect(html).toContain("25ms");
		expect(html).toContain("tv-rc-mcp-ns");
		expect(html).toContain("github");
		expect(html).toContain("search_issues");
	});

	test("renders P2 fields (preflightError without duplicate output, background scriptId, droppedSubCalls, outputLogPath) and guards run_code recursion", () => {
		const Summary = runCodeRenderer.Summary;
		const Body = runCodeRenderer.Body!;
		const summaryBg = renderToStaticMarkup(
			<Summary
				name="run_code"
				args={{ code: "await tools.bash({ command: 'sleep 5' });" }}
				result={{
					content: [{ type: "text", text: "started" }],
					details: { scriptId: "scr-42", background: true, durationMs: 12 },
				}}
			/>,
		);
		expect(summaryBg).toContain(t("tools.runCodeBackground"));

		const preflightMsg = "Unknown tool tools.bogus(). Expected signature: tools.read(...)";
		const bodyPreflight = renderToStaticMarkup(
			<Body
				name="run_code"
				args={{ code: "await tools.bogus();" }}
				result={{
					isError: true,
					content: [{ type: "text", text: preflightMsg }],
					details: {
						exitCode: 1,
						durationMs: 4,
						preflightError: preflightMsg,
						totalSubCalls: 60,
						droppedSubCalls: 10,
						outputLogPath: "/tmp/musepi-logs/run-1.log",
						statusEvents: [
							{
								tool: "run_code",
								toolCallId: "nested-rc",
								status: "done",
								ok: true,
								argsPreview: JSON.stringify({ code: "await tools.read({ path: 'x' })" }),
								outputPreview: "nested safe output",
							},
							{
								tool: "wait_for_script",
								toolCallId: "nested-wfs",
								status: "done",
								ok: true,
								argsPreview: JSON.stringify({ action: "wait", scriptId: "scr-loop" }),
								outputPreview: "nested wait output",
							},
						],
					},
				}}
			/>,
		);
		expect(bodyPreflight).toContain(t("tools.runCodePreflightError"));
		expect(bodyPreflight.split(preflightMsg).length - 1).toBe(1);
		expect(bodyPreflight).toContain("/tmp/musepi-logs/run-1.log");
		expect(bodyPreflight).toContain("10");
		expect(bodyPreflight).toContain("60");
		expect(bodyPreflight).toContain("run_code");
		expect(bodyPreflight).toContain("wait_for_script");

		const bodyBg = renderToStaticMarkup(
			<Body
				name="run_code"
				args={{ code: "await tools.bash({ command: 'echo hi' });" }}
				result={{
					content: [{ type: "text", text: "launched" }],
					details: { scriptId: "scr-bg-7", background: true, durationMs: 8 },
				}}
			/>,
		);
		expect(bodyBg).toContain("scr-bg-7");
	});
});

describe("waitForScriptRenderer & transcript parity", () => {
	test("registers wait_for_script in registry with localized titles and renders all states", () => {
		expect(resolveToolRenderer("wait_for_script")).toBe(waitForScriptRenderer);
		expect(toolCallTitle("wait_for_script", waitForScriptRenderer)).toBe(t("tools.toolWaitForScript"));

		const runningHtml = renderToStaticMarkup(
			<ToolView
				name="wait_for_script"
				args={{ action: "wait", scriptId: "scr-1", timeout: 30 }}
				result={{
					content: [{ type: "text", text: "still running" }],
					details: { scriptId: "scr-1", status: "running", durationMs: 1200 },
				}}
			/>,
		);
		expect(runningHtml).toContain(t("tools.waitForScriptActionWait"));
		expect(runningHtml).toContain(t("tools.waitForScriptStatusRunning"));
		expect(runningHtml).toContain("scr-1");
		expect(runningHtml).toContain("1.2s");

		const doneHtml = renderToStaticMarkup(
			<ToolView
				name="wait_for_script"
				defaultOpen
				args={{ action: "status", scriptId: "scr-2" }}
				result={{
					content: [{ type: "text", text: "finished" }],
					details: {
						scriptId: "scr-2",
						status: "done",
						durationMs: 350,
						outputLogPath: "/tmp/musepi-logs/scr-2.log",
						totalSubCalls: 40,
						droppedSubCalls: 5,
						statusEvents: [
							{
								tool: "edit",
								status: "done",
								ok: true,
								fileDiffs: [{ path: "src/x.ts", diff: "@@ -1 +1 @@\n-old\n+new" }],
							},
						],
					},
				}}
			/>,
		);
		expect(doneHtml).toContain(t("tools.waitForScriptStatusDone"));
		expect(doneHtml).toContain("tv-diff");
		expect(doneHtml).toContain("/tmp/musepi-logs/scr-2.log");
		expect(doneHtml).toContain("5");
		expect(doneHtml).toContain("40");

		const killedHtml = renderToStaticMarkup(
			<ToolView
				name="wait_for_script"
				args={{ action: "kill", scriptId: "scr-3" }}
				result={{
					content: [{ type: "text", text: "killed" }],
					details: { scriptId: "scr-3", status: "killed", durationMs: 90 },
				}}
			/>,
		);
		expect(killedHtml).toContain(t("tools.waitForScriptActionKill"));
		expect(killedHtml).toContain(t("tools.waitForScriptStatusKilled"));

		const errorHtml = renderToStaticMarkup(
			<ToolView
				name="wait_for_script"
				defaultOpen
				args={{ action: "wait", scriptId: "scr-4" }}
				result={{
					isError: true,
					content: [{ type: "text", text: "boom" }],
					details: { scriptId: "scr-4", status: "error", durationMs: 40, exitCode: 2, error: "boom" },
				}}
			/>,
		);
		expect(errorHtml).toContain(t("tools.waitForScriptStatusError"));
		expect(errorHtml).toContain("boom");
		expect(errorHtml).toContain("2");
	});

	test("transcript collectors treat wait_for_script carriers identically to run_code", () => {
		const blocks = [{ type: "toolCall", id: "ws-1", name: "wait_for_script", arguments: {} }];
		const result = {
			isError: false,
			details: {
				scriptId: "scr-9",
				status: "done",
				durationMs: 100,
				statusEvents: [
					{
						tool: "edit",
						op: "edit",
						ok: true,
						paths: ["src/bg.ts"],
						fileDiffs: [{ path: "src/bg.ts", diff: "@@ -1 +1 @@\n-a\n+b" }],
					},
					{
						tool: "browser",
						op: "browser",
						ok: true,
						browserMeta: { action: "open", url: "https://bg.example.com" },
					},
				],
				subCalls: [
					{
						toolCallId: "ws-widget-1",
						name: "widget",
						args: { id: "bg-w", title: "BG Widget" },
						result: {
							isError: false,
							details: { type: "html", id: "bg-w", title: "BG Widget", data: { html: "<p>v1</p>" } },
						},
					},
				],
			},
		};
		expect(collectTurnFiles(blocks, id => (id === "ws-1" ? result : undefined))).toMatchObject([
			{ path: "src/bg.ts", added: 1, removed: 1, hasDiff: true },
		]);
		expect(collectTurnSources(blocks, id => (id === "ws-1" ? result : undefined)).pages.map(p => p.url)).toEqual([
			"https://bg.example.com",
		]);
		const entries = [
			{ type: "message", message: { role: "assistant", content: blocks } },
			{
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "ws-1",
					toolName: "wait_for_script",
					content: [{ type: "text", text: "ok" }],
					details: result.details,
				},
			},
		];
		expect(artifactRowSet(entries as never).has(0)).toBe(true);
		const revs = computeArtifactRevisions([
			...entries,
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "w-direct-2", name: "widget", arguments: { id: "bg-w" } }],
				},
			},
			{
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "w-direct-2",
					toolName: "widget",
					content: [{ type: "text", text: "ok" }],
					details: { type: "html", id: "bg-w", title: "BG Widget", data: { html: "<p>v2</p>" } },
				},
			},
		]);
		expect(revs.widgetByCallId.get("ws-widget-1")?.isLatest).toBe(false);
		expect(revs.widgetByCallId.get("w-direct-2")?.version).toBe(2);
	});
});

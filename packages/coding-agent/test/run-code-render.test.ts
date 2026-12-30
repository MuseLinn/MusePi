import { beforeAll, describe, expect, test } from "bun:test";
import * as os from "node:os";
import * as path from "node:path";
import { visibleWidth } from "@musepi/pi-tui";
import { renderDiff } from "../src/modes/components/diff";
import { initTheme, theme } from "../src/render/theme/theme";
import { toolRenderers } from "../src/tools/renderers";
import { runCodeToolRenderer } from "../src/tools/run-code-render";
import { waitForScriptToolRenderer } from "../src/tools/wait-for-script-render";

function stripLines(lines: readonly string[]): string[] {
	return lines.map(line => Bun.stripANSI(line));
}

describe("runCodeToolRenderer", () => {
	beforeAll(async () => {
		await initTheme(false);
	});

	test("preserves duration, failed count, and exit code across 60/72/100 cols", () => {
		const events = [
			{ op: "read", tool: "read", toolCallId: "r-1", status: "done", ok: true, durationMs: 12, summary: "src/a.ts" },
			{ op: "read", tool: "read", toolCallId: "r-2", status: "done", ok: true, durationMs: 10, summary: "src/b.ts" },
			{ op: "read", tool: "read", toolCallId: "r-3", status: "done", ok: true, durationMs: 8, summary: "src/c.ts" },
			{ op: "edit", tool: "edit", toolCallId: "e-1", status: "done", ok: true, durationMs: 30, summary: "src/a.ts" },
			{ op: "grep", tool: "grep", toolCallId: "g-1", status: "done", ok: true, durationMs: 15, pattern: "foo" },
			{
				op: "run",
				tool: "bash",
				toolCallId: "b-1",
				status: "error",
				ok: false,
				cmd: "bun test",
				code: 1,
				durationMs: 408,
				error: "1 test failed",
			},
		];

		const comp = runCodeToolRenderer.renderResult(
			{
				content: [{ type: "text", text: "done" }],
				details: { statusEvents: events, durationMs: 483, exitCode: 1, isError: true },
				isError: true,
			},
			{ expanded: true, isPartial: false },
			theme,
			{
				title: "Investigate flaky rendering and verify patch output",
				code: "const ok: boolean = true;",
			},
		);

		for (const width of [60, 72, 100]) {
			const lines = stripLines(comp.render(width));
			const header = lines[0] ?? "";
			expect(header).toContain("483ms");
			expect(header).toContain("exit 1");
			expect(header).toContain("1 failed");
			expect(visibleWidth(header)).toBeLessThanOrEqual(width);
			expect(lines.join("\n")).not.toContain("\t");
		}
	});

	test("keeps tail 8 calls in collapsed mode and shows all calls when expanded", () => {
		const events = Array.from({ length: 12 }, (_, i) => ({
			op: "read",
			tool: "read",
			toolCallId: `r-${i}`,
			status: "done",
			ok: true,
			durationMs: 10,
			summary: `src/file-${i}.ts`,
		}));

		const collapsed = stripLines(
			runCodeToolRenderer
				.renderResult(
					{ content: [], details: { statusEvents: events, durationMs: 120 } },
					{ expanded: false, isPartial: false },
					theme,
					{ title: "Scan files" },
				)
				.render(100),
		).join("\n");
		expect(collapsed).toContain("4 earlier calls");
		expect(collapsed).not.toContain("file-0.ts");
		expect(collapsed).toContain("file-4.ts");
		expect(collapsed).toContain("file-11.ts");

		const expanded = stripLines(
			runCodeToolRenderer
				.renderResult(
					{ content: [], details: { statusEvents: events, durationMs: 120 } },
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Scan files" },
				)
				.render(100),
		).join("\n");
		expect(expanded).not.toContain("earlier calls");
		expect(expanded).toContain("file-0.ts");
		expect(expanded).toContain("file-11.ts");
	});

	test("collapses consecutive identical ok calls in collapsed mode without merging errors", () => {
		const events = [
			{ op: "read", tool: "read", toolCallId: "r-1", status: "done", ok: true, durationMs: 12, summary: "src/a.ts" },
			{ op: "read", tool: "read", toolCallId: "r-2", status: "done", ok: true, durationMs: 12, summary: "src/a.ts" },
			{ op: "read", tool: "read", toolCallId: "r-3", status: "done", ok: true, durationMs: 12, summary: "src/a.ts" },
			{
				op: "read",
				tool: "read",
				toolCallId: "r-4",
				status: "error",
				ok: false,
				durationMs: 5,
				summary: "src/a.ts",
				error: "ENOENT",
			},
			{ op: "read", tool: "read", toolCallId: "r-5", status: "done", ok: true, durationMs: 4, summary: "src/a.ts" },
		];

		const lines = stripLines(
			runCodeToolRenderer
				.renderResult(
					{ content: [], details: { statusEvents: events, durationMs: 45 } },
					{ expanded: false, isPartial: false },
					theme,
					{ title: "Repeated reads" },
				)
				.render(90),
		);
		const body = lines.slice(1);
		expect(body.length).toBe(3);
		expect(body[0]).toContain("read ×3");
		expect(body[0]).toContain("36ms");
		expect(body[1]).toContain("ENOENT");
		expect(body[2]).toContain("4ms");
	});

	test("delegates edit fileDiffs through native edit renderer with renderDiff parity", () => {
		const diff = "  9|function greet() {\n-10|const oldVal = 1;\n+10|const newVal = 2;\n 11|}";
		const expectedDiffSnippet = Bun.stripANSI(renderDiff(diff, { filePath: "src/greet.ts", theme }));
		const events = [
			{
				op: "edit",
				tool: "edit",
				toolCallId: "e-1",
				status: "done",
				ok: true,
				durationMs: 18,
				summary: "src/greet.ts",
				fileDiffs: [{ path: "src/greet.ts", diff }],
			},
		];

		// Small settled run delegates even when collapsed.
		const smallCollapsed = stripLines(
			runCodeToolRenderer
				.renderResult(
					{ content: [], details: { statusEvents: events, durationMs: 18 } },
					{ expanded: false, isPartial: false },
					theme,
					{ title: "Update greet" },
				)
				.render(80),
		).join("\n");
		expect(smallCollapsed).toContain("Edit");
		expect(smallCollapsed).toContain("src/greet.ts");
		expect(smallCollapsed).toContain("+1/-1");
		expect(smallCollapsed).toContain("oldVal");
		expect(smallCollapsed).toContain("newVal");
		for (const row of expectedDiffSnippet.split("\n")) {
			const trimmed = row.trim();
			if (trimmed) expect(smallCollapsed).toContain(trimmed.replace(/^\d+│/, "").trim().slice(0, 12));
		}
		expect(smallCollapsed).not.toContain("\t");
	});

	test("delegates bash, read, and grep via wired toolRenderers and falls back on thin events", () => {
		expect(toolRenderers.run_code).toBeDefined();
		expect(toolRenderers.wait_for_script).toBeDefined();

		const events = [
			{
				op: "run",
				tool: "bash",
				toolCallId: "b-1",
				status: "done",
				ok: true,
				durationMs: 150,
				cmd: "echo hello",
				code: 0,
				outputPreview: "hello\tworld",
			},
			{
				op: "read",
				tool: "read",
				toolCallId: "r-1",
				status: "done",
				ok: true,
				durationMs: 8,
				path: "src/index.ts",
				outputPreview: "export const ok = true;",
			},
			{
				op: "grep",
				tool: "grep",
				toolCallId: "g-1",
				status: "done",
				ok: true,
				durationMs: 12,
				pattern: "TODO",
				outputPreview: "src/index.ts:1: // TODO fix",
			},
		];

		const rich = stripLines(
			toolRenderers.run_code
				.renderResult(
					{ content: [], details: { statusEvents: events, durationMs: 170 } },
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Inspect repo" },
				)
				.render(90),
		).join("\n");
		expect(rich).toContain("$ echo hello");
		expect(rich).toContain("hello");
		expect(rich).toContain("world");
		expect(rich).toContain("Read src/index.ts");
		expect(rich).toContain("Grep: TODO");
		expect(rich).not.toContain("\t");

		const thin = stripLines(
			toolRenderers.run_code
				.renderResult(
					{
						content: [],
						details: {
							statusEvents: [
								{ op: "read", tool: "read", toolCallId: "r-thin", status: "done", ok: true, path: "a.ts" },
							],
							durationMs: 5,
						},
					},
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Thin read" },
				)
				.render(80),
		).join("\n");
		expect(thin).toContain("read a.ts");
		expect(thin).not.toContain("╭");
	});

	test("never recursively delegates run_code into itself", () => {
		const rendered = stripLines(
			toolRenderers.run_code
				.renderResult(
					{
						content: [],
						details: {
							statusEvents: [
								{
									op: "run_code",
									tool: "run_code",
									toolCallId: "nested-1",
									status: "done",
									ok: true,
									durationMs: 9,
									summary: "nested script",
									outputPreview: "nested ok",
								},
							],
							subCalls: [
								{
									toolCallId: "nested-1",
									name: "run_code",
									args: { code: "1 + 1" },
									running: false,
									result: { content: [{ type: "text", text: "2" }], isError: false },
								},
							],
							durationMs: 9,
						},
					},
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Outer" },
				)
				.render(80),
		).join("\n");
		expect(rendered).toContain("run_code nested script");
		expect(rendered).toContain("nested ok");
	});

	test("renders outputLogPath, preflightError, droppedSubCalls, and background scriptId cleanly", () => {
		const logPath = path.join(os.homedir(), ".musepi", "logs", "run-code-abc.log");
		const rendered = stripLines(
			runCodeToolRenderer
				.renderResult(
					{
						content: [{ type: "text", text: "partial stdout" }],
						details: {
							durationMs: 42,
							exitCode: 1,
							isError: true,
							truncated: true,
							outputLogPath: logPath,
							preflightError:
								"SyntaxError: Unexpected token at line 2\nExpected signature: tools.read({ path })",
							totalSubCalls: 300,
							droppedSubCalls: 50,
							scriptId: "scr-1234567890",
							background: false,
						},
						isError: true,
					},
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Broken script" },
				)
				.render(100),
		).join("\n");
		expect(rendered).toContain("Preflight rejected");
		expect(rendered).toContain("Expected signature: tools.read({ path })");
		expect(rendered).toContain("50 sub-calls omitted (300 total)");
		expect(rendered).toContain("Full output log: ~/.musepi/logs/run-code-abc.log");
		expect(rendered).toContain("head + tail preserved");
		expect(rendered).toContain("script scr-1234567890");

		const bg = stripLines(
			runCodeToolRenderer
				.renderResult(
					{
						content: [],
						details: { durationMs: 5, background: true, scriptId: "scr-bg-99" },
					},
					{ expanded: false, isPartial: false },
					theme,
					{ title: "Long build" },
				)
				.render(90),
		).join("\n");
		expect(bg).toContain(`${theme.format.bracketLeft}bg${theme.format.bracketRight}`);
		expect(bg).toContain("Background script scr-bg-99");
		expect(bg).toContain("wait_for_script");
	});

	test("sanitizes tabs and raw ANSI/OSC sequences in untrusted strings", () => {
		const rendered = stripLines(
			runCodeToolRenderer
				.renderResult(
					{
						content: [{ type: "text", text: "col1\tcol2\n\x1b]0;spoof\x07\x1b[31mred\x1b[0m" }],
						details: {
							durationMs: 12,
							preflightError: "bad\tinput\x1b[32mgreen\x1b[0m",
							outputLogPath: "/tmp/a\tb\x1b[33m.log",
							statusEvents: [
								{
									op: "read",
									tool: "read",
									toolCallId: "r-1",
									status: "error",
									ok: false,
									summary: "src/\todd.ts",
									error: "err\tline\x1b[31m!",
								},
							],
						},
						isError: true,
					},
					{ expanded: false, isPartial: false },
					theme,
					{ title: "Tab\tTitle\x1b[35m!" },
				)
				.render(90),
		).join("\n");
		expect(rendered).not.toContain("\t");
		expect(rendered).not.toContain("\x1b]");
		expect(rendered).not.toContain("spoof");
		expect(rendered).toContain("col1");
		expect(rendered).toContain("red");
	});

	test("invalidates cached output when call transitions from running to done at same length", () => {
		const runningComp = runCodeToolRenderer.renderResult(
			{
				content: [{ type: "text", text: "x" }],
				details: {
					durationMs: 10,
					statusEvents: [
						{ op: "read", tool: "read", toolCallId: "r-1", status: "running", ok: true, summary: "a.ts" },
					],
				},
			},
			{ expanded: false, isPartial: true, spinnerFrame: 0 },
			theme,
			{ title: "Check cache" },
		);
		const first = stripLines(runningComp.render(80)).join("\n");

		const doneComp = runCodeToolRenderer.renderResult(
			{
				content: [{ type: "text", text: "x" }],
				details: {
					durationMs: 10,
					statusEvents: [
						{ op: "read", tool: "read", toolCallId: "r-1", status: "done", ok: true, summary: "a.ts" },
					],
				},
			},
			{ expanded: false, isPartial: false },
			theme,
			{ title: "Check cache" },
		);
		const second = stripLines(doneComp.render(80)).join("\n");
		expect(first).not.toBe(second);

		// Also verify same component instance refreshes when mutable options change.
		const mutableOptions = { expanded: false, isPartial: true, spinnerFrame: 0 };
		const liveComp = runCodeToolRenderer.renderResult(
			{
				content: [{ type: "text", text: "x" }],
				details: {
					durationMs: 10,
					statusEvents: [
						{ op: "read", tool: "read", toolCallId: "r-1", status: "done", ok: true, summary: "a.ts" },
					],
				},
			},
			mutableOptions,
			theme,
			{ title: "Mutable" },
		);
		const before = stripLines(liveComp.render(80)).join("\n");
		mutableOptions.expanded = true;
		mutableOptions.isPartial = false;
		const after = stripLines(liveComp.render(80)).join("\n");
		expect(before).not.toBe(after);

		// Same-length changes to args.code and outputPreview produce distinct renders.
		const snap1 = stripLines(
			runCodeToolRenderer
				.renderResult(
					{
						content: [],
						details: {
							durationMs: 5,
							statusEvents: [
								{
									op: "read",
									tool: "read",
									toolCallId: "r-same",
									status: "done",
									ok: true,
									path: "a.ts",
									outputPreview: "alpha",
								},
							],
						},
					},
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Same len", code: "const v = 1;" },
				)
				.render(80),
		).join("\n");
		const snap2 = stripLines(
			runCodeToolRenderer
				.renderResult(
					{
						content: [],
						details: {
							durationMs: 5,
							statusEvents: [
								{
									op: "read",
									tool: "read",
									toolCallId: "r-same",
									status: "done",
									ok: true,
									path: "a.ts",
									outputPreview: "omega",
								},
							],
						},
					},
					{ expanded: true, isPartial: false },
					theme,
					{ title: "Same len", code: "const v = 2;" },
				)
				.render(80),
		).join("\n");
		expect(snap1).not.toBe(snap2);
		expect(snap2).toContain("const v = 2;");
		expect(snap2).toContain("omega");
	});
});

describe("waitForScriptToolRenderer", () => {
	beforeAll(async () => {
		await initTheme(false);
	});

	test("renders call and all result states while preserving duration and badges at 60/72/100 cols", () => {
		const callLine = stripLines(
			waitForScriptToolRenderer
				.renderCall(
					{ action: "wait", scriptId: "scr-abcdef1234567890" },
					{ expanded: false, isPartial: true, spinnerFrame: 1 },
					theme,
				)
				.render(72),
		)[0]!;
		expect(callLine).toContain("wait_for_script");
		expect(callLine).toContain("scr-abcdef123456");
		expect(callLine).toContain("wait");
		expect(callLine).not.toContain("\t");

		const logPath = path.join(os.homedir(), ".musepi", "logs", "bg-1.log");
		for (const state of [
			{ status: "running", action: "status", isError: false, exitCode: undefined },
			{ status: "done", action: "wait", isError: false, exitCode: 0 },
			{ status: "error", action: "wait", isError: true, exitCode: 2 },
			{ status: "killed", action: "kill", isError: false, exitCode: undefined },
		] as const) {
			const comp = waitForScriptToolRenderer.renderResult(
				{
					content: [{ type: "text", text: "line\t1" }],
					details: {
						scriptId: "scr-long-identifier-123456",
						status: state.status,
						title: "Run lengthy background verification pipeline",
						durationMs: 483,
						exitCode: state.exitCode,
						outputLogPath: logPath,
						droppedSubCalls: 4,
						totalSubCalls: 40,
						...(state.status === "error" ? { error: "Boom\tfailed" } : {}),
					},
					isError: state.isError,
				},
				{ expanded: false, isPartial: state.status === "running", spinnerFrame: 2 },
				theme,
				{ action: state.action, scriptId: "scr-long-identifier-123456" },
			);
			for (const width of [60, 72, 100]) {
				const lines = stripLines(comp.render(width));
				const header = lines[0] ?? "";
				expect(header).toContain("483ms");
				expect(header).toContain(state.status);
				if (state.status === "error") expect(header).toContain("exit 2");
				expect(visibleWidth(header)).toBeLessThanOrEqual(width);
				const joined = lines.join("\n");
				expect(joined).toContain("Full output log: ~/.musepi/logs/bg-1.log");
				expect(joined).toContain("4 sub-calls omitted (40 total)");
				expect(joined).not.toContain("\t");
			}
		}
	});
});

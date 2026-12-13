import { describe, expect, test } from "bun:test";
import type { AgentTool, AgentToolContext, AgentToolResult } from "@musepi/pi-agent-core";
import type { Settings } from "../src/config/settings";
import type { ExecutorBackend, ExecutorBackendExecOptions, ExecutorBackendResult } from "../src/eval/backend";
import { callSessionTool } from "../src/eval/js/tool-bridge";
import { ExtensionToolWrapper } from "../src/extensibility/extensions/wrapper";
import type { ToolSession } from "../src/tools";
import { BUILTIN_TOOLS } from "../src/tools";
import { RUN_CODE_TOOL_ALLOWLIST, RunCodeTool, truncateRunCodeOutput } from "../src/tools/run-code";

function settings(values: Record<string, unknown> = {}): Settings {
	return { get: (key: string) => values[key] } as unknown as Settings;
}

function stubSession(over: Partial<ToolSession> = {}): ToolSession {
	return {
		cwd: "/repo",
		settings: settings(),
		...over,
	} as unknown as ToolSession;
}

function recordingTool(name: string, onExecute?: () => void): AgentTool<never, unknown> {
	return {
		name,
		description: name,
		parameters: { type: "object", properties: {} } as never,
		execute: async (): Promise<AgentToolResult<unknown, never>> => {
			onExecute?.();
			return { content: [{ type: "text", text: `${name} ok` }] };
		},
	} as unknown as AgentTool<never, unknown>;
}

function fakeBackend(output: string): { backend: ExecutorBackend; seen: ExecutorBackendExecOptions[] } {
	const seen: ExecutorBackendExecOptions[] = [];
	const backend: ExecutorBackend = {
		id: "js",
		label: "JS",
		highlightLang: "javascript",
		isAvailable: async () => true,
		execute: async (_code: string, opts: ExecutorBackendExecOptions): Promise<ExecutorBackendResult> => {
			seen.push(opts);
			return {
				output,
				exitCode: 0,
				cancelled: false,
				truncated: false,
				artifactId: undefined,
				totalLines: output.split("\n").length,
				totalBytes: output.length,
				outputLines: output.split("\n").length,
				outputBytes: output.length,
				displayOutputs: [],
			};
		},
	};
	return { backend, seen };
}

describe("run_code allowlist gate (bridge)", () => {
	const allowlist = new Set<string>(RUN_CODE_TOOL_ALLOWLIST);

	test("refuses a non-listed tool before lookup", async () => {
		let executions = 0;
		const session = { getToolByName: () => recordingTool("task", () => executions++) } as unknown as ToolSession;
		const call = callSessionTool("task", {}, { session, toolAllowlist: allowlist });
		await expect(call).rejects.toThrow('tool "task" is not callable inside run_code');
		expect(executions).toBe(0);
	});

	test("refuses the internal agent bridge under the channel allowlist", async () => {
		const session = { getToolByName: () => recordingTool("__agent__") } as unknown as ToolSession;
		const call = callSessionTool("__agent__", { prompt: "x" }, { session, toolAllowlist: allowlist });
		await expect(call).rejects.toThrow("not callable inside run_code");
	});

	test("allows listed program tools and mcp__* tools", async () => {
		const session = {
			getToolByName: (name: string) => recordingTool(name),
		} as unknown as ToolSession;
		await expect(callSessionTool("read", { path: "a.txt" }, { session, toolAllowlist: allowlist })).resolves.toBe(
			"read ok",
		);
		await expect(callSessionTool("mcp__srv__do", {}, { session, toolAllowlist: allowlist })).resolves.toBe(
			"mcp__srv__do ok",
		);
	});

	test("inner write still faces the approval gate (always-ask denies)", async () => {
		let executions = 0;
		const runner = {
			consumeToolCallEmitted: () => false,
			hasHandlers: () => false,
			hasUI: () => true,
			getUIContext: () => ({ select: async () => "Deny" }),
			emit: async () => {},
			emitToolResult: async () => undefined,
			sessionId: "",
		} as unknown as ConstructorParameters<typeof ExtensionToolWrapper>[1];
		const wrapped = new ExtensionToolWrapper(
			recordingTool("write", () => executions++),
			runner,
		);
		const session = { getToolByName: () => wrapped } as unknown as ToolSession;
		const call = callSessionTool(
			"write",
			{ path: "a.txt", content: "x" },
			{
				session,
				toolAllowlist: allowlist,
				context: { settings: settings({ "tools.approvalMode": "always-ask" }) } as AgentToolContext,
			},
		);
		await expect(call).rejects.toThrow("denied by user");
		expect(executions).toBe(0);
	});
});

describe("truncateRunCodeOutput", () => {
	test("caps at 8000 code points, astral characters count once", () => {
		const text = "😀".repeat(9000);
		const result = truncateRunCodeOutput(text);
		expect(result.truncated).toBe(true);
		expect(result.totalCodePoints).toBe(9000);
		expect([...result.text].length).toBeGreaterThan(8000);
		expect([...result.text].slice(0, 8000).every(ch => ch === "😀")).toBe(true);
		expect(result.text).toContain("truncated");
	});

	test("short output passes through untouched", () => {
		expect(truncateRunCodeOutput("hello")).toEqual({ text: "hello", truncated: false, totalCodePoints: 5 });
	});
});

describe("RunCodeTool", () => {
	test("factory offers the tool only when the channel is on", async () => {
		const off = stubSession();
		expect(await BUILTIN_TOOLS.run_code(off)).toBeNull();
		const on = stubSession({ codeModeChannel: true });
		const tool = await BUILTIN_TOOLS.run_code(on);
		expect(tool?.name).toBe("run_code");
	});

	test("execute refuses when the channel flag is off (defense in depth)", async () => {
		const { backend, seen } = fakeBackend("hi");
		const tool = new RunCodeTool(stubSession(), { backend });
		await expect(tool.execute("id", { code: "1" })).rejects.toThrow("not enabled");
		expect(seen.length).toBe(0);
	});

	test("forwards allowlist + caller context to the backend and truncates the result", async () => {
		const { backend, seen } = fakeBackend("😀".repeat(9000));
		const session = stubSession({ codeModeChannel: true });
		const tool = new RunCodeTool(session, { backend });
		const context = { settings: settings({ "tools.approvalMode": "review" }) } as AgentToolContext;
		const result = await tool.execute("id", { code: "await tools.bash({})" }, undefined, undefined, context);
		expect(seen.length).toBe(1);
		expect(seen[0]?.toolAllowlist).toBeDefined();
		for (const name of RUN_CODE_TOOL_ALLOWLIST) expect(seen[0]?.toolAllowlist?.has(name)).toBe(true);
		expect(seen[0]?.context).toBe(context);
		expect(seen[0]?.session).toBe(session);
		const text = (result.content[0] as { text: string }).text;
		expect([...text].slice(0, 8000).every(ch => ch === "😀")).toBe(true);
		expect(result.details?.truncated).toBe(true);
		expect(result.details?.totalCodePoints).toBe(9000);
	});
});

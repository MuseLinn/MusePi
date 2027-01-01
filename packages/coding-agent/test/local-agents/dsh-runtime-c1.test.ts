import { describe, expect, it } from "bun:test";
import * as os from "node:os";
import { spawn } from "@musepi/pi-utils/ptree";
import { SETTINGS_SCHEMA } from "../../src/config/settings-schema";
import { builtinLocalAgent } from "../../src/local-agents/registry";
import { createDshExecutor, parseDshEvent } from "../../src/plugins/subagent/subagent-dsh/index";
import type { ExternalProcessFactory } from "../../src/task/external-cli";
import type { ExternalSubagentContext } from "../../src/task/types";

describe("Phase C1: dsh ACP engine, runtime.defaultEngine setting, and subagent-dsh", () => {
	it("registers dsh as an ACP local agent using --profile acp", () => {
		const engine = builtinLocalAgent("dsh");
		expect(engine).toBeDefined();
		expect(engine?.name).toBe("DeepSeek Harness");
		expect(engine?.kind).toBe("acp");
		expect(engine?.driver).toBe("acp");
		expect(engine?.command).toBe("dsh");
		expect(engine?.args).toEqual(["--profile", "acp"]);
		expect(engine?.credentialPaths).toEqual([".dsh/credentials.yaml"]);
		expect(engine?.release).toEqual({ kind: "npm", package: "@deepseek-ai/dsh" });
		expect(engine?.install?.managed).toEqual({ kind: "npm", package: "@deepseek-ai/dsh", bin: "dsh" });
	});

	it("declares runtime.defaultEngine in SETTINGS_SCHEMA under interaction/Agent", () => {
		const entry = (
			SETTINGS_SCHEMA as Record<
				string,
				{ type?: string; values?: readonly string[]; default?: unknown; ui?: Record<string, unknown> }
			>
		)["runtime.defaultEngine"];
		expect(entry).toBeDefined();
		expect(entry?.type).toBe("enum");
		expect(entry?.values).toEqual(["musepi", "dsh"]);
		expect(entry?.default).toBe("musepi");
		expect(entry?.ui?.tab).toBe("interaction");
		expect(entry?.ui?.group).toBe("Agent");
	});

	it("parses headless JSONL events accurately", () => {
		expect(parseDshEvent({ type: "text", text: "partial" })).toEqual({ text: "partial" });
		expect(parseDshEvent({ type: "final", text: "done answer" })).toEqual({ final: "done answer" });
		expect(parseDshEvent({ type: "tool_call", tool: "read" })).toEqual({ currentTool: "read" });
		expect(parseDshEvent({ type: "error", message: "boom" })).toEqual({ error: "DeepSeek Harness: boom" });
		expect(parseDshEvent({ type: "status", phase: "step_start" })).toBeUndefined();
	});

	it("invokes dsh --profile headless --json --approval-policy never and returns final output", async () => {
		let capturedCommand: string[] = [];
		const script = [
			'console.log(JSON.stringify({ type: "session", sessionId: "sess-1" }));',
			'console.log(JSON.stringify({ type: "tool_call", tool: "bash" }));',
			'console.log(JSON.stringify({ type: "text", text: "running..." }));',
			'console.log(JSON.stringify({ type: "final", sessionId: "sess-1", reason: "completed", text: "all tests passed" }));',
		].join(" ");
		const factory: ExternalProcessFactory = (command, options) => {
			capturedCommand = command;
			return spawn([process.execPath, "-e", script], {
				cwd: options.cwd,
				env: options.env,
				stdin: options.stdin,
				signal: options.signal,
			});
		};

		const executor = createDshExecutor({ permissionMode: "workspace-write" }, factory);
		const controller = new AbortController();
		const result = await executor({
			options: {
				cwd: os.tmpdir(),
				task: "run unit tests",
				index: 0,
				id: "task-1",
				agent: { name: "dsh", description: "dsh", systemPrompt: "" },
			},
			signal: controller.signal,
			report: () => {},
		} as unknown as ExternalSubagentContext);

		expect(capturedCommand.slice(0, 8)).toEqual([
			"dsh",
			"--profile",
			"headless",
			"--json",
			"--approval-policy",
			"never",
			"--permission-mode",
			"workspace-write",
		]);
		expect(capturedCommand[8]).toContain("run unit tests");
		expect(result.exitCode).toBe(0);
		expect(result.output).toBe("all tests passed");
	});
});

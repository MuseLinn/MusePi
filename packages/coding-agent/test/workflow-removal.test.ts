import { describe, expect, it } from "bun:test";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import { BUILTIN_TOOL_NAMES } from "../src/tools/builtin-names";

describe("workflow tool removal", () => {
	it("is absent from the built-in vocabulary and every default tool slate while eval and task remain", async () => {
		expect(BUILTIN_TOOL_NAMES as readonly string[]).not.toContain("workflow");
		const settings = Settings.isolated({ "computer.enabled": true } as never);
		const session = { cwd: "/tmp", settings, enableLsp: false } as unknown as ToolSession;
		const tools = (await createTools(session)).map(tool => tool.name);
		expect(tools).not.toContain("workflow");
		expect(tools).toContain("eval");
		expect(tools).toContain("task");
	});

	it("workflowz stays a magic keyword backed by eval/task, not a workflow tool", async () => {
		const { WORKFLOW_NOTICE } = await import("../src/modes/workflow");
		expect(WORKFLOW_NOTICE).toContain("workflowz");
		expect(WORKFLOW_NOTICE).toContain("eval");
	});
});

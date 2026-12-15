/**
 * Bot vs workbench prompt lanes (W345): structured assemble() evidence —
 * the delegation (task) tool section must not appear in the bot lane,
 * workbench-only slash commands must not be advertised there, and the
 * team section must describe the message_bot busy-lane defaults.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BOT_DENIED_TOOL_NAMES } from "../src/bots/lane-policy";
import { renderBotTeamSection } from "../src/bots/team-prompt";
import { registerDelegationPrompts } from "../src/plugins/delegate/delegation/prompts";
import { registerComputerPrompts } from "../src/plugins/io/computer/prompts";
import { PromptHost } from "../src/prompts/host";
import { buildSystemPrompt } from "../src/system-prompt";

const WORKBENCH_TOOLS = ["read", "bash", "edit", "write", "grep", "glob", "task", "workflow", "computer"];
const BOT_TOOLS = WORKBENCH_TOOLS.filter(tool => !BOT_DENIED_TOOL_NAMES.includes(tool));

function assembleHostSectionNames(activeTools: string[]): string[] {
	const host = new PromptHost();
	registerDelegationPrompts(host as never);
	registerComputerPrompts(host as never);
	const toolRefs = Object.fromEntries(activeTools.map(name => [name, name]));
	const assembly = host.assemble({
		activeTools,
		context: {
			toolRefs,
			eagerTasks: true,
			eagerTasksAlways: false,
			useCodexTaskPrompt: false,
			taskBatch: true,
			scoutAvailable: true,
			taskIrcEnabled: true,
			MAX_CONCURRENCY: 4,
		},
	});
	host.close();
	return assembly.sections.map(section => section.name);
}

describe("prompt host lane gating", () => {
	it("workbench lane carries the delegation tool section", () => {
		expect(assembleHostSectionNames(WORKBENCH_TOOLS)).toContain("tool:task");
	});

	it("bot lane (task denied) drops the delegation section but keeps computer guidance", () => {
		const names = assembleHostSectionNames(BOT_TOOLS);
		expect(names).not.toContain("tool:task");
		expect(names).toContain("tool:computer");
	});
});

describe("base prompt workbench command lines (W345)", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-lanes-"));
	const base = {
		cwd: tempDir,
		contextFiles: [],
		skills: [],
		rules: [],
		toolNames: BOT_TOOLS,
		workspaceTree: { rootPath: tempDir, rendered: "", truncated: false, totalLines: 0, agentsMdFiles: [] },
	};

	it("hideWorkbenchCommands removes /goal, /vibe, /tan and keeps the rest", async () => {
		const { systemPrompt } = await buildSystemPrompt({ ...base, hideWorkbenchCommands: true });
		const text = systemPrompt.join("\n");
		expect(text).not.toContain("`/goal`");
		expect(text).not.toContain("`/vibe`");
		expect(text).not.toContain("`/tan`");
		expect(text).toContain("`/plan`");
		expect(text).toContain("`/loop`");
		expect(text).toContain("`/computer`");
	});

	it("defaults keep the full slash-command list", async () => {
		const { systemPrompt } = await buildSystemPrompt(base);
		const text = systemPrompt.join("\n");
		expect(text).toContain("`/goal`");
		expect(text).toContain("`/vibe`");
		expect(text).toContain("`/tan`");
	});
});

describe("team section busy-lane guidance", () => {
	it("describes the when=queue default and steered ask marking", () => {
		const text = renderBotTeamSection({
			bot: { id: "alice", name: "Alice", main: false },
			bots: [{ id: "alice", name: "Alice" }],
			groups: [],
		});
		expect(text).toContain('when: "queue"');
		expect(text).toContain('when: "now"');
		expect(text).toContain("steered: true");
	});
});

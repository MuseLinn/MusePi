import { afterEach, describe, expect, it, vi } from "bun:test";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { ExtensionRunner } from "@musepi/pi-coding-agent/extensibility/extensions/runner";
import type { Extension, ExtensionRuntime } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { TaskTool } from "@musepi/pi-coding-agent/task";
import * as discoveryModule from "@musepi/pi-coding-agent/task/discovery";
import { resolveEffectiveSubagentPolicy } from "@musepi/pi-coding-agent/task/structured-subagent";
import {
	type AgentDefinition,
	normalizeSubagentDefinition,
	type SubagentDefinition,
} from "@musepi/pi-coding-agent/task/types";
import type { ToolSession } from "@musepi/pi-coding-agent/tools";

/**
 * The record `ctx.subagents` writes is what the runner reads, so these cases seed
 * that record instead of calling a runner-side registration verb.
 */
function createRunner(defs: SubagentDefinition[] = []): { runner: ExtensionRunner; extension: Extension } {
	const subagents = new Map(
		defs.map(def => {
			const agent = normalizeSubagentDefinition(def);
			return [agent.name, agent] as const;
		}),
	);
	const extension = { path: "test-plugin", resolvedPath: "test-plugin/index.ts", subagents } as unknown as Extension;
	const runtime = { flagValues: new Map(), pendingProviderRegistrations: [] } as unknown as ExtensionRuntime;
	const runner = new ExtensionRunner([extension], runtime, "/tmp", { getCwd: () => "/tmp" } as never, {} as never);
	return { runner, extension };
}

function createSession(extensionRunner?: ExtensionRunner): ToolSession {
	return {
		cwd: "/tmp",
		hasUI: false,
		settings: Settings.isolated({}),
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		extensionRunner,
	} as unknown as ToolSession;
}

const externalAgent: AgentDefinition = {
	name: "codex",
	description: "Experimental Codex subagent",
	systemPrompt: "",
	source: "extension",
	external: async () => ({ output: "done" }),
};

afterEach(() => vi.restoreAllMocks());

describe("external subagent registration", () => {
	it("accepts an external executor without a local system prompt", () => {
		const { runner } = createRunner([
			{ name: "codex", description: "Experimental Codex subagent", external: async () => ({ output: "done" }) },
		]);
		expect(runner.listRegisteredSubagents()).toHaveLength(1);
		expect(runner.listRegisteredSubagents()[0]).toMatchObject({ systemPrompt: "", source: "extension" });
	});

	it("keeps the local system-prompt requirement for ordinary agents", () => {
		expect(() =>
			normalizeSubagentDefinition({ name: "local", description: "Local agent", systemPrompt: "" }),
		).toThrow("non-empty systemPrompt");
	});

	it("publishes registered agents in the live task description and drops them with the record", async () => {
		vi.spyOn(discoveryModule, "discoverAgents").mockResolvedValue({ agents: [], projectAgentsDir: null });
		const { runner, extension } = createRunner();
		const tool = await TaskTool.create(createSession(runner));
		const agent = normalizeSubagentDefinition({
			name: "codex",
			description: "Experimental Codex subagent",
			external: async () => ({ output: "done" }),
		});
		extension.subagents.set(agent.name, agent);
		expect(tool.description).toContain("Experimental Codex subagent");
		extension.subagents.delete(agent.name);
		expect(tool.description).not.toContain("Experimental Codex subagent");
	});

	it("rejects local-only controls before starting an external agent", async () => {
		vi.spyOn(discoveryModule, "discoverAgents").mockResolvedValue({ agents: [], projectAgentsDir: null });
		const session = createSession(createRunner().runner);
		session.extensionRunner!.listRegisteredSubagents = () => [externalAgent];
		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				assignment: "Do work",
				agent: "codex",
				model: "openai/gpt-5",
			}),
		).rejects.toThrow("does not support model overrides");
	});
});

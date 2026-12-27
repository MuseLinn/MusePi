import { afterEach, describe, expect, it } from "bun:test";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../../test/helpers/isolate-agent-dir";
import { BotService } from "../daemon/services/bot-service";
import { bindableEngines, normalizeSessionEngineInput, validateEngineBinding } from "../local-agents/binding";
import { type BotTeamHandle, createCreateBotTool, createListBotModelsTool } from "../tools/bot-team";
import { writeBot } from "./store";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function run(tool: CustomTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	const result = (await tool.execute("call", args as never, undefined, {} as never, undefined)) as {
		content: Array<{ text: string }>;
	};
	return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

function stubHandle(overrides: Partial<BotTeamHandle> = {}): BotTeamHandle {
	const base = {
		sender: () => "chief",
		isMain: () => true,
		roster: () => ({ bots: [{ id: "chief", name: "Chief", main: true }], groups: [], sections: [] }),
		resolveBot: () => ({ error: "not found" }),
		resolveGroup: () => ({ error: "not found" }),
		createBot: (input: { name: string; engine?: string }) => ({
			botId: "created-bot",
			name: input.name,
			...(input.engine ? { engine: input.engine } : {}),
		}),
		createGroup: () => ({ error: "unused" }),
		updateGroup: () => ({ error: "unused" }),
		groupTodo: () => ({ error: "unused" }),
		groupTask: () => ({ error: "unused" }),
		deleteGroup: async () => ({ error: "unused" }),
		stopBot: async () => ({ error: "unused" }),
		postToGroup: async () => ({ spoke: [], failed: [] }),
		listBotModels: async () => [
			{
				ref: "opencode-zen/muse-ember-1.1",
				name: "Muse Ember 1.1",
				provider: "opencode-zen",
				providerLabel: "OpenCode Zen",
				efforts: ["low", "high"],
			},
		],
		listLocalEngines: async () => [
			{ route: "local:opencode", id: "opencode", name: "OpenCode", kind: "acp" },
			{ route: "local:claude", id: "claude", name: "Claude Code", kind: "claude" },
		],
		getBot: () => ({ error: "unused" }),
		updateBot: () => ({ error: "unused" }),
		delegateBot: () => ({ error: "unused" }),
		listWorks: () => [],
		cancelWork: async () => ({ error: "unused" }),
		askDelegator: async () => ({ error: "unused" }),
		answerWork: () => ({ error: "unused" }),
		abandonWork: async () => ({ error: "unused" }),
		resumeWork: () => ({ error: "unused" }),
		listBotTemplates: () => [],
	};
	return Object.assign(base, overrides) as unknown as BotTeamHandle;
}

describe("create_bot & list_bot_models local engine contract", () => {
	it("create_bot schema exposes engine and omits preset", () => {
		const createTool = createCreateBotTool(stubHandle());
		const jsonSchema = createTool.parameters.toJsonSchema() as { properties?: Record<string, unknown> };
		expect(jsonSchema.properties).toBeDefined();
		expect("engine" in (jsonSchema.properties ?? {})).toBe(true);
		expect("preset" in (jsonSchema.properties ?? {})).toBe(false);
	});

	it("create_bot forwards engine to host and returns it in the result", async () => {
		const seen: Array<Record<string, unknown>> = [];
		const tool = createCreateBotTool(
			stubHandle({
				createBot: input => {
					seen.push(input as Record<string, unknown>);
					return { botId: "xiaolan", name: input.name, engine: input.engine };
				},
			}),
		);
		const res = await run(tool, { name: "小蓝", engine: "local:opencode" });
		expect(res.ok).toBe(true);
		expect(res.bot).toEqual({ botId: "xiaolan", name: "小蓝", engine: "local:opencode" });
		expect(seen[0]?.engine).toBe("local:opencode");
		expect("preset" in (seen[0] ?? {})).toBe(false);
	});

	it("list_bot_models returns detected local engines alongside models", async () => {
		const tool = createListBotModelsTool(stubHandle());
		const res = await run(tool, {});
		expect(res.ok).toBe(true);
		expect(res.engines).toEqual([
			{ route: "local:opencode", id: "opencode", name: "OpenCode", kind: "acp" },
			{ route: "local:claude", id: "claude", name: "Claude Code", kind: "claude" },
		]);
	});

	it("normalizes and validates local engine bindings for create_bot", () => {
		const engines = bindableEngines({ builtinExecutable: cmd => cmd === "opencode" });
		const normalized = normalizeSessionEngineInput({ engine: "opencode" });
		expect(normalized).toBe("local:opencode");
		expect(validateEngineBinding(normalized, engines)).toEqual({ engineId: "opencode", kind: "acp" });
		expect(() => validateEngineBinding("local:nonexistent-cli-xyz", engines)).toThrow(
			'unknown local agent "nonexistent-cli-xyz"',
		);
	});
});

describe("BotService.checkUpsertPreset", () => {
	it("rejects unavailable presets on create or change, but allows keeping an unchanged stored preset", async () => {
		const agentDir = await isolateAgentDirForTest("bot-upsert-preset-");
		cleanups.push(() => restoreAgentDirForTest(agentDir));
		const service = new BotService(agentDir, {
			botSession: () => null,
			deleteSession: async () => {},
			presetUsable: async id => id === "chat" || id === "work",
		});

		await expect(service.checkUpsertPreset({ id: "blue", name: "Blue", preset: "coder" })).rejects.toThrow(
			'bot.upsert: preset "coder" is not available',
		);

		await expect(service.checkUpsertPreset({ id: "blue", name: "Blue", preset: "work" })).resolves.toBeUndefined();

		// Legacy/stale bot already stored with an unavailable preset can still be
		// renamed or edited when its preset is not changed.
		writeBot({ id: "legacy", name: "Legacy", preset: "coder" }, agentDir);
		await expect(
			service.checkUpsertPreset({ id: "legacy", name: "Legacy Renamed", preset: "coder" }),
		).resolves.toBeUndefined();

		// Changing it to a different unavailable preset is rejected.
		await expect(service.checkUpsertPreset({ id: "legacy", name: "Legacy", preset: "nonexistent" })).rejects.toThrow(
			'bot.upsert: preset "nonexistent" is not available',
		);
	});
});

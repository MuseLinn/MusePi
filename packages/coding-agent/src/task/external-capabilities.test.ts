import { describe, expect, test } from "bun:test";
import type { ToolSession } from "../tools/contract";
import { resolveEffectiveSubagentPolicy, runStructuredSubagent } from "./structured-subagent";
import { type AgentDefinition, type ExternalSubagentContext, normalizeSubagentDefinition } from "./types";

function makeMockSession(agents: AgentDefinition[], settingsOverrides: Record<string, unknown> = {}): ToolSession {
	const settingsValues: Record<string, unknown> = {
		"task.maxRecursionDepth": 3,
		"task.disabledAgents": [],
		"task.agentModelOverrides": {},
		"task.isolation.mode": "worktree",
		"task.isolation.merge": "patch",
		"task.isolation.apply": true,
		"task.enableLsp": false,
		"task.maxRuntimeMs": 0,
		...settingsOverrides,
	};
	return {
		cwd: process.cwd(),
		getSessionFile: () => null,
		getArtifactsDir: () => null,
		getSessionId: () => "sess-ext-cap-test",
		getSessionSpawns: () => "*",
		extensionRunner: { listRegisteredSubagents: () => agents },
		getPlanModeState: () => undefined,
		settings: {
			get: (key: string) => settingsValues[key],
			getModelRole: () => undefined,
		},
	} as unknown as ToolSession;
}

describe("task/externalCapabilities", () => {
	test("normalizeSubagentDefinition validates externalCapabilities flags", () => {
		const valid = normalizeSubagentDefinition({
			name: "ext-cap",
			description: "Capable external agent",
			external: async () => ({ output: "ok" }),
			externalCapabilities: { model: true, effort: true, schema: true, isolation: true },
		});
		expect(valid.externalCapabilities).toEqual({
			model: true,
			effort: true,
			schema: true,
			isolation: true,
		});

		expect(() =>
			normalizeSubagentDefinition({
				name: "bad-cap",
				description: "Invalid capabilities",
				external: async () => ({ output: "ok" }),
				externalCapabilities: { model: "yes" as unknown as boolean },
			}),
		).toThrow('field "externalCapabilities.model" must be a boolean');
	});

	test("legacy external agents without externalCapabilities remain fail-closed", async () => {
		const legacyAgent: AgentDefinition = {
			name: "ext-legacy",
			description: "Legacy external agent",
			systemPrompt: "",
			external: async () => ({ output: "ok" }),
			source: "extension",
		};
		const session = makeMockSession([legacyAgent]);

		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				agent: "ext-legacy",
				assignment: "do work",
				model: "claude-sonnet-4-5",
			}),
		).rejects.toThrow("does not support model overrides");

		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				agent: "ext-legacy",
				assignment: "do work",
				effort: "hi",
			}),
		).rejects.toThrow("does not support effort overrides");

		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				agent: "ext-legacy",
				assignment: "do work",
				outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
			}),
		).rejects.toThrow("does not support output schemas");

		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				agent: "ext-legacy",
				assignment: "do work",
				isolation: { requested: true },
			}),
		).rejects.toThrow("does not support isolated worktrees");
	});

	test("capability-declared external agent honors model, effort, schema, and isolation preflight", async () => {
		let capturedContext: ExternalSubagentContext | undefined;
		const capableAgent: AgentDefinition = {
			name: "ext-capable",
			description: "Capable external agent",
			systemPrompt: "",
			external: async ctx => {
				capturedContext = ctx;
				return { output: JSON.stringify({ status: "green", score: 98 }) };
			},
			externalCapabilities: {
				model: true,
				effort: true,
				schema: true,
				isolation: true,
			},
			source: "extension",
		};
		const session = makeMockSession([capableAgent]);

		const policy = await resolveEffectiveSubagentPolicy({
			session,
			invocationKind: "task",
			agent: "ext-capable",
			assignment: "inspect repo",
			model: "claude-sonnet-4-5",
			effort: "hi",
			outputSchema: { type: "object", properties: { status: { type: "string" } } },
			isolation: { requested: true },
		});
		expect(policy.isIsolated).toBe(true);
		expect(policy.schema.source).toBe("caller");
		expect(policy.modelOverride).toEqual(["claude-sonnet-4-5"]);

		// End-to-end non-isolated execution verifies option forwarding + structuredOutput parsing
		const run = await runStructuredSubagent({
			session,
			invocationKind: "task",
			agent: "ext-capable",
			assignment: "return json",
			model: "claude-sonnet-4-5",
			effort: "hi",
			outputSchema: { type: "object", properties: { status: { type: "string" }, score: { type: "number" } } },
		});
		expect(run.result.exitCode).toBe(0);
		expect(capturedContext?.options.effort).toBe("hi");
		expect(capturedContext?.options.modelOverride).toEqual(["claude-sonnet-4-5"]);
		expect(capturedContext?.options.outputSchema).toEqual({
			type: "object",
			properties: { status: { type: "string" }, score: { type: "number" } },
		});
		expect(run.result.structuredOutput).toMatchObject({
			source: "caller",
			status: "valid",
			data: { status: "green", score: 98 },
		});
	});
});

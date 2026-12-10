import { describe, expect, it } from "bun:test";
import { ExtensionRunner } from "../extensibility/extensions/runner";
import type { Extension } from "../extensibility/extensions/types";
import type { ToolSession } from "../tools/index";
import { resolveEffectiveSubagentPolicy } from "./structured-subagent";
import { normalizeSubagentDefinition, type SubagentDefinition } from "./types";

/**
 * Extension-contributed subagent types: definition validation, the runner's live
 * read of each plugin record, and resolution precedence through
 * `resolveEffectiveSubagentPolicy` with a stub session.
 *
 * Registration itself belongs to `ctx.subagents` (the Cordis service); these
 * cases seed the record that service writes, which is what the runner reads.
 */

/** A plugin record carrying the definitions a mounted plugin registered. */
function extensionWith(defs: SubagentDefinition[] = []): Extension {
	const subagents = new Map(
		defs.map(def => {
			const agent = normalizeSubagentDefinition(def);
			return [agent.name, agent] as const;
		}),
	);
	return { path: "test-plugin", resolvedPath: "test-plugin/index.ts", subagents } as unknown as Extension;
}

function testRunner(...defs: SubagentDefinition[]): ExtensionRunner {
	const runtime = {
		eventErrorSink: undefined as unknown,
		awaitPendingRegistrations: undefined as unknown,
		handlerExecutor: undefined as unknown,
	};
	return new ExtensionRunner([extensionWith(defs)], runtime as never, "/tmp", null as never, null as never);
}

function def(name: string): SubagentDefinition {
	return { name, description: `${name} reviewer`, systemPrompt: `You review ${name}.` };
}

function stubSettings(entries: Array<[string, unknown]> = []): Record<string, unknown> {
	const store = new Map<string, unknown>([
		["task.maxRecursionDepth", 2],
		["task.disabledAgents", []],
		["task.agentModelOverrides", {}],
		["task.isolation.mode", "none"],
		["async.enabled", false],
		...entries,
	]);
	return {
		get: (key: string) => store.get(key),
		getModelRole: () => "",
	};
}

function stubSession(extra: Record<string, unknown> = {}): ToolSession {
	return {
		cwd: "/tmp/musepi-registered-agents-test",
		taskDepth: 0,
		getSessionSpawns: () => "*",
		settings: stubSettings(),
		...extra,
	} as unknown as ToolSession;
}

describe("normalizeSubagentDefinition", () => {
	it("validates names and required text", () => {
		expect(() => normalizeSubagentDefinition({ ...def(""), description: "d", systemPrompt: "s" })).toThrow(
			/non-empty name/,
		);
		expect(() => normalizeSubagentDefinition({ ...def("x"), description: "  " })).toThrow(/description/);
		expect(() => normalizeSubagentDefinition({ ...def("x"), systemPrompt: "" })).toThrow(/systemPrompt/);
		expect(() => normalizeSubagentDefinition({ ...def("x"), tools: "read" as unknown as string[] })).toThrow(
			/must be an array/,
		);
	});

	it("stamps extension provenance", () => {
		expect(normalizeSubagentDefinition(def("rev")).source).toBe("extension");
	});
});

describe("listRegisteredSubagents", () => {
	it("reads each plugin record live and copies the definitions", () => {
		const runner = testRunner(def("rev"), def("audit"));
		const listed = runner.listRegisteredSubagents();
		expect(listed.map(agent => agent.name)).toEqual(["rev", "audit"]);
		expect(listed.every(agent => agent.source === "extension")).toBe(true);
		// A copy: the runner never hands out the record's own object.
		expect(listed[0]).not.toBe(runner.listRegisteredSubagents()[0]);
	});
});

describe("resolveEffectiveSubagentPolicy with registered types", () => {
	it("resolves a registered-only name with extension source", async () => {
		const runner = testRunner(def("registered-reviewer-xyz"));
		const session = stubSession({
			extensionRunner: runner,
		});
		const policy = await resolveEffectiveSubagentPolicy({
			session,
			invocationKind: "task",
			assignment: "review this",
			agent: "registered-reviewer-xyz",
		});
		expect(policy.agent.name).toBe("registered-reviewer-xyz");
		expect(policy.agent.source).toBe("extension");
	});

	it("prefers registered types over same-named files and lists them when unknown", async () => {
		const runner = testRunner(def("task"));
		const session = stubSession({ extensionRunner: runner });
		const policy = await resolveEffectiveSubagentPolicy({
			session,
			invocationKind: "task",
			assignment: "x",
			agent: "task",
		});
		// "task" is also a bundled agent; the explicit registration wins.
		expect(policy.agent.source).toBe("extension");

		await expect(
			resolveEffectiveSubagentPolicy({
				session: stubSession(),
				invocationKind: "task",
				assignment: "x",
				agent: "no-such-agent-xyz",
			}),
		).rejects.toThrow(/Unknown agent/);
	});

	it("applies disabledAgents to registered types", async () => {
		const runner = testRunner(def("gated-xyz"));
		const session = stubSession({
			extensionRunner: runner,
			settings: stubSettings([["task.disabledAgents", ["gated-xyz"]]]),
		});
		await expect(
			resolveEffectiveSubagentPolicy({
				session,
				invocationKind: "task",
				assignment: "x",
				agent: "gated-xyz",
			}),
		).rejects.toThrow(/disabled in settings/);
	});
});

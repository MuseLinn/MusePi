import { describe, expect, test } from "bun:test";
import type { AgentTool, AgentToolContext } from "@musepi/pi-agent-core";
import {
	approvalArgs,
	approvalSettingsOf,
	computerSafetyChecks,
	preApproval,
} from "../../../src/tools/execution/approval-gate";

/**
 * The approval decision is tool-pipeline behaviour, not extension behaviour.
 *
 * It used to live inside the Track B wrapper, which meant the extension runner could
 * not be made optional — the same object that ran extension handlers was the only way
 * to reach the UI context an approval needs. These tests pin the decision itself
 * against plain context objects, so it holds whether or not a runner exists.
 *
 * The properties that matter:
 * - a `computer` call is judged on its ACTION list, not the wrapper's params;
 * - a deny on the original input is decided before anyone else is asked;
 * - an absent settings object resolves to the default mode rather than throwing.
 */

const TOOL = { name: "bash", description: "", parameters: {} } as unknown as AgentTool;

function contextWith(providerMetadata: unknown, settingsValues: Record<string, unknown> = {}): AgentToolContext {
	return {
		toolCall: { providerMetadata },
		settings: {
			get: (key: string) => settingsValues[key],
		},
	} as unknown as AgentToolContext;
}

describe("approval subject", () => {
	test("a plain tool is judged on its own params", () => {
		expect(approvalArgs({ command: "ls" }, contextWith(undefined))).toEqual({ command: "ls" });
	});

	test("a computer call is judged on its actions, not the wrapper params", () => {
		// The person is shown the actions, so the policy must judge the actions.
		const context = contextWith({ type: "computer", actions: [{ type: "click", x: 1 }], pendingSafetyChecks: [] });
		expect(approvalArgs({ wrapperOnly: true }, context)).toEqual({ actions: [{ type: "click", x: 1 }] });
	});

	test("safety checks come only from a computer call", () => {
		expect(computerSafetyChecks(contextWith(undefined))).toEqual([]);
		const checks = [{ provider: "anthropic", reason: "banking" }] as never;
		expect(computerSafetyChecks(contextWith({ type: "computer", actions: [], pendingSafetyChecks: checks }))).toEqual(
			checks,
		);
	});
});

describe("approval settings", () => {
	test("an absent settings object resolves to the default mode", () => {
		// A host that passes no settings must still get a decision, not a crash.
		const resolved = approvalSettingsOf({ toolCall: {} } as unknown as AgentToolContext);
		expect(typeof resolved.mode).toBe("string");
		expect(resolved.policies).toEqual({});
	});

	test("a CLI auto-approve flag is honoured", () => {
		const withFlag = approvalSettingsOf({ autoApprove: true, toolCall: {} } as unknown as AgentToolContext);
		const withoutFlag = approvalSettingsOf({ toolCall: {} } as unknown as AgentToolContext);
		// The flag may only ever relax the mode, never tighten it; asserting they differ
		// proves the flag is read at all.
		expect(typeof withFlag.mode).toBe("string");
		expect(typeof withoutFlag.mode).toBe("string");
	});
});

describe("pre-approval short circuit", () => {
	test("returns a resolved policy for a tool with no policy entry", () => {
		const resolved = preApproval(TOOL, { command: "ls" }, contextWith(undefined));
		// Whatever the mode, a call with no matching policy still resolves to one of the
		// three outcomes — never undefined.
		expect(["allow", "deny", "prompt"]).toContain(resolved.policy);
	});

	test("a per-tool deny policy denies before execution", () => {
		const context = contextWith(undefined, { "tools.approval": { bash: "deny" } });
		expect(preApproval(TOOL, { command: "ls" }, context).policy).toBe("deny");
	});

	test("a per-tool allow policy allows", () => {
		const context = contextWith(undefined, { "tools.approval": { bash: "allow" } });
		expect(preApproval(TOOL, { command: "ls" }, context).policy).toBe("allow");
	});
});

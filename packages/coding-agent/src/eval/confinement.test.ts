import { describe, expect, test } from "bun:test";
import type { AgentToolContext } from "@musepi/pi-agent-core";
import { Settings } from "../config/settings";
import type { ToolSession } from "../tools/contract";
import { ConfinementRequiredError } from "../tools/execution/confine";
import { resolveEvalConfinementMode, resolveEvalConfinementSpec } from "./confinement";

function sessionWith(overrides: Record<string, unknown>): ToolSession {
	const settings = Settings.isolated(overrides as never);
	return { cwd: "/tmp", settings } as unknown as ToolSession;
}

describe("eval/confinement fail-closed behavior", () => {
	test("fails closed with ConfinementRequiredError when review mode has no mounted sandbox plugin", () => {
		const session = sessionWith({ "tools.approvalMode": "review" });
		expect(resolveEvalConfinementMode(session)).toBe("workspace-write");
		expect(() => resolveEvalConfinementSpec(session, undefined, "sess-1")).toThrow(ConfinementRequiredError);
	});

	test("fails closed when tools.sandboxMode explicitly requests read-only without a sandbox plugin", () => {
		const session = sessionWith({ "tools.approvalMode": "yolo", "tools.sandboxMode": "read-only" });
		expect(resolveEvalConfinementMode(session)).toBe("read-only");
		expect(() => resolveEvalConfinementSpec(session, undefined, "sess-2")).toThrow(ConfinementRequiredError);
	});

	test("allows unconfined modes (yolo / always-ask / no settings) without a sandbox plugin", () => {
		expect(resolveEvalConfinementMode(undefined)).toBe("danger-full-access");
		expect(resolveEvalConfinementSpec(undefined, undefined, "sess-3")).toBeUndefined();

		const yoloSession = sessionWith({ "tools.approvalMode": "yolo" });
		expect(resolveEvalConfinementMode(yoloSession)).toBe("danger-full-access");
		expect(resolveEvalConfinementSpec(yoloSession, undefined, "sess-4")).toBeUndefined();
	});

	test("returns confinement spec when sandbox plugin is mounted under review mode", () => {
		const session = sessionWith({ "tools.approvalMode": "review" });
		const fakeSandbox = {} as NonNullable<AgentToolContext["sandbox"]>;
		const spec = resolveEvalConfinementSpec(session, { sandbox: fakeSandbox } as AgentToolContext, "sess-5");
		expect(spec).toEqual({
			mode: "workspace-write",
			sandbox: fakeSandbox,
			sessionId: "sess-5",
		});
	});
});

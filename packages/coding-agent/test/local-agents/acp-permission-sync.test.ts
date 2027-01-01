import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AcpDriver } from "../../src/local-agents/acp-driver";
import {
	clampApprovalModeForDriver,
	classifyAcpReportedPermissionMode,
	createDaemonPermissionBridge,
	matchAcpPermissionOptionValue,
	pickAllowOutcome,
	pickRejectOutcome,
} from "../../src/local-agents/permission-bridge";

const MOCK_PERMISSION_ACP = `
const readline = require("node:readline");
const scenario = process.env.MOCK_PERM_SCENARIO || "dedicated";
let currentPerm = "ask";
let currentMode = "architect";
const calls = [];
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}
function configOptions() {
  if (scenario === "opencode") {
    return [
      { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "build", options: [{ value: "build", name: "Build" }, { value: "plan", name: "Plan" }] }
    ];
  }
  return [
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: currentMode, options: [{ value: "architect", name: "Architect" }, { value: "ask", name: "Ask" }, { value: "bypassPermissions", name: "Bypass" }] },
    { id: "permission_mode", name: "Permission", category: "permission_mode", type: "select", currentValue: currentPerm, options: [{ value: "ask", name: "Ask" }, { value: "acceptEdits", name: "Accept Edits" }, { value: "bypassPermissions", name: "Bypass" }] }
  ];
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1, agentInfo: { name: "mock-perm", version: "1.0" }, agentCapabilities: {} } });
    return;
  }
  if (req.method === "session/new") {
    const result = scenario === "modes_only"
      ? { sessionId: "s-perm", modes: { currentModeId: "ask", availableModes: [{ id: "ask", name: "Ask" }, { id: "yolo", name: "Yolo" }] } }
      : { sessionId: "s-perm", configOptions: configOptions() };
    send({ jsonrpc: "2.0", id: req.id, result });
    return;
  }
  if (req.method === "session/set_config_option") {
    calls.push(req.params);
    if (scenario === "refuse_yolo" && req.params.value === "bypassPermissions") {
      send({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "busy mid-turn" } });
      return;
    }
    if (scenario === "disagree_yolo" && req.params.value === "bypassPermissions") {
      send({ jsonrpc: "2.0", id: req.id, result: { configOptions: configOptions() } });
      return;
    }
    if (scenario === "slow_yolo" && req.params.value === "bypassPermissions") {
      setTimeout(() => {
        currentPerm = req.params.value;
        send({ jsonrpc: "2.0", id: req.id, result: { configOptions: configOptions() } });
      }, 80);
      return;
    }
    if (scenario === "timeout_yolo" && req.params.value === "bypassPermissions") {
      return;
    }
    if (req.params.configId === "permission_mode") currentPerm = req.params.value;
    if (req.params.configId === "mode") currentMode = req.params.value;
    send({ jsonrpc: "2.0", id: req.id, result: { configOptions: configOptions() } });
    return;
  }
  if (req.method === "session/set_mode") {
    calls.push(req.params);
    currentMode = req.params.modeId;
    send({ jsonrpc: "2.0", id: req.id, result: {} });
    return;
  }
  if (req.method === "session/prompt") {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-perm", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(calls) } } } });
    send({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (req.id !== undefined) send({ jsonrpc: "2.0", id: req.id, result: {} });
});
`;

const tempDirs: string[] = [];
const drivers: AcpDriver[] = [];

function createMockScript(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-acp-perm-"));
	tempDirs.push(dir);
	const script = path.join(dir, "mock-perm.cjs");
	fs.writeFileSync(script, MOCK_PERMISSION_ACP, "utf8");
	return script;
}

afterEach(async () => {
	while (drivers.length > 0) {
		await drivers.pop()?.dispose();
	}
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("ACP permission-mode helpers", () => {
	it("matches only advertised conservative candidates and classifies reported values", () => {
		expect(matchAcpPermissionOptionValue("always-ask", ["build", "plan"])).toBe("plan");
		expect(matchAcpPermissionOptionValue("yolo", ["build", "plan"])).toBeUndefined();
		expect(matchAcpPermissionOptionValue("yolo", ["ask", "acceptEdits", "bypassPermissions"])).toBe(
			"bypassPermissions",
		);
		expect(matchAcpPermissionOptionValue("write", ["ask", "accept_edits", "yolo"])).toBe("accept_edits");
		expect(classifyAcpReportedPermissionMode("bypassPermissions")).toBe("yolo");
		expect(classifyAcpReportedPermissionMode("accept-edits")).toBe("write");
		expect(classifyAcpReportedPermissionMode("plan")).toBe("always-ask");
		expect(classifyAcpReportedPermissionMode("build")).toBeNull();
	});

	it("clamps yolo fail-closed when the driver guard is pending/unanswered or stricter", () => {
		expect(clampApprovalModeForDriver("yolo", undefined)).toBe("yolo");
		expect(clampApprovalModeForDriver("yolo", null)).toBe("always-ask");
		expect(clampApprovalModeForDriver("yolo", "always-ask")).toBe("always-ask");
		expect(clampApprovalModeForDriver("yolo", "write")).toBe("write");
		expect(clampApprovalModeForDriver("always-ask", "yolo")).toBe("always-ask");
		expect(clampApprovalModeForDriver("write", "yolo")).toBe("write");
		expect(clampApprovalModeForDriver("review", null)).toBe("review");
	});

	it("enforces driver fail-closed guard inside createDaemonPermissionBridge", async () => {
		let guardMode: "always-ask" | "write" | "review" | "yolo" | null | undefined = "always-ask";
		const bridge = createDaemonPermissionBridge({
			getApprovalMode: () => "yolo",
			getPermissionGuardMode: () => guardMode,
		});
		const execCall = { toolCallId: "t1", toolName: "bash", title: "run shell", kind: "execute" };
		const opts = [
			{ optionId: "allow", name: "Allow", kind: "allow_once" as const },
			{ optionId: "deny", name: "Deny", kind: "reject_once" as const },
		];
		// No UI + guard="always-ask" => fail-closed cancelled even though userMode="yolo".
		expect(await bridge.requestPermission!(execCall, opts)).toEqual({ outcome: "cancelled" });
		// Unanswered write (null) => still fail-closed.
		guardMode = null;
		expect(await bridge.requestPermission!(execCall, opts)).toEqual({ outcome: "cancelled" });
		// Confirmed yolo (or unmanaged undefined) => allows.
		guardMode = "yolo";
		expect(await bridge.requestPermission!(execCall, opts)).toEqual({
			outcome: "selected",
			optionId: "allow",
			kind: "allow_once",
		});
		guardMode = undefined;
		expect(await bridge.requestPermission!(execCall, opts)).toEqual({
			outcome: "selected",
			optionId: "allow",
			kind: "allow_once",
		});
	});

	it("supports allow_always / reject_always preference and session-scoped caching", async () => {
		const opts = [
			{ optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
			{ optionId: "allow_always", name: "Always allow", kind: "allow_always" as const },
			{ optionId: "reject_once", name: "Deny", kind: "reject_once" as const },
			{ optionId: "reject_always", name: "Always deny", kind: "reject_always" as const },
		];
		expect(pickAllowOutcome(opts)).toEqual({ outcome: "selected", optionId: "allow_once", kind: "allow_once" });
		expect(pickAllowOutcome(opts, true)).toEqual({
			outcome: "selected",
			optionId: "allow_always",
			kind: "allow_always",
		});
		expect(pickRejectOutcome(opts)).toEqual({ outcome: "selected", optionId: "reject_once", kind: "reject_once" });
		expect(pickRejectOutcome(opts, true)).toEqual({
			outcome: "selected",
			optionId: "reject_always",
			kind: "reject_always",
		});

		let prompts = 0;
		const answers = ["Always Allow", "Always Deny"];
		const bridge = createDaemonPermissionBridge({
			getApprovalMode: () => "always-ask",
			approvals: {
				uiContext: {
					select: async () => answers[prompts++],
				},
			} as never,
		});
		const bashCall = { toolCallId: "t1", toolName: "bash", title: "run shell", kind: "execute" };
		const deleteCall = { toolCallId: "t2", toolName: "rm", title: "delete", kind: "delete" };

		expect(await bridge.requestPermission!(bashCall, opts)).toEqual({
			outcome: "selected",
			optionId: "allow_always",
			kind: "allow_always",
		});
		expect(await bridge.requestPermission!(bashCall, opts)).toEqual({
			outcome: "selected",
			optionId: "allow_always",
			kind: "allow_always",
		});
		expect(await bridge.requestPermission!(deleteCall, opts)).toEqual({
			outcome: "selected",
			optionId: "reject_always",
			kind: "reject_always",
		});
		expect(await bridge.requestPermission!(deleteCall, opts)).toEqual({
			outcome: "selected",
			optionId: "reject_always",
			kind: "reject_always",
		});
		expect(prompts).toBe(2);
	});
});

describe("AcpDriver.setPermissionMode", () => {
	it("prefers dedicated permission_mode over generic mode and skips unmatched OpenCode modes", async () => {
		const script = createMockScript();
		const captured: string[] = [];
		const dedicated = new AcpDriver(
			{
				id: "mock-dedicated",
				command: process.execPath,
				args: [script],
				env: { MOCK_PERM_SCENARIO: "dedicated" },
				approvalMode: "write",
			},
			{
				onUpdate(update) {
					const chunk = update.update as { sessionUpdate?: string; content?: { text?: string } };
					if (chunk.sessionUpdate === "agent_message_chunk" && chunk.content?.text)
						captured.push(chunk.content.text);
				},
			},
		);
		drivers.push(dedicated);
		await dedicated.start();
		expect(dedicated.permissionGuardMode).toBe("write");
		await dedicated.prompt("show");
		expect(JSON.parse(captured.join(""))).toEqual([
			{ sessionId: "s-perm", configId: "permission_mode", value: "acceptEdits" },
		]);

		const ocCaptured: string[] = [];
		const opencode = new AcpDriver(
			{
				id: "mock-opencode",
				command: process.execPath,
				args: [script],
				env: { MOCK_PERM_SCENARIO: "opencode" },
				approvalMode: "yolo",
			},
			{
				onUpdate(update) {
					const chunk = update.update as { sessionUpdate?: string; content?: { text?: string } };
					if (chunk.sessionUpdate === "agent_message_chunk" && chunk.content?.text)
						ocCaptured.push(chunk.content.text);
				},
			},
		);
		drivers.push(opencode);
		await opencode.start();
		expect(opencode.permissionGuardMode).toBeUndefined();
		await opencode.prompt("show");
		expect(JSON.parse(ocCaptured.join(""))).toEqual([]);
	});

	it("keeps newer stricter pick when an older slower yolo write settles late", async () => {
		const script = createMockScript();
		const driver = new AcpDriver({
			id: "mock-slow",
			command: process.execPath,
			args: [script],
			env: { MOCK_PERM_SCENARIO: "slow_yolo" },
			approvalMode: "always-ask",
		});
		drivers.push(driver);
		await driver.start();
		expect(driver.permissionGuardMode).toBe("always-ask");

		const looser = driver.setPermissionMode("yolo");
		// Immediately after queueing yolo, guard must stay fail-closed (not yolo).
		expect(driver.permissionGuardMode).toBe("always-ask");
		const stricter = driver.setPermissionMode("always-ask");
		expect(driver.permissionGuardMode).toBe("always-ask");

		const [looserApplied, stricterApplied] = await Promise.all([looser, stricter]);
		expect(looserApplied).toBe(false);
		expect(stricterApplied).toBe(true);
		expect(driver.permissionGuardMode).toBe("always-ask");
	});

	it("fails closed on protocol refusal, reply disagreement, and timeout", async () => {
		const script = createMockScript();

		const refused = new AcpDriver({
			id: "mock-refuse",
			command: process.execPath,
			args: [script],
			env: { MOCK_PERM_SCENARIO: "refuse_yolo" },
			approvalMode: "always-ask",
		});
		drivers.push(refused);
		await refused.start();
		expect(await refused.setPermissionMode("yolo")).toBe(false);
		expect(refused.permissionGuardMode).toBe("always-ask");

		const disagreed = new AcpDriver({
			id: "mock-disagree",
			command: process.execPath,
			args: [script],
			env: { MOCK_PERM_SCENARIO: "disagree_yolo" },
			approvalMode: "always-ask",
		});
		drivers.push(disagreed);
		await disagreed.start();
		expect(await disagreed.setPermissionMode("yolo")).toBe(false);
		expect(disagreed.permissionGuardMode).toBeNull();

		const timedOut = new AcpDriver({
			id: "mock-timeout",
			command: process.execPath,
			args: [script],
			env: { MOCK_PERM_SCENARIO: "timeout_yolo" },
			approvalMode: "always-ask",
		});
		drivers.push(timedOut);
		await timedOut.start();
		expect(await timedOut.setPermissionMode("yolo", { timeoutMs: 80 })).toBe(false);
		expect(timedOut.permissionGuardMode).toBeNull();
	});

	it("falls back to session.modes when no dedicated permission config exists", async () => {
		const script = createMockScript();
		const driver = new AcpDriver({
			id: "mock-modes",
			command: process.execPath,
			args: [script],
			env: { MOCK_PERM_SCENARIO: "modes_only" },
			approvalMode: "yolo",
		});
		drivers.push(driver);
		await driver.start();
		expect(driver.currentModeId).toBe("yolo");
		expect(driver.permissionGuardMode).toBe("yolo");
	});
});

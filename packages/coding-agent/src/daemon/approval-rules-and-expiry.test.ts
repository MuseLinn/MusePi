import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ApprovalLedger } from "../approval/ledger";
import type { ApprovalAuditRecord, ApprovalRunOrigin } from "../approval/types";
import type { ApprovalMode, ApprovalPolicy } from "../tools/approval";
import {
	approvalRequestPayload,
	createApprovalBridge,
	DEFAULT_APPROVAL_TIMEOUT_MS,
	DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MS,
	isUnattendedApprovalOrigin,
	type PendingApproval,
	resolveApprovalTimeoutMs,
	UNATTENDED_APPROVAL_TIMEOUT_ENV,
} from "./approval-bridge";
import { type ApprovalRulesSettingsPort, ApprovalService } from "./services/approval-service";
import { approvalOriginForCronRun } from "./services/schedule-service";

function createInMemorySettings(
	initial: { mode?: ApprovalMode; rules?: Record<string, unknown> } = {},
): ApprovalRulesSettingsPort & { snapshot(): Record<string, ApprovalPolicy> } {
	const mode: ApprovalMode = initial.mode ?? "write";
	let rules: Record<string, unknown> = { ...(initial.rules ?? {}) };
	return {
		get(key) {
			return key === "tools.approvalMode" ? mode : rules;
		},
		set(key, value) {
			if (key === "tools.approval") {
				rules = { ...value };
			}
		},
		snapshot() {
			return { ...(rules as Record<string, ApprovalPolicy>) };
		},
	};
}

describe("unattended approval timeout resolution", () => {
	it("distinguishes interactive from unattended origins", () => {
		expect(isUnattendedApprovalOrigin(undefined)).toBe(false);
		expect(isUnattendedApprovalOrigin("interactive")).toBe(false);
		for (const origin of ["routine", "webhook", "delegation", "channel"] as const satisfies ApprovalRunOrigin[]) {
			expect(isUnattendedApprovalOrigin(origin)).toBe(true);
		}
	});

	it("uses 0 for interactive, 30m default for unattended, and honors env/option overrides", () => {
		expect(DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MS).toBe(30 * 60_000);
		expect(resolveApprovalTimeoutMs({ origin: "interactive" })).toBe(0);
		expect(resolveApprovalTimeoutMs({ origin: undefined })).toBe(DEFAULT_APPROVAL_TIMEOUT_MS);
		expect(resolveApprovalTimeoutMs({ origin: "routine" })).toBe(30 * 60_000);
		expect(resolveApprovalTimeoutMs({ origin: "webhook", env: { [UNATTENDED_APPROVAL_TIMEOUT_ENV]: "45000" } })).toBe(
			45_000,
		);
		expect(
			resolveApprovalTimeoutMs({
				origin: "channel",
				unattendedTimeoutMs: 12_000,
				env: { [UNATTENDED_APPROVAL_TIMEOUT_ENV]: "45000" },
			}),
		).toBe(12_000);
		expect(
			resolveApprovalTimeoutMs({
				origin: "routine",
				explicitTimeoutMs: 500,
				unattendedTimeoutMs: 12_000,
			}),
		).toBe(500);
		// Invalid env value falls back to 30m default
		expect(
			resolveApprovalTimeoutMs({ origin: "delegation", env: { [UNATTENDED_APPROVAL_TIMEOUT_ENV]: "not-a-number" } }),
		).toBe(30 * 60_000);
	});

	it("maps scheduled and event-triggered cron runs to webhook, channel, or routine approval origins", () => {
		expect(approvalOriginForCronRun({ triggers: [{ kind: "webhook" }] })).toBe("webhook");
		expect(approvalOriginForCronRun({ triggers: [{ kind: "git" }] })).toBe("webhook");
		expect(approvalOriginForCronRun({ triggers: [{ kind: "channel" }] })).toBe("channel");
		expect(approvalOriginForCronRun({ triggers: [] }, "webhook")).toBe("webhook");
		expect(approvalOriginForCronRun({ triggers: [] }, "git")).toBe("webhook");
		expect(approvalOriginForCronRun({ triggers: [] }, "channel:telegram")).toBe("channel");
		expect(approvalOriginForCronRun({ triggers: [{ kind: "webhook" }] }, "schedule")).toBe("routine");
	});
});

describe("unattended approval expiry and ledger terminal outcome", () => {
	it("carries origin and expiresAt and records a single expired audit row on unattended timeout", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "musepi-approval-ledger-"));
		const ledger = new ApprovalLedger(path.join(dir, "audit.db"));
		const requests: PendingApproval[] = [];
		const resolved: Array<{ requestId: string; approved: boolean; note?: string }> = [];
		const audited: ApprovalAuditRecord[] = [];

		try {
			const bridge = createApprovalBridge(
				record => requests.push(record),
				() => {},
				(requestId, approved, note) => resolved.push({ requestId, approved, note }),
				undefined,
				{
					origin: "routine",
					unattendedTimeoutMs: 40,
					onAudited: record => {
						audited.push(record);
						ledger.record({ ...record, sessionId: "sess-routine-1" });
					},
				},
			);

			const before = Date.now();
			const selectPromise = bridge.uiContext.select("Allow tool: bash\nCommand: ls", ["Approve", "Deny"], {
				purpose: "approval",
				toolArgs: { command: "ls" },
			});

			expect(requests).toHaveLength(1);
			const req = requests[0]!;
			expect(req.origin).toBe("routine");
			expect(req.expiresAt).toBeGreaterThanOrEqual(before + 40);
			const wire = approvalRequestPayload(req);
			expect(wire.origin).toBe("routine");
			expect(wire.expiresAt).toBe(req.expiresAt);

			await expect(selectPromise).rejects.toThrow("unattended approval expired");

			expect(bridge.pending.size).toBe(0);
			expect(resolved).toHaveLength(1);
			expect(resolved[0]).toMatchObject({ approved: false, note: "unattended approval expired" });

			// Exactly one terminal audit row: no duplicate rejected row after expired
			expect(audited).toHaveLength(1);
			expect(audited[0]).toMatchObject({
				tool: "bash",
				outcome: "expired",
				reasonCode: "unattended-expired",
			});

			const rows = ledger.list(10, "sess-routine-1");
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				tool: "bash",
				outcome: "expired",
				reasonCode: "unattended-expired",
			});
			expect(ledger.countByOutcome("sess-routine-1")).toEqual({ expired: 1 });
		} finally {
			ledger.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps interactive approvals open without expiresAt when no explicit timeout is set", async () => {
		const requests: PendingApproval[] = [];
		const bridge = createApprovalBridge(
			record => requests.push(record),
			() => {},
			undefined,
			undefined,
			{ origin: "interactive" },
		);

		const selectPromise = bridge.uiContext.select("Allow tool: bash", ["Approve", "Deny"], {
			purpose: "approval",
		});

		expect(requests).toHaveLength(1);
		expect(requests[0]!.origin).toBe("interactive");
		expect(requests[0]!.expiresAt).toBeUndefined();
		expect(approvalRequestPayload(requests[0]!).expiresAt).toBeUndefined();

		await Bun.sleep(30);
		expect(bridge.pending.size).toBe(1);

		expect(bridge.resolve(requests[0]!.requestId, true)).toBe(true);
		expect(await selectPromise).toBe("Approve");
	});
});

describe("onceOnly safety ceiling on bridge and ApprovalService", () => {
	it("never bypasses confirmation via allowedTools and blocks allowForSession / resolveAlways", async () => {
		const requests: PendingApproval[] = [];
		const bridge = createApprovalBridge(
			record => requests.push(record),
			() => {},
			undefined,
			undefined,
			{ origin: "interactive" },
		);
		// Pre-populate session allowlist for bash
		bridge.allowedTools.add("bash");

		const service = new ApprovalService({
			get: id => (id === "sess-1" ? { approvals: bridge } : undefined),
		});

		const selectPromise = bridge.uiContext.select("Allow tool: bash\nCommand: rm -rf /tmp/x", ["Approve", "Deny"], {
			purpose: "approval",
			onceOnly: true,
		});

		expect(requests).toHaveLength(1);
		const req = requests[0]!;
		expect(req.onceOnly).toBe(true);
		expect(approvalRequestPayload(req).onceOnly).toBe(true);
		expect(req.alwaysAllow).toBeUndefined();

		expect(() =>
			service.allowForSession({
				sessionId: "sess-1",
				requestId: req.requestId,
			}),
		).toThrow("requires one-time approval");

		await expect(bridge.resolveAlways(req.requestId)).rejects.toThrow("Always allow is not available");

		// Plain one-time approval still succeeds
		expect(service.approve({ sessionId: "sess-1", requestId: req.requestId })).toEqual({ ok: true });
		expect(await selectPromise).toBe("Approve");
	});

	it("extracts tool name from localized Chinese prompts and structured toolName (never 'unknown')", async () => {
		const requests: PendingApproval[] = [];
		const bridge = createApprovalBridge(
			record => requests.push(record),
			() => {},
		);

		const p1 = bridge.uiContext.select("允许工具: write\n原因: 需要写入文件", ["批准", "拒绝"], {
			purpose: "approval",
		});
		expect(requests[0]?.tool).toBe("write");
		bridge.resolve(requests[0]!.requestId, false);
		await p1;

		const p2 = bridge.uiContext.select("需要确认某个自定义操作", ["批准", "拒绝"], {
			purpose: "approval",
			toolName: "browser",
		});
		expect(requests[1]?.tool).toBe("browser");
		bridge.allowedTools.add("browser");
		bridge.resolve(requests[1]!.requestId, true);
		await p2;

		// Session-allow matches structured toolName even when prompt text is localized.
		const p3 = bridge.uiContext.select("允许工具: browser", ["批准", "拒绝"], {
			purpose: "approval",
			toolName: "browser",
		});
		expect(await p3).toBe("Approve");
		expect(requests).toHaveLength(2);
	});
});

describe("ApprovalService approval.rules.* RPCs", () => {
	it("lists, sets, removes, and previews global allow/deny/prompt rules", async () => {
		const settings = createInMemorySettings({
			mode: "write",
			rules: { bash: "deny", grep: "allow", invalid: "bogus" },
		});
		const service = new ApprovalService({
			get: () => undefined,
			settings: async () => settings,
		});

		const listed = await service.listRules();
		expect(listed.mode).toBe("write");
		expect(listed.rules).toEqual({ bash: "deny", grep: "allow" });
		expect(listed.entries).toEqual([
			{ tool: "bash", policy: "deny" },
			{ tool: "grep", policy: "allow" },
		]);

		const afterSet = await service.setRule({ tool: "edit", policy: "prompt" });
		expect(afterSet.ok).toBe(true);
		expect(afterSet.rules).toEqual({ bash: "deny", edit: "prompt", grep: "allow" });
		expect(settings.snapshot()).toEqual({ bash: "deny", edit: "prompt", grep: "allow" });

		// Global deny blocks even in yolo mode
		const yoloBlocked = await service.previewRule({ tool: "bash", mode: "yolo", tier: "exec" });
		expect(yoloBlocked.resolved).toMatchObject({ policy: "deny", source: "user", policyKey: "bash" });

		// onceOnly overrides global allow in non-yolo modes
		const onceOnlyPreview = await service.previewRule({
			tool: "grep",
			mode: "write",
			tier: "read",
			onceOnly: true,
		});
		expect(onceOnlyPreview.resolved).toMatchObject({ policy: "prompt", onceOnly: true, source: "tool" });

		// Per-bot disabledTools blocks even when globally allowed
		const botDisabledPreview = await service.previewRule({
			tool: "grep",
			mode: "yolo",
			tier: "read",
			disabledTools: ["grep"],
		});
		expect(botDisabledPreview.resolved).toMatchObject({ policy: "deny", source: "bot", policyKey: "grep" });

		const afterRemove = await service.removeRule({ tool: "bash" });
		expect(afterRemove.removed).toBe(true);
		expect(afterRemove.rules).toEqual({ edit: "prompt", grep: "allow" });

		const removeMissing = await service.removeRule({ tool: "nonexistent" });
		expect(removeMissing.removed).toBe(false);

		await expect(service.setRule({ tool: "  ", policy: "allow" })).rejects.toThrow("tool is required");
		await expect(service.setRule({ tool: "bash", policy: "nope" as ApprovalPolicy })).rejects.toThrow(
			"policy must be",
		);
	});
});

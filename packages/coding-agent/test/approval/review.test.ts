/**
 * 自动裁决器与审批桥的接线。
 *
 * 这里最重要的断言不是"能判对"，而是**失败的方向**：模型没有、模型抛错、
 * 桥没有 reviewer——三种情况都必须落到 `manual`（开卡片），而不是放行。
 * 一个把失败读成批准的实现，比没有自动裁决更危险。
 */
import { describe, expect, test } from "bun:test";
import { resolveApprovalModel } from "../../src/approval/review";
import type { ModelRegistry } from "../../src/config/model-registry";
import type { Settings } from "../../src/config/settings";
import { createApprovalBridge } from "../../src/daemon/approval-bridge";

const noop = (): void => {};

describe("approval bridge: review wiring", () => {
	test("a missing reviewer reads as manual, never as an approval", async () => {
		const bridge = createApprovalBridge(noop, noop);
		const result = await bridge.uiContext.reviewApproval!({
			tool: "bash",
			args: { command: "echo hi" },
			prompt: "Allow tool: bash",
		});
		expect(result.decision).toBe("manual");
		expect(result.reasonCode).toBe("model-unavailable");
	});

	test("a reviewer that throws becomes manual with its diagnostic code", async () => {
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			review: async () => {
				throw Object.assign(new Error("nope"), { code: "model-failed" });
			},
		});
		const result = await bridge.uiContext.reviewApproval!({
			tool: "bash",
			args: {},
			prompt: "Allow tool: bash",
		});
		expect(result.decision).toBe("manual");
		expect(result.reasonCode).toBe("model-failed");
	});

	test("a reviewer that throws without a code reads as model-failed", async () => {
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			review: async () => {
				throw new Error("plain");
			},
		});
		const result = await bridge.uiContext.reviewApproval!({ tool: "bash", args: {}, prompt: "x" });
		expect(result.reasonCode).toBe("model-failed");
	});

	test("allow and reject pass through and are audited once", async () => {
		const audited: Array<{ outcome: string; reasonCode: string; riskLevel?: string | null }> = [];
		let call = 0;
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			review: async () => {
				call += 1;
				return call === 1
					? {
							decision: "allow" as const,
							reasonCode: "policy-allowed" as const,
							reason: "low risk",
							riskLevel: "low" as const,
							authorization: "unknown" as const,
							model: "magpie/x",
						}
					: { decision: "reject" as const, reasonCode: "hard-denied" as const, reason: "root wipe" };
			},
			onAudited: record =>
				audited.push({ outcome: record.outcome, reasonCode: record.reasonCode, riskLevel: record.riskLevel }),
		});
		expect((await bridge.uiContext.reviewApproval!({ tool: "bash", args: {}, prompt: "x" })).decision).toBe("allow");
		expect((await bridge.uiContext.reviewApproval!({ tool: "bash", args: {}, prompt: "x" })).decision).toBe("reject");
		expect(audited).toEqual([
			{ outcome: "allowed-once", reasonCode: "policy-allowed", riskLevel: "low" },
			{ outcome: "rejected", reasonCode: "hard-denied", riskLevel: undefined },
		]);
	});

	test("a manual review is audited as manual, not as a decision", async () => {
		const audited: string[] = [];
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			review: async () => ({
				decision: "manual" as const,
				reasonCode: "evidence-incomplete" as const,
				reason: "unclear",
			}),
			onAudited: record => audited.push(record.outcome),
		});
		await bridge.uiContext.reviewApproval!({ tool: "bash", args: {}, prompt: "x" });
		expect(audited).toEqual(["manual"]);
	});

	test("a human approval on the card is audited as allowed-once", async () => {
		const audited: string[] = [];
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			onAudited: record => audited.push(`${record.outcome}:${record.reasonCode}`),
		});
		const pending = bridge.uiContext.select("Allow tool: bash", ["Approve", "Deny"], { purpose: "approval" });
		const requestId = [...bridge.pending.keys()][0]!;
		expect(bridge.resolve(requestId, true)).toBe(true);
		await pending;
		expect(audited).toEqual(["allowed-once:policy-manual"]);
	});

	test("a human denial with a note is audited with the note", async () => {
		const audited: Array<{ outcome: string; note?: string }> = [];
		const bridge = createApprovalBridge(noop, noop, noop, noop, {
			onAudited: record => audited.push({ outcome: record.outcome, ...(record.note ? { note: record.note } : {}) }),
		});
		const pending = bridge.uiContext.select("Allow tool: bash", ["Approve", "Deny"], { purpose: "approval" });
		const requestId = [...bridge.pending.keys()][0]!;
		bridge.resolve(requestId, false, "not this file");
		await expect(pending).rejects.toThrow(/not this file/);
		expect(audited).toEqual([{ outcome: "rejected", note: "not this file" }]);
	});
});

describe("resolveApprovalModel", () => {
	const model = { provider: "magpie", id: "deepseek-v4" } as never;
	const registry = {
		getAvailable: () => [model],
	} as unknown as ModelRegistry;

	const settingsWith = (value: unknown): Settings => ({ get: () => value }) as unknown as Settings;

	test("an explicit model wins", () => {
		const settings = {
			get: (key: string) => (key === "approval.model" ? "magpie/deepseek-v4" : undefined),
		} as unknown as Settings;
		expect(resolveApprovalModel({ registry, settings }, undefined)?.label).toBe("magpie/deepseek-v4");
	});

	test("empty falls back to the session's own model", () => {
		expect(resolveApprovalModel({ registry, settings: settingsWith("") }, model)?.label).toBe("magpie/deepseek-v4");
	});

	test("'none' disables review entirely", () => {
		expect(resolveApprovalModel({ registry, settings: settingsWith("none") }, model)).toBeNull();
	});

	test("nothing configured and no session model means no reviewer", () => {
		expect(resolveApprovalModel({ registry, settings: settingsWith("") }, undefined)).toBeNull();
	});

	test("an unavailable configured model falls back rather than failing", () => {
		const settings = {
			get: (key: string) => (key === "approval.model" ? "nope/does-not-exist" : undefined),
		} as unknown as Settings;
		expect(resolveApprovalModel({ registry, settings }, model)?.label).toBe("magpie/deepseek-v4");
	});
});

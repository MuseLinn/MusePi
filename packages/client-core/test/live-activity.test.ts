import { describe, expect, test } from "bun:test";
import type { ApprovalRequest } from "../src/lib/client";
import { type LiveActivityLabels, liveActivitySignature, projectLiveActivity } from "../src/lib/live-activity";

const LABELS: LiveActivityLabels = {
	running: "Running",
	done: "Idle",
	approvalNeeded: "Approval needed",
	approve: "Approve tool",
	deny: "Deny tool",
	formatTool: tool => `Running ${tool}`,
};

function makeApproval(over: Partial<ApprovalRequest> = {}): ApprovalRequest {
	return {
		requestId: "req-1",
		tool: "bash",
		prompt: "npm test",
		...over,
	} as ApprovalRequest;
}

describe("projectLiveActivity", () => {
	test("prioritizes actionable approvalRequest ahead of uiRequest, tools, and working", () => {
		const snap = projectLiveActivity({
			working: true,
			streaming: true,
			activeTools: new Map([["t1", { toolName: "read" }]]),
			approvalRequest: makeApproval({ requestId: "req-42", tool: "bash", prompt: "rm -rf build" }),
			uiRequest: { id: "u1" },
			title: "Fix build",
			wasActive: true,
			labels: LABELS,
		});
		expect(snap).toEqual({
			phase: "approval",
			active: true,
			title: "Fix build",
			detail: "bash",
			stepCount: 1,
			approval: {
				requestId: "req-42",
				tool: "bash",
				prompt: "rm -rf build",
				approveLabel: "Approve tool",
				denyLabel: "Deny tool",
			},
		});
	});

	test("falls back to approvalNeeded when approvalRequest.tool is empty", () => {
		const snap = projectLiveActivity({
			working: false,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: makeApproval({ tool: "" }),
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		expect(snap.detail).toBe("Approval needed");
		expect(snap.approval?.requestId).toBe("req-1");
	});

	test("maps uiRequest to non-actionable approval phase", () => {
		const snap = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map([["t1", { toolName: "grep" }]]),
			approvalRequest: null,
			uiRequest: { kind: "select" },
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		expect(snap).toEqual({
			phase: "approval",
			active: true,
			title: "Chat",
			detail: "Approval needed",
			stepCount: 1,
		});
		expect(snap.approval).toBeUndefined();
	});

	test("reports the latest active tool and step count when multiple tools run", () => {
		const snap = projectLiveActivity({
			working: true,
			streaming: true,
			activeTools: new Map([
				["t1", { toolName: "read" }],
				["t2", { toolName: "edit" }],
			]),
			approvalRequest: null,
			uiRequest: null,
			title: "Refactor",
			wasActive: false,
			labels: LABELS,
		});
		expect(snap).toEqual({
			phase: "tool",
			active: true,
			title: "Refactor",
			detail: "Running edit",
			stepCount: 2,
		});
	});

	test("maps working or streaming without tools to thinking", () => {
		expect(
			projectLiveActivity({
				working: true,
				streaming: false,
				activeTools: new Map(),
				approvalRequest: null,
				uiRequest: null,
				title: "Plan",
				wasActive: false,
				labels: LABELS,
			}),
		).toEqual({
			phase: "thinking",
			active: true,
			title: "Plan",
			detail: "Running",
			stepCount: 0,
		});

		expect(
			projectLiveActivity({
				working: false,
				streaming: true,
				activeTools: new Map(),
				approvalRequest: null,
				uiRequest: null,
				title: "Plan",
				wasActive: false,
				labels: LABELS,
			}).phase,
		).toBe("thinking");
	});

	test("emits done once when transitioning from active, then idle when inactive", () => {
		const done = projectLiveActivity({
			working: false,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: null,
			uiRequest: null,
			title: "Chat",
			wasActive: true,
			labels: LABELS,
		});
		expect(done).toEqual({
			phase: "done",
			active: false,
			title: "Chat",
			detail: "Idle",
			stepCount: 0,
		});

		const idle = projectLiveActivity({
			working: false,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: null,
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		expect(idle).toEqual({
			phase: "idle",
			active: false,
			title: "Chat",
			detail: "",
			stepCount: 0,
		});
	});

	test("liveActivitySignature deduplicates identical snapshots and distinguishes requestId changes", () => {
		const a = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: makeApproval({ requestId: "req-1" }),
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		const b = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: makeApproval({ requestId: "req-1" }),
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		const c = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: makeApproval({ requestId: "req-2" }),
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
		});
		expect(liveActivitySignature(a)).toBe(liveActivitySignature(b));
		expect(liveActivitySignature(a)).not.toBe(liveActivitySignature(c));
	});

	test("copies a trimmed sessionId onto the snapshot and into the signature", () => {
		const snap = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: null,
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
			sessionId: "  sess-9  ",
		});
		expect(snap.sessionId).toBe("sess-9");
		const other = projectLiveActivity({
			working: true,
			streaming: false,
			activeTools: new Map(),
			approvalRequest: null,
			uiRequest: null,
			title: "Chat",
			wasActive: false,
			labels: LABELS,
			sessionId: "sess-8",
		});
		expect(liveActivitySignature(snap)).not.toBe(liveActivitySignature(other));
	});
});

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentType } from "react";
import { isHighRiskApproval } from "../src/lib/approval-risk";
import type { ApprovalRequest } from "../src/lib/client";
import * as haptics from "../src/lib/haptics";

let HoldConfirmButton: ComponentType<{
	requireHold: boolean;
	holdMs?: number;
	label: string;
	className?: string;
	disabled?: boolean;
	onConfirm: () => void;
}>;
let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	HoldConfirmButton = (await import("../src/components/shell/HoldConfirmButton")).HoldConfirmButton;
	({ createRoot } = await import("react-dom/client"));
	act = (await import("react")).act;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

function approvalWith(review?: ApprovalRequest["review"]): ApprovalRequest {
	return { requestId: "req-1", tool: "bash", prompt: "cmd", review } as ApprovalRequest;
}

describe("isHighRiskApproval", () => {
	it("returns false for missing, low, and medium risk approvals", () => {
		expect(isHighRiskApproval(null)).toBe(false);
		expect(isHighRiskApproval(approvalWith(undefined))).toBe(false);
		expect(
			isHighRiskApproval(approvalWith({ decision: "manual", reasonCode: "ok", reason: "safe", riskLevel: "low" })),
		).toBe(false);
		expect(
			isHighRiskApproval(
				approvalWith({ decision: "manual", reasonCode: "ok", reason: "check", riskLevel: "medium" }),
			),
		).toBe(false);
	});

	it("returns true for high, critical, or reject-recommended approvals", () => {
		expect(
			isHighRiskApproval(
				approvalWith({ decision: "manual", reasonCode: "warn", reason: "risky", riskLevel: "high" }),
			),
		).toBe(true);
		expect(
			isHighRiskApproval(
				approvalWith({ decision: "manual", reasonCode: "crit", reason: "danger", riskLevel: "critical" }),
			),
		).toBe(true);
		expect(
			isHighRiskApproval(
				approvalWith({ decision: "reject", reasonCode: "deny", reason: "block", riskLevel: "medium" }),
			),
		).toBe(true);
	});
});

describe("HoldConfirmButton", () => {
	it("confirms on single click when requireHold is false", async () => {
		const hapticSpy = vi.spyOn(haptics, "hapticSemantic").mockImplementation(() => {});
		const onConfirm = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<HoldConfirmButton requireHold={false} label="Approve" onConfirm={onConfirm} />);
			});
			const btn = host.querySelector("button")!;
			expect(btn.dataset.holdRequired).toBeUndefined();
			await act(async () => {
				btn.click();
			});
			expect(onConfirm).toHaveBeenCalledTimes(1);
			expect(hapticSpy).toHaveBeenCalledWith("confirm");
		} finally {
			await act(async () => root.unmount());
		}
	});

	it("blocks pointer taps and early releases, confirms after full hold, and allows keyboard activation", async () => {
		const hapticSpy = vi.spyOn(haptics, "hapticSemantic").mockImplementation(() => {});
		const onConfirm = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<HoldConfirmButton requireHold holdMs={120} label="Approve" onConfirm={onConfirm} />);
			});
			const btn = host.querySelector("button")!;
			expect(btn.dataset.holdRequired).toBe("true");

			// Pointer click (detail: 1) must not confirm.
			await act(async () => {
				btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
			});
			expect(onConfirm).toHaveBeenCalledTimes(0);

			// Short hold cancelled early must not confirm.
			await act(async () => {
				btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "touch" }));
				await new Promise(resolve => setTimeout(resolve, 40));
				btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
				await new Promise(resolve => setTimeout(resolve, 120));
			});
			expect(onConfirm).toHaveBeenCalledTimes(0);

			// Full hold fires confirm + stepped tick haptics.
			hapticSpy.mockClear();
			await act(async () => {
				btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "touch" }));
				await new Promise(resolve => setTimeout(resolve, 220));
			});
			expect(onConfirm).toHaveBeenCalledTimes(1);
			expect(hapticSpy).toHaveBeenCalledWith("tick");
			expect(hapticSpy).toHaveBeenCalledWith("confirm");

			// Keyboard / assistive activation (detail: 0) stays reachable.
			await act(async () => {
				btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
			});
			expect(onConfirm).toHaveBeenCalledTimes(2);
		} finally {
			await act(async () => root.unmount());
		}
	});
});

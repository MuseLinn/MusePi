import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { PairConfirmDialog, type PairConfirmRequest } from "@musepi/client-ui-connection/src/client/PairConfirmDialog";
import { act } from "react";
import { createRoot } from "react-dom/client";

describe("PairConfirmDialog", () => {
	test("renders device details, formatted 6-digit code, and triggers decide actions", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const decisions: Array<{ requestId: string; approve: boolean }> = [];
		const req: PairConfirmRequest = {
			requestId: "req-abc",
			deviceName: "Harmony Mate 70",
			platform: "harmonyos",
			peerAddress: "::ffff:192.168.31.18",
			verifyCode: "482917",
			createdAt: Date.now() - 2_000,
			expiresAt: Date.now() + 58_000,
		};
		try {
			await act(async () => {
				root.render(
					<PairConfirmDialog
						rpc={null}
						previewRequests={[req]}
						onPreviewDecide={(requestId, approve) => {
							decisions.push({ requestId, approve });
						}}
					/>,
				);
			});
			const codeEl = document.body.querySelector("[data-pair-confirm-code='true']");
			expect(codeEl !== null).toBe(true);
			expect(codeEl?.textContent).toBe("482 917");
			expect(document.body.textContent?.includes("Harmony Mate 70")).toBe(true);
			expect(document.body.textContent?.includes("192.168.31.18")).toBe(true);

			const allowBtn = document.body.querySelector<HTMLButtonElement>("[data-pair-allow='true']");
			expect(allowBtn !== null).toBe(true);
			await act(async () => {
				allowBtn?.click();
			});
			expect(decisions).toEqual([{ requestId: "req-abc", approve: true }]);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	test("hydrates pending requests and reacts to daemon pair.request.changed events", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let listener: ((ev: { kind?: string; payload?: unknown }) => void) | null = null;
		const calls: Array<{ method: string; params: unknown }> = [];
		const fakeRpc = {
			addEventListener(fn: (ev: { kind?: string; payload?: unknown }) => void) {
				listener = fn;
				return () => {
					listener = null;
				};
			},
			async request(method: string, params: unknown) {
				calls.push({ method, params });
				if (method === "remote-access.pair.pending") return { requests: [] };
				if (method === "remote-access.pair.decide") return { ok: true, status: "rejected" };
				return {};
			},
		} as unknown as RpcClient;

		try {
			await act(async () => {
				root.render(<PairConfirmDialog rpc={fakeRpc} />);
			});
			expect(document.body.querySelector("[data-pair-confirm-dialog='true']") !== null).toBe(false);

			await act(async () => {
				listener?.({
					kind: "global-event",
					payload: {
						type: "pair.request.changed",
						action: "pending",
						request: {
							requestId: "req-live-1",
							deviceName: "Pixel 9 Pro",
							platform: "android",
							peerAddress: "192.168.1.90",
							verifyCode: "605319",
							createdAt: Date.now(),
							expiresAt: Date.now() + 60_000,
						},
					},
				});
			});
			expect(document.body.querySelector("[data-pair-confirm-dialog='true']") !== null).toBe(true);
			expect(document.body.querySelector("[data-pair-confirm-code='true']")?.textContent).toBe("605 319");

			const declineBtn = document.body.querySelector<HTMLButtonElement>("[data-pair-decline='true']");
			await act(async () => {
				declineBtn?.click();
			});
			expect(calls.some(c => c.method === "remote-access.pair.decide")).toBe(true);
			expect(document.body.querySelector("[data-pair-confirm-dialog='true']") !== null).toBe(false);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

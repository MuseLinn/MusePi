import "./happy-dom-shim"; // MUST be first: React DOM globals.
import { afterEach, describe, expect, test } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { useModes } from "@musepi/client-ui-composer/src/composer/use-modes";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

function mountUseModes(
	rpc: RpcClient,
	sessionMode: { goal: { enabled: boolean; objective?: string; status?: string } | null; plan: boolean } | null,
	onError?: (mode: "plan" | "goal", err: unknown) => void,
): { get(): ReturnType<typeof useModes> } {
	let latest!: ReturnType<typeof useModes>;
	function Harness() {
		latest = useModes(rpc, "s1", sessionMode, onError);
		return null;
	}
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(createElement(Harness));
	});
	return { get: () => latest };
}

describe("useModes error surfacing", () => {
	test("reports plan toggle RPC failures instead of swallowing them silently", async () => {
		const errors: [string, string][] = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "session.setPlan") throw new Error("Unknown session: s1");
				return { goalMode: null, planMode: false, isCompacting: false, todo: [] };
			},
		} as unknown as RpcClient;

		const h = mountUseModes(rpc, { goal: null, plan: false }, (mode, err) => {
			errors.push([mode, err instanceof Error ? err.message : String(err)]);
		});

		await act(async () => {
			h.get().togglePlanMode();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(errors).toEqual([["plan", "Unknown session: s1"]]);
	});

	test("reports goal disable RPC failures when ending an active goal", async () => {
		const errors: [string, string][] = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "session.setGoal") throw new Error("Goal RPC failed");
				return {
					goalMode: { enabled: true, objective: "ship it", status: "active" },
					planMode: false,
					isCompacting: false,
					todo: [],
				};
			},
		} as unknown as RpcClient;

		const h = mountUseModes(
			rpc,
			{ goal: { enabled: true, objective: "ship it", status: "active" }, plan: false },
			(mode, err) => {
				errors.push([mode, err instanceof Error ? err.message : String(err)]);
			},
		);

		await act(async () => {
			h.get().toggleGoalMode();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(errors).toEqual([["goal", "Goal RPC failed"]]);
	});
});

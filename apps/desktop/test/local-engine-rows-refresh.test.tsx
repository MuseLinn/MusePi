import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { useLocalEngineRows } from "@musepi/client-ui-agents/src/client/model-picker";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

describe("useLocalEngineRows model retry (W522)", () => {
	it("re-probes once when a cached model-capable row arrives with no models", async () => {
		const calls: string[] = [];
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				if (method === "localAgents.list") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							modelsCapable: true,
							models: [],
						},
					];
				}
				if (method === "localAgents.refresh") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							modelsCapable: true,
							models: [{ id: "magpie/group/model", label: "Model" }],
						},
					];
				}
				return [];
			},
		};
		let snapshot: ReturnType<typeof useLocalEngineRows> | null = null;
		function Probe({ rpcClient }: { rpcClient: typeof rpc }) {
			const state = useLocalEngineRows(rpcClient as never, true);
			snapshot = state;
			return null;
		}
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () => root.render(<Probe rpcClient={rpc} />));
		await flush(8);
		expect(calls).toEqual(["localAgents.list", "localAgents.refresh"]);
		expect(snapshot?.rows[0]?.models?.length).toBe(1);
		expect(snapshot?.rows[0]?.modelsCapable).toBe(true);
	});

	it("does not refresh when rows already carry models or are not model-capable", async () => {
		const calls: string[] = [];
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				return [
					{
						id: "opencode",
						name: "OpenCode",
						kind: "acp",
						detected: true,
						loginState: true,
						drivable: true,
						modelsCapable: true,
						models: [{ id: "m1", label: "M1" }],
					},
					{
						id: "goose",
						name: "Goose",
						kind: "acp",
						detected: true,
						loginState: true,
						drivable: true,
						modelsCapable: false,
						models: [],
					},
				];
			},
		};
		let snapshot: ReturnType<typeof useLocalEngineRows> | null = null;
		function Probe({ rpcClient }: { rpcClient: typeof rpc }) {
			const state = useLocalEngineRows(rpcClient as never, true);
			snapshot = state;
			return null;
		}
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () => root.render(<Probe rpcClient={rpc} />));
		await flush(8);
		expect(calls).toEqual(["localAgents.list"]);
		expect(snapshot?.rows).toHaveLength(2);
	});
});

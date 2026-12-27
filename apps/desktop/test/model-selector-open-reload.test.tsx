import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const mounted = new Set<Root>();

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

function wireModel(id: string, name: string) {
	return {
		id,
		name,
		provider: "gateway",
		providerLabel: "Gateway",
		contextWindow: null,
		maxTokens: null,
		costInput: 0,
		costOutput: 0,
		reasoning: false,
		text: true,
		vision: false,
		video: false,
		imageGen: false,
		videoGen: false,
		efforts: [],
		defaultLevel: null,
	};
}

describe("model selector catalog pull", () => {
	it("re-reads models.list when an already-mounted menu opens", async () => {
		const calls: string[] = [];
		const rows = [wireModel("a", "Model A")];
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				if (method === "models.list") return rows;
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () => root.render(<ModelSelector rpc={rpc} sessionId="session-1" currentModelId="gateway/a" />));
		await flush();

		const listCalls = () => calls.filter(method => method === "models.list").length;
		expect(listCalls()).toBe(1);

		const trigger = container.querySelector<HTMLButtonElement>(".gui-model-btn");
		expect(trigger === null).toBe(false);
		await act(async () => trigger?.click());
		await flush();

		// The mount fetch happened before the external models.yml edit; the
		// open is the pull that makes the daemon re-check the file.
		expect(listCalls()).toBe(2);
	});

	it("clears stale models and isolates catalog cache when rpc switches to another host", async () => {
		let resolveWsl: ((rows: unknown[]) => void) | null = null;
		const localRpc = {
			request: async (method: string) => {
				if (method === "models.listAvailable") return [wireModel("ds-v4", "DeepSeek V4.1 Flash")];
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const wslRpc = {
			request: (method: string) => {
				if (method === "models.listAvailable") {
					return new Promise(resolve => {
						resolveWsl = resolve;
					});
				}
				return Promise.resolve(null);
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);

		await act(async () => root.render(<ModelSelector rpc={localRpc} sessionId={null} />));
		await flush();
		expect(container.textContent).toContain("DeepSeek V4.1 Flash");

		// Switch rpc to WSL while its models.listAvailable is still in flight.
		await act(async () => root.render(<ModelSelector rpc={wslRpc} sessionId={null} />));
		await flush(2);
		expect(container.textContent).not.toContain("DeepSeek V4.1 Flash");

		// WSL returns empty (isolated credentials).
		await act(async () => resolveWsl?.([]));
		await flush();
		expect(container.textContent).not.toContain("DeepSeek V4.1 Flash");
	});

	it("re-reads models.listAvailable when musepi-gui-providers-changed fires", async () => {
		let synced = false;
		const rpc = {
			request: async (method: string) => {
				if (method === "models.listAvailable") {
					return synced ? [wireModel("agnes-3", "Agnes 3.0 Flash")] : [];
				}
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);

		await act(async () => root.render(<ModelSelector rpc={rpc} sessionId={null} />));
		await flush();
		expect(container.textContent).not.toContain("Agnes 3.0 Flash");

		synced = true;
		await act(async () => {
			window.dispatchEvent(new Event("musepi-gui-providers-changed"));
		});
		await flush();
		expect(container.textContent).toContain("Agnes 3.0 Flash");
	});
});

describe("model selector switch failure", () => {
	it("restores the previous label when the daemon rejects session.setModel", async () => {
		const calls: string[] = [];
		const rows = [wireModel("a", "Model A"), wireModel("b", "Model B")];
		// Held open so the optimistic label is observable, then rejected the
		// way a missing daemon route answers.
		let rejectSwitch: ((err: unknown) => void) | null = null;
		const pendingSwitch = new Promise<never>((_, reject) => {
			rejectSwitch = reject;
		});
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				if (method === "models.list") return rows;
				if (method === "session.setModel") return pendingSwitch;
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () => root.render(<ModelSelector rpc={rpc} sessionId="session-1" currentModelId="gateway/a" />));
		await flush();

		const label = () => container.querySelector(".gui-model-capsule-seg-text")?.textContent ?? "";
		expect(label()).toBe("Model A");

		const trigger = container.querySelector<HTMLButtonElement>(".gui-model-btn");
		await act(async () => trigger?.click());
		await flush();

		const rowB = [...document.querySelectorAll<HTMLElement>(".gui-model-opt")].find(el =>
			(el.textContent ?? "").includes("Model B"),
		);
		expect(rowB === undefined).toBe(false);
		await act(async () => rowB?.click());
		await flush();
		expect(label()).toBe("Model B");

		// The pick reached the daemon's real route and the rejection put the
		// label back — a silent optimistic label would read as a successful
		// switch while the session kept its old model.
		await act(async () => {
			rejectSwitch?.(new Error("session.setModel is not routed"));
			for (let index = 0; index < 4; index++) await Bun.sleep(5);
		});
		expect(calls).toContain("session.setModel");
		expect(label()).toBe("Model A");
	});
});

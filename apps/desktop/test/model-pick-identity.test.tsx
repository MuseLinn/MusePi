import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ModelSelector } from "../src/components/ModelSelector";
import type { RpcClient } from "../src/lib/rpc";

/**
 * Two providers serve the same id. A parent that stores only what the
 * selector passes must get `provider/id`; the bare id is ambiguous and
 * session.create would resolve it to the wrong provider.
 */
const SHARED_ID = "deepseek-v4-flash";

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

function wireModel(provider: string, id: string, name: string) {
	return {
		id,
		name,
		provider,
		providerLabel: provider,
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

async function openAndPick(container: HTMLElement, provider: string): Promise<void> {
	const trigger = container.querySelector<HTMLButtonElement>(".gui-model-btn");
	expect(trigger === null).toBe(false);
	await act(async () => trigger?.click());
	await flush();
	const row = [...document.querySelectorAll<HTMLElement>(".gui-model-opt")].find(
		el => el.querySelector(".gui-provider-chip")?.textContent === provider,
	);
	expect(row === undefined).toBe(false);
	await act(async () => row?.click());
	await flush();
}

describe("model pick identity", () => {
	it("gives a session-less parent one provider/id when two providers share the id", async () => {
		const picks: unknown[][] = [];
		const rows = [wireModel("opencode-zen", SHARED_ID, "Flash"), wireModel("opencode-go", SHARED_ID, "Flash")];
		const rpc = {
			request: async (method: string) => (method === "models.listAvailable" ? rows : null),
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () =>
			root.render(
				<ModelSelector
					rpc={rpc}
					sessionId={null}
					onSelect={(...args) => {
						picks.push(args);
					}}
				/>,
			),
		);
		await flush();
		await openAndPick(container, "opencode-go");

		expect(picks).toEqual([["opencode-go/deepseek-v4-flash"]]);
	});

	it("keeps a slashed model id on the provider side of the single value", async () => {
		const picks: unknown[][] = [];
		const rows = [wireModel("openrouter", "openai/gpt-oss-120b", "GPT OSS")];
		const rpc = {
			request: async (method: string) => (method === "models.listAvailable" ? rows : null),
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () =>
			root.render(
				<ModelSelector
					rpc={rpc}
					sessionId={null}
					onSelect={(...args) => {
						picks.push(args);
					}}
				/>,
			),
		);
		await flush();
		await openAndPick(container, "openrouter");

		expect(picks).toEqual([["openrouter/openai/gpt-oss-120b"]]);
	});

	it("reports the same provider/id after a live session switch", async () => {
		const picks: unknown[][] = [];
		const sent: unknown[] = [];
		const rows = [wireModel("opencode-zen", SHARED_ID, "Flash"), wireModel("opencode-go", SHARED_ID, "Flash")];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				if (method === "models.list") return rows;
				if (method === "session.setModel") {
					sent.push(params);
					return null;
				}
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () =>
			root.render(
				<ModelSelector
					rpc={rpc}
					sessionId="session-1"
					currentModelId="opencode-zen/deepseek-v4-flash"
					onSelect={(...args) => {
						picks.push(args);
					}}
				/>,
			),
		);
		await flush();
		await openAndPick(container, "opencode-go");

		expect(sent).toEqual([{ sessionId: "session-1", model: { id: SHARED_ID, provider: "opencode-go" } }]);
		expect(picks).toEqual([["opencode-go/deepseek-v4-flash"]]);
	});
});

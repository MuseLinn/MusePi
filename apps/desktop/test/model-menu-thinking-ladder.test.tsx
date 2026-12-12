import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { joinBotModel, splitBotModel } from "@musepi/client-ui-agents/src/client/bot-model-level";
import { ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * One model control carries the thinking ladder.
 *
 * The regression this pins down: the composer used to spend two buttons on one
 * decision — the model trigger and a thinking trigger with its own popup. The
 * ladder now lives inside the model menu, so these assertions are about the
 * menu's CONTENT (a rail with one dot per rung of the highlighted model) and
 * about the trigger's shape (one button, level as text).
 */

const MODELS = [
	{ id: "alpha", name: "Alpha", provider: "mock", label: "Mock", efforts: ["low", "high", "max"] },
	{ id: "beta", name: "Beta", provider: "mock", label: "Mock", efforts: ["low", "medium", "high"] },
];

const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "models.listAvailable" || method === "models.list") return MODELS;
		if (method === "models.detail") {
			const id = (params as { id?: string } | undefined)?.id ?? "";
			return MODELS.find(model => `mock/${model.id}` === id || model.id === id) ?? null;
		}
		if (method.startsWith("git.")) return null;
		return null;
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("model menu carries the thinking ladder", () => {
	it("renders one rung per effort of the open model, off and auto included", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () =>
			root.render(
				<ModelSelector
					rpc={rpc}
					sessionId={null}
					presetId="mock/alpha"
					capsule
					thinking={{ value: "high", efforts: ["low", "high", "max"], onCommit: () => {} }}
				/>,
			),
		);
		await flush();

		// The trigger is ONE button: brand icon + name + the level as text.
		// (`ModelSelector` renders the pill's segment; the outer
		// `.gui-model-capsule` belongs to ModelThinkingCapsule.)
		expect(container.querySelectorAll(".gui-model-capsule-seg-btn").length).toBe(1);

		await act(async () => container.querySelector<HTMLElement>(".gui-model-capsule-seg-btn")?.click());
		await flush();

		// off + low/high/max + auto. The model's OWN ladder, not the 8-rung
		// fixed one — that is what keeps "medium" from being offered on a model
		// that does not have it. The menu is a portal, so it is NOT inside the
		// container the component was mounted in.
		const dots = [...document.body.querySelectorAll<HTMLElement>(".gui-model-think .gui-slider-dot")];
		expect(dots).toHaveLength(5);
		// A rung above the ceiling stays visible but hollow (data-capped).
		expect(dots.some(dot => dot.hasAttribute("data-capped"))).toBe(false);
	});

	it("renders no ladder at all when the model has no controllable efforts", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () =>
			root.render(
				<ModelSelector
					rpc={rpc}
					sessionId={null}
					presetId="mock/alpha"
					capsule
					thinking={{ value: null, efforts: [], onCommit: () => {} }}
				/>,
			),
		);
		await flush();
		await act(async () => container.querySelector<HTMLElement>(".gui-model-capsule-seg-btn")?.click());
		await flush();
		// No separator over nothing, and no dead track.
		expect(document.body.querySelector(".gui-model-menu-think") === null).toBe(true);
		expect(document.body.querySelector(".gui-slider-track") === null).toBe(true);
	});
});

describe("a bot's model selector carries its level suffix", () => {
	it("splits the level off the selector and rebuilds the same string", () => {
		expect(splitBotModel("mock/alpha:high")).toEqual({ model: "mock/alpha", level: "high" });
		expect(joinBotModel("mock/alpha", "high")).toBe("mock/alpha:high");
		expect(joinBotModel("mock/alpha", null)).toBe("mock/alpha");
		expect(joinBotModel("", "high")).toBe("");
	});

	it("leaves a trailing colon that is part of the id alone", () => {
		// Real model ids end in `:max` / `:exacto`; only the resolver's own
		// suffix vocabulary is a level.
		expect(splitBotModel("glm/glm-4.7:max")).toEqual({ model: "glm/glm-4.7", level: "max" });
		expect(splitBotModel("openrouter/x:exacto")).toEqual({ model: "openrouter/x:exacto", level: null });
		expect(splitBotModel("mock/alpha")).toEqual({ model: "mock/alpha", level: null });
		expect(splitBotModel(null)).toEqual({ model: "", level: null });
	});
});

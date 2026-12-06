import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ModelSelector } from "../src/components/ModelSelector";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The picker's rail is the navigation, the list is the choice.
 *
 * Two regressions this pins:
 *  - favorites/recents were authored with a label KEY only, so the header
 *    guard (`sec.label && …`) dropped their chevron and they could not fold;
 *  - provider groups were built from rows that EXCLUDED favorites, so pinning
 *    a model removed it from the provider that serves it.
 */

const MODELS = [
	{ id: "a1", name: "Alpha One", provider: "alpha" },
	{ id: "a2", name: "Alpha Two", provider: "alpha" },
	{ id: "a3", name: "Alpha Three", provider: "alpha" },
	{ id: "b1", name: "Beta One", provider: "beta" },
	{ id: "b2", name: "Beta Two", provider: "beta" },
	{ id: "g1", name: "Gamma One", provider: "gamma" },
];

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable" || method === "models.list") return MODELS;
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

function chips(provider: string): number {
	return [...document.body.querySelectorAll<HTMLElement>(".gui-model-opt .gui-provider-chip")].filter(
		node => (node.textContent ?? "").trim() === provider,
	).length;
}

async function openMenu(): Promise<HTMLElement> {
	localStorage.setItem("musepi-gui-fav-models", JSON.stringify(["alpha/a1"]));
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(<ModelSelector rpc={rpc} sessionId={null} presetId="alpha/a1" onSelect={() => {}} />),
	);
	await flush();
	await act(async () => container.querySelector<HTMLElement>(".gui-model-btn")?.click());
	await flush();
	return container;
}

describe("model menu filter rail", () => {
	it("lists all / favorites / each provider and keeps a pinned model in its provider group", async () => {
		await openMenu();

		// Two fixed rows + one per provider, and exactly one carries the selection.
		expect(document.body.querySelectorAll("[data-rail-key]")).toHaveLength(5);
		for (const key of ["all", "fav", "alpha", "beta", "gamma"]) {
			expect(document.body.querySelector(`[data-rail-key="${key}"]`)).not.toBeNull();
		}
		expect(document.body.querySelectorAll(".gui-model-rail-item[aria-selected='true']")).toHaveLength(1);

		// Favorites AND the three provider groups each have a foldable header.
		expect(document.body.querySelectorAll(".gui-model-sec-head")).toHaveLength(4);

		// 6 models + the pinned a1 also listed under alpha = 7 rows; the pin does
		// not disappear from the provider that serves it.
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(7);
		expect(chips("alpha")).toBe(4);
	});

	it("filters to one provider, then to favorites, and folds the favorites header", async () => {
		await openMenu();

		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="beta"]')?.click());
		await flush();
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(2);
		expect(chips("beta")).toBe(2);
		expect(document.body.querySelector(".gui-model-rail-item--on")?.getAttribute("data-rail-key")).toBe("beta");

		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="fav"]')?.click());
		await flush();
		// Favorites is the whole list: one row and one header (no provider duplicate).
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(1);
		const header = document.body.querySelector<HTMLElement>(".gui-model-sec-head");
		expect(header).not.toBeNull();
		expect(header?.getAttribute("aria-expanded")).toBe("true");

		await act(async () => header?.click());
		await flush();
		expect(header?.getAttribute("aria-expanded")).toBe("false");
		expect(document.body.querySelector(".gui-collapse")?.getAttribute("aria-hidden")).toBe("true");
	});

	it("keeps recents out of a provider view", async () => {
		await openMenu();
		// Recents belong to the all-models view only: a provider filter is a
		// single-provider answer, so no cross-provider section rides along.
		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="gamma"]')?.click());
		await flush();
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(1);
		expect(document.body.querySelectorAll(".gui-model-sec-head")).toHaveLength(0);
	});
});

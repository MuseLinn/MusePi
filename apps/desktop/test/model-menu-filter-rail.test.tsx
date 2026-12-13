import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The picker's rail is the navigation, the list is the choice.
 *
 * Three contracts this pins:
 *  - the rail is ICONS ONLY (grid / star / one brand mark per provider): a
 *    label plus a count turned it into a second table beside the list;
 *  - each row opens with its provider's brand mark, so the provider chip that
 *    repeated the section header is gone and the row is one line tall;
 *  - favorites/recents keep their foldable headers, and a pinned model stays
 *    listed under the provider that serves it.
 */

const MODELS = [
	{ id: "a1", name: "Alpha One", provider: "anthropic" },
	{ id: "a2", name: "Alpha Two", provider: "anthropic" },
	{ id: "a3", name: "Alpha Three", provider: "anthropic" },
	{ id: "b1", name: "Beta One", provider: "openai" },
	{ id: "b2", name: "Beta Two", provider: "openai" },
	{ id: "g1", name: "Gamma One", provider: "google" },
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

/** Rows currently drawn for one provider (the mark is the row's identity). */
function rowsFor(provider: string): number {
	return [...document.body.querySelectorAll<HTMLElement>(".gui-model-opt")].filter(
		node => node.dataset.provider === provider,
	).length;
}

async function openMenu(): Promise<HTMLElement> {
	localStorage.setItem("musepi-gui-fav-models", JSON.stringify(["anthropic/a1"]));
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(<ModelSelector rpc={rpc} sessionId={null} presetId="anthropic/a1" onSelect={() => {}} />),
	);
	await flush();
	await act(async () => container.querySelector<HTMLElement>(".gui-model-btn")?.click());
	await flush();
	return container;
}

describe("model menu filter rail", () => {
	it("is an icon rail, and a pinned model stays in its provider group", async () => {
		await openMenu();

		// Two fixed rows + one per provider, every one carrying a mark and its
		// name only in the tooltip: no visible label, no count.
		const railItems = [...document.body.querySelectorAll<HTMLElement>("[data-rail-key]")];
		expect(railItems).toHaveLength(5);
		expect(railItems.every(item => item.querySelector("svg") !== null)).toBe(true);
		expect(railItems.every(item => (item.getAttribute("aria-label") ?? "").length > 0)).toBe(true);
		expect(document.body.querySelector(".gui-model-rail-label") === null).toBe(true);
		expect(document.body.querySelector(".gui-model-rail-count") === null).toBe(true);
		expect(document.body.querySelectorAll(".gui-model-rail-item[aria-selected='true']")).toHaveLength(1);

		// Favorites AND the three provider groups each have a foldable header.
		expect(document.body.querySelectorAll(".gui-model-sec-head")).toHaveLength(4);

		// 6 models + the pinned a1 also listed under alpha = 7 rows; the pin does
		// not disappear from the provider that serves it.
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(7);
		expect(rowsFor("anthropic")).toBe(4);
	});

	it("opens every row with its provider mark, on one line", async () => {
		await openMenu();
		const rows = [...document.body.querySelectorAll<HTMLElement>(".gui-model-opt")];
		// Every row starts with an icon (the brand mark), and the old two-line
		// structure (chips below the name) is gone.
		expect(rows.every(row => row.firstElementChild?.tagName.toLowerCase() === "svg")).toBe(true);
		expect(document.body.querySelector(".gui-model-opt .gui-provider-chip") === null).toBe(true);
	});

	it("filters to one provider, then to favorites, and folds the favorites header", async () => {
		await openMenu();

		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="openai"]')?.click());
		await flush();
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(2);
		expect(rowsFor("openai")).toBe(2);
		expect(document.body.querySelector(".gui-model-rail-item--on")?.getAttribute("data-rail-key")).toBe("openai");

		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="fav"]')?.click());
		await flush();
		// Favorites is the whole list: one row and one header (no provider duplicate).
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(1);
		const header = document.body.querySelector<HTMLElement>(".gui-model-sec-head");
		expect(header !== null).toBe(true);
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
		await act(async () => document.body.querySelector<HTMLElement>('[data-rail-key="google"]')?.click());
		await flush();
		expect(document.body.querySelectorAll(".gui-model-opt")).toHaveLength(1);
		expect(document.body.querySelectorAll(".gui-model-sec-head")).toHaveLength(0);
	});
});

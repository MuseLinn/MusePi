import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	GETTING_STARTED_STEPS,
	GETTING_STARTED_STORAGE_KEY,
	GettingStartedCard,
	readGettingStarted,
	writeGettingStarted,
} from "../src/components/GettingStartedCard";

/**
 * REA reference contract: a collapsible checklist card with a completion bar.
 * Each row opens a real host entry point and counts done on arrival; the
 * leading circle toggles done without navigating; the first pending row is
 * the emphasised next step; collapse / dismiss / progress survive a renderer
 * reload. The overflow menu is the shared MenuPopup, so its items portal out
 * of the card subtree — queries for them go to `document`, not the host.
 */

const mounted = new Set<Root>();
afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
});

async function mount(card: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(card));
	return host;
}

function card(onAction: (id: string) => void = () => {}) {
	return createElement(GettingStartedCard, { onAction });
}

describe("GettingStartedCard", () => {
	it("renders every step with a zeroed progress bar", async () => {
		const host = await mount(card());
		const rows = [...host.querySelectorAll<HTMLButtonElement>(".gui-getting-started-row")];
		expect(rows).toHaveLength(GETTING_STARTED_STEPS.length);
		const bar = host.querySelector<HTMLElement>('[role="progressbar"]');
		expect(bar?.getAttribute("aria-valuenow")).toBe("0");
		expect(bar?.getAttribute("aria-valuemax")).toBe(String(GETTING_STARTED_STEPS.length));
	});

	it("opens the host action, marks the row done and persists progress", async () => {
		const opened: string[] = [];
		const host = await mount(card(id => opened.push(id)));
		await act(async () => host.querySelector<HTMLButtonElement>('[data-step="provider"]')?.click());
		expect(opened).toEqual(["provider"]);
		expect(host.querySelector('[data-step="provider"]')?.className).toContain("--done");
		expect(host.querySelector<HTMLElement>('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
		expect(readGettingStarted().done).toEqual(["provider"]);

		// Re-clicking a done row still opens the entry point without double-counting.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-step="provider"]')?.click());
		expect(opened).toEqual(["provider", "provider"]);
		expect(readGettingStarted().done).toEqual(["provider"]);
	});

	it("collapses and expands without unmounting the list", async () => {
		const host = await mount(card());
		const toggle = host.querySelector<HTMLButtonElement>(".gui-getting-started-toggle")!;
		await act(async () => toggle.click());
		const list = host.querySelector<HTMLElement>(".gui-getting-started-list");
		expect(list?.getAttribute("data-collapsed")).toBe("true");
		expect(list?.getAttribute("aria-hidden")).toBe("true");
		expect(readGettingStarted().collapsed).toBe(true);
		await act(async () => toggle.click());
		expect(list?.getAttribute("data-collapsed")).toBeNull();
	});

	it("restart clears progress and hide removes the card", async () => {
		writeGettingStarted({ collapsed: false, done: ["import", "task"], dismissed: false });
		const host = await mount(card());
		expect(host.querySelector<HTMLElement>('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("2");

		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-more")?.click());
		// MenuPopup portals to the React root (document.body here), never inside
		// the card — that is what stops the sidebar's overflow:hidden clipping it.
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(items).toHaveLength(2);
		expect(items[0]?.closest(".gui-getting-started")).toBeNull();
		await act(async () => items[0]?.click());
		expect(readGettingStarted().done).toEqual([]);

		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-more")?.click());
		await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1]?.click());
		expect(host.querySelector(".gui-getting-started")).toBeNull();
		expect(readGettingStarted().dismissed).toBe(true);
	});

	it("the circle toggles done without opening the entry point", async () => {
		const opened: string[] = [];
		const host = await mount(card(id => opened.push(id)));
		const toggle = host.querySelectorAll<HTMLButtonElement>(".gui-getting-started-check")[1]!;
		expect(toggle.getAttribute("aria-pressed")).toBe("false");

		await act(async () => toggle.click());
		expect(opened).toEqual([]);
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(readGettingStarted().done).toEqual(["provider"]);
		expect(host.querySelector('[data-step="provider"]')?.className).toContain("--done");

		// Toggling again unmarks — a mistaken claim is undoable per row.
		await act(async () => toggle.click());
		expect(readGettingStarted().done).toEqual([]);
	});

	it("only the first pending row carries the next-step emphasis and blurb", async () => {
		const host = await mount(card());
		const items = [...host.querySelectorAll<HTMLElement>(".gui-getting-started-item")];
		expect(items[0]?.className).toContain("--next");
		expect(items.slice(1).some(item => item.className.includes("--next"))).toBe(false);
		const blurbs = [...host.querySelectorAll(".gui-getting-started-row-blurb")];
		expect(blurbs).toHaveLength(1);
		expect(blurbs[0]?.textContent?.trim()).not.toBe("");
		expect(host.querySelectorAll(".gui-getting-started-row-try")).toHaveLength(1);

		// Claiming the first row moves the emphasis (and the blurb) to the next.
		await act(async () => host.querySelectorAll<HTMLButtonElement>(".gui-getting-started-check")[0]?.click());
		const after = [...host.querySelectorAll<HTMLElement>(".gui-getting-started-item")];
		expect(after[0]?.className).not.toContain("--next");
		expect(after[1]?.className).toContain("--next");
		expect(host.querySelectorAll(".gui-getting-started-row-blurb")).toHaveLength(1);
	});

	it("a dismissed card stays dismissed across a reload", async () => {
		writeGettingStarted({ collapsed: false, done: [], dismissed: true });
		const host = await mount(card());
		expect(host.querySelector(".gui-getting-started")).toBeNull();
		expect(localStorage.getItem(GETTING_STARTED_STORAGE_KEY)).toContain("dismissed");
	});
});

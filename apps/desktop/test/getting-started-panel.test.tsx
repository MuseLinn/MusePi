import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	applyGettingStartedSeeds,
	completionStreak,
	GETTING_STARTED_ARRIVED_EVENT,
	GETTING_STARTED_CHANGED_EVENT,
	GETTING_STARTED_OPEN_EVENT,
	GETTING_STARTED_STEPS,
	GETTING_STARTED_STORAGE_KEY,
	GettingStartedPanel,
	type GettingStartedState,
	gettingStartedTodayKey,
	pendingGettingStartedCount,
	readGettingStarted,
	writeGettingStarted,
} from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * REA reference contract: the getting-started second-tier panel. The hero
 * names the first pending step; every row opens its real host entry point
 * through the `musepi-getting-started-open` window event and counts done on
 * arrival; the leading circle toggles done without navigating; completion
 * dates are recorded for the progress streak; the ⋯ menu is the shared
 * MenuPopup, so its items portal out of the panel subtree (queries for them
 * go to `document`, not the host).
 */

const mounted = new Set<Root>();
const heard = { open: [] as string[], changed: 0 };
const onOpen = (event: Event): void => {
	heard.open.push((event as CustomEvent<string>).detail);
};
const onChanged = (): void => {
	heard.changed += 1;
};
window.addEventListener(GETTING_STARTED_OPEN_EVENT, onOpen);
window.addEventListener(GETTING_STARTED_CHANGED_EVENT, onChanged);

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
	heard.open.length = 0;
	heard.changed = 0;
});

async function mount(panel: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(panel));
	return host;
}

const panel = () => createElement(GettingStartedPanel);

/** Simulate the host shell confirming it opened a step's entry point. */
async function arrive(id: string): Promise<void> {
	await act(async () => {
		window.dispatchEvent(new CustomEvent(GETTING_STARTED_ARRIVED_EVENT, { detail: id }));
	});
}

describe("GettingStartedPanel", () => {
	it("renders every step grouped, with the first pending step as hero and next row", async () => {
		const host = await mount(panel());
		expect(host.querySelectorAll(".gui-getting-started-row")).toHaveLength(GETTING_STARTED_STEPS.length);
		expect(host.querySelectorAll(".gui-getting-started-item--next")).toHaveLength(1);
		expect(host.querySelectorAll(".gui-getting-started-hero")).toHaveLength(1);
		// Every row carries its blurb now — the panel scrolls, unlike the old dock.
		expect(host.querySelectorAll(".gui-getting-started-row-blurb")).toHaveLength(GETTING_STARTED_STEPS.length);
		const bar = host.querySelector<HTMLElement>('[role="progressbar"]');
		expect(bar?.getAttribute("aria-valuenow")).toBe("0");
		expect(bar?.getAttribute("aria-valuemax")).toBe(String(GETTING_STARTED_STEPS.length));
		expect(pendingGettingStartedCount(readGettingStarted())).toBe(GETTING_STARTED_STEPS.length);
	});

	it("a row click only asks the host to open; the host's ARRIVED confirmation marks done with today's date", async () => {
		const host = await mount(panel());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-step="provider"]')?.click());
		expect(heard.open).toEqual(["provider"]);
		// No arrival confirmation yet — nothing is marked, nothing changed.
		expect(heard.changed).toBe(0);
		expect(readGettingStarted().done).toEqual([]);

		await arrive("provider");
		expect(heard.changed).toBeGreaterThan(0);
		expect(host.querySelector('[data-step="provider"]')?.className).toContain("--done");
		expect(readGettingStarted().done).toEqual(["provider"]);
		expect(readGettingStarted().doneAt.provider).toBe(gettingStartedTodayKey());
		expect(pendingGettingStartedCount(readGettingStarted())).toBe(GETTING_STARTED_STEPS.length - 1);

		// The hero advances to the next pending step.
		expect(host.querySelector(".gui-getting-started-hero-title")?.textContent).toBe(
			host.querySelector('[data-step="appearance"] .gui-getting-started-row-label')?.textContent,
		);

		// Re-clicking a done row still opens the entry point without double-counting.
		await act(async () => host.querySelector<HTMLButtonElement>('[data-step="provider"]')?.click());
		await arrive("provider");
		expect(heard.open).toEqual(["provider", "provider"]);
		expect(readGettingStarted().done).toEqual(["provider"]);
	});

	it("the circle toggles done without asking the host to open anything", async () => {
		const host = await mount(panel());
		const toggle = host.querySelectorAll<HTMLButtonElement>(".gui-getting-started-check")[0]!;
		expect(toggle.getAttribute("aria-pressed")).toBe("false");

		await act(async () => toggle.click());
		expect(heard.open).toEqual([]);
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(readGettingStarted().done).toEqual([GETTING_STARTED_STEPS[0]?.id]);

		// Toggling again unmarks — and drops the recorded date with it.
		await act(async () => toggle.click());
		expect(readGettingStarted().done).toEqual([]);
		expect(readGettingStarted().doneAt).toEqual({});
	});

	it("the hero's mark button claims the next step without navigating", async () => {
		const host = await mount(panel());
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-hero-mark")?.click());
		expect(heard.open).toEqual([]);
		expect(readGettingStarted().done).toEqual([GETTING_STARTED_STEPS[0]?.id]);
	});

	it("restart clears progress, dates included", async () => {
		const host = await mount(panel());
		await act(async () => host.querySelector<HTMLButtonElement>('[data-step="voice"]')?.click());
		await arrive("voice");
		expect(readGettingStarted().done).toEqual(["voice"]);

		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-more")?.click());
		// MenuPopup portals to the React root (document.body here), never inside
		// the panel subtree.
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(items).toHaveLength(2);
		expect(items[0]?.closest(".gui-getting-started-panel") === null).toBe(true);
		await act(async () => items[0]?.click());
		expect(readGettingStarted().done).toEqual([]);
		expect(readGettingStarted().doneAt).toEqual({});
		expect(pendingGettingStartedCount(readGettingStarted())).toBe(GETTING_STARTED_STEPS.length);
	});

	it("hiding the rail entry records the dismissed flag the host enforces", async () => {
		const host = await mount(panel());
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-more")?.click());
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(items).toHaveLength(2);
		await act(async () => items[1]?.click());
		expect(readGettingStarted().dismissed).toBe(true);
		expect(heard.changed).toBeGreaterThan(0);
	});

	it("adopts host-seeded state landing in storage while open", async () => {
		const host = await mount(panel());
		expect(host.querySelector('[data-step="voice"]')?.className).not.toContain("--done");
		// The host shell seeds behind the panel's back (storage + CHANGED).
		writeGettingStarted({
			collapsed: false,
			done: ["voice"],
			doneAt: {},
			dismissed: false,
			providerSeeded: false,
			probed: ["voice"],
		});
		await act(async () => {
			window.dispatchEvent(new CustomEvent(GETTING_STARTED_CHANGED_EVENT));
		});
		expect(host.querySelector('[data-step="voice"]')?.className).toContain("--done");
	});

	it("a legacy v1 payload (done without dates) still reads, with no streak lines", async () => {
		window.localStorage.setItem(
			GETTING_STARTED_STORAGE_KEY,
			JSON.stringify({ collapsed: true, done: ["task", "voice"], dismissed: false }),
		);
		const host = await mount(panel());
		expect(host.querySelectorAll(".gui-getting-started-row--done")).toHaveLength(2);
		expect(host.querySelectorAll(".gui-getting-started-stat")).toHaveLength(0);
	});

	it("all done shows the completion hint instead of a hero action", async () => {
		writeGettingStarted({
			collapsed: false,
			done: GETTING_STARTED_STEPS.map(step => step.id),
			doneAt: {},
			dismissed: false,
			providerSeeded: false,
			probed: [],
		});
		const host = await mount(panel());
		expect(host.querySelector(".gui-getting-started-hero-try") === null).toBe(true);
		expect(host.querySelector(".gui-getting-started-hero-blurb")?.textContent?.trim()).not.toBe("");
		expect(pendingGettingStartedCount(readGettingStarted())).toBe(0);
	});
});

describe("applyGettingStartedSeeds (host-owned factual seeds)", () => {
	const base = (): GettingStartedState => ({
		collapsed: false,
		done: [],
		doneAt: {},
		dismissed: false,
		providerSeeded: false,
		probed: [],
	});

	it("provider ready seeds done without a date, and is idempotent", () => {
		const seeded = applyGettingStartedSeeds(base(), { providerReady: true });
		expect(seeded.done).toEqual(["provider"]);
		expect(seeded.doneAt).toEqual({});
		expect(seeded.providerSeeded).toBe(true);
		// Same facts again: no change, same reference (host skips the write).
		expect(applyGettingStartedSeeds(seeded, { providerReady: true })).toBe(seeded);
	});

	it("provider seeds once as a historical achievement; a manual unmark afterwards sticks", () => {
		const seeded = applyGettingStartedSeeds(base(), { providerReady: true });
		expect(seeded.done).toEqual(["provider"]);
		const unmarked: GettingStartedState = { ...seeded, done: [] };
		expect(applyGettingStartedSeeds(unmarked, { providerReady: true })).toBe(unmarked);
	});

	it("a cron task on disk seeds the task row once", () => {
		const seeded = applyGettingStartedSeeds(base(), { hasCronTask: true });
		expect(seeded.done).toEqual(["task"]);
		expect(seeded.probed).toEqual(["task"]);
		expect(applyGettingStartedSeeds(seeded, { hasCronTask: true })).toBe(seeded);
	});

	it("no facts leaves state untouched (same reference)", () => {
		const state = base();
		expect(applyGettingStartedSeeds(state, {})).toBe(state);
		expect(applyGettingStartedSeeds(state, { providerReady: false })).toBe(state);
	});

	it("firstChat and voice seed once via probed; an unmark afterwards sticks", () => {
		const seeded = applyGettingStartedSeeds(base(), { hasSessionWithMessages: true, voiceReady: true });
		expect(seeded.done).toEqual(["firstChat", "voice"]);
		expect(seeded.probed).toEqual(["firstChat", "voice"]);
		expect(seeded.doneAt).toEqual({});
		const unmarked: GettingStartedState = { ...seeded, done: [] };
		expect(applyGettingStartedSeeds(unmarked, { hasSessionWithMessages: true, voiceReady: true })).toBe(unmarked);
	});
});

describe("completionStreak", () => {
	it("reads empty, single-day, consecutive and broken runs honestly", () => {
		expect(completionStreak({})).toEqual({ current: 0, best: 0, last: null });
		expect(completionStreak({ a: "2026-12-10" }, "2026-12-10")).toEqual({ current: 1, best: 1, last: "2026-12-10" });
		expect(completionStreak({ a: "2026-12-08", b: "2026-12-09", c: "2026-12-10" }, "2026-12-10")).toEqual({
			current: 3,
			best: 3,
			last: "2026-12-10",
		});
		// A gap breaks current but not best.
		expect(completionStreak({ a: "2026-12-05", b: "2026-12-06", c: "2026-12-10" }, "2026-12-10")).toEqual({
			current: 1,
			best: 2,
			last: "2026-12-10",
		});
		// Yesterday still counts as live; two missed days reads 0.
		expect(completionStreak({ a: "2026-12-09" }, "2026-12-10").current).toBe(1);
		expect(completionStreak({ a: "2026-12-08" }, "2026-12-10")).toEqual({ current: 0, best: 1, last: "2026-12-08" });
	});
});

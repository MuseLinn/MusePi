import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	AutoCompactThresholdControl,
	type CompactionThresholdView,
} from "@musepi/client-ui-composer/src/composer/auto-compact-threshold";
import { ContextRing } from "@musepi/client-ui-composer/src/composer/ContextRing";
import { ContextUsageCard } from "@musepi/client-ui-composer/src/composer/context-dialog";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function mount(element: ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(element));
	return container;
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

/** Invoke the React prop directly: this harness ignores native input events
 *  on controlled fields (same pattern as settings-controls.test.tsx). */
function fire(element: Element, prop: string, event: unknown): void {
	const key = Object.keys(element).find(name => name.startsWith("__reactProps$"));
	const props = key
		? (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[key]
		: undefined;
	const handler = props?.[prop];
	if (!handler) throw new Error(`no React ${prop} handler`);
	act(() => handler(event));
}

const base: CompactionThresholdView = {
	thresholdTokens: 80_000,
	thresholdPercent: 40,
	thresholdMode: "percent",
	thresholdScope: "global",
	thresholdValuePercent: 40,
	thresholdModelKey: null,
};

describe("AutoCompactThresholdControl", () => {
	it("commits a percentage once, on release", async () => {
		const changes: number[] = [];
		const host = await mount(
			<AutoCompactThresholdControl
				view={base}
				onChange={p => changes.push(p)}
				onReset={() => {}}
				onSwitchToPercent={() => {}}
			/>,
		);
		const slider = host.querySelector<HTMLInputElement>("input[type=range]");
		expect(slider?.value).toBe("40");
		expect(changes).toEqual([]);

		act(() => {
			// The handler reads event.target.value; drive the DOM value too.
			if (slider) slider.value = "65";
		});
		fire(slider!, "onChange", { target: slider, currentTarget: slider });
		expect(changes).toEqual([]);
		fire(slider!, "onPointerUp", {});
		expect(changes).toEqual([65]);
	});

	it("does not turn the auto resting point into an explicit setting without a drag", async () => {
		const changes: number[] = [];
		const host = await mount(
			<AutoCompactThresholdControl
				view={{ ...base, thresholdMode: "auto", thresholdValuePercent: null, thresholdPercent: 85 }}
				onChange={p => changes.push(p)}
				onReset={() => {}}
				onSwitchToPercent={() => {}}
			/>,
		);
		const slider = host.querySelector<HTMLInputElement>("input[type=range]");
		expect(slider?.value).toBe("85");
		fire(slider!, "onPointerUp", {});
		expect(changes).toEqual([]);

		act(() => {
			if (slider) slider.value = "70";
		});
		fire(slider!, "onChange", { target: slider, currentTarget: slider });
		fire(slider!, "onKeyUp", {});
		expect(changes).toEqual([70]);
	});

	it("labels a fixed token cap and offers the equivalent percentage", async () => {
		const switched: number[] = [];
		const host = await mount(
			<AutoCompactThresholdControl
				view={{
					...base,
					thresholdTokens: 190_000,
					thresholdPercent: 95,
					thresholdMode: "fixed",
					thresholdValuePercent: null,
				}}
				onChange={() => {}}
				onReset={() => {}}
				onSwitchToPercent={p => switched.push(p)}
			/>,
		);
		expect(host.querySelector("input[type=range]") === null).toBe(true);
		const button = host.querySelector("button");
		expect(button === null).toBe(false);
		fire(button!, "onClick", {});
		expect(switched).toEqual([95]);
	});

	it("resets a per-model percentage to the global policy", async () => {
		let resets = 0;
		const host = await mount(
			<AutoCompactThresholdControl
				view={{
					...base,
					thresholdPercent: 55,
					thresholdValuePercent: 55,
					thresholdScope: "model",
					thresholdModelKey: "acme/wide",
				}}
				onChange={() => {}}
				onReset={() => {
					resets += 1;
				}}
				onSwitchToPercent={() => {}}
			/>,
		);
		const button = host.querySelector("button");
		fire(button!, "onClick", {});
		expect(resets).toBe(1);
	});

	it("surfaces a write failure instead of snapping back silently", async () => {
		const host = await mount(
			<AutoCompactThresholdControl
				view={base}
				error="settings write refused"
				onChange={() => {}}
				onReset={() => {}}
				onSwitchToPercent={() => {}}
			/>,
		);
		const alert = host.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("settings write refused");
	});

	it("opens inside the context ring popover with the effective share", async () => {
		const host = await mount(
			<ContextRing
				percent={40}
				tokens={80_000}
				contextWindow={200_000}
				threshold={{ ...base, thresholdMode: "auto", thresholdValuePercent: null, thresholdPercent: 85 }}
				onThresholdChange={() => {}}
				onThresholdReset={() => {}}
				onThresholdSwitchToPercent={() => {}}
			/>,
		);
		fire(host.querySelector("button")!, "onClick", {});
		const pop = document.querySelector<HTMLElement>(".gui-context-pop")!;
		const slider = pop.querySelector<HTMLInputElement>("input[type=range]");
		expect(slider === null).toBe(false);
		expect(slider?.value).toBe("85");
		// Hierarchy contract: the control closes the card, after every usage
		// reading, rather than splitting the readout rows.
		const threshold = pop.querySelector<HTMLElement>(".gui-context-threshold")!;
		expect(threshold.parentElement?.lastElementChild).toBe(threshold);
	});

	it("keeps the /context card a report first and the trigger last", async () => {
		await mount(
			<ContextUsageCard
				loading={false}
				onClose={() => {}}
				onThresholdChange={() => {}}
				onThresholdReset={() => {}}
				onThresholdSwitchToPercent={() => {}}
				data={{
					...base,
					tokens: 80_000,
					contextWindow: 200_000,
					percent: 40,
					breakdown: {
						contextWindow: 200_000,
						usedTokens: 80_000,
						systemPromptTokens: 10_000,
						systemToolsTokens: 5_000,
						systemContextTokens: 0,
						skillsTokens: 0,
						messagesTokens: 65_000,
					},
				}}
			/>,
		);
		const panel = document.querySelector<HTMLElement>(".gui-quota-panel")!;
		const threshold = panel.querySelector<HTMLElement>(".gui-context-threshold")!;
		expect(threshold.parentElement?.lastElementChild).toBe(threshold);
	});
});

describe("W533 local engine context readings", () => {
	const localUsage = {
		input: 1000,
		output: 300,
		cacheRead: 200,
		cacheWrite: 50,
		totalTokens: 1550,
		cost: 0.0123,
		cacheHitRate: (200 / (200 + 50 + 1000)) * 100,
	};
	const localBreakdown = {
		contextWindow: 128000,
		usedTokens: 9000,
		systemPromptTokens: 2000,
		systemToolsTokens: 1000,
		systemContextTokens: 0,
		skillsTokens: 0,
		messagesTokens: 6000,
	};

	it("ContextRing popover shows the engine-reported window, cache hit rate and spend", async () => {
		const host = await mount(
			<ContextRing
				percent={(9000 / 128000) * 100}
				tokens={9000}
				contextWindow={128000}
				usage={localUsage}
				snapcompact={null}
			/>,
		);
		fire(host.querySelector("button")!, "onClick", {});
		const pop = document.querySelector<HTMLElement>(".gui-context-pop")!;
		expect(pop === null).toBe(false);
		const text = pop.textContent ?? "";
		expect(text).toContain("9K");
		expect(text).toContain("128K");
		expect(text).toContain("16.0%");
		expect(text).toContain("$0.012");
	});

	it("ContextUsageCard shows the local model, real window, cache hit rate and spend", async () => {
		await mount(
			<ContextUsageCard
				loading={false}
				onClose={() => {}}
				data={{
					...base,
					tokens: 9000,
					contextWindow: 128000,
					percent: (9000 / 128000) * 100,
					model: "local/custom-fake",
					breakdown: localBreakdown,
					usage: localUsage,
				}}
			/>,
		);
		const panel = document.querySelector<HTMLElement>(".gui-quota-panel")!;
		const text = panel.textContent ?? "";
		expect(text).toContain("local/custom-fake");
		expect(text).toContain("128K");
		expect(text).toContain("16.0%");
		expect(text).toContain("$0.012");
	});

	it("marks an unanchored (estimated) context breakdown in the ring popover and /context card", async () => {
		const host = await mount(
			<ContextRing
				percent={5}
				tokens={6400}
				contextWindow={128000}
				usage={localUsage}
				anchored={false}
				snapcompact={null}
			/>,
		);
		fire(host.querySelector("button")!, "onClick", {});
		const ringPop = document.querySelector<HTMLElement>(".gui-context-pop")!;
		const ringNote = ringPop.querySelector<HTMLElement>("[data-context-estimated]");
		expect(ringNote === null).toBe(false);
		expect((ringNote?.textContent ?? "").length).toBeGreaterThan(0);

		await mount(
			<ContextUsageCard
				loading={false}
				onClose={() => {}}
				data={{
					...base,
					tokens: 6400,
					contextWindow: 128000,
					percent: 5,
					model: "local/custom-fake",
					breakdown: { ...localBreakdown, usedTokens: 6400, anchored: false },
					usage: localUsage,
				}}
			/>,
		);
		const cards = [...document.querySelectorAll<HTMLElement>(".gui-quota-panel")];
		const card = cards.at(-1)!;
		const cardNote = card.querySelector<HTMLElement>("[data-context-estimated]");
		expect(cardNote === null).toBe(false);
		expect((cardNote?.textContent ?? "").length).toBeGreaterThan(0);
	});

	it("does not show the estimated marker when the breakdown is anchored (or not provided)", async () => {
		const host = await mount(
			<ContextRing
				percent={5}
				tokens={9000}
				contextWindow={128000}
				usage={localUsage}
				anchored={true}
				snapcompact={null}
			/>,
		);
		fire(host.querySelector("button")!, "onClick", {});
		const ringPop = document.querySelector<HTMLElement>(".gui-context-pop")!;
		expect(ringPop.querySelector("[data-context-estimated]") === null).toBe(true);

		await mount(
			<ContextUsageCard
				loading={false}
				onClose={() => {}}
				data={{
					...base,
					tokens: 9000,
					contextWindow: 128000,
					percent: (9000 / 128000) * 100,
					model: "local/custom-fake",
					breakdown: { ...localBreakdown, anchored: true },
					usage: localUsage,
				}}
			/>,
		);
		const cards = [...document.querySelectorAll<HTMLElement>(".gui-quota-panel")];
		expect(cards.at(-1)?.querySelector("[data-context-estimated]") === null).toBe(true);
	});
});

import { MODEL_LIST_INITIAL_ROWS, ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
/**
 * A 400-model catalog must open and type like a 16-model one.
 *
 * The picker mounts a budgeted window of rows rather than the whole catalog
 * (`MODEL_LIST_INITIAL_ROWS`); this measures the costs a user actually feels, in
 * wall-clock ms:
 *
 *  - open: the click that reveals the menu;
 *  - echo: how long the input takes to answer a keystroke (the rows are
 *    deferred, so typing never waits for them);
 *  - rerender: one steady-state query change, rows included;
 *  - scroll: one frame over a full window.
 *
 * These are asserted as bounds, so a regression that drops the budget or puts
 * the row work back on the keystroke path fails here instead of being noticed
 * later as "有点卡顿".
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const PROVIDERS = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
const CATALOG = Array.from({ length: 400 }, (_, i) => ({
	id: `model-${i}`,
	name: `Model ${i} ${i % 7 === 0 ? "Flash" : i % 5 === 0 ? "Pro" : ""}`.trim(),
	provider: PROVIDERS[i % PROVIDERS.length],
	contextWindow: 128_000,
	reasoning: i % 3 === 0,
	vision: i % 4 === 0,
}));

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable" || method === "models.list") return CATALOG;
		return null;
	},
	addEventListener: () => () => {},
} as never;

const seat = (children: React.ReactNode) => (
	<div style={{ width: 780, padding: 40, background: "var(--color-surface)" } as CSSProperties}>{children}</div>
);

/** ms until the next painted frame. */
async function untilFirstPaint(run: () => void): Promise<number> {
	const start = performance.now();
	run();
	await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
	return Math.round(performance.now() - start);
}

/** ms until the change has been laid out and painted twice. */
async function untilPainted(run: () => void): Promise<number> {
	const start = performance.now();
	run();
	await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
	await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
	await sleep(0);
	return Math.round(performance.now() - start);
}

function setQuery(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Mean ms per painted frame across alternating scroll steps. */
async function scrollAverage(list: HTMLElement, from: number, to: number): Promise<number> {
	const samples: number[] = [];
	for (let i = 0; i < 4; i += 1) {
		samples.push(
			await untilPainted(() => {
				list.scrollTop = i % 2 === 0 ? to : from;
			}),
		);
	}
	return Math.round(samples.reduce((sum, ms) => sum + ms, 0) / samples.length);
}

const timings = { open: -1, echo: -1, rerender: -1, scroll: -1, rows: -1 };

const scenarios = {
	"model-menu-open-cost": {
		// `viewport`: the menu is a `position: fixed` portal, and an element
		// screenshot of it paints empty.
		capture: "viewport",
		async render(root) {
			await mount(
				seat(<ModelSelector rpc={rpc} sessionId={null} presetId="alpha/model-0" onSelect={() => {}} />),
				root,
			);
			await sleep(150);
			const open = await untilPainted(() => {
				root.querySelector<HTMLElement>(".gui-model-btn")?.click();
			});
			const list = document.body.querySelector<HTMLElement>(".gui-model-list");
			const input = document.body.querySelector<HTMLInputElement>(".gui-model-menu-input");
			const rows = document.body.querySelectorAll(".gui-model-opt").length;

			let echo = -1;
			let rerender = -1;
			let scroll = -1;
			if (input) {
				// The first query change also pays the cold paint of the brand marks;
				// the SECOND one is what typing feels like, so that is what is asserted.
				await untilPainted(() => setQuery(input, "model 2"));
				echo = await untilFirstPaint(() => setQuery(input, "model 2 f"));
				rerender = await untilPainted(() => {});
				await untilPainted(() => setQuery(input, ""));
			}
			if (list) scroll = await scrollAverage(list, 0, 240);

			Object.assign(timings, { open, echo, rerender, scroll, rows });
			await sleep(120);
		},
		measure() {
			return {
				openMs: timings.open,
				echoMs: timings.echo,
				rerenderMs: timings.rerender,
				scrollMs: timings.scroll,
				rows: timings.rows,
				catalog: CATALOG.length,
			};
		},
		expect: {
			// A 400-model catalog mounts its first window and nothing more.
			rows: MODEL_LIST_INITIAL_ROWS,
			catalog: 400,
			// Bounds, not budgets: generous for a cold headless frame, tight
			// enough that mounting the catalog (or filtering on the keystroke)
			// fails here.
			openMs: { max: 500 },
			echoMs: { max: 120 },
			rerenderMs: { max: 200 },
			scrollMs: { max: 60 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;

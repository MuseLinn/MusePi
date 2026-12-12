import "./happy-dom-shim";
import { afterEach, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The empty-state suggestion row folds between the first 8 chips and all of
 * them. Two properties matter here and neither is visible to a style probe:
 *
 *  - Collapse is ONE commit. An exit animation held the expanded row's height
 *    for 150ms after the click and painted half-transparent chips over a row
 *    that had stopped moving (the "the fold covers the content" report), so the
 *    extras unmount in the same commit that starts the height morph.
 *  - The extra chips carry only a layout/rise class. Opacity and blur belong to
 *    their label: a pane carrying either stops sampling its backdrop, so the
 *    liquid glass would read as flat translucency for the whole reveal (see
 *    `docs/gui/components.md`, "Why the entrance does not fade", and the
 *    `suggest-chips-material` probe). The label is matched by class, never
 *    `> span` — the glass runtime inserts its warp layer as a span first
 *    child — and pane/label share one `--gui-suggest-delay` var, because
 *    `animation-delay` itself does not inherit.
 *  - The toggle reports its state through `aria-expanded`, so assistive tech
 *    does not rely on the button being renamed by its aria-label.
 */

const roots = new Set<Root>();
const rpc = { request: async () => null, addEventListener: () => () => {} } as unknown as RpcClient;
const COLLAPSED_COUNT = 8;

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mountComposer(): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(<HeroComposer onSubmit={() => {}} rpc={rpc} />));
	return container;
}

const chips = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".gui-suggest-chip")];
const toggle = (root: HTMLElement) => root.querySelector<HTMLElement>(".gui-suggest-chip--more");
const extras = (root: HTMLElement) => chips(root).filter(chip => chip.classList.contains("gui-suggest-chip--expand"));

it("expands to every extra plus the management chip, then folds in one commit", async () => {
	const container = await mountComposer();
	// 8 suggestions + the `+` toggle.
	expect(chips(container).length).toBe(COLLAPSED_COUNT + 1);
	expect(toggle(container)?.getAttribute("aria-expanded")).toBe("false");

	await act(async () => toggle(container)?.click());
	// 8 base + 7 extras + 自定义补充 + `✕`.
	expect(chips(container).length).toBe(COLLAPSED_COUNT + 7 + 1 + 1);
	expect(extras(container).length).toBe(7 + 1);
	expect(container.querySelector(".gui-suggest-chip--leaving") === null).toBe(true);
	expect(toggle(container)?.getAttribute("aria-expanded")).toBe("true");

	await act(async () => toggle(container)?.click());
	// Collapsed in the same commit: no fading copy holding the row open.
	expect(chips(container).length).toBe(COLLAPSED_COUNT + 1);
	expect(extras(container).length).toBe(0);
	expect(toggle(container)?.getAttribute("aria-expanded")).toBe("false");
});

it("keeps the reveal on the chip box and its label, never on the glass pane", async () => {
	const container = await mountComposer();
	await act(async () => toggle(container)?.click());

	for (const [i, chip] of extras(container).entries()) {
		// The pane opts into the material; the animation class adds motion only.
		expect(chip.classList.contains("gui-liquid-glass")).toBe(true);
		expect(chip.classList.contains("gui-suggest-chip--expand")).toBe(true);
		// Every extra still exposes its named label the blur-in can ride —
		// matched by class, because a bare <span> would also match the warp
		// layer the glass runtime inserts (covered in a real browser by the
		// `suggest-chips-material` probe; happy-dom never injects it).
		const label = chip.querySelector(".gui-suggest-chip-label");
		expect(label?.textContent?.length ?? 0).toBeGreaterThan(0);
		// One stagger var drives both animations; extras run 0ms, 40ms, …
		// in row order, the management chip last.
		expect(chip.style.getPropertyValue("--gui-suggest-delay").trim()).toBe(`${i * 40}ms`);
	}
	// Class-level guard: nothing on a chip may be named for a fade-out phase.
	expect(container.querySelectorAll(".gui-suggest-chip--leaving").length).toBe(0);
});

it("does not strand an expansion when the toggle is hammered", async () => {
	const container = await mountComposer();
	await act(async () => toggle(container)?.click());
	await act(async () => toggle(container)?.click());
	await act(async () => toggle(container)?.click());

	// Last click opened it; no stale "collapsing" latch can swallow it.
	expect(chips(container).length).toBe(COLLAPSED_COUNT + 7 + 1 + 1);
	expect(extras(container).length).toBe(7 + 1);
	expect(toggle(container)?.getAttribute("aria-expanded")).toBe("true");
});

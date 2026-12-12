/**
 * Behaviour proof for the welcome suggestion chips' expand/collapse.
 *
 * Two reports behind it: with the fold the row "covers the content", and the
 * liquid-glass capsules "only flicker instead of refracting".
 *
 * Cause, measured on this row against a hard-striped page (luma SD inside a
 * chip): plain glass 1.7 (frosted), `filter: blur(0)` 33.2, `opacity: .999`
 * 33.2, `translateY(4px)` 1.5 — Chromium skips backdrop sampling for an element
 * carrying `opacity < 1` or `filter`, and `fill-mode: both` kept `blur(0)` on
 * every expanded chip afterwards. The capsule therefore declares NEITHER; only
 * `transform` moves and the blur-in rides the label, which owns no backdrop.
 * The label is matched by its own class, never `> span`: the runtime inserts
 * the warp layer as a <span> first child of every pane, so a bare span
 * selector would fade the frost layer itself. Pane and label share one
 * delay custom property — `animation-delay` does not inherit.
 *
 * Collapse is one commit: a 150ms exit fade held the expanded row's height and
 * painted half-transparent chips over the row after the fold had started, so
 * the extras unmount with the same commit that starts the height morph.
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import type { RpcClient } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const rpc = { request: async () => null, addEventListener: () => () => {} } as unknown as RpcClient;

const frame = (): Promise<void> => new Promise(r => requestAnimationFrame(() => r()));
const COLLAPSED_COUNT = 8;
// 7 built-in extras + the custom-supplement management chip (toggle excluded).
const EXTRA_COUNT = 8;

function chips(body: ParentNode): HTMLElement[] {
	return [...body.querySelectorAll<HTMLElement>(".gui-suggest-chip")];
}

function extras(body: ParentNode): HTMLElement[] {
	return chips(body).filter(chip => chip.classList.contains("gui-suggest-chip--expand"));
}

export default {
	"suggest-chips-material": {
		capture: ".probe-scene",
		async render(root) {
			ensureLiquidGlass();
			await mount(
				<div
					className="probe-scene"
					style={
						{
							width: 820,
							padding: 20,
							// Hard stripes: a frozen backdrop sample is visible by eye, and
							// the frost's job is to dissolve them.
							background: "repeating-linear-gradient(90deg, #243 0 14px, #e8c79a 14px 28px)",
						} as CSSProperties
					}
				>
					<HeroComposer onSubmit={() => {}} rpc={rpc} />
				</div>,
				root,
			);
			await sleep(500);
		},
		async measure(body) {
			const more = () => body.querySelector<HTMLElement>(".gui-suggest-chip--more");
			const collapsedCount = chips(body).length;
			const initialAria = more()?.getAttribute("aria-expanded");

			more()?.click();
			await frame();
			await sleep(70);
			// Mid-reveal: the pane must already be fully opaque and unfiltered.
			const midPaneOpacity = Math.min(
				...chips(body).map(chip => Number.parseFloat(getComputedStyle(chip).opacity)),
			);
			const midPaneFilters = chips(body)
				.map(chip => getComputedStyle(chip).filter)
				.filter(filter => filter !== "none");
			const labelAnimations = extras(body).map(chip => {
				const label = chip.querySelector(".gui-suggest-chip-label");
				return label ? getComputedStyle(label).animationName : "";
			});
			const ariaExpandedOpen = more()?.getAttribute("aria-expanded");
			// Press feedback rides the independent `scale` property, so the rise
			// animation owning `transform` cannot override it mid-reveal.
			const pressRidesScale = extras(body).every(chip =>
				getComputedStyle(chip).transitionProperty.split(", ").includes("scale"),
			);
			// Pane and label must land on the same stagger beat: the delay is a
			// custom property precisely because `animation-delay` does not inherit.
			const paneDelays = extras(body).map(chip => Number.parseFloat(getComputedStyle(chip).animationDelay));
			const delaysSynced = paneDelays.every((delay, i) => {
				const label = extras(body)[i]?.querySelector(".gui-suggest-chip-label");
				const labelDelay = label ? Number.parseFloat(getComputedStyle(label).animationDelay) : Number.NaN;
				return Math.abs(delay - i * 0.04) < 0.001 && Math.abs(labelDelay - delay) < 0.001;
			});
			// The warp layer is a <span> too: mid-reveal it must carry no
			// animation, no opacity and no filter of its own, or the frost
			// layer fades instead of sampling.
			const warpQuiet = extras(body).every(chip => {
				const warp = chip.querySelector(".gui-liquid-glass-warp");
				if (!warp) return false;
				const style = getComputedStyle(warp);
				return style.animationName === "none" && Number.parseFloat(style.opacity) === 1 && style.filter === "none";
			});
			// The bend is already wired mid-reveal, not only once settled.
			const midFrostWired = extras(body).every(chip => {
				const frost = chip.querySelector(".gui-liquid-glass-frost");
				return frost ? getComputedStyle(frost).backdropFilter.includes("url(") : false;
			});
			await sleep(600);

			const expanded = chips(body);
			const satisfied = expanded.map(chip => {
				const frost = chip.querySelector<HTMLElement>(".gui-liquid-glass-frost");
				return {
					warp: chip.querySelector(".gui-liquid-glass-warp") !== null,
					bend: chip.getAttribute("data-lg-filter") !== null,
					frostBlur: frost ? getComputedStyle(frost).backdropFilter : "",
					filter: getComputedStyle(chip).filter,
					opacity: getComputedStyle(chip).opacity,
				};
			});

			// Collapse lands in one commit: the extras are gone by the next frame,
			// not after an exit fade.
			more()?.click();
			await frame();
			const afterCollapse = chips(body).length;
			const collapsedAria = more()?.getAttribute("aria-expanded");
			const leavingAtCollapse = body.querySelectorAll(".gui-suggest-chip--leaving").length;
			await sleep(500);

			// Leave the row expanded: the capture is the state a user sees after
			// tapping +, and the chips' interiors are what the pixel check reads.
			more()?.click();
			await frame();
			await sleep(700);
			const scene = body.querySelector<HTMLElement>(".probe-scene");
			const sceneBox = scene?.getBoundingClientRect();
			const extraRegions = sceneBox
				? extras(body).map(chip => {
						const b = chip.getBoundingClientRect();
						return {
							text: (chip.textContent ?? "").trim(),
							// a band under the label, inside the rim; 2× for device scale
							x: Math.round((b.left - sceneBox.left + 12) * 2),
							y: Math.round((b.bottom - sceneBox.top - 11) * 2),
							w: Math.round((b.width - 24) * 2),
							h: 6,
						};
					})
				: [];

			return {
				collapsedChips: collapsedCount,
				expandedChips: expanded.length,
				extras: expanded.filter(chip => chip.classList.contains("gui-suggest-chip--expand")).length,
				// Every extra, not a sample: one leaking chip is enough to flicker.
				paneFiltersNone: satisfied.every(chip => chip.filter === "none"),
				paneOpacityOne: satisfied.every(chip => Number.parseFloat(chip.opacity) === 1),
				midPaneOpacity,
				midPaneFilters,
				// The blur-in has to be somewhere, and only the label may carry it:
				// every extra (custom supplement included) animates its label span.
				labelAnimationsOk:
					labelAnimations.length === expanded.length - COLLAPSED_COUNT - 1 &&
					labelAnimations.every(name => name === "gui-suggest-label-in"),
				delaysSynced,
				warpQuiet,
				midFrostWired,
				ariaStateOk: initialAria === "false" && ariaExpandedOpen === "true" && collapsedAria === "false",
				pressRidesScale,
				allWired: satisfied.every(chip => chip.warp && chip.bend && chip.frostBlur.includes("url(")),
				// The reveal still clips (HeightMorph), but no chip keeps a
				// half-faded exit state: the extras are simply gone.
				afterCollapse,
				leavingAtCollapse,
				reCollapsed: afterCollapse === collapsedCount,
				// Fed to the PNG sampler: the frost has to dissolve the page's
				// stripes inside every extra, not just in the eight base chips.
				extraRegions: extraRegions.slice(0, 4),
			};
		},
		expect: {
			collapsedChips: COLLAPSED_COUNT + 1,
			// 8 base + 7 built-in extras + 自定义补充 + the ✕ toggle.
			expandedChips: COLLAPSED_COUNT + 7 + 1 + 1,
			// 7 built-in extras + the 自定义补充 management chip (the ✕ toggle is
			// not a suggestion).
			extras: EXTRA_COUNT,
			paneFiltersNone: true,
			paneOpacityOne: true,
			midPaneOpacity: 1,
			midPaneFilters: [],
			labelAnimationsOk: true,
			delaysSynced: true,
			warpQuiet: true,
			midFrostWired: true,
			ariaStateOk: true,
			pressRidesScale: true,
			allWired: true,
			leavingAtCollapse: 0,
			reCollapsed: true,
		},
	},
} satisfies Record<string, GuiScenario>;

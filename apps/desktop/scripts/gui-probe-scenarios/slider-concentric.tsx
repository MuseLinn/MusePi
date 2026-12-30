/**
 * Ladder slider knob (#W299): at the min / mid / max rungs the knob center
 * must sit concentric (≤1px) with its rung dot AND with the groove's end
 * caps, never hang past the groove at the ends, and paint a LIGHT disc in
 * both schemes (surface in light, text ink in dark — the toggle-knob
 * layering), not the dark text ink on a light theme.
 */
import { SettingsLadderSlider as LadderSlider } from "@musepi/client-ui-settings-form";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const steps = Array.from({ length: 11 }, (_, i) => ({ value: i * 10, label: `${i * 10}%` }));

function centerX(el: Element | null): number {
	if (!el) return -999;
	const r = el.getBoundingClientRect();
	return r.left + r.width / 2;
}

function luminanceOf(color: string): number {
	// Computed colors serialize as oklch(L C H) in this stack: L is the
	// perceptual lightness itself. Plain rgb() falls back to luma/255.
	const oklch = color.match(/oklch\(\s*([\d.]+)%?/);
	if (oklch) {
		const lightness = Number(oklch[1]);
		return color.includes("%") ? lightness / 100 : lightness;
	}
	const m = color.match(/[\d.]+/g)?.map(Number) ?? [];
	const [r = 0, g = 0, b = 0] = m;
	return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function measureBox(body: ParentNode, index: number) {
	const tracks = body.querySelectorAll<HTMLElement>(".gui-slider-track");
	const track = tracks[index];
	const knob = track?.querySelector<HTMLElement>(".gui-slider-knob");
	const dots = track?.querySelectorAll<HTMLElement>(".gui-slider-dot") ?? [];
	const groove = track?.querySelector<HTMLElement>(".gui-slider-groove");
	const grooveRect = groove?.getBoundingClientRect();
	const knobRect = knob?.getBoundingClientRect();
	const knobCenter = centerX(knob);
	const capLeft = grooveRect ? grooveRect.left + grooveRect.height / 2 : -999;
	const capRight = grooveRect ? grooveRect.right - grooveRect.height / 2 : -999;
	const activeDot = dots[Math.round((index / 2) * (dots.length - 1))];
	return {
		knobVsDot: Math.abs(knobCenter - centerX(activeDot)),
		knobVsCap: Math.abs(knobCenter - (index === 0 ? capLeft : index === 2 ? capRight : centerX(activeDot))),
		knobOutsideGroove:
			grooveRect && knobRect ? Math.max(0, grooveRect.left - knobRect.left, knobRect.right - grooveRect.right) : -1,
		knobLuminance: knob ? Math.round(luminanceOf(getComputedStyle(knob).backgroundColor) * 100) / 100 : -1,
	};
}

export default {
	"slider-knob-concentric": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 640, padding: 24, display: "grid", gap: 28 }}>
					{/* min rung (rung 0) */}
					<LadderSlider steps={steps} value={0} onChange={() => {}} ariaLabel="min" />
					{/* mid rung */}
					<LadderSlider steps={steps} value={50} onChange={() => {}} ariaLabel="mid" />
					{/* max rung */}
					<LadderSlider steps={steps} value={100} onChange={() => {}} ariaLabel="max" />
				</div>,
				root,
			);
			await sleep(300);
			return undefined;
		},
		async measure(body: ParentNode) {
			const min = measureBox(body, 0);
			const mid = measureBox(body, 1);
			const max = measureBox(body, 2);
			return {
				minKnobVsDot: min.knobVsDot,
				minKnobVsCap: min.knobVsCap,
				minOutside: min.knobOutsideGroove,
				midKnobVsDot: mid.knobVsDot,
				midOutside: mid.knobOutsideGroove,
				maxKnobVsDot: max.knobVsDot,
				maxKnobVsCap: max.knobVsCap,
				maxOutside: max.knobOutsideGroove,
				knobLuminance: min.knobLuminance,
			};
		},
		expect: {
			minKnobVsDot: { max: 1 },
			minKnobVsCap: { max: 1 },
			minOutside: { max: 1 },
			midKnobVsDot: { max: 1 },
			midOutside: { max: 1 },
			maxKnobVsDot: { max: 1 },
			maxKnobVsCap: { max: 1 },
			maxOutside: { max: 1 },
			knobLuminance: { min: 0.8 },
		},
	},
} satisfies Record<string, GuiScenario>;

import { ConnectScreen } from "@musepi/client-core/src/components/shell/ConnectScreen";
/** The connect screen at phone size: does a card read as a surface? */
/**
 * The connect screen at phone size: does a card read as a surface?
 *
 * The phone screens were flat for a measurable reason — the page and a card
 * differed by ~1.7% luminance, so nothing read as lifted and no material on
 * top could help. This pins the step: a card must sit at least 0.03 away from
 * the page it lies on, in BOTH schemes, because the dark one inverted when the
 * scene was mixed toward `--fg`.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const lum = (c: string | null): number | null => {
	if (!c) return null;
	const m = /okl(?:ab|ch)\(([\d.]+)/.exec(c);
	if (m) return Number(m[1]);
	const rgb = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(c);
	if (!rgb) return null;
	const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map(v => v / 255);
	return +(0.2126 * r + 0.7152 * g + 0.0722 * b).toFixed(3);
};

export default {
	"connect-ladder": {
		capture: ".sh-tab-scene",
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			await mount(
				<div className="sh-tab-scene" data-surface="mobile">
					<ConnectScreen defaultName="probe" error={null} onConnect={() => {}} />
				</div>,
				root,
			);
			await new Promise(r => setTimeout(r, 400));
		},
		async measure(body: ParentNode) {
			const scene = body.querySelector<HTMLElement>(".sh-tab-scene");
			const pair = body.querySelector<HTMLElement>("button.sh-connect-method:not(.sh-connect-method--scan)");
			const scan = body.querySelector<HTMLElement>(".sh-connect-method--scan");
			const sceneL = lum(scene ? getComputedStyle(scene).backgroundColor : null);
			const pairL = lum(pair ? getComputedStyle(pair).backgroundColor : null);
			const scanL = lum(scan ? getComputedStyle(scan).backgroundColor : null);
			const scanInkL = lum(scan ? getComputedStyle(scan).color : null);
			return {
				elements: { scene: readElement(scene), pair: readElement(pair), scan: readElement(scan) },
				sceneLum: sceneL,
				pairLum: pairL,
				delta: sceneL !== null && pairL !== null ? +(pairL - sceneL).toFixed(3) : null,
				pairShadow: pair ? getComputedStyle(pair).boxShadow.slice(0, 30) : null,
				scanLum: scanL,
				scanInkLum: scanInkL,
				scanBg: scan ? getComputedStyle(scan).backgroundColor : null,
				scanInk: scan ? getComputedStyle(scan).color : null,
				scanShadow: scan ? getComputedStyle(scan).boxShadow.slice(0, 40) : null,
			};
		},
		expect: {
			// A card must step away from the page. Below 0.03 the two read as one
			// flat field at arm's length, which is what "flat" meant.
			delta: { min: 0.03 },
		},
	},
} satisfies Record<string, GuiScenario>;

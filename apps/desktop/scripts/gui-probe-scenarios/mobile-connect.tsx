/**
 * The phone's connect screen — the first thing a new device shows.
 *
 * It is the one surface that must work before anything else does: a person
 * installs the app, and this screen either gets them paired or it does not.
 * The reference app puts the device list first and the pairing methods behind
 * quiet rows, so the screen reads as "pick a computer" rather than as a form.
 * What is measured here is that shape at a phone's width.
 */
import { ConnectScreen } from "@musepi/client-core/src/components/shell/ConnectScreen";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

export default {
	"mobile-connect": {
		async render(root: HTMLElement) {
			await mount(<ConnectScreen defaultName="我的手机" onConnect={() => {}} />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-connect");
			// The accordion rows wrap their button, and that wrapper carries the
			// same class, so count the buttons only — the wrapper would double
			// every row.
			const rows = [...body.querySelectorAll<HTMLElement>("button.sh-connect-method")];
			const first = rows[0] ?? null;
			const rect = first?.getBoundingClientRect();
			return {
				elements: { screen: readElement(screen), firstRow: readElement(first) },
				// No horizontal overflow: a phone screen that can be panned
				// sideways is broken before it is anything else.
				noHorizontalOverflow: (screen?.scrollWidth ?? 0) <= (screen?.clientWidth ?? 0) + 1,
				// At least the pair code stays reachable when the shell denies the
				// camera, so two rows is the floor, not the expectation.
				methods: rows.length,
				hasPairCode: rows.some(row => row.textContent?.includes("配对码")),
				// A row must be a finger's height, not a link's. Boolean, because
				// the probe's expect compares exact values.
				touchHeight: Math.round(rect?.height ?? 0),
				touchHeightOk: (rect?.height ?? 0) >= 44,
				firstRowInView: (rect?.top ?? -1) >= 0 && (rect?.top ?? Infinity) < window.innerHeight,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			hasPairCode: true,
			touchHeightOk: true,
			firstRowInView: true,
		},
	},
} satisfies Record<string, GuiScenario>;

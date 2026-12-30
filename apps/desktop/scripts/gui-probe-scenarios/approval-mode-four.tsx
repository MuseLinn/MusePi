/**
 * The approval selector offers all four levels.
 *
 * `review` was missing from the composer's list AND from its type guard, so a session
 * whose stored mode was `review` fell back to the default and that state was unreachable
 * from this control.
 *
 * Capture note: the menu portals to `#root` with `position: fixed`, so neither cropping a
 * container nor capturing `#root` shows it — the box lands outside the cropped area either
 * way. The probe renders the menu INSIDE the captured box by overriding its positioning,
 * which changes where it is drawn but not which rows it contains or which one is marked
 * current. Those are the facts under test.
 */
import { ApprovalModeButton } from "@musepi/client-ui-composer/src/composer/approval-mode-button";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/** A fake RPC reporting a stored mode, so the trigger opens on a known state. */
function fakeRpc(stored: string) {
	return {
		request: async (method: string) => {
			if (method === "settings.get") return { "tools.approvalMode": stored };
			return {};
		},
	} as never;
}

const STATES = ["每次询问", "自动批准写入", "替我审", "全部放行"];

/** Draw the portalled menu in flow, at the top of the capture box. */
const CAPTURE_STYLE = `
.gui-approval-menu {
	position: static !important;
	inset: auto !important;
	transform: none !important;
	width: 300px !important;
	max-height: none !important;
}
`;

export default {
	"approval-mode-four": {
		capture: ".gui-approval-capture",
		async render(root: HTMLElement) {
			const style = document.createElement("style");
			style.textContent = CAPTURE_STYLE;
			document.head.appendChild(style);

			await mount(
				<div className="gui-approval-capture" style={{ width: 340, padding: 16 }}>
					<ApprovalModeButton rpc={fakeRpc("review")} />
				</div>,
				root,
			);
			const trigger = root.querySelector<HTMLButtonElement>("button");
			trigger?.click();
			await new Promise(resolve => setTimeout(resolve, 150));

			// Move the menu into the capture box so a screenshot contains it. The rows and
			// their marked state are untouched; only the drawn position changes.
			const menu = document.querySelector<HTMLElement>(".gui-approval-menu");
			const box = root.querySelector<HTMLElement>(".gui-approval-capture");
			if (menu && box) box.appendChild(menu);
		},
		async measure() {
			const labels = [...document.querySelectorAll<HTMLElement>(".gui-approval-menu *")]
				.map(el => (el.textContent ?? "").trim())
				.filter(text => STATES.includes(text));
			return {
				stateCount: [...new Set(labels)].length,
				states: [...new Set(labels)],
				selectedCount: document.querySelectorAll(".gui-approval-menu .gui-attach-opt--on").length,
			};
		},
		expect: {
			stateCount: 4,
			selectedCount: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

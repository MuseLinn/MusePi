/**
 * The bot panel's level rows come from the same list as the composer's.
 *
 * Before this, each surface carried its own copy — which is how the composer came to be
 * missing `review` while this pane had it. The pane keeps its own WORDING (it speaks to
 * someone configuring a bot, not to someone setting a session default) but must not
 * restate which levels exist.
 *
 * Two states are pinned, because the interesting failure is the second:
 *   - with an approval reviewer, all four levels plus "pin nothing";
 *   - without one, `review` is absent rather than shown and disabled — a level that cannot
 *     take effect must not read as one that can.
 */
import { BotPermissionPane } from "@musepi/client-ui-agents/src/client/BotPermissionPane";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

function fakeRpc() {
	return {
		request: async (method: string) => {
			// The audit read is the pane's only RPC; an empty list is a valid answer.
			if (method === "approval.audit") return { records: [] };
			return {};
		},
	} as never;
}

/** Row labels the pane renders for each level. */
const LEVELS = ["每次问我", "自动写、问执行", "替我审", "全放行"];

function frame(reviewAvailable: boolean, onPick: (next: unknown) => void) {
	return (
		<div className="gui-permission-probe" style={{ width: 420, padding: 16 }}>
			<BotPermissionPane
				rpc={fakeRpc()}
				botId="probe-bot"
				value={undefined}
				reviewAvailable={reviewAvailable}
				onChange={onPick}
			/>
		</div>
	);
}

async function measureLevels(root: HTMLElement) {
	// The levels live in the picker's popover (portaled to the body) now that
	// permission is a dropdown row, not a spread list — open it first.
	document.querySelector<HTMLButtonElement>("[data-bot-picker='permission']")?.click();
	await new Promise(resolve => setTimeout(resolve, 200));
	const text = document.body.textContent ?? root.textContent ?? "";
	return LEVELS.filter(label => text.includes(label));
}

export default {
	"bot-permission-four": {
		capture: ".gui-permission-probe",
		async render(root: HTMLElement) {
			await mount(
				frame(true, () => undefined),
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(root: HTMLElement) {
			const shown = await measureLevels(root);
			// The "pin nothing" row leads the list; its presence is what makes the panel
			// offer fewer options than it has levels.
			return {
				levelCount: shown.length,
				levels: shown,
				hasPinNothing: (root.textContent ?? "").includes("跟随全局"),
			};
		},
		expect: {
			levelCount: 4,
			hasPinNothing: true,
		},
	},
	"bot-permission-no-reviewer": {
		capture: ".gui-permission-probe",
		async render(root: HTMLElement) {
			await mount(
				frame(false, () => undefined),
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(root: HTMLElement) {
			const shown = await measureLevels(root);
			return {
				levelCount: shown.length,
				levels: shown,
				// The level that needs a reviewer must not be offered at all.
				offersReview: shown.includes("替我审"),
			};
		},
		expect: {
			levelCount: 3,
			offersReview: false,
		},
	},
} satisfies Record<string, GuiScenario>;

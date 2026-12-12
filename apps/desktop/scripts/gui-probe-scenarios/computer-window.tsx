/**
 * The "this computer" window: four tabs over one screen, a fixed workplace.
 *
 * The layout facts this asserts are the ones a screenshot cannot settle:
 *
 * 1. All six workplace choices are present at panel width, on ONE grid row per
 *    three — a three-column grid that silently wrapped to two columns would
 *    still "look like a picker".
 * 2. The workplace footer stays outside the scrolling body: it must not scroll
 *    away, because it is the base state every tab depends on.
 * 3. The control bar's action follows the state. `waiting` must offer
 *    "continue", never "take over" — that is the whole point of the enum.
 */
import type { CSSProperties } from "react";
import { ComputerWindow } from "@musepi/client-ui-agents/src/client/ComputerWindow";
import type { ComputerControl } from "@musepi/client-core/src/lib/computer-control";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const PIXEL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const frame = { data: PIXEL.split(",")[1]!, mimeType: "image/png", width: 1, height: 1, target: "desktop" };

function windowAt(control: ComputerControl) {
	return (
		<div style={{ width: 420, height: 720, background: "var(--color-background)" } as CSSProperties}>
			<ComputerWindow
				botName="Nimbus"
				control={control}
				frame={frame}
				live={control.state === "agent"}
				cwd="C:/Users/universe/work"
				browserPages={["github.com", "docs.example.com"]}
				signedInSites={2}
				place="local"
				reachable={{ cloud: false, vm: false }}
				onPlaceChange={() => {}}
				onTakeOver={() => {}}
				onHandBack={() => {}}
				onContinue={() => {}}
				onStop={() => {}}
				onClose={() => {}}
			/>
		</div>
	);
}

/** Reads the action button's label, which is what the state has to change. */
function actionLabel(body: ParentNode): string | null {
	const primary = body.querySelector<HTMLElement>(".cw-btn--primary");
	return primary?.textContent?.trim() ?? null;
}

const scenarios = {
	"computer-window": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(windowAt({ state: "agent", app: "Figma" }), root);
		},
		async measure(body: ParentNode) {
			const tabs = [...body.querySelectorAll<HTMLElement>(".cw-tab")];
			const places = [...body.querySelectorAll<HTMLElement>(".cw-place")];
			const foot = body.querySelector<HTMLElement>(".cw-foot");
			const stage = readBox(body.querySelector(".cw-stage"));
			// All places on two rows of three: read each one's top edge and
			// count distinct rows. A wrapped grid would produce a third row.
			const rows = new Set(places.map(place => Math.round(place.getBoundingClientRect().top)));
			return {
				tabCount: tabs.length,
				tabLabels: tabs.map(tab => tab.textContent?.trim() ?? ""),
				selectedTabs: tabs.filter(tab => tab.getAttribute("aria-selected") === "true").length,
				placeCount: places.length,
				placeRows: rows.size,
				selectedPlaces: places.filter(place => place.getAttribute("aria-checked") === "true").length,
				// Cloud and private desktop are unreachable here, and must say so
				// rather than disappear.
				unavailable: places.filter(place => place.hasAttribute("data-unavailable")).length,
				stageAspect: stage && stage.h > 0 ? Number((stage.w / stage.h).toFixed(2)) : null,
				controlState: body.querySelector<HTMLElement>(".cw-control")?.getAttribute("data-state") ?? null,
				action: actionLabel(body),
				stopPresent: body.querySelectorAll(".cw-btn:not(.cw-btn--primary)").length,
				footBelowBody: (() => {
					const b = readBox(body.querySelector(".cw-body"));
					const f = readBox(foot);
					return b && f ? f.top >= b.top + b.h - 1 : false;
				})(),
				footNote: body.querySelector(".cw-foot-note")?.textContent?.trim() ?? null,
			};
		},
		expect: {
			tabCount: 4,
			tabLabels: ["屏幕", "浏览器", "数据", "文件"],
			selectedTabs: 1,
			// Six choices, two rows of three, exactly one selected.
			placeCount: 6,
			placeRows: 2,
			selectedPlaces: 1,
			unavailable: 2,
			// 16:10, independent of the source image.
			stageAspect: 1.6,
			controlState: "agent",
			// The agent holds the machine: the offered action is takeover.
			action: "接管",
			// Stop is always there — it is the one wish that makes sense in
			// every state.
			stopPresent: 1,
			footBelowBody: true,
		},
	},

	"computer-window-waiting": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(windowAt({ state: "waiting", waitingFor: "user-idle" }), root);
		},
		async measure(body: ParentNode) {
			return {
				controlState: body.querySelector<HTMLElement>(".cw-control")?.getAttribute("data-state") ?? null,
				action: actionLabel(body),
				selectors: [...body.querySelectorAll<HTMLElement>(".cw-control-actions .cw-btn")].map(
					button => button.textContent?.trim() ?? "",
				),
			};
		},
		expect: {
			controlState: "waiting",
			// The whole point of the enum: `waiting` offers continue, NOT
			// takeover. Two booleans would have shown "busy" and offered
			// takeover, taking a machine the agent is not even holding.
			action: "放它继续",
			selectors: ["放它继续", "停下"],
		},
	},

	"computer-window-user": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(windowAt({ state: "user" }), root);
		},
		async measure(body: ParentNode) {
			return {
				controlState: body.querySelector<HTMLElement>(".cw-control")?.getAttribute("data-state") ?? null,
				action: actionLabel(body),
				// The live badge must be gone: the frame is retained, the agent
				// is not moving it.
				live: body.querySelectorAll(".cw-stage[data-live]").length,
			};
		},
		expect: {
			controlState: "user",
			// You hold it; the way out is handing it back.
			action: "交还",
			live: 0,
		},
	},

	"computer-window-idle": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(windowAt({ state: "idle" }), root);
		},
		async measure(body: ParentNode) {
			return {
				controlState: body.querySelector<HTMLElement>(".cw-control")?.getAttribute("data-state") ?? null,
				// Idle offers NO primary action — a disabled button is still a
				// button, and there is nothing to do.
				primaryButtons: body.querySelectorAll(".cw-btn--primary").length,
				stopPresent: body.querySelectorAll(".cw-btn:not(.cw-btn--primary)").length,
			};
		},
		expect: {
			controlState: "idle",
			primaryButtons: 0,
			stopPresent: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;

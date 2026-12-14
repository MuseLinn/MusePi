import { type CSSProperties, useState } from "react";
import { AppRail, type RailItem } from "@musepi/client-ui-layout/src/client/AppRail";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import { botLaneHidesRail } from "../../src/lib/bot-lane-open";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readElement } from "../gui-probe-helpers";

/**
 * Bot mode's left edge (W271): while the `bot` destination is active the app
 * rail folds to nothing and the bot list column becomes the leftmost surface;
 * the panel head's 返回会话 action is the visible way back to the sessions
 * destination (where the rail reappears). Settings is exempt — the rail
 * stays standing there. The harness composes the REAL AppRail, the REAL
 * bot-lane panel and the REAL `botLaneHidesRail` decision in the shell's
 * flex row; the host's own go-home handler is represented by the harness
 * flipping the destination, exactly what `onExitLane` drives in app.tsx.
 */

const fakeRpc = {
	request: async (method: string) =>
		method === "bot.list"
			? [
					{ id: "marvin", name: "Marvin", main: true },
					{ id: "trillian", name: "Trillian" },
				]
			: method === "group.list"
				? []
				: null,
} as never;

function ShellHarness({ startDestination, settingsActive = false }: { startDestination: string | null; settingsActive?: boolean }) {
	const [destinationId, setDestinationId] = useState<string | null>(startDestination);
	const railHidden = botLaneHidesRail({ destinationId, settingsActive });
	const destinations: RailItem[] = [
		{
			id: "home",
			label: "rail sessions",
			icon: "chat-1",
			panelId: "home",
			active: destinationId === null,
			onSelect: () => setDestinationId(null),
		},
		{
			id: "bot",
			label: "rail bots",
			icon: "robot",
			panelId: "bot",
			active: destinationId === "bot",
			onSelect: () => setDestinationId("bot"),
		},
	];
	return (
		<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
			<div
				className="gui-main relative flex min-h-0 flex-1"
				data-bot-lane={railHidden ? "true" : undefined}
				style={{ "--gui-side-w": "256px" } as CSSProperties}
			>
				<AppRail hidden={railHidden} destinations={destinations} panelAvailable onTogglePanel={() => {}} />
				<div className="gui-side-keeper" data-panel={destinationId === "bot" ? "bot" : "home"} data-docked-panel={destinationId === "bot" ? "bot" : "home"}>
					{destinationId === "bot" ? (
						<BotLanePanel rpc={fakeRpc} onExitLane={() => setDestinationId(null)} />
					) : (
						<div className="gui-pane-side gui-side-panel flex h-full flex-col overflow-hidden" data-probe="sessions-pane">
							<div className="gui-side-panel-head">
								<span>Sessions</span>
							</div>
						</div>
					)}
				</div>
				<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
					<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
					<div className="gui-chat-column flex-1" />
				</div>
			</div>
		</div>
	);
}

function shellMeasurements(body: ParentNode) {
	const rail = body.querySelector(".gui-rail");
	return {
		elements: {
			rail: readElement(rail),
			pane: readElement(body.querySelector(".gui-side-keeper > *")),
			back: readElement(body.querySelector("[data-bot-action='back-to-sessions']")),
		},
		railHiddenClass: rail?.classList.contains("gui-rail--hidden") ?? false,
		railInert: rail?.hasAttribute("inert") ?? false,
		backPresent: body.querySelector("[data-bot-action='back-to-sessions']") !== null,
		sessionsPanePresent: body.querySelector("[data-probe='sessions-pane']") !== null,
	};
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const scenarios = {
	"bot-mode-rail-hidden": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(<ShellHarness startDestination="bot" />, root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return shellMeasurements(body);
		},
		expect: {
			rail: { "box.w": { max: 2 } },
			railHiddenClass: true,
			railInert: true,
			backPresent: true,
			back: { "box.h": { min: 36 } },
			sessionsPanePresent: false,
		},
	},
	"back-to-sessions-restores-rail": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(<ShellHarness startDestination="bot" />, root);
			await sleep(300);
			await clickText(document.body, "button", "返回会话");
			// The rail unfolds on its 180ms width transition.
			await sleep(500);
		},
		async measure(body: ParentNode) {
			return shellMeasurements(body);
		},
		expect: {
			rail: { "box.w": { min: 40 } },
			railHiddenClass: false,
			railInert: false,
			backPresent: false,
			sessionsPanePresent: true,
		},
	},
	"settings-keeps-rail": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(<ShellHarness startDestination="bot" settingsActive />, root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return shellMeasurements(body);
		},
		expect: {
			rail: { "box.w": { min: 40 } },
			railHiddenClass: false,
			railInert: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;

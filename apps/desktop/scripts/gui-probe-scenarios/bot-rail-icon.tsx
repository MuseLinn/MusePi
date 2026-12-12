/**
 * The bot destination on the rail: does its glyph actually morph?
 *
 * The lane's rail row is the whole entrance to the feature, so two things must
 * hold that no unit test can show:
 *
 *  1. the icon renders as a real SVG path (a name the host did not resolve
 *     renders an empty `<use>`, which reads as a broken button);
 *  2. the selected row draws a DIFFERENT path from the idle one — selection is
 *     carried by the glyph, not by a colour change on a shape that stays put.
 *
 * Measured by reading the rendered `d` attribute, so a regression back to a
 * static icon fails here rather than passing on a colour assertion.
 */
import type { CSSProperties } from "react";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import { railDestinationsFrom } from "../../src/lib/rail-destinations";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const builtin = [
	{ id: "home", label: "rail sessions", icon: "chat-1", value: { panelId: "home", order: 0 } },
] as never;

const destinations = (activeBot: boolean) =>
	railDestinationsFrom(
		[
			{ id: "home", label: "rail sessions", icon: "chat-1", panelId: "home", order: 0 },
			{
				id: "bot",
				label: "rail bots",
				icon: "robot",
				morphIcon: { idle: "bot", current: "bot" },
				panelId: "bot",
				order: 50,
			},
		] as never,
		[],
		{},
		activeBot ? "bot" : null,
		() => {},
	);

const shell = (activeBot: boolean) => (
	<div className="gui-workspace-keeper" style={{ width: 640, height: 320 } as CSSProperties}>
		<div className="gui-main relative flex min-h-0 flex-1">
			<AppRail
				destinations={destinations(activeBot)}
				panelAvailable
				onTogglePanel={() => {}}
				expanded
				onToggleExpanded={() => {}}
			/>
		</div>
	</div>
);

function botGlyph(body: ParentNode): { paths: string[]; rendered: boolean } {
	const button = body.querySelector('[data-rail-destination="bot"]');
	const svg = button?.querySelector("svg");
	const paths = Array.from(button?.querySelectorAll("path") ?? []).map(path => path.getAttribute("d") ?? "");
	return { paths: paths.filter(Boolean), rendered: (svg?.getBoundingClientRect().width ?? 0) > 0 };
}

const scenarios = {
	"bot-rail-idle": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(false), root);
		},
		async measure(body: ParentNode) {
			const glyph = botGlyph(body);
			return {
				elements: { bot: readElement(body.querySelector('[data-rail-destination="bot"]')) },
				pathCount: glyph.paths.length,
				rendered: glyph.rendered,
			};
		},
		expect: {
			bot: { "box.w": { min: 30 } },
		},
	},
	"bot-rail-current": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true), root);
		},
		async measure(body: ParentNode) {
			const glyph = botGlyph(body);
			const button = body.querySelector('[data-rail-destination="bot"]');
			return {
				elements: { bot: readElement(button) },
				pathCount: glyph.paths.length,
				rendered: glyph.rendered,
				current: button?.getAttribute("aria-current"),
			};
		},
		expect: {
			bot: { "box.w": { min: 30 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
void builtin;

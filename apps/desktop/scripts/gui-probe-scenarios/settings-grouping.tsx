/**
 * Settings grouping cards (shared layer): section label outside one
 * radius-xl card aggregating rows, inset hairlines between rows,
 * controls right-aligned. Appearance + General mount their real pages;
 * the card radius and the second row's hairline are measured, not eyeballed.
 */
import type { CSSProperties, ReactNode } from "react";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import GeneralSettingsPage from "../../src/plugins/ui-settings-general/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function Frame({ children }: { children: ReactNode }): ReactNode {
	return (
		<div
			style={
				{
					width: 920,
					padding: "28px 36px",
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

const powerSchema = [
	{
		key: "power.sleepPrevention",
		type: "enum",
		default: "prevent",
		ui: {
			group: "settings.power",
			label: "settings.powerSleepPrevention",
			description: "settings.powerSleepPreventionDescription",
			options: [
				{ value: "prevent", label: "settings.powerPrevent" },
				{ value: "allow", label: "settings.powerAllow" },
			],
		},
	},
	{
		key: "power.preventLidSleep",
		type: "boolean",
		default: false,
		ui: {
			group: "settings.power",
			label: "settings.powerPreventLidSleep",
			description: "settings.powerPreventLidSleepDescription",
		},
	},
];

const generalRpc = {
	request: async (method: string) => {
		if (method === "system.meta") return { version: "1.2.3", musepiVersion: "1.2.3" };
		if (method === "settings.schema") return { general: powerSchema };
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as never;

function groupMeasure() {
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-settings-group-card")];
	const first = cards[0];
	const radius = first ? Number.parseFloat(getComputedStyle(first).borderTopLeftRadius) : -1;
	// Rows may sit direct (hand-built fields) or Reveal-hosted (schema rows):
	// count both placements, and read the hairline on the second row's
	// carrier (the row itself, or its open reveal wrapper).
	const fields = first
		? [
				...first.querySelectorAll<HTMLElement>(
					":scope > .gui-settings-field, :scope > .gui-settings-row, :scope .gui-collapse-inner > .gui-settings-row, :scope .gui-collapse-inner > .gui-settings-field",
				),
			]
		: [];
	const second = fields[1];
	const carrier = second?.closest(".gui-collapse--open") ?? second;
	const before = carrier ? getComputedStyle(carrier, "::before").content : "";
	const firstLabel = document.querySelector<HTMLElement>(".gui-settings-group-label");
	return {
		cardCount: cards.length,
		cardRadius: Math.round(radius),
		rowCountInFirst: fields.length,
		secondRowHairline: before !== "none" && before !== "",
		labels: [...document.querySelectorAll(".gui-settings-group-label")].map(el => el.textContent?.trim() ?? ""),
		// #W283 spacing: first group label's distance from the frame top
		// (probe Frame padding 28 + label margin-top 18 = 46 when the label
		// opens the page directly).
		firstLabelTop: firstLabel ? Math.round(firstLabel.getBoundingClientRect().top) : -1,
		pageTitleCount: document.querySelectorAll(".gui-settings-page-title").length,
	};
}

export default {
	"settings grouping appearance": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<AppearanceSettingsPage rpc={null} />
				</Frame>,
				root,
			);
			await sleep(300);
			return undefined;
		},
		measure: groupMeasure,
		expect: {
			// Theme (custom controls) + interface + effects groups.
			cardCount: { min: 3 },
			cardRadius: { min: 11, max: 13 },
			rowCountInFirst: { min: 5 },
			secondRowHairline: true,
			pageTitleCount: 0,
		},
	},
	"settings grouping general": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<GeneralSettingsPage rpc={generalRpc} />
				</Frame>,
				root,
			);
			await sleep(400);
			return undefined;
		},
		measure: groupMeasure,
		expect: {
			// Power (schema) + behavior + dot-matrix + daemon groups.
			cardCount: 4,
			cardRadius: { min: 11, max: 13 },
			// Behavior group: busy-enter + welcome greeting always mount;
			// autostart/close-to-tray rows are platform-conditional.
			rowCountInFirst: { min: 2 },
			secondRowHairline: true,
			pageTitleCount: 0,
		},
	},
} satisfies Record<string, GuiScenario>;

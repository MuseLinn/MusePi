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

const generalRpc = {
	request: async (method: string) => {
		if (method === "system.meta") return { version: "1.2.3", musepiVersion: "1.2.3" };
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as never;

function groupMeasure() {
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-settings-group-card")];
	const first = cards[0];
	const radius = first ? Number.parseFloat(getComputedStyle(first).borderTopLeftRadius) : -1;
	const fields = first ? [...first.querySelectorAll<HTMLElement>(":scope > .gui-settings-field, :scope > .gui-settings-row")] : [];
	const second = fields[1];
	const before = second ? getComputedStyle(second, "::before").content : "";
	return {
		cardCount: cards.length,
		cardRadius: Math.round(radius),
		rowCountInFirst: fields.length,
		secondRowHairline: before !== "none" && before !== "",
		labels: [...document.querySelectorAll(".gui-settings-group-label")].map(el => el.textContent?.trim() ?? ""),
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
			cardCount: { min: 2 },
			cardRadius: { min: 11, max: 13 },
			rowCountInFirst: { min: 5 },
			secondRowHairline: true,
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
			cardCount: 3,
			cardRadius: { min: 11, max: 13 },
			// Behavior group: busy-enter + welcome greeting always mount;
			// autostart/close-to-tray rows are platform-conditional.
			rowCountInFirst: { min: 2 },
			secondRowHairline: true,
		},
	},
} satisfies Record<string, GuiScenario>;

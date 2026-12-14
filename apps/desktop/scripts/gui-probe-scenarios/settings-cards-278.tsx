/**
 * Settings card convergence (#W278): every remaining flat row group wears
 * the shared `.gui-settings-group-card` (label outside, inset hairlines).
 * Shortcuts / Voice / Browser / Git prefs / Companion / Session-memory
 * mount their REAL pages against a stub RPC; each scenario counts the
 * group cards its page now carries. Before this change each of these
 * pages rendered its rows flat under section titles (cardCount 0).
 */
import type { CSSProperties, ReactNode } from "react";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import BrowserSection from "../../src/plugins/settings-browser/page";
import { VoiceSection } from "../../src/plugins/settings-voice/page";
import PetSettingsPage from "../../src/plugins/ui-companion/page";
import GitSection from "../../src/plugins/settings-git/page";
import { SessionMemorySection } from "../../src/plugins/settings-session-memory/page";
import ShortcutsSettingsPage from "../../../../packages/client/ui-settings-shortcuts/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { sleep } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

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

const rpc = {
	request: async (method: string) => {
		if (method === "extensions.list") {
			return {
				extensions: [],
				tabs: [],
				providers: [],
				components: [],
				toolViews: [],
				widgets: [],
				statusBarSegments: [],
				slots: { exact: [], prefixes: [] },
			};
		}
		if (method === "providers.list") return { oauth: [], api: [] };
		if (method === "models.listCustom") return { providers: {} };
		if (method === "session.list") return [];
		if (method === "settings.schema") return {};
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as never;

function cardMeasure() {
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-settings-group-card")];
	const first = cards[0];
	const radius = first ? Number.parseFloat(getComputedStyle(first).borderTopLeftRadius) : -1;
	const firstLabel = document.querySelector<HTMLElement>(".gui-settings-group-label");
	return {
		cardCount: cards.length,
		cardRadius: Math.round(radius),
		labels: [...document.querySelectorAll(".gui-settings-group-label")].map(el => el.textContent?.trim() ?? ""),
		firstLabelTop: firstLabel ? Math.round(firstLabel.getBoundingClientRect().top) : -1,
		pageTitleCount: document.querySelectorAll(".gui-settings-page-title").length,
	};
}

function scenario(node: ReactNode, minCards: number) {
	return {
		capture: "viewport" as const,
		async render(root: HTMLElement) {
			await mount(<Frame>{node}</Frame>, root);
			await sleep(500);
			return undefined;
		},
		measure: cardMeasure,
		expect: {
			cardCount: { min: minCards },
			cardRadius: { min: 11, max: 13 },
			pageTitleCount: 0,
		},
	};
}

const appearanceRpc = {
	request: async (method: string) => {
		if (method === "settings.schema") {
			return {
				appearance: [
					{
						key: "goal.displayMode",
						type: "enum",
						default: "pill",
						ui: {
							group: "Goal Display",
							label: "settings.goalDisplayMode",
							options: [{ value: "pill", label: "settings.goalDisplayPill" }],
						},
					},
					{
						key: "display.autoResizeImages",
						type: "boolean",
						default: true,
						ui: { group: "Images", label: "settings.autoResizeImages" },
					},
				],
			};
		}
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as never;

export default {
	"settings cards appearance-schema": scenario(<AppearanceSettingsPage rpc={appearanceRpc} />, 5),
	"settings cards shortcuts": scenario(<ShortcutsSettingsPage />, 3),
	"settings cards voice": scenario(<VoiceSection rpc={rpc} sessionId={null} />, 2),
	"settings cards browser": scenario(<BrowserSection rpc={rpc} />, 3),
	"settings cards git": scenario(<GitSection rpc={rpc} />, 2),
	"settings cards companion": scenario(<PetSettingsPage />, 2),
	"settings cards session-memory": scenario(<SessionMemorySection rpc={rpc} />, 2),
} satisfies Record<string, GuiScenario>;

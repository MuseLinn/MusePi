/**
 * Settings section switching must not flicker: switching away and back must
 * not re-execute the page module, remount the page, or restart a container
 * fade over the content. Two fixture pages count their module evaluations;
 * A -> B -> A must evaluate A exactly once, with no morph-fade animation on
 * the scroll container at rest.
 */
import type { RpcClient } from "@musepi/client-core";
import { SettingsView } from "../../src/plugins/settings-shell/SettingsView";
import { clickText, countAll, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

function fixtureCode(tag: string): string {
	return [
		`window.__probeEvals = window.__probeEvals || {};`,
		`window.__probeEvals["${tag}"] = (window.__probeEvals["${tag}"] || 0) + 1;`,
		`const React = window.MusePiReact;`,
		`export default function ProbePage() {`,
		`  return React.createElement("div", { className: "probe-page probe-${tag}" }, "PAGE-${tag.toUpperCase()}");`,
		`}`,
	].join("\n");
}

const rpc = {
	request: async (method: string) => {
		if (method === "extensions.list") {
			return {
				extensions: [],
				tabs: [],
				providers: [],
				components: [
					{
						slot: "settings.section",
						extensionId: "probe-a",
						id: "probe-a",
						label: "Probe A",
						icon: "eye",
						order: -10,
						code: fixtureCode("a"),
					},
					{
						slot: "settings.section",
						extensionId: "probe-b",
						id: "probe-b",
						label: "Probe B",
						icon: "eye",
						order: -9,
						code: fixtureCode("b"),
					},
				],
				toolViews: [],
				widgets: [],
				statusBarSegments: [],
				slots: { exact: [], prefixes: [] },
			};
		}
		if (method === "providers.list") return { oauth: [], api: [] };
		if (method === "models.listCustom") return { providers: {} };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

export default {
	"settings-switch-keepalive": {
		async render(root) {
			await mount(
				<div style={{ width: 840, height: 640 }}>
					<SettingsView
						rpc={rpc}
						sessionId={null}
						settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: "probe-a" }}
					/>
				</div>,
				root,
			);
			await sleep(400);
			await clickText(root, "button", "Probe B");
			await sleep(400);
			await clickText(root, "button", "Probe A");
			await sleep(400);
		},
		async measure(body) {
			const win = window as unknown as { __probeEvals?: Record<string, number> };
			const content = body.querySelector<HTMLElement>(".gui-settings-content");
			const pageB = body.querySelector<HTMLElement>(".probe-b");
			return {
				evalsA: win.__probeEvals?.a ?? -1,
				evalsB: win.__probeEvals?.b ?? -1,
				// No morph fade on the scroll container after a switch settles.
				contentAnimation: content ? getComputedStyle(content).animationName : "",
				// The inactive page stays mounted but inert/hidden.
				pageBKeptHidden: pageB?.closest("[inert]") !== null && pageB !== null ? 1 : 0,
				pageACount: countAll(body, ".probe-a"),
				pageBCount: countAll(body, ".probe-b"),
			};
		},
		expect: {
			evalsA: 1,
			evalsB: 1,
			contentAnimation: "none",
			pageBKeptHidden: 1,
			pageACount: 1,
			pageBCount: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

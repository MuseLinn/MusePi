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

/** Fill-mode fixture (model pane shape): tall body that must scroll inside a
 *  bounded pane, not stretch the surface. */
const fillFixtureCode = [
	`const React = window.MusePiReact;`,
	`export default function ProbeModel() {`,
	`  const rows = [];`,
	`  for (let i = 0; i < 40; i++) rows.push(React.createElement("div", { key: i }, "ROLE-" + i));`,
	`  return React.createElement("div", { className: "gui-model-pane" },`,
	`    React.createElement("div", { className: "gui-model-tabs" }, "TABS"),`,
	`    React.createElement("div", { className: "gui-model-pane-body" },`,
	`      React.createElement("div", { className: "probe-tall" }, rows),`,
	`      React.createElement("div", { className: "probe-bottom" }, "BOTTOM")));`,
	`}`,
].join("\n");

const fillRpc = {
	request: async (method: string) => {
		if (method === "extensions.list") {
			return {
				extensions: [],
				tabs: [],
				providers: [],
				components: [
					{
						slot: "settings.section",
						extensionId: "probe-model",
						id: "model",
						label: "Probe Model",
						icon: "eye",
						order: -10,
						code: fillFixtureCode,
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
	// Fill pages (model/skills): the keep-alive wrapper must pass a bounded
	// height to the section root, or its flex:1/min-height:0 panes size to
	// content and the surface clips them with no scrollbar anywhere.
	"settings-fill-bounded-height": {
		async render(root) {
			await mount(
				<div style={{ width: 840, height: 640 }}>
					<SettingsView
						rpc={fillRpc}
						sessionId={null}
						settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: "model" }}
					/>
				</div>,
				root,
			);
			await sleep(600);
		},
		async measure(body) {
			const content = body.querySelector<HTMLElement>(".gui-settings-content");
			const pane = body.querySelector<HTMLElement>(".gui-model-pane");
			const paneBody = body.querySelector<HTMLElement>(".gui-model-pane-body");
			const bottom = body.querySelector<HTMLElement>(".probe-bottom");
			if (paneBody) paneBody.scrollTop = paneBody.scrollHeight;
			const paneRect = pane?.getBoundingClientRect();
			const bodyRect = paneBody?.getBoundingClientRect();
			const bottomRect = bottom?.getBoundingClientRect();
			return {
				fillClass: content?.classList.contains("gui-settings-content--fill") ? 1 : 0,
				paneHeight: paneRect ? Math.round(paneRect.height) : -1,
				bodyScrollRange: paneBody ? paneBody.scrollHeight - paneBody.clientHeight : -1,
				bottomVisible:
					bodyRect && bottomRect && bottomRect.bottom <= bodyRect.bottom + 2 && bottomRect.top >= bodyRect.top - 2
						? 1
						: 0,
			};
		},
		expect: {
			fillClass: 1,
			paneHeight: { min: 200, max: 640 },
			bodyScrollRange: { min: 100 },
			bottomVisible: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

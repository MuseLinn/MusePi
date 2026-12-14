import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * The bell in settings. The GuiHeader is resident above the keeper/settings
 * siblings, so its `header.notifications` seat stays live while the settings
 * shell fills the column — the notification centre remains reachable exactly
 * where notifications are configured and test-sent, with NO second bell
 * mount in the settings view.
 */

const roots = new Set<Root>();
const previousLocale = getLocaleSnapshot();
setLocale("en-US");

afterAll(() => setLocale(previousLocale));

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

function rpcWith(components: unknown[]): {
	request(method: string): Promise<unknown>;
	addEventListener(): () => void;
} {
	return {
		request: async (method: string) => {
			switch (method) {
				case "extensions.list":
					return {
						extensions: [],
						tabs: [],
						providers: [],
						components,
						toolViews: [],
						widgets: [],
						statusBarSegments: [],
						slots: { exact: [], prefixes: [] },
					};
				case "providers.list":
					return { oauth: [], api: [] };
				case "models.listCustom":
					return { providers: {} };
				case "session.list":
					return [];
				default:
					return {};
			}
		},
		addEventListener: () => () => {},
	};
}

const BELL_CODE = [
	"export default function Bell() {",
	'  return window.MusePiReact.createElement("button", { "data-testid": "settings-bell-probe", type: "button" }, "bell");',
	"}",
].join("\n");

const headerRpc = (components: unknown[]) =>
	({
		request: async (method: string) => {
			if (method === "extensions.list") {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					components,
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
				};
			}
			return {};
		},
		addEventListener: () => () => {},
	}) as never;

async function mountSettingsColumn(components: unknown[]): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	const rpc = rpcWith(components) as never;
	await act(async () =>
		root.render(
			<div>
				<GuiHeader
					store={null}
					rpc={headerRpc(components)}
					sideCollapsed={false}
					settingsActive
					onNewSession={() => {}}
					onOpenSettings={() => {}}
					terminalOpen={false}
					onToggleTerminal={() => {}}
					project={null}
					onAddProject={() => {}}
					sessions={[]}
					onSelectSession={() => {}}
					onRenameSession={() => {}}
					onOpenCollab={() => {}}
					onDeleteSession={async () => true}
				/>
				<SettingsView rpc={rpc} sessionId={null} settingsShell={{ providerEvent: null, onBack: () => {} }} />
			</div>,
		),
	);
	// The slot module loads async (blob import); give the registry poll a beat.
	await act(async () => Bun.sleep(150));
	return container;
}

describe("notification bell with settings up", () => {
	it("mounts the header.notifications seat in the resident header", async () => {
		const container = await mountSettingsColumn([
			{ slot: "header.notifications", extensionId: "bell-probe", code: BELL_CODE },
		]);
		const bell = container.querySelector('[data-testid="settings-bell-probe"]');
		expect(bell !== null).toBe(true);
		expect(container.querySelector(".gui-header")?.contains(bell)).toBe(true);
		// Exactly one mount: the settings view carries no drag-strip seat.
		expect(container.querySelectorAll('[data-testid="settings-bell-probe"]').length).toBe(1);
		expect(container.querySelector(".gui-settings-drag") === null).toBe(true);
	});

	it("renders no bell when the notification plugin contributes nothing", async () => {
		const container = await mountSettingsColumn([]);
		expect(container.querySelector('[data-testid="settings-bell-probe"]') === null).toBe(true);
	});
});

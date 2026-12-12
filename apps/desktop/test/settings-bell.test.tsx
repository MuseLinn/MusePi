import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * The bell in settings. The chat header (bell included) hides with the chat
 * keeper while the settings shell fills the column, so the settings chrome
 * mounts the same `header.notifications` seat in its drag strip — otherwise
 * the notification centre is unreachable exactly where notifications are
 * configured and test-sent.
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

async function mountSettings(components: unknown[]): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<SettingsView
				rpc={rpcWith(components) as never}
				sessionId={null}
				settingsShell={{ providerEvent: null, onBack: () => {} }}
			/>,
		),
	);
	// The slot module loads async (blob import); give the registry poll a beat.
	await act(async () => Bun.sleep(150));
	return container;
}

describe("SettingsView notification bell", () => {
	it("mounts the header.notifications seat in the drag strip", async () => {
		const container = await mountSettings([
			{ slot: "header.notifications", extensionId: "bell-probe", code: BELL_CODE },
		]);
		const bell = container.querySelector('[data-testid="settings-bell-probe"]');
		expect(bell !== null).toBe(true);
		expect(container.querySelector(".gui-settings-drag")?.contains(bell)).toBe(true);
	});

	it("renders no bell when the notification plugin contributes nothing", async () => {
		const container = await mountSettings([]);
		expect(container.querySelector('[data-testid="settings-bell-probe"]') === null).toBe(true);
	});
});

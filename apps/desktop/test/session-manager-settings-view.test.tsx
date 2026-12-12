import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * The 会话 section is host-owned until a `settings.section` entry with id `sessions` is
 * actually loadable: the built-in page (and its retention controls) must stay
 * reachable, and a broken contribution must not blank the section.
 */

const roots = new Set<Root>();
const previousLocale = getLocaleSnapshot();

setLocale("zh-CN");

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

async function mountSettings(components: unknown[], initialSection: string): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<SettingsView
				rpc={rpcWith(components) as never}
				sessionId={null}
				settingsShell={{ providerEvent: null, onBack: () => {}, initialSection }}
			/>,
		),
	);
	await act(async () => Bun.sleep(80));
	return container;
}

async function mountSessions(components: unknown[]): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<SettingsView
				rpc={rpcWith(components) as never}
				sessionId={null}
				settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: "sessions" }}
			/>,
		),
	);
	await act(async () => Bun.sleep(80));
	return container;
}

const PLUGIN_PAGE_CODE = [
	"export default function Page() {",
	'  return window.MusePiReact.createElement("div", null, "SESSION_MANAGER_PLUGIN");',
	"}",
].join("\n");

describe("SettingsView sessions section", () => {
	it("keeps the built-in retention page when no sessions entry exists", async () => {
		const container = await mountSessions([]);
		expect(container.textContent).toContain(t("general.sessionRetention"));
		expect(container.textContent).toContain(t("general.sessionDefaults"));
		expect(container.textContent).not.toContain(t("settings.sessionManager.title"));
	});

	it("renders the plugin page for the sessions section when the tab compiles", async () => {
		const container = await mountSessions([
			{
				slot: "settings.section",
				id: "sessions",
				extensionId: "/plugins/session-manager/index.ts",
				label: "会话",
				code: PLUGIN_PAGE_CODE,
				availability: "always",
			},
		]);
		expect(container.textContent).toContain("SESSION_MANAGER_PLUGIN");
		expect(container.textContent).not.toContain(t("general.sessionRetention"));
	});

	it("falls back to the built-in page when the contributed tab failed to compile", async () => {
		const container = await mountSessions([
			{
				slot: "settings.section",
				id: "sessions",
				extensionId: "/plugins/session-manager/index.ts",
				label: "会话",
				code: "",
				error: "compile failed",
			},
		]);
		expect(container.textContent).toContain(t("general.sessionRetention"));
		expect(container.textContent).not.toContain(t("settings.sessionManager.title"));
	});
});

describe("SettingsView section factory", () => {
	it("renders a newly registered settings page without a host branch", async () => {
		// No `activeSection === "widgets"` branch exists in the host: the section
		// factory (dsh `settings.section`) mounts the entry the nav names.
		const container = await mountSettings(
			[
				{
					slot: "settings.section",
					id: "widgets",
					extensionId: "/plugins/widgets/index.ts",
					label: "小组件",
					code: "export default function Page() { return window.MusePiReact.createElement('div', null, 'WIDGET_PAGE'); }",
					availability: "always",
				},
			],
			"ext:widgets",
		);
		expect(container.textContent).toContain("WIDGET_PAGE");
	});
});

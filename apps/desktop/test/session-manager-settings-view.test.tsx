import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * The 会话与记忆 section is plugin-owned since the settings shell dropped
 * every built-in content branch: the host keeps only the nav-row template,
 * and the row exists only while a `settings.section` contribution claiming
 * `session-memory` is loadable. No (or broken) contribution → the row is
 * gated off and the pane lands on the default section instead of a blank
 * or a stale built-in copy.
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
	it("hides the session-memory row and lands on the default section when no contribution claims it", async () => {
		const container = await mountSessions([]);
		// No contribution: the plugin-owned row is gated off, so the request
		// falls back to the default section — never a blank pane.
		expect(container.textContent).not.toContain(t("general.sessionRetention"));
		expect(container.textContent).not.toContain("SESSION_MANAGER_PLUGIN");
		expect(container.textContent).not.toContain(t("settings.sessionMemory"));
	});

	it("renders the plugin page for the sessions section when the tab compiles", async () => {
		const container = await mountSessions([
			{
				slot: "settings.section",
				id: "session-memory",
				extensionId: "/plugins/session-manager/index.ts",
				label: "会话与记忆",
				code: PLUGIN_PAGE_CODE,
				availability: "always",
			},
		]);
		expect(container.textContent).toContain("SESSION_MANAGER_PLUGIN");
		expect(container.textContent).toContain(t("settings.sessionMemory"));
	});

	it("gates the row off when the contributed tab failed to compile (no blank pane, no stale copy)", async () => {
		const container = await mountSessions([
			{
				slot: "settings.section",
				id: "session-memory",
				extensionId: "/plugins/session-manager/index.ts",
				label: "会话与记忆",
				code: "",
				error: "compile failed",
			},
		]);
		expect(container.textContent).not.toContain(t("settings.sessionMemory"));
		expect(container.textContent).not.toContain("SESSION_MANAGER_PLUGIN");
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

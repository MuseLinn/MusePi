/**
 * Capability-center plugins page (list variant): the hierarchy the page
 * actually shows — config-bearing officials as their own row group on top,
 * same-package modules grouped under one package
 * header, and listedByDefault:false officials held in a More section until
 * enabled (an already-active held-back plugin is pinned back to the main
 * experimental group).
 */
import type { RpcClient } from "@musepi/client-core";
import type { ReactNode } from "react";
import { UnifiedPluginsView } from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import CapabilityCenterPage from "../../src/plugins/capability-center/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readBox } from "../gui-probe-helpers";

const SOURCE = { provider: "musepi-extensions", providerName: "MusePi Plugins", level: "native" as const };

function builtin(over: Record<string, unknown>): Record<string, unknown> {
	return {
		kind: "plugin-module",
		displayName: over.name,
		path: `/pkg/${String(over.name)}/index.ts`,
		source: SOURCE,
		state: "active",
		builtin: true,
		...over,
	};
}

const EXTENSIONS = [
	builtin({
		id: "voice-stt",
		name: "stt",
		displayName: "Speech to Text",
		description: "语音输入引擎",
		icon: "🎙",
		packageName: "musepi-voice",
		packagePath: "/pkg/musepi-voice",
		config: [{ key: "model", type: "string", label: "Model" }],
	}),
	builtin({
		id: "voice-tts",
		name: "tts",
		displayName: "Text to Speech",
		description: "语音合成引擎",
		icon: "🔊",
		packageName: "musepi-voice",
		packagePath: "/pkg/musepi-voice",
	}),
	builtin({
		id: "voice-extra",
		name: "voice-extra",
		displayName: "Voice Extra",
		description: "语音扩展模块",
		packageName: "musepi-voice",
		packagePath: "/pkg/musepi-voice",
	}),
	builtin({
		id: "board",
		name: "board",
		displayName: "Board",
		description: "看板插件",
		icon: "▦",
		packageName: "musepi-board",
		packagePath: "/pkg/musepi-board",
	}),
	builtin({
		id: "tool-cards",
		name: "tool-cards",
		displayName: "Tool Cards",
		description: "只读渲染包",
		readonly: true,
		packageName: "musepi-tool-cards",
		packagePath: "/pkg/musepi-tool-cards",
	}),
	builtin({
		id: "subagent-codex",
		name: "subagent-codex",
		displayName: "Codex Subagent",
		description: "Run Codex through the task tool.",
		icon: "X",
		experimental: true,
		listedByDefault: false,
		state: "disabled",
		packageName: "musepi-subagent-codex",
		packagePath: "/pkg/musepi-subagent-codex",
	}),
	builtin({
		id: "subagent-opencode",
		name: "subagent-opencode",
		displayName: "OpenCode Subagent",
		description: "Run OpenCode through the task tool.",
		icon: "O",
		experimental: true,
		listedByDefault: false,
		packageName: "musepi-subagent-opencode",
		packagePath: "/pkg/musepi-subagent-opencode",
	}),
];

/**
 * A manifest banner (musepi.banner) on an ordinary builtin: the detail
 * dialog renders it at its top; list rows and inventory cards must not
 * (#W189 — the card strip stretched the computer-operation row). Inline
 * SVG data URI because the probe page is http, not file://.
 */
const BANNER_SVG =
	"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='640' height='300'><rect width='640' height='300' fill='%231b3a6b'/><rect y='210' width='640' height='90' fill='%232c5aa0'/></svg>";

const EXTENSIONS_WITH_BANNER = [
	...EXTENSIONS,
	builtin({
		id: "computer-operation",
		name: "computer-operation",
		displayName: "电脑操作",
		description: "控制这台电脑",
		icon: "🖥",
		banner: BANNER_SVG,
		packageName: "musepi-computer",
		packagePath: "/pkg/musepi-computer",
	}),
];

/** Page-level fake: the capability page's three panes share one rpc. */
function fakePageRpc(extensions: Record<string, unknown>[] = EXTENSIONS): RpcClient {
	const registry = {
		extensions,
		tabs: [],
		providers: [],
		components: [],
		toolViews: [],
		widgets: [],
		statusBarSegments: [],
		presets: [],
	};
	return {
		request: async (method: string) => {
			if (method === "extensions.list") return registry;
			if (method === "plugins.packages") return { plugins: [] };
			if (method === "skills.list") return { skills: [] };
			if (method === "marketplace.list") return { entries: [] };
			if (method === "marketplace.topic") return { plugins: [], failures: [] };
			if (method === "marketplace.sources.list") return { sources: [] };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function fakeRpc(extensions: Record<string, unknown>[] = EXTENSIONS): RpcClient {
	const registry = {
		extensions,
		tabs: [],
		providers: [],
		components: [],
		toolViews: [],
		widgets: [],
		statusBarSegments: [],
	};
	return {
		request: async () => registry,
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function groupByTitle(body: ParentNode, title: string): Element | null {
	for (const group of Array.from(body.querySelectorAll(".gui-ext-group"))) {
		if (group.querySelector(".gui-ext-group-title")?.textContent?.includes(title)) return group;
	}
	return null;
}

const scenarios = {
	"plugins-hierarchy": {
		capture: ".gui-ext-plugins",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
						<UnifiedPluginsView
							rpc={fakeRpc()}
							plugins={[]}
							pluginsError={null}
							onTogglePackage={() => {}}
							onOpenMarketplace={() => {}}
							onError={() => {}}
						/>
					</div>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const configGroup = groupByTitle(body, "配置");
			const officialGroup = groupByTitle(body, "随应用提供");
			const moreGroup = groupByTitle(body, "更多官方插件");
			const experimentalGroup = groupByTitle(body, "实验");
			return {
				// Config group rows on the manage surface (list, not card grid):
				// one row for the config-bearing module.
				configCards: configGroup?.querySelectorAll(".gui-plugin-card").length ?? null,
				// musepi-voice's two non-config modules share one package header.
				packageHeads: body.querySelectorAll(".gui-ext-package-head").length,
				packageHeadLabel: body.querySelector(".gui-ext-package-head")?.textContent?.trim() ?? null,
				officialRows: officialGroup?.querySelectorAll(".gui-plugin-card").length ?? null,
				// Held back until enabled; the already-active one is pinned main.
				moreRows: moreGroup?.querySelectorAll(".gui-plugin-card").length ?? null,
				experimentalRows: experimentalGroup?.querySelectorAll(".gui-plugin-card").length ?? null,
				boardVisible: officialGroup?.textContent?.includes("Board") ?? null,
				layer: readBox(body.querySelector(".gui-ext-plugins")) !== null,
			};
		},
		expect: {
			configCards: 1,
			packageHeads: 1,
			officialRows: 3,
			moreRows: 1,
			experimentalRows: 1,
			boardVisible: true,
			layer: true,
		},
	},
	// The single manager surface: the capability Plugins pane in inventory
	// mode (what the Settings deep link lands on) — full inventory incl. the
	// read-only pack, with the mode toggle showing inventory selected.
	"plugins-inventory-mode": {
		capture: ".gui-capability-page",
		async render(root: HTMLElement) {
			localStorage.removeItem("musepi-gui-marketplace-view-v1");
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<CapabilityCenterPage
						rpc={fakePageRpc()}
						page={{
							tab: "plugins",
							pluginsMode: "inventory",
							onTabChange: () => {},
							onPluginsModeChange: () => {},
							onBack: () => {},
						}}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const selected = body.querySelector<HTMLElement>(".gui-capability-subtab--on");
			return {
				inventorySelected: selected?.textContent?.trim() ?? null,
				readonlyVisible: body.textContent?.includes("Tool Cards") ?? null,
				modeToggle: body.querySelectorAll(".gui-capability-subtab").length,
			};
		},
		expect: {
			// Tab labels carry their own counts (manage pool vs full inventory),
			// so the subset relationship is visible without opening either tab.
			inventorySelected: "全部库存 · 7",
			readonlyVisible: true,
			modeToggle: 2,
		},
	},
	// #W189 frame 1: the manage list. A manifest banner belongs to the detail
	// dialog only — no card strip may stretch the computer-operation row.
	"plugins-banner-manage": {
		capture: ".gui-ext-plugins",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<CapabilityCenterPage
						rpc={fakePageRpc(EXTENSIONS_WITH_BANNER)}
						page={{
							tab: "plugins",
							pluginsMode: "manage",
							onTabChange: () => {},
							onPluginsModeChange: () => {},
							onBack: () => {},
						}}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const selected = body.querySelector<HTMLElement>(".gui-capability-subtab--on");
			return {
				cardBanners: body.querySelectorAll(".gui-plugin-card-banner").length,
				computerVisible: body.textContent?.includes("电脑操作") ?? null,
				manageTab: selected?.textContent?.trim() ?? null,
			};
		},
		expect: {
			cardBanners: 0,
			computerVisible: true,
			manageTab: "管理面 · 7",
		},
	},
	// #W189 frame 2: the full inventory. Same entry as a read-only card — no
	// banner strip, no enable switches (management lives in the dialogs).
	"plugins-banner-inventory": {
		capture: ".gui-ext-plugins",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<CapabilityCenterPage
						rpc={fakePageRpc(EXTENSIONS_WITH_BANNER)}
						page={{
							tab: "plugins",
							pluginsMode: "inventory",
							onTabChange: () => {},
							onPluginsModeChange: () => {},
							onBack: () => {},
						}}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const selected = body.querySelector<HTMLElement>(".gui-capability-subtab--on");
			return {
				cardBanners: body.querySelectorAll(".gui-plugin-card-banner").length,
				computerVisible: body.textContent?.includes("电脑操作") ?? null,
				inventoryTab: selected?.textContent?.trim() ?? null,
				visibleSwitches: body.querySelectorAll(".gui-capability-pane--on [role='switch']").length,
			};
		},
		expect: {
			cardBanners: 0,
			computerVisible: true,
			inventoryTab: "全部库存 · 8",
			visibleSwitches: 0,
		},
	},
	// #W189 frame 3: opening the entry still shows its banner — in the detail
	// dialog, the one place a manifest banner belongs.
	"plugins-banner-detail": {
		capture: ".gui-plugin-dialog",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
						<UnifiedPluginsView
							rpc={fakeRpc(EXTENSIONS_WITH_BANNER)}
							plugins={[]}
							pluginsError={null}
							onTogglePackage={() => {}}
							onOpenMarketplace={() => {}}
							onError={() => {}}
						/>
					</div>
				</div>,
				root,
			);
			await clickText(root, ".gui-plugin-card", "电脑操作");
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			return {
				cardBanners: body.querySelectorAll(".gui-plugin-card-banner").length,
				detailBanners: body.querySelectorAll(".gui-plugin-banner").length,
				computerVisible: body.textContent?.includes("电脑操作") ?? null,
			};
		},
		expect: {
			cardBanners: 0,
			detailBanners: 1,
			computerVisible: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;

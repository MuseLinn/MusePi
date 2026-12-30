/**
 * Capability-center plugins page (list variant): the hierarchy the page
 * actually shows — config-bearing officials as their own row group on top,
 * same-package modules grouped under one package
 * header, and listedByDefault:false officials held in a More section until
 * enabled (an already-active held-back plugin is pinned back to the main
 * experimental group).
 */
import type { RpcClient } from "@musepi/client-core";
import { UnifiedPluginsView } from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import type { ReactNode } from "react";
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

const RICH_ANDROID_EXTENSION = builtin({
	id: "plugin-module:musepi-android-emulator",
	name: "musepi-android-emulator",
	displayName: "Android 设备中心",
	description:
		"集成 Android CLI、设备中心与 Compose 预览：管理模拟器与真机、标注截图、检查布局树、运行应用、读取 logcat 并渲染 Jetpack Compose @Preview。",
	icon: "brand:android",
	version: "0.9.0",
	packageName: "musepi-android-emulator",
	packagePath: "/pkg/musepi-android-emulator",
	config: [
		{
			key: "adbPath",
			type: "path",
			pathKind: "executable",
			advanced: true,
			placeholder: "自动从 PATH / ANDROID_HOME 检测",
			label: "adbPath",
			description: "Optional absolute path to adb. Uses PATH and ANDROID_HOME when empty.",
			restart: "session",
		},
		{
			key: "emulatorPath",
			type: "path",
			pathKind: "executable",
			advanced: true,
			placeholder: "自动从 PATH / ANDROID_HOME 检测",
			label: "emulatorPath",
			description: "Optional absolute path to emulator. Uses PATH and ANDROID_HOME when empty.",
			restart: "session",
		},
		{
			key: "androidCliPath",
			type: "path",
			pathKind: "executable",
			advanced: true,
			placeholder: "自动从 PATH / ANDROID_HOME 检测",
			label: "androidCliPath",
			description: "Optional absolute path to android CLI. Uses PATH and ANDROID_HOME when empty.",
			restart: "session",
		},
	],
	declared: {
		manifests: ["musepi-cordis"],
		counts: {
			skills: 4,
			agents: 0,
			rules: 0,
			commands: 0,
			mcpServers: 0,
			hooks: 0,
			extensions: 1,
			slots: 2,
			uiModules: 3,
			assets: 0,
		},
		items: {
			skills: ["android-cli", "android-device-hub", "android-emulator", "compose-preview"],
			agents: [],
			rules: [],
			commands: [],
			mcpServers: [],
			hooks: [],
			extensions: ["index.ts"],
			slots: [
				{ name: "panel.tab.android-emulator", hosted: true },
				{ name: "panel.tab.android-compose-preview", hosted: true },
			],
			uiModules: ["ui/emulator-panel.tsx", "ui/compose-preview-panel.tsx", "ui/tool-view.tsx"],
			assets: [],
		},
		dynamicSlotCalls: 0,
		suggestedPrompts: [
			"检查 Android SDK / ADB / 模拟器状态并列出当前连接设备与 AVD",
			"截取当前 Android 设备标注屏幕并导出 UI 布局树",
			"发现并渲染当前工程中的 Jetpack Compose @Preview 函数",
		],
		fileViewers: [{ extensions: [".apk"], label: "Android 设备中心", panelSlot: "panel.tab.android-emulator" }],
		skillDetails: [
			{
				name: "android-cli",
				description:
					"Use the android CLI together with MusePi's android_emulator tool to inspect layouts and run projects.",
				filePath: "/pkg/android/skills/android-cli/SKILL.md",
				indexTokens: 120,
				fullTokens: 780,
			},
			{
				name: "android-device-hub",
				description: "Manage Android emulators and connected physical devices in the Android Device Hub panel.",
				filePath: "/pkg/android/skills/android-device-hub/SKILL.md",
				indexTokens: 110,
				fullTokens: 640,
			},
			{
				name: "android-emulator",
				description: "Visually debug an Android app with an emulator or ADB device.",
				filePath: "/pkg/android/skills/android-emulator/SKILL.md",
				indexTokens: 135,
				fullTokens: 820,
			},
			{
				name: "compose-preview",
				description: "Discover and render Jetpack Compose @Preview functions inside the workspace.",
				filePath: "/pkg/android/skills/compose-preview/SKILL.md",
				indexTokens: 135,
				fullTokens: 590,
			},
		],
		metadata: {
			author: "MusePi Android Tools",
			license: "Apache-2.0",
			readmePath: "/pkg/android/README.md",
		},
	},
	runtimeInventory: {
		tools: ["android_emulator"],
		toolViews: ["android_emulator"],
		commands: [],
		settings: [],
		slots: ["panel.tab.android-emulator", "panel.tab.android-compose-preview"],
		rpc: [
			"sdkStatus",
			"devices",
			"start",
			"stop",
			"frame",
			"screenshot",
			"annotatedScreen",
			"tap",
			"swipe",
			"key",
			"text",
			"install",
			"launch",
			"run",
			"uiTree",
			"layout",
			"logcat",
			"previewList",
			"previewRender",
		],
		systemPromptSections: [],
		subagents: [],
		widgets: [],
		services: [],
		counts: {
			tools: 1,
			toolViews: 1,
			commands: 0,
			settings: 0,
			slots: 2,
			rpc: 19,
			systemPromptSections: 0,
			subagents: 0,
			widgets: 0,
			services: 0,
		},
		toolDetails: [
			{
				name: "android_emulator",
				label: "Android Device Hub",
				description: "Inspect and operate Android devices, emulators, and Compose previews via the android CLI.",
				tokens: 420,
			},
		],
		slotDetails: [
			{ slot: "panel.tab.android-emulator", label: "Android 设备中心", availability: "on-demand" },
			{ slot: "panel.tab.android-compose-preview", label: "Compose 预览", availability: "on-demand" },
		],
		toolViewDetails: [{ tool: "android_emulator", label: "Android 模拟器" }],
	},
});

const MANY_EXTENSIONS = [
	RICH_ANDROID_EXTENSION,
	...EXTENSIONS,
	...Array.from({ length: 12 }, (_, i) =>
		builtin({
			id: `filler-${i}`,
			name: `filler-${i}`,
			displayName: `Utility Plugin ${i + 1}`,
			description: `Helper module ${i + 1} used to exercise progressive blur scrolling under the sticky toolbar.`,
			packageName: `musepi-filler-${i}`,
			packagePath: `/pkg/musepi-filler-${i}`,
		}),
	),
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
		request: async (method: string, params?: unknown) => {
			if (method === "extensions.list") return registry;
			if (method === "ext.call") {
				const key = (params as { params?: { key?: string } } | undefined)?.params?.key;
				if (key === "emulatorPath") {
					return { available: true, path: "C:/Android/Sdk/emulator/emulator.exe", version: "2 AVD(s)" };
				}
				if (key === "androidCliPath") {
					return {
						available: true,
						path: "C:/Android/Sdk/cmdline-tools/latest/bin/android.bat",
						version: "android 1.0",
					};
				}
				return {
					available: true,
					path: "C:/Android/Sdk/platform-tools/adb.exe",
					version: "Android Debug Bridge 1.0.41",
				};
			}
			if (method === "fs.read") {
				return {
					content:
						"## Android CLI\n\n**Android CLI** standardizes core Android development workflows for agent-first development.\n\n- Check SDK availability with `sdk_status`\n- Capture annotated screens with `annotated_screen`\n- Render Jetpack Compose `@Preview` targets directly in the side panel",
				};
			}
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
			const selected = body.querySelector<HTMLElement>('.gui-capability-subtabs .gui-seg-item[aria-checked="true"]');
			return {
				inventorySelected: selected?.textContent?.trim() ?? null,
				readonlyVisible: body.textContent?.includes("Tool Cards") ?? null,
				modeToggle: body.querySelectorAll(".gui-capability-subtabs .gui-seg-item").length,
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
			const selected = body.querySelector<HTMLElement>('.gui-capability-subtabs .gui-seg-item[aria-checked="true"]');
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
			const selected = body.querySelector<HTMLElement>('.gui-capability-subtabs .gui-seg-item[aria-checked="true"]');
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
	"plugins-sticky-progressive-blur": {
		capture: ".gui-capability-page",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<CapabilityCenterPage
						rpc={fakePageRpc(MANY_EXTENSIONS)}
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
			const body = root.querySelector<HTMLElement>(".gui-capability-body");
			if (body) {
				body.scrollTop = 180;
				body.dispatchEvent(new Event("scroll"));
			}
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			const toolbar = body.querySelector<HTMLElement>(".gui-ext-plugins-toolbar");
			const scrollBody = body.querySelector<HTMLElement>(".gui-capability-body");
			const scrollFrame = body.querySelector<HTMLElement>(".gui-capability-scroll");
			const topBlur = body.querySelector<HTMLElement>(".gui-edge-blur--top");
			return {
				hasToolbar: toolbar !== null,
				inFloatingHeader: toolbar?.closest(".gui-scroll-floating-header") !== null,
				hasEdgeStart: scrollFrame?.hasAttribute("data-edge-start") ?? false,
				bodyDissolveActive: scrollBody ? getComputedStyle(scrollBody).maskImage !== "none" : false,
				topBlurDisplay: topBlur ? getComputedStyle(topBlur).display : null,
				topMaskNone: topBlur ? getComputedStyle(topBlur).maskImage === "none" : false,
				hasProgressiveLayers: topBlur?.querySelectorAll(".gui-edge-blur-layer").length ?? 0,
				toolbarBackdrop: toolbar ? getComputedStyle(toolbar).backdropFilter : null,
				scrolled: (scrollBody?.scrollTop ?? 0) > 0,
			};
		},
		expect: {
			hasToolbar: true,
			inFloatingHeader: true,
			hasEdgeStart: true,
			bodyDissolveActive: true,
			topBlurDisplay: "block",
			topMaskNone: true,
			hasProgressiveLayers: 5,
			toolbarBackdrop: "none",
			scrolled: true,
		},
	},
	"plugins-rich-detail-overview": {
		capture: ".gui-plugin-dialog",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
						<UnifiedPluginsView
							rpc={fakePageRpc(MANY_EXTENSIONS)}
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
			await clickText(root, ".gui-plugin-card", "Android 设备中心");
			await new Promise(resolve => setTimeout(resolve, 420));
		},
		async measure(body: ParentNode) {
			const tablist = body.querySelector<HTMLElement>(".gui-plugin-tabs");
			const ind = tablist?.querySelector<HTMLElement>(".gui-sliding-indicator") ?? null;
			const activeTab = tablist?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']") ?? null;
			const indRect = ind?.getBoundingClientRect() ?? null;
			const tabRect = activeTab?.getBoundingClientRect() ?? null;
			const indicatorMatchesActiveTab =
				indRect !== null &&
				tabRect !== null &&
				Math.abs(indRect.left - tabRect.left) <= 2 &&
				Math.abs(indRect.width - tabRect.width) <= 2 &&
				Math.abs(indRect.height - tabRect.height) <= 2;
			return {
				hasDialog: body.querySelector(".gui-plugin-dialog") !== null,
				hasSlidingIndicator: ind !== null,
				indicatorMatchesActiveTab,
				hasContextCard: body.querySelector(".gui-plugin-context-card") !== null,
				hasPrompts: body.querySelectorAll(".gui-plugin-prompt-row").length,
				hasReadme: body.querySelector(".gui-plugin-readme") !== null,
				hasFooter: body.querySelector(".gui-plugin-meta-footer") !== null,
			};
		},
		expect: {
			hasDialog: true,
			hasSlidingIndicator: true,
			indicatorMatchesActiveTab: true,
			hasContextCard: true,
			hasPrompts: 3,
			hasReadme: true,
			hasFooter: true,
		},
	},
	"plugins-rich-detail-tab-switch": {
		capture: ".gui-plugin-dialog",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-main" style={{ width: "100%", height: "100%" }}>
					<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
						<UnifiedPluginsView
							rpc={fakePageRpc(MANY_EXTENSIONS)}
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
			await clickText(root, ".gui-plugin-card", "Android 设备中心");
			await new Promise(resolve => setTimeout(resolve, 420));
			const dialogBefore = document.body.querySelector<HTMLElement>(".gui-plugin-dialog");
			const indBefore = document.body.querySelector<HTMLElement>(".gui-plugin-tabs .gui-sliding-indicator");
			root.dataset.prevDialogHeight = String(dialogBefore?.getBoundingClientRect().height ?? 0);
			root.dataset.prevIndicatorLeft = String(indBefore?.getBoundingClientRect().left ?? 0);
			const configTab = document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-config");
			configTab?.click();
			await new Promise(resolve => setTimeout(resolve, 420));
		},
		async measure(body: ParentNode) {
			const root = body.querySelector<HTMLElement>("[data-prev-dialog-height]");
			const prevDialogHeight = Number(root?.dataset.prevDialogHeight ?? "0");
			const prevIndicatorLeft = Number(root?.dataset.prevIndicatorLeft ?? "0");
			const dialog = body.querySelector<HTMLElement>(".gui-plugin-dialog");
			const tablist = body.querySelector<HTMLElement>(".gui-plugin-tabs");
			const activeTab = tablist?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']") ?? null;
			const ind = tablist?.querySelector<HTMLElement>(".gui-sliding-indicator") ?? null;
			const indRect = ind?.getBoundingClientRect() ?? null;
			const tabRect = activeTab?.getBoundingClientRect() ?? null;
			const dialogHeight = dialog?.getBoundingClientRect().height ?? 0;
			const indicatorMatchesActiveTab =
				indRect !== null &&
				tabRect !== null &&
				Math.abs(indRect.left - tabRect.left) <= 2 &&
				Math.abs(indRect.width - tabRect.width) <= 2 &&
				Math.abs(indRect.height - tabRect.height) <= 2;
			return {
				activeTabId: activeTab?.id ?? null,
				indicatorMoved: indRect !== null && indRect.left > prevIndicatorLeft + 100,
				indicatorMatchesActiveTab,
				dialogHeightChanged: dialogHeight > 0 && prevDialogHeight > 0 && dialogHeight < prevDialogHeight - 40,
				hasConfigFields:
					body.querySelector(".gui-plugin-config-pane") !== null &&
					(body.textContent?.includes("adbPath") ?? false),
				noHorizontalOverflow: dialog !== null && dialog.scrollWidth <= dialog.clientWidth + 1,
			};
		},
		expect: {
			activeTabId: "gui-ext-tab-config",
			indicatorMoved: true,
			indicatorMatchesActiveTab: true,
			dialogHeightChanged: true,
			hasConfigFields: true,
			noHorizontalOverflow: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
